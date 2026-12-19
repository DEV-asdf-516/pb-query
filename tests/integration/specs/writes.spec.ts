import { copyFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collection, f } from "../../../packages/pb-query/src/index.js";
import { createRecords } from "../../../packages/pb-query/src/sdk.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const TEAMS = collection("teams", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  members: f.relation("members", { multi: true }),
});

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const distDir = fileURLToPath(new URL("../../../packages/pb-query/dist/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;

describe("Record writes, guarded SQL writes and transactions on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let superuser: PocketBase;
  let bundleDir: string;

  const route = async (bundler: string, name: string, arg = "-"): Promise<unknown> => {
    const response = await fetch(`${server.url}/api/pb-query-test/jsvm-writes/${bundler}/${name}/${encodeURIComponent(arg)}`);
    expect(response.status).toBe(200);
    return response.json();
  };
  const marked = async (title: string): Promise<boolean> => {
    const response = await fetch(`${server.url}/api/pb-query-test/created-marks/${encodeURIComponent(title)}`);
    return ((await response.json()) as { marked: boolean }).marked;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-writes-hooks-"));
    for (const bundler of BUNDLERS) {
      await bundleHooks(join(hooksSource, "writes.ts"), bundler, join(bundleDir, `writes-${bundler}.js`));
    }
    await copyFile(join(hooksSource, "writes-routes.pb.js"), join(bundleDir, "writes-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });
    superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser
      .collection("members")
      .create({ email: "ann@example.test", password: "password123", passwordConfirm: "password123", nickname: "ann", level: 5 });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("SDK writes go through the Record API and fire onRecordCreate", async () => {
    const created = await createRecords(superuser).create(TEAMS, { title: "sdk-team" });
    expect(created).toMatchObject({ title: "sdk-team", collectionName: "teams" });
    expect(await marked("sdk-team")).toBe(true);
    expect(await createRecords(superuser).update(TEAMS, created.id, { title: "sdk-team-renamed" })).toMatchObject({ title: "sdk-team-renamed" });
    await createRecords(superuser).delete(TEAMS, created.id);
    await expect(superuser.collection("teams").getOne(created.id)).rejects.toMatchObject({ status: 404 });
    await expect(createRecords(superuser).create(TEAMS, { title: "" })).rejects.toMatchObject({ status: 400 });
  });

  it("built pb-query output never references the $app global", async () => {
    const files = (await readdir(distDir, { recursive: true })).filter((file) => file.endsWith(".js"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(await readFile(join(distDir, file), "utf8")).not.toContain("$app");
  });

  describe.each(BUNDLERS)("%s bundle", (bundler) => {
    it("JSVM Record writes save natively and fire hooks while SQL inserts do not [cov:syntax.insert-stmt.insert-values]", async () => {
      expect(await route(bundler, "record-create", `${bundler}-record`)).toMatchObject({
        collectionName: "teams",
        title: `${bundler}-record`,
        members: [],
      });
      expect(await marked(`${bundler}-record`)).toBe(true);
      expect(await route(bundler, "record-update-delete", `${bundler}-cycle`)).toMatchObject({
        updated: { title: `${bundler}-cycle-renamed` },
        remaining: 0,
      });
      expect(await route(bundler, "record-returning", `${bundler}-returning`)).toEqual({ none: true, same: true, title: `${bundler}-returning-again`, saved: 2 });
      expect(await marked(`${bundler}-returning`)).toBe(true);
      expect(await route(bundler, "record-invalid")).toMatchObject({ message: expect.stringContaining("title") });

      expect(await route(bundler, "sql-insert", `${bundler}-sql`)).toEqual({ inserted: 2 });
      expect(await marked(`${bundler}-sql`)).toBe(false);
      expect(await marked(`${bundler}-sql-second`)).toBe(false);
    });

    it("refuses unguarded and protected SQL writes without changing anything", async () => {
      expect(await route(bundler, "unguarded")).toEqual({
        errors: { deleteWithoutWhere: "UnsafeWriteError", updateWithEmptyCondition: "UnsafeWriteError", authCollectionUpdate: "UnsafeWriteError" },
        teamsUnchanged: true,
        levelUnchanged: true,
      });
    });

    it("rolls back SQL and Record writes made through adapters built from txApp", async () => {
      expect(await route(bundler, "transaction", `${bundler}-tx`)).toEqual({ inside: 3, after: 0, rolledBack: true });
    });

    it("keeps the contexts of parallel requests apart and rolls back only what was written through the txApp context [cov:syntax.update-stmt.where] [cov:syntax.delete-stmt.where]", async () => {
      const ids = Array.from({ length: 8 }, (_, i) => `${bundler}-ctx${i}`);
      const results = await Promise.all(ids.map(async (id) => ({ kept: await route(bundler, "context", `${id}-kept`), undone: await route(bundler, "context-transaction", `${id}-undone`) })));
      expect(results).toEqual(
        ids.map((id) => ({
          kept: { titles: [`${id}-kept-record`, `${id}-kept-renamed`], read: { title: `${id}-kept-record` } },
          undone: { inside: [`${id}-undone-record`, `${id}-undone-sql`], outside: [], after: [], rolledBack: true },
        })),
      );
    });

    it("keeps a service's SQL and Record writes together or drops both, per parallel request, as a new request reads them", async () => {
      const ids = Array.from({ length: 8 }, (_, i) => `${bundler}-pair${i}`);
      const results = await Promise.all(
        ids.map(async (id) => ({
          commit: await route(bundler, "paired-commit", `${id}-c`),
          thrown: await route(bundler, "paired-throw", `${id}-t`),
          invalid: await route(bundler, "paired-invalid", `${id}-v`),
        })),
      );
      const written = (prefix: string) => [`${prefix}-record`, `${prefix}-sql`];
      // The repository's writes are read back through the same transaction's Context; the error names the request.
      expect(results).toEqual(
        ids.map((id) => ({
          commit: { request: `${id}-c`, seen: written(`${id}-c`), error: "none" },
          thrown: { request: `${id}-t`, seen: written(`${id}-t`), error: `roll back ${id}-t` },
          invalid: { request: `${id}-v`, seen: written(`${id}-v`), error: expect.stringContaining("title") },
        })),
      );
      const after = await Promise.all(ids.flatMap((id) => ["c", "t", "v"].map((ending) => route(bundler, "titles", `${id}-${ending}`))));
      expect(after).toEqual(ids.flatMap((id) => [written(`${id}-c`), [], []]));
      // The Record create ran its save hook in every flow; only the committed Record is kept.
      for (const id of ids) {
        expect({ id, marks: [await marked(`${id}-c-record`), await marked(`${id}-t-record`), await marked(`${id}-v-record`)] }).toEqual({ id, marks: [true, true, true] });
      }
    });

    it("passes each nested runInTransaction callback a transactional app and keeps neither row after the outer callback throws", async () => {
      const prefix = `${bundler}-nested`;
      const both = [`${prefix}-inner`, `${prefix}-outer`];
      expect(await route(bundler, "nested", prefix)).toEqual({ app: false, outer: true, inner: true, innerSees: both, outerSees: both, rolledBack: true });
      expect(await route(bundler, "titles", prefix)).toEqual([]);
    });

    it("runs protected and all-row writes after the explicit opt-ins", async () => {
      const level = bundler === "esbuild" ? "41" : "42";
      expect(await route(bundler, "opt-in", level)).toEqual({ level: Number(level), teams: 0 });
      expect((await superuser.collection("teams").getFullList()).length).toBe(0);
    });
  });
});
