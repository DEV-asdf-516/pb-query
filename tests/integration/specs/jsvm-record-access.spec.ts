import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

describe("R6/R8/D5: loaded Record saves, native Record queries and dbxExp on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let docId: string;

  /** Fetches a path and returns the raw body and the --dev logged statements that touch the fixture or _collections. */
  const logged = async (path: string, init?: RequestInit): Promise<{ text: string; status: number; statements: string[] }> => {
    const start = server.output().length;
    const response = await fetch(`${server.url}${path}`, init);
    const text = await response.text();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const statements = server
      .output()
      .slice(start)
      .split("\n")
      .map((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1] ?? "")
      .filter((sql) => /ra_items|ra_docs|_collections/.test(sql));
    return { text, status: response.status, statements };
  };
  const route = async <T>(name: string, init?: RequestInit) => {
    const result = await logged(`/api/pb-query-test/record-access/${name}`, init);
    expect(result.status).toBe(200);
    const body = JSON.parse(result.text) as T & { error?: string };
    expect(body.error).toBeUndefined();
    return { ...result, body };
  };
  const verbs = (statements: string[]) => statements.map((sql) => sql.split(" ")[0]);

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-record-access-hooks-"));
    await bundleHooks(join(hooksSource, "jsvm-record-access.ts"), "esbuild", join(bundleDir, "jsvm-record-access.js"));
    await copyFile(join(hooksSource, "jsvm-record-access-routes.pb.js"), join(bundleDir, "jsvm-record-access-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "ra_items",
      type: "base",
      listRule: "",
      viewRule: "",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "score", type: "number" },
      ],
    });
    await superuser.collections.create({
      name: "ra_docs",
      type: "base",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "data", type: "json" },
        { name: "tags", type: "select", values: ["a", "b", "c"], maxSelect: 3 },
        { name: "starts", type: "date" },
        { name: "stamp", type: "text" },
        { name: "secret", type: "text", hidden: true },
      ],
    });
    const nodes = await superuser.collections.create({
      name: "ra_nodes",
      type: "base",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "secret", type: "text" },
      ],
    });
    await superuser.collections.update(nodes.id, { fields: [...nodes.fields, { name: "parent", type: "relation", collectionId: nodes.id, maxSelect: 1 }] });
    const parent = await superuser.collection("ra_nodes").create({ title: "parent", secret: "parent secret" });
    for (const title of ["child-1", "child-2"]) await superuser.collection("ra_nodes").create({ title, secret: `${title} secret`, parent: parent.id });
    docId = (await superuser.collection("ra_docs").create({ title: "doc", secret: "hush" })).id;
    for (const [title, score] of [
      ["u-1", 1],
      ["u-2", 2],
      ["u-3", 3],
      ["u-4", 4],
      ["u-5", 5],
    ] as const) {
      await superuser.collection("ra_items").create({ title, score });
    }
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("D5: createRecordSql responds byte-identically to a hand-written recordQuery, with one statement each", async () => {
    const pbq = await route<{ title: string }[]>("sql-read");
    const hand = await route<unknown[]>("hand-read");
    expect(pbq.text).toBe(hand.text);
    expect(pbq.body.map((record) => record.title)).toEqual(["u-5", "u-4", "u-3"]);
    expect(pbq.body[0]).toMatchObject({ collectionName: "ra_items", score: 5 });
    expect(verbs(pbq.statements)).toEqual(["SELECT"]);
    expect(verbs(hand.statements)).toEqual(["SELECT"]);
  });

  it("dbxExp binds two conditions in one native query under their own prefixes like the hand-written query", async () => {
    const { body } = await route<{ pbq: string[]; hand: string[] }>("dbxexp");
    expect(body.pbq).toEqual(body.hand);
    expect(body.pbq).toEqual(["u-2", "u-4"]);
  });

  it("createRecordSql keeps a same-table correlated subquery correct through an alias copy even when a join alias equals the generated scope alias", async () => {
    const { body } = await route<string[]>("alias-correlated");
    expect(body).toEqual(["u-2", "u-3", "u-4", "u-5"]);
  });

  it("R6: saves a createRecordSql Record through app.save with hooks and only the UPDATE", async () => {
    const { body, statements } = await route<{ saved: { title: string; score: number }; hooks: number }>("update-loaded");
    expect(body.saved).toMatchObject({ title: "u-1", score: 42 });
    expect(body.hooks).toBe(1);
    expect(verbs(statements)).toEqual(["SELECT", "UPDATE"]);
  });

  it("R6: saves e.record in a view request hook without re-reading it", async () => {
    const id = (await route<{ id: string; title: string }[]>("sql-read")).body.find((record) => record.title === "u-5")?.id as string;
    const view = await logged(`/api/collections/ra_items/records/${id}?touch=1`);
    expect(view.status).toBe(200);
    expect(JSON.parse(view.text)).toMatchObject({ id, score: 105 });
    expect(verbs(view.statements)).toEqual(["SELECT", "UPDATE"]);
  });

  it("R6: rejects a Record of another collection before any statement and propagates validation errors", async () => {
    const wrong = await route<{ name: string; message: string }>("wrong-collection", { headers: { Authorization: server.superuserToken } });
    expect(wrong.body.name).toBe("PbQueryError");
    expect(wrong.body.message).toContain("_superusers");
    expect(wrong.statements).toEqual([]);
    const invalid = await route<{ name: string; message: string }>("invalid");
    expect(invalid.body.name).not.toBe("none");
    expect(invalid.body.message.toLowerCase()).toContain("title");
    expect(verbs(invalid.statements)).toEqual(["SELECT"]);
  });

  it("R8: create resolves the collection from the cache and logs only the INSERT", async () => {
    const { body, statements } = await route<{ title: string; score: number }>("create");
    expect(body).toMatchObject({ collectionName: "ra_items", title: "created", score: 7 });
    expect(verbs(statements)).toEqual(["INSERT"]);
  });

  it("keeps the caller's transaction: changes made inside a rolled-back txApp are absent", async () => {
    const { body } = await route<{ inside: { score: number; created: number }; rolledBack: boolean; after: { score: number; created: number } }>(
      "transaction",
    );
    expect(body.inside).toEqual({ score: 99, created: 1 });
    expect(body.rolledBack).toBe(true);
    expect(body.after).toEqual({ score: 4, created: 0 });
  });

  it.each([
    ["hide", true],
    ["show", false],
  ] as const)("applies the schema each Record was loaded with when the collection changes between find and expand (%s)", async (change, hidden) => {
    interface Node {
      secret?: string;
      expand: { parent: { title: string; secret?: string } };
    }
    const { body } = await route<{ items: Node[]; sameWithinFind: boolean; sameAcrossChange: boolean }>(`snapshots~${change}`);
    expect(body).toMatchObject({ sameWithinFind: true, sameAcrossChange: false });
    expect(body.items).toHaveLength(2);
    for (const item of body.items) {
      expect(item.expand.parent.title).toBe("parent");
      expect("secret" in item).toBe(hidden);
      expect("secret" in item.expand.parent).toBe(!hidden);
    }
  });

  describe("returning", () => {
    interface Returned {
      kind: "plain" | "native" | "undefined";
      hooks: number;
      value?: Record<string, unknown>;
      sameAsLoaded?: boolean;
      secret?: string;
    }
    const writes = [
      ["create", ["INSERT"], "created"],
      ["update-id", ["SELECT", "UPDATE"], "updated"],
      ["update-loaded", ["SELECT", "UPDATE"], "updated"],
    ] as const;

    describe.each(writes)("%s", (write, expectedStatements, verb) => {
      const save = (mode: string) => route<Returned>(`returning~${mode}~${write}~${docId}~${write}-${mode}`);
      const stored = async (title: string) => {
        const superuser = new PocketBase(server.url);
        await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
        return superuser.collection("ra_docs").getFirstListItem(superuser.filter("title = {:title}", { title }));
      };
      const written = (title: string) => ({ title, data: { n: 1, list: ["x", "y"] }, tags: ["a", "c"], starts: "2026-01-02 03:04:05.000Z", stamp: `${verb} ${title}` });

      it.each(["omitted", "plain"])("%s returns the plain record with hook changes, JSON and multi values but no hidden field", async (mode) => {
        const { body, statements } = await save(mode);
        expect(body).toMatchObject({ kind: "plain", hooks: 1 });
        expect(body.value).toEqual({ ...written(`${write}-${mode}`), collectionId: expect.any(String), collectionName: "ra_docs", id: expect.any(String) });
        expect(verbs(statements)).toEqual(expectedStatements);
      });

      it("native returns the saved Record itself with the same statements and hooks", async () => {
        const { body, statements } = await save("native");
        const { secret, ...visible } = body.value as Record<string, unknown>;
        expect(body).toMatchObject({ kind: "native", hooks: 1, sameAsLoaded: write === "update-loaded", secret: write === "create" ? "" : "hush" });
        expect(secret).toBeUndefined();
        expect(visible).toMatchObject(written(`${write}-native`));
        expect(verbs(statements)).toEqual(expectedStatements);
        expect(await stored(`${write}-native`)).toMatchObject(written(`${write}-native`));
      });

      it("none returns undefined and stores the same record with the same statements and hooks", async () => {
        const { body, statements } = await save("none");
        expect(body).toEqual({ kind: "undefined", hooks: 1 });
        expect(verbs(statements)).toEqual(expectedStatements);
        expect(await stored(`${write}-none`)).toMatchObject(written(`${write}-none`));
      });
    });

    it("validation errors, rollback and rejected options are the same in every mode", async () => {
      const results = [];
      for (const mode of ["plain", "native", "none"]) results.push((await route<Record<string, unknown>>(`failing~${mode}~${docId}`)).body);
      const [plain, ...others] = results;
      for (const other of others) expect(other).toEqual(plain);
      expect(plain).toMatchObject({ hooksAfterInvalid: 0, inside: 2, rolledBack: true, after: 0, badOptions: "PbQueryError" });
      for (const error of Object.values((plain as { invalid: Record<string, { name: string; message: string }> }).invalid)) {
        expect(error.name).not.toBe("none");
        expect(error.message.toLowerCase()).toContain("title");
      }
    });
  });
});
