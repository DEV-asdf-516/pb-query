import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));

interface Compared {
  result: unknown;
  error: string;
  calls: string[];
  sameObject: boolean;
  events: string;
  state: unknown;
}
interface ItemState {
  item: Record<string, unknown> | null;
  remarks: number;
}

/** IDs and times differ between two runs of the same operation. */
// A full UPDATE also writes the values each record draws at random.
const normalized = (sql: string) =>
  sql
    .replace(/\d{4}-\d\d-\d\d[ T][\d:.]+Z/g, "<time>")
    .replace(/'[a-z0-9]{15}'/g, "'<id>'")
    .replace(/`(slug|password|tokenKey)`='[^']*'/g, "`$1`='<random>'");
const writes = (statements: string[]) => statements.filter((sql) => /^(INSERT|UPDATE|DELETE)/.test(sql)).map(normalized);

describe.each(["esbuild", "vite"] as const)("native Records read, judged, saved and deleted on PocketBase 0.40.6 (%s)", (bundler) => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  /** A case's result and the statements it logged between its markers. */
  const run = async <T = Compared>(name: string, side = "pbq", outcome = "direct"): Promise<{ body: T; statements: string[] }> => {
    const start = server.output().length;
    const response = await fetch(`${server.url}/api/pb-query-test/native-record/${bundler}/${name}/${side}/${outcome}`, { method: "POST" });
    const text = await response.text();
    expect(response.status, `${text}\n${server.output().slice(start)}`).toBe(200);
    await vi.waitFor(() => expect(server.output().slice(start)).toMatch(/nr_done.*\n/), { timeout: 10_000 });
    const lines = server.output().slice(start).split("\n");
    const logged = lines.map((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1] ?? "").filter((sql) => sql !== "");
    const at = (marker: string) => logged.findIndex((sql) => sql.includes(marker));
    return { body: JSON.parse(text) as T, statements: logged.slice(at("nr_start") + 1, at("nr_done")) };
  };

  /** Runs a case on both sides, expects them equal and returns the pb-query one. */
  const equal = async (name: string, outcome: string) => {
    const native = await run(name, "native", outcome);
    const pbq = await run(name, "pbq", outcome);
    const comparable = (body: Compared) => ({ ...body, error: body.error.replace(/record [a-z0-9]{15}/, "record <id>") });
    expect(comparable(pbq.body)).toEqual(comparable(native.body));
    expect(pbq.statements.length).toBe(native.statements.length);
    expect(writes(pbq.statements)).toEqual(writes(native.statements));
    expect(pbq.body.sameObject).toBe(true);
    return pbq;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-native-record-hooks-"));
    await bundleHooks(join(hooksSource, "native-record.ts"), bundler, join(bundleDir, `native-record-${bundler}.js`));
    await copyFile(join(hooksSource, "native-record-routes.pb.js"), join(bundleDir, "native-record-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir, dev: true });
    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const labels = await superuser.collections.getOne("labels");
    await superuser.collections.create({ name: "nr_refs", type: "base", fields: [{ name: "label", type: "relation", collectionId: labels.id, maxSelect: 1, required: true }] });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  describe.each(["direct", "commit", "rollback"])("%s", (outcome) => {
    const rolledBack = outcome === "rollback";

    it("saves the notice that was read, once and without a find, when it passes", async () => {
      const { body, statements } = await equal("notice-passing", outcome);
      expect(body).toMatchObject({ result: "saved", calls: ["save"], events: "update items;" });
      expect(body.error).toBe(rolledBack ? "Error: roll back" : "");
      expect(writes(statements)).toHaveLength(1);
      expect((body.state as ItemState).item).toMatchObject(
        rolledBack ? { title: "notice", score: 7, internal: "" } : { title: "notice read", score: 8, internal: "hooked notice read" },
      );
    });

    it("saves the user that a native query with dbxExp() read, once and without a find, when it passes", async () => {
      const { body, statements } = await equal("user-passing", outcome);
      expect(body).toMatchObject({ result: { email: "nr@example.test", verified: false }, calls: ["save"], events: "update accounts;" });
      expect(writes(statements)).toHaveLength(1);
      expect(body.state).toMatchObject({ name: "nr", level: rolledBack ? 1 : 5 });
    });

    it.each(["notice-rejected", "notice-missing", "user-rejected", "user-missing"])("writes nothing for %s", async (name) => {
      const { body, statements } = await equal(name, outcome);
      expect(body).toMatchObject({ result: "skipped", calls: [], events: "" });
      expect(writes(statements)).toEqual([]);
    });

    it.each([
      ["delete-loaded", ["delete"]],
      ["delete-subset", ["delete"]],
      ["delete-id", ["findRecordById", "delete"]],
    ])("%s runs the native hooks, cascade and statements", async (name, calls) => {
      const { body } = await equal(name, outcome);
      expect(body).toMatchObject({ result: "undefined", calls });
      expect(body.events.split(";").sort()).toEqual(["", "delete items", "delete remarks", "delete remarks"]);
      expect(body.state).toEqual(rolledBack ? { item: expect.objectContaining({ title: "notice" }), remarks: 2 } : { item: null, remarks: 0 });
    });

    it.each([
      ["delete-hook-error", "the hook keeps this record", { item: { title: "kept by a hook" }, remarks: 2 }],
      ["delete-referenced", "required reference", { title: "used" }],
    ])("%s fails with the native error and deletes nothing", async (name, message, state) => {
      const { body } = await equal(name, outcome);
      expect(body.calls).toEqual(["delete"]);
      expect(body.error).toContain(message);
      expect(body.state).toMatchObject(state);
    });

    it.each(["update-every-kind", "update-id", "update-nothing", "update-invalid"])("%s stores what native stores", async (name) => {
      const { body } = await equal(name, outcome);
      expect(body.calls).toEqual(name === "update-id" ? ["findRecordById", "save"] : ["save"]);
      const changed = !rolledBack && (name === "update-every-kind" || name === "update-id");
      expect((body.state as ItemState).item).toMatchObject(
        changed
          ? { title: "changed", score: 0, marks: ["d"], meta: { n: 2 }, place: { lon: 1, lat: 2 } }
          : { title: "notice", score: 7, marks: ["a", "c"], meta: { n: 1 }, place: { lon: 12.5, lat: 41.9 } },
      );
      if (name === "update-invalid") expect(body.error).toContain("title");
    });

    it("keeps the columns a subset read left out and those another writer changed [api:record.shape.unchanged-columns]", async () => {
      const subset = await equal("update-subset", outcome);
      const [update] = writes(subset.statements) as [string];
      expect(update).toContain("`title`='changed'");
      expect(update).toContain("`updated`=");
      expect(update).not.toMatch(/category|score|marks/);
      expect((subset.body.state as ItemState).item).toMatchObject({ title: rolledBack ? "notice" : "changed", category: "news", score: 7, marks: ["a", "c"] });

      const concurrent = await equal("update-concurrent", outcome);
      expect((concurrent.body.state as ItemState).item).toMatchObject(
        rolledBack ? { title: "notice", category: "news", score: 7 } : { title: "changed", category: "event", score: 99 },
      );
    });
  });

  it("refuses targets that are no saved native Record of the collection before any call or statement", async () => {
    const { body, statements } = await run<{ errors: [string, string, string][]; calls: string[]; state: ItemState }>("refused");
    expect(Object.fromEntries(body.errors.map(([name, onDelete, onUpdate]) => [name, [onDelete, onUpdate]]))).toEqual({
      another: ["PbQueryError: delete(): the record belongs to labels, not items", "PbQueryError: update(): the record belongs to labels, not items"],
      plain: [expect.stringMatching(/^PbQueryError: .*native Record/), expect.stringMatching(/^PbQueryError: .*native Record/)],
      partial: [expect.stringMatching(/^PbQueryError: .*native Record/), expect.stringMatching(/^PbQueryError: .*native Record/)],
      unsaved: [expect.stringMatching(/^PbQueryError: .*not saved yet/), expect.stringMatching(/^PbQueryError: .*not saved yet/)],
      "no-collection": [expect.stringMatching(/^PbQueryError: .*no collection/), expect.stringMatching(/^PbQueryError: .*no collection/)],
      null: [expect.stringMatching(/^PbQueryError: .*native Record/), expect.stringMatching(/^PbQueryError: .*native Record/)],
    });
    expect(body.calls).toEqual([]);
    expect(statements).toEqual([]);
    expect(body.state.item).toMatchObject({ title: "notice" });
  });

  it("leaves an object with the members of a Record to PocketBase, which refuses it without a write", async () => {
    const { body, statements } = await run<{ looksPlain: boolean[]; errors: { save: string[]; delete: string[] }; unchanged: boolean }>("lookalike");
    expect(body.looksPlain).toEqual([true, true]);
    for (const errors of Object.values(body.errors)) {
      expect(errors[0]).toMatch(/^TypeError: could not convert function call parameter 0/);
      expect(new Set(errors).size).toBe(1);
    }
    expect(writes(statements)).toEqual([]);
    expect(body.unchanged).toBe(true);
  });

  it("refuses to delete a view record as native does, with no more statements [api:jsvm.delete.refused-view]", async () => {
    const native = await run<{ error: string; calls: string[]; state: ItemState }>("view", "native");
    const pbq = await run<{ error: string; calls: string[]; state: ItemState }>("view", "pbq");
    expect(native.body.error).toContain("view records cannot be deleted");
    expect(pbq.body.error).toMatch(/^PbQueryError: .*view records cannot be deleted/);
    expect(pbq.body.calls).toEqual([]);
    expect(writes(native.statements)).toEqual([]);
    expect(pbq.statements.length).toBeLessThanOrEqual(native.statements.length);
    expect(pbq.statements).toEqual([]);
    expect(pbq.body.state).toEqual(native.body.state);
    expect(pbq.body.state.item).not.toBeNull();
  });

  it("returns the typed values of get() for every field kind and takes them back in set()", async () => {
    const { body } = await run<Record<string, unknown>>("values");
    expect(body).toEqual({
      ids: [true, true],
      title: "notice",
      score: 7,
      active: true,
      category: "news",
      kinds: ["string", "number", "boolean", "string"],
      starts: "2026-01-02 03:04:05.000Z",
      meta: '{"n":1}',
      marks: [2, "a", "c"],
      place: [12.5, 41.9],
      isNew: false,
      again: ["2026-01-02 03:04:05.000Z", 8],
    });
  });
});
