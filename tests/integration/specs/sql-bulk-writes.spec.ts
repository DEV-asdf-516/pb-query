import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Row = { label: string; sort_key: number; etag: string };

describe("R1-R3: jsonRows bulk writes and the binding limit on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  const route = async <T>(name: string): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/jsvm-bulk/${name}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T & { error?: string };
    expect(body.error).toBeUndefined();
    return body;
  };

  /** Runs a route and returns the --dev logged statements that start with the given verb. */
  const logged = async <T>(name: string, verb: string): Promise<{ body: T; statements: string[] }> => {
    const start = server.output().length;
    const body = await route<T>(name);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const statements = server
      .output()
      .slice(start)
      .split("\n")
      .map((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1] ?? "")
      .filter((sql) => sql.startsWith(verb));
    return { body, statements };
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-bulk-hooks-"));
    await bundleHooks(join(hooksSource, "sql-bulk-writes.ts"), "esbuild", join(bundleDir, "sql-bulk-writes.js"));
    await copyFile(join(hooksSource, "sql-bulk-writes-routes.pb.js"), join(bundleDir, "sql-bulk-writes-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "bulk_items",
      type: "base",
      fields: [
        { name: "label", type: "text", required: true },
        { name: "sort_key", type: "number" },
        { name: "etag", type: "text" },
        { name: "kind", type: "select", values: ["a", "b"], maxSelect: 1 },
        { name: "extra", type: "json" },
      ],
    });
    for (let i = 1; i <= 5; i++) await superuser.collection("bulk_items").create({ label: `u-${i}`, sort_key: i, etag: `old-${i}` });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("inserts 50 rows from jsonRows as one statement with the rows and plan of the hand-written json_each SQL [cov:syntax.insert-stmt.select] [cov:fn.json_each/1] [cov:syntax.table-or-subquery.table-function]", async () => {
    const pbq = await logged<Row[]>("insert-pbq", "INSERT");
    const hand = await route<Row[]>("insert-hand");
    expect(pbq.statements).toHaveLength(1);
    expect(pbq.body).toHaveLength(50);
    expect(pbq.body).toEqual(hand);
    expect(pbq.body[7]).toEqual({ label: "i-07", sort_key: 7, etag: "e7" });
  });

  it("updates etags and sort keys per key in one statement, keeps the row missing from the source and matches hand-written SQL", async () => {
    const pbq = await logged<Row[]>("update-pbq", "UPDATE");
    const hand = await route<Row[]>("update-hand");
    expect(pbq.statements).toHaveLength(1);
    expect(pbq.body).toEqual(hand);
    expect(pbq.body).toEqual([
      { label: "u-1", sort_key: 101, etag: "new-1" },
      { label: "u-2", sort_key: 102, etag: "new-2" },
      { label: "u-3", sort_key: 103, etag: "new-3" },
      { label: "u-4", sort_key: 104, etag: "new-4" },
      { label: "u-5", sort_key: 5, etag: "old-5" },
    ]);
  });

  it("plans the insert and the per-key update like the hand-written SQL, with the rows in one binding", async () => {
    const plans = await route<{ insert: { pbq: string[]; hand: string[] }; update: { pbq: string[]; hand: string[] }; bindings: { insert: number } }>("plans");
    expect(plans.insert.pbq.length).toBeGreaterThan(0);
    expect(plans.insert.pbq).toEqual(plans.insert.hand);
    expect(plans.update.pbq).toEqual(plans.update.hand);
    expect(plans.bindings.insert).toBe(1);
  });

  it("inserts select, number and nullable json columns declared by table fields", async () => {
    expect(await route("field-columns")).toEqual([
      { label: "f-1", sort_key: 1.5, kind: "a", extra: null },
      { label: "f-2", sort_key: 2, kind: "b", extra: '{"n":[1]}' },
    ]);
  });

  it("stores the integers values() stores or refuses them, and stores the checked values of rows and arrays with toJSON()", async () => {
    const refused = expect.stringContaining("row 0 column n (127801656723022460) has no exact JSON form");
    const safe = [{ n: "9007199254740991", kind: "" }];
    expect(await route("exact-json")).toEqual({
      unsafe: {
        values: [{ n: "127801656723022464", kind: "" }],
        handJson: [{ n: "127801656723022460", kind: "" }],
        jsonRows: [refused, refused, refused],
      },
      safe: [safe, safe, safe],
      overriding: [{ n: "0", kind: "a" }],
      overridingRows: [{ n: "0", kind: "a" }],
      overridingLabels: [["u-1", "u-2", "u-3", "u-4"], ["u-5"]],
    });
  });

  it("matches the same rows through inJson()/notInJson() as through in()/notIn(), searching the primary key", async () => {
    const result = await route<Record<string, unknown> & { plan: string[] }>("in-json");
    expect(result).toMatchObject({
      text: [["u-2", "u-4"], ["u-2", "u-4"]],
      textNot: [["u-1", "u-3", "u-5"], ["u-1", "u-3", "u-5"]],
      number: [["u-1", "u-5"], ["u-1", "u-5"]],
      numberNot: [["u-2", "u-3", "u-4"], ["u-2", "u-3", "u-4"]],
      empty: [[], ["u-1", "u-2", "u-3", "u-4", "u-5"]],
      records: ["u-2", "u-4"],
      afterDelete: ["u-1", "u-3", "u-5"],
      afterGuardedDelete: ["u-2", "u-4"],
    });
    expect(result.plan[0]).toMatch(/^SEARCH bulk_items USING INDEX .*\(id=\?\)$/);
  });

  it("fails values() needing 32767 bindings natively without writing, and inserts the same rows through jsonRows in one statement", async () => {
    const values = await route<{ before: number; after: number; failure: string }>("limit-values");
    expect(values.failure).toContain("too many SQL variables");
    expect(values.after).toBe(values.before);
    const json = await logged<{ after: number; bindings: number }>("limit-json", "INSERT");
    expect(json.statements).toHaveLength(1);
    expect(json.body).toEqual({ after: 32767, bindings: 1 });
  });
});
