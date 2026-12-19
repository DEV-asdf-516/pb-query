import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Row = Record<string, unknown>;
type Outcome = { rows: Row[] } | { error: string };
type Pair = { pbq: Outcome; hand: Outcome };
type PairName = "eachFrom" | "eachJoin" | "treeLeft" | "tree" | "boundStar" | "tableInfo" | "tableList" | "tableListOne" | "indexes";
type Cases = Record<PairName, Pair> & {
  forward: Pair;
  foreignKeys: { pbq: { rows: Row[][] } | { error: string }; hand: { rows: Row[][] } | { error: string } };
  settings: Record<string, Pair>;
};

/** Asserts a DSL/vanilla pair is equal and returns the DSL rows. */
function same(pair: Pair): Row[] {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: Row[] }).rows;
}

const SETTINGS = [
  "analysis_limit",
  "application_id",
  "auto_vacuum",
  "automatic_index",
  "busy_timeout",
  "cache_size",
  "cache_spill",
  "cell_size_check",
  "checkpoint_fullfsync",
  "collation_list",
  "compile_options",
  "count_changes",
  "database_list",
  "default_cache_size",
  "defer_foreign_keys",
  "empty_result_callbacks",
  "encoding",
  "foreign_keys",
  "freelist_count",
  "full_column_names",
  "fullfsync",
  "function_list",
  "hard_heap_limit",
  "integrity_check",
  "journal_mode",
  "journal_size_limit",
  "legacy_alter_table",
  "locking_mode",
  "max_page_count",
  "module_list",
  "page_count",
  "page_size",
  "pragma_list",
  "query_only",
  "quick_check",
  "read_uncommitted",
  "recursive_triggers",
  "reverse_unordered_selects",
  "schema_version",
  "secure_delete",
  "short_column_names",
  "soft_heap_limit",
  "synchronous",
  "temp_store",
  "threads",
  "trusted_schema",
  "user_version",
];

describe("json_each, json_tree and pragma table functions against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let cases: Cases;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-table-functions-hooks-"));
    await bundleHooks(join(hooksSource, "sql-table-functions.ts"), "esbuild", join(bundleDir, "sql-table-functions.js"));
    await copyFile(join(hooksSource, "sql-table-functions-routes.pb.js"), join(bundleDir, "sql-table-functions-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "tf_docs",
      type: "base",
      fields: [
        { name: "ref", type: "text", required: true },
        { name: "body", type: "text", required: true },
      ],
      indexes: ["CREATE INDEX idx_tf_docs_ref ON tf_docs (ref)"],
    });
    await superuser.collection("tf_docs").create({ ref: "a", body: '{"tags":["x","y"],"n":1}' });
    await superuser.collection("tf_docs").create({ ref: "b", body: '{"tags":[10,"z",null],"n":{"k":true}}' });

    const response = await fetch(`${server.url}/api/pb-query-test/sql-table-functions/cases/-`);
    expect(response.status).toBe(200);
    cases = (await response.json()) as Cases;
    expect((cases as { error?: string }).error).toBeUndefined();
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("reads json_each over a column of a source to its left, in a FROM list and an INNER JOIN, with a path [cov:fn.json_each/2] [cov:syntax.table-or-subquery.table-function-alias] [cov:syntax.table-or-subquery.table-function-correlated]", () => {
    const rows = same(cases.eachFrom);
    expect(rows.map((row) => [row["ref"], row["key"], row["type"], row["atom"]])).toEqual([
      ["a", "tags", "array", null],
      ["a", "n", "integer", "1"],
      ["b", "tags", "array", null],
      ["b", "n", "object", null],
    ]);
    expect(rows.every((row) => typeof row["id"] === "number" && row["parent"] === null && row["path"] === "$")).toBe(true);
    expect(same(cases.eachJoin)).toEqual([
      { ref: "a", value: "x" },
      { ref: "a", value: "y" },
      { ref: "b", value: "z" },
    ]);
  });

  it("reads json_tree with and without a path, its hidden json and root columns, and NULL on the LEFT JOIN side [cov:fn.json_tree/1] [cov:fn.json_tree/2]", () => {
    const tree = same(cases.tree);
    expect(tree.filter((row) => row["ref"] === "b").map((row) => row["fullkey"])).toEqual(["$", "$.tags", "$.tags[0]", "$.tags[1]", "$.tags[2]", "$.n", "$.n.k"]);
    expect(tree.find((row) => row["fullkey"] === "$")?.["parent"]).toBeNull();
    expect(same(cases.treeLeft)).toEqual([
      { ref: "a", fullkey: "$.tags[0]", atom: "x", json: '{"tags":["x","y"],"n":1}', root: "$.tags" },
      { ref: "a", fullkey: "$.tags[1]", atom: "y", json: '{"tags":["x","y"],"n":1}', root: "$.tags" },
      { ref: "b", fullkey: "$.tags[1]", atom: "z", json: '{"tags":[10,"z",null],"n":{"k":true}}', root: "$.tags" },
    ]);
  });

  it("returns star() over a bound json_each value as SQLite's columns, and refuses an argument over a source to its right, which SQLite reads as no row [cov:fn.json_each/1]", () => {
    const rows = same(cases.boundStar);
    expect(rows.map((row) => [row["key"], row["value"], row["type"]])).toEqual([
      ["0", "1", "integer"],
      ["1", "a", "text"],
      ["2", null, "null"],
      ["3", '{"k":[true]}', "object"],
    ]);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(["atom", "fullkey", "id", "key", "parent", "path", "type", "value"]);
    expect((cases.forward.pbq as { error: string }).error).toMatch(/json_each\(\) e reads tf_docs, which is not a source to its left/);
    expect(cases.forward.hand).toEqual({ rows: [] });
  });

  it("reads the lookup pragmas for a table and its indexes, also over a pragma source to the left [cov:pragma.table_info.table] [cov:pragma.table_xinfo.table] [cov:pragma.table_list.table] [cov:pragma.index_list.table] [cov:pragma.index_info.table] [cov:pragma.index_xinfo.table] [cov:pragma.foreign_key_list.table] [cov:pragma.foreign_key_check.table]", () => {
    expect(same(cases.tableInfo).map((row) => [row["name"], row["pk"]])).toEqual([
      ["body", 0],
      ["id", 1],
      ["ref", 0],
    ]);
    expect(same(cases.tableList).map((row) => [row["name"], row["cid"], row["hidden"]])).toEqual([
      ["tf_docs", 0, 0],
      ["tf_docs", 1, 0],
      ["tf_docs", 2, 0],
    ]);
    expect(same(cases.tableListOne)).toEqual([{ schema: "main", name: "tf_docs", type: "table", ncol: 3, wr: 0, strict: 0 }]);
    expect(same(cases.indexes)).toEqual([
      { seq: 0, index: "idx_tf_docs_ref", unique: 0, origin: "c", partial: 0, seqno: 0, cid: 2, column: "ref", desc: 0, coll: "BINARY", key: 1 },
    ]);
    expect(cases.foreignKeys.pbq).toEqual(cases.foreignKeys.hand);
    expect(cases.foreignKeys.pbq).toEqual({ rows: [[], [], []] });
  });

  it("reads every read-only setting and list pragma like the hand-written SELECT [cov:pragma.analysis_limit.table] [cov:pragma.application_id.table] [cov:pragma.auto_vacuum.table] [cov:pragma.automatic_index.table] [cov:pragma.busy_timeout.table] [cov:pragma.cache_size.table] [cov:pragma.cache_spill.table] [cov:pragma.cell_size_check.table] [cov:pragma.checkpoint_fullfsync.table] [cov:pragma.collation_list.table] [cov:pragma.compile_options.table] [cov:pragma.count_changes.table] [cov:pragma.data_version.table] [cov:pragma.database_list.table] [cov:pragma.default_cache_size.table] [cov:pragma.defer_foreign_keys.table] [cov:pragma.empty_result_callbacks.table] [cov:pragma.encoding.table] [cov:pragma.foreign_keys.table] [cov:pragma.freelist_count.table] [cov:pragma.full_column_names.table] [cov:pragma.fullfsync.table] [cov:pragma.function_list.table] [cov:pragma.hard_heap_limit.table] [cov:pragma.integrity_check.table] [cov:pragma.journal_mode.table] [cov:pragma.journal_size_limit.table] [cov:pragma.legacy_alter_table.table] [cov:pragma.locking_mode.table] [cov:pragma.max_page_count.table] [cov:pragma.module_list.table] [cov:pragma.page_count.table] [cov:pragma.page_size.table] [cov:pragma.pragma_list.table] [cov:pragma.query_only.table] [cov:pragma.quick_check.table] [cov:pragma.read_uncommitted.table] [cov:pragma.recursive_triggers.table] [cov:pragma.reverse_unordered_selects.table] [cov:pragma.schema_version.table] [cov:pragma.secure_delete.table] [cov:pragma.short_column_names.table] [cov:pragma.soft_heap_limit.table] [cov:pragma.synchronous.table] [cov:pragma.temp_store.table] [cov:pragma.threads.table] [cov:pragma.trusted_schema.table] [cov:pragma.user_version.table]", () => {
    for (const pragma of SETTINGS) {
      const pair = cases.settings[pragma] as Pair;
      expect(pair.pbq, pragma).toEqual(pair.hand);
      expect(pair.pbq, pragma).toHaveProperty("rows");
    }
    expect(same(cases.settings["integrity_check"] as Pair)).toEqual([{ integrity_check: "ok" }]);
    expect(same(cases.settings["encoding"] as Pair)).toEqual([{ encoding: "UTF-8" }]);
    expect(same(cases.settings["journal_mode"] as Pair)).toEqual([{ journal_mode: "wal" }]);
    expect(same(cases.settings["busy_timeout"] as Pair)).toHaveLength(1);
    expect(same(cases.settings["pragma_list"] as Pair).map((row) => row["name"])).toContain("table_info");
    expect(same(cases.settings["function_list"] as Pair).map((row) => row["name"])).toContain("json_extract");
    expect(same(cases.settings["module_list"] as Pair).map((row) => row["name"])).toContain("fts5");
    // data_version is per connection: the pool may run the two queries on connections with different commit histories.
    const version = cases.settings["data_version"] as { pbq: { rows: Row[] }; hand: { rows: Row[] } };
    expect(version.pbq.rows).toEqual([{ data_version: expect.any(Number) }]);
    expect(version.hand.rows).toEqual([{ data_version: expect.any(Number) }]);
  });
});
