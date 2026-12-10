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
      .filter((sql) => /ra_items|_collections/.test(sql));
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
});
