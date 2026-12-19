import { describe, expect, it } from "vitest";
import { PbQueryError, f, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { jsonEach, jsonRows, jsonTree, pragmaTable, scalar, select, star, type TableFunctionRef } from "../src/sql.js";

type Model = Record<string, unknown>;

const DOCS = table("docs", { ref: f.text(), body: f.text() });
const NOTES = table("notes", { ref: f.text(), text: f.text() });

/** A dbx whose queries scan the given rows; the DynamicModel shapes and the executed SQL are recorded. */
function fakeDbx(rows: Model[] = []) {
  const shapes: Model[] = [];
  const executed: { sql: string; params: Model }[] = [];
  const app = {
    db: () => ({
      newQuery: (sql: string) => ({
        bind: (params: Model) => ({
          all: (out: Model[]) => {
            executed.push({ sql, params });
            out.push(...rows);
          },
        }),
      }),
    }),
  } as unknown as JsvmApp;
  const db = createDbx(app, {
    helpers: {
      DynamicModel: function (this: Model, shape: Model) {
        shapes.push(shape);
      } as never,
      arrayOf: () => [] as Model[],
      nullString: () => ({ null: "string" }),
      nullInt: () => ({ null: "int" }),
      nullFloat: () => ({ null: "float" }),
      nullBool: () => ({ null: "bool" }),
    },
  });
  return { db, shapes, executed };
}

describe("jsonEach and jsonTree", () => {
  it("compile json_each and json_tree over a bound JSON value, with and without a path [cov:fn.json_each/2] [cov:fn.json_tree/1] [cov:fn.json_tree/2] [cov:syntax.table-or-subquery.table-function-alias]", () => {
    const each = jsonEach('{"a":[1,2]}', "$.a").as("e");
    expect(select(each.key, each.value, each.type).from(each).compile()).toEqual({
      sql: "SELECT [[e.key]] AS [[key]], [[e.value]] AS [[value]], [[e.type]] AS [[type]] FROM json_each({:p0}, {:p1}) [[e]]",
      params: { p0: '{"a":[1,2]}', p1: "$.a" },
    });
    const tree = jsonTree('{"a":[1,2]}').as("t");
    expect(select(tree.fullkey, tree.atom, tree.parent).from(tree).compile()).toEqual({
      sql: "SELECT [[t.fullkey]] AS [[fullkey]], [[t.atom]] AS [[atom]], [[t.parent]] AS [[parent]] FROM json_tree({:p0}) [[t]]",
      params: { p0: '{"a":[1,2]}' },
    });
    const sub = jsonTree('{"a":[1,2]}', "$.a").as("s");
    expect(select(sub.id, sub.path, sub.json, sub.root).from(sub).compile().sql).toBe(
      "SELECT [[s.id]] AS [[id]], [[s.path]] AS [[path]], [[s.json]] AS [[json]], [[s.root]] AS [[root]] FROM json_tree({:p0}, {:p1}) [[s]]",
    );
  });

  it("read a column of a source to the left in FROM lists and joins, LEFT JOIN columns nullable in the scan [cov:syntax.table-or-subquery.table-function-correlated]", () => {
    const e = jsonEach(DOCS.body, "$.tags").as("e");
    expect(select(DOCS.ref, e.value).from(DOCS, e).compile()).toEqual({
      sql: "SELECT [[docs.ref]] AS [[ref]], [[e.value]] AS [[value]] FROM {{docs}}, json_each([[docs.body]], {:p0}) [[e]]",
      params: { p0: "$.tags" },
    });
    const t = jsonTree(DOCS.body).as("t");
    expect(select(DOCS.ref, t.key).from(DOCS).innerJoin(t).on(t.type.eq("integer")).compile().sql).toBe(
      "SELECT [[docs.ref]] AS [[ref]], [[t.key]] AS [[key]] FROM {{docs}} INNER JOIN json_tree([[docs.body]]) [[t]] ON [[t.type]] = {:p0}",
    );
    const { db, shapes } = fakeDbx([{ ref: "a", id: null }]);
    expect(db.select(DOCS.ref, e.id).from(DOCS).leftJoin(e).on(e.type.eq("text")).fetch()).toEqual([{ ref: "a", id: null }]);
    expect(shapes).toEqual([{ ref: "", id: { null: "float" } }]);
  });

  it("give star() the columns SQLite's * returns, without the hidden json and root, and scan them by type", () => {
    const j = jsonEach("[1]").as("j");
    expect(select(star()).from(j).compile().sql).toBe("SELECT * FROM json_each({:p0}) [[j]]");
    const { db, shapes } = fakeDbx();
    db.select(star()).from(j).fetch();
    expect(shapes).toEqual([
      {
        key: { null: "string" },
        value: { null: "string" },
        type: "",
        atom: { null: "string" },
        id: -0,
        parent: { null: "float" },
        fullkey: "",
        path: "",
      },
    ]);
  });

  it("throw when an argument reads a source to its right, itself or an enclosing query", () => {
    const later = jsonEach(DOCS.body).as("j");
    expect(() => (select as (...items: unknown[]) => { from(...s: unknown[]): unknown })(later.value).from(later, DOCS)).toThrow(
      new PbQueryError("json_each() j reads docs, which is not a source to its left in FROM or JOIN"),
    );
    expect(() => (select(NOTES.ref).from(NOTES) as unknown as { innerJoin(t: unknown): unknown }).innerJoin(later)).toThrow(PbQueryError);
    const self = jsonEach(DOCS.body).as("docs");
    expect(() => (select(NOTES.ref) as unknown as { from(...s: unknown[]): unknown }).from(self)).toThrow(/reads docs/);
    expect(() => scalar((select(later.value) as unknown as { from(...s: unknown[]): never }).from(later))).toThrow(/reads docs/);
  });

  it("keep jsonRows SQL byte-identical to 0.5.0 [cov:fn.json_each/1]", () => {
    const rows = [
      { title: "a", score: 1, published: true },
      { title: "it's", score: 2.5, published: false },
    ];
    const src = jsonRows("src", rows, { title: "text", score: "number", published: "bool" });
    expect(select(src.title.as("title"), src.score.as("score"), src.published.as("published")).from(src).compile()).toEqual({
      sql:
        "SELECT (json_extract([[src.value]], '$.title')) AS [[title]], " +
        "(json_extract([[src.value]], '$.score')) AS [[score]], (json_extract([[src.value]], '$.published')) AS [[published]] FROM json_each({:p0}) [[src]]",
      params: { p0: JSON.stringify(rows) },
    });
  });
});

describe("pragmaTable", () => {
  it("compile the lookup pragmas with their table or index argument bound or read from a source to the left [cov:pragma.table_info.table] [cov:pragma.table_xinfo.table] [cov:pragma.index_list.table] [cov:pragma.index_info.table] [cov:pragma.index_xinfo.table] [cov:pragma.foreign_key_list.table] [cov:pragma.foreign_key_check.table] [cov:pragma.table_list.table]", () => {
    const c = pragmaTable.tableInfo("docs").as("c");
    expect(select(c.name, c.type, c.notnull, c.dflt_value, c.pk).from(c).compile()).toEqual({
      sql: "SELECT [[c.name]] AS [[name]], [[c.type]] AS [[type]], [[c.notnull]] AS [[notnull]], [[c.dflt_value]] AS [[dflt_value]], [[c.pk]] AS [[pk]] FROM pragma_table_info({:p0}) [[c]]",
      params: { p0: "docs" },
    });
    const l = pragmaTable.tableList().as("l");
    const x = pragmaTable.tableXinfo(l.name).as("x");
    expect(select(l.name, x.hidden).from(l, x).compile().sql).toBe("SELECT [[l.name]] AS [[name]], [[x.hidden]] AS [[hidden]] FROM pragma_table_list() [[l]], pragma_table_xinfo([[l.name]]) [[x]]");
    const i = pragmaTable.indexList("docs").as("i");
    const ii = pragmaTable.indexInfo(i.name).as("ii");
    const ix = pragmaTable.indexXinfo(i.name).as("ix");
    expect(select(i.name, ii.seqno, ix.coll).from(i).innerJoin(ii).on(ii.seqno.eq(0)).crossJoin(ix).on(ix.key.eq(1)).compile().sql).toBe(
      "SELECT [[i.name]] AS [[name]], [[ii.seqno]] AS [[seqno]], [[ix.coll]] AS [[coll]] FROM pragma_index_list({:p2}) [[i]] INNER JOIN pragma_index_info([[i.name]]) [[ii]] ON [[ii.seqno]] = {:p0} " +
        "CROSS JOIN pragma_index_xinfo([[i.name]]) [[ix]] ON [[ix.key]] = {:p1}",
    );
    const fk = pragmaTable.foreignKeyList("docs").as("fk");
    const check = pragmaTable.foreignKeyCheck().as("k");
    const one = pragmaTable.foreignKeyCheck("docs").as("k1");
    const listed = pragmaTable.tableList("docs").as("tl");
    expect(select(fk.table, fk.from, fk.to, check.rowid, one.fkid, listed.strict).from(fk, check, one, listed).compile().sql).toBe(
      "SELECT [[fk.table]] AS [[table]], [[fk.from]] AS [[from]], [[fk.to]] AS [[to]], [[k.rowid]] AS [[rowid]], [[k1.fkid]] AS [[fkid]], [[tl.strict]] AS [[strict]] FROM pragma_foreign_key_list({:p0}) [[fk]], pragma_foreign_key_check() [[k]], " +
        "pragma_foreign_key_check({:p1}) [[k1]], pragma_table_list({:p2}) [[tl]]",
    );
  });

  it("compile every read-only setting and list pragma without arguments, named after its pragma function [cov:pragma.analysis_limit.table] [cov:pragma.application_id.table] [cov:pragma.auto_vacuum.table] [cov:pragma.automatic_index.table] [cov:pragma.busy_timeout.table] [cov:pragma.cache_size.table] [cov:pragma.cache_spill.table] [cov:pragma.cell_size_check.table] [cov:pragma.checkpoint_fullfsync.table] [cov:pragma.collation_list.table] [cov:pragma.compile_options.table] [cov:pragma.count_changes.table] [cov:pragma.data_version.table] [cov:pragma.database_list.table] [cov:pragma.default_cache_size.table] [cov:pragma.defer_foreign_keys.table] [cov:pragma.empty_result_callbacks.table] [cov:pragma.encoding.table] [cov:pragma.foreign_keys.table] [cov:pragma.freelist_count.table] [cov:pragma.full_column_names.table] [cov:pragma.fullfsync.table] [cov:pragma.function_list.table] [cov:pragma.hard_heap_limit.table] [cov:pragma.integrity_check.table] [cov:pragma.journal_mode.table] [cov:pragma.journal_size_limit.table] [cov:pragma.legacy_alter_table.table] [cov:pragma.locking_mode.table] [cov:pragma.max_page_count.table] [cov:pragma.module_list.table] [cov:pragma.page_count.table] [cov:pragma.page_size.table] [cov:pragma.pragma_list.table] [cov:pragma.query_only.table] [cov:pragma.quick_check.table] [cov:pragma.read_uncommitted.table] [cov:pragma.recursive_triggers.table] [cov:pragma.reverse_unordered_selects.table] [cov:pragma.schema_version.table] [cov:pragma.secure_delete.table] [cov:pragma.short_column_names.table] [cov:pragma.soft_heap_limit.table] [cov:pragma.synchronous.table] [cov:pragma.temp_store.table] [cov:pragma.threads.table] [cov:pragma.trusted_schema.table] [cov:pragma.user_version.table]", () => {
    const columns: Record<string, string[]> = {
      analysisLimit: ["analysis_limit"],
      applicationId: ["application_id"],
      autoVacuum: ["auto_vacuum"],
      automaticIndex: ["automatic_index"],
      busyTimeout: ["timeout"],
      cacheSize: ["cache_size"],
      cacheSpill: ["cache_spill"],
      cellSizeCheck: ["cell_size_check"],
      checkpointFullfsync: ["checkpoint_fullfsync"],
      collationList: ["seq", "name"],
      compileOptions: ["compile_options"],
      countChanges: ["count_changes"],
      dataVersion: ["data_version"],
      databaseList: ["seq", "name", "file"],
      defaultCacheSize: ["cache_size"],
      deferForeignKeys: ["defer_foreign_keys"],
      emptyResultCallbacks: ["empty_result_callbacks"],
      encoding: ["encoding"],
      foreignKeys: ["foreign_keys"],
      freelistCount: ["freelist_count"],
      fullColumnNames: ["full_column_names"],
      fullfsync: ["fullfsync"],
      functionList: ["name", "builtin", "type", "enc", "narg", "flags"],
      hardHeapLimit: ["hard_heap_limit"],
      integrityCheck: ["integrity_check"],
      journalMode: ["journal_mode"],
      journalSizeLimit: ["journal_size_limit"],
      legacyAlterTable: ["legacy_alter_table"],
      lockingMode: ["locking_mode"],
      maxPageCount: ["max_page_count"],
      moduleList: ["name"],
      pageCount: ["page_count"],
      pageSize: ["page_size"],
      pragmaList: ["name"],
      queryOnly: ["query_only"],
      quickCheck: ["quick_check"],
      readUncommitted: ["read_uncommitted"],
      recursiveTriggers: ["recursive_triggers"],
      reverseUnorderedSelects: ["reverse_unordered_selects"],
      schemaVersion: ["schema_version"],
      secureDelete: ["secure_delete"],
      shortColumnNames: ["short_column_names"],
      softHeapLimit: ["soft_heap_limit"],
      synchronous: ["synchronous"],
      tempStore: ["temp_store"],
      threads: ["threads"],
      trustedSchema: ["trusted_schema"],
      userVersion: ["user_version"],
    };
    const lookups = ["foreignKeyCheck", "foreignKeyList", "indexInfo", "indexList", "indexXinfo", "tableInfo", "tableList", "tableXinfo"];
    expect(Object.keys(pragmaTable).sort()).toEqual([...Object.keys(columns), ...lookups].sort());
    expect("optimize" in pragmaTable).toBe(false);
    for (const [name, names] of Object.entries(columns)) {
      const source = (pragmaTable as unknown as Record<string, () => { as(alias: string): Record<string, unknown> }>)[name]?.().as("p") ?? {};
      const pragma = `pragma_${name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`;
      expect(select(star()).from(source as never).compile().sql).toBe(`SELECT * FROM ${pragma}() [[p]]`);
      expect(Object.keys(source)).toEqual(names);
    }
  });

  it("throw for a missing, extra or assigning argument", () => {
    const untyped = pragmaTable as unknown as Record<string, (...args: unknown[]) => unknown>;
    expect(() => untyped["tableInfo"]?.()).toThrow(new PbQueryError("pragmaTable.tableInfo() takes one argument"));
    expect(() => untyped["userVersion"]?.(5)).toThrow(new PbQueryError("pragmaTable.userVersion() takes no argument"));
    expect(() => untyped["tableList"]?.("a", "main")).toThrow(new PbQueryError("pragmaTable.tableList() takes at most one argument"));
    expect(() => pragmaTable.tableInfo("docs").as("bad alias")).toThrow(PbQueryError);
  });
});

describe("table function builders", () => {
  it("freeze every step, return a new source per as(), and compile deterministically", () => {
    const call = jsonEach(DOCS.body);
    expect(Object.isFrozen(call)).toBe(true);
    const a = call.as("a");
    const b = call.as("a");
    expect(a).not.toBe(b);
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a.key)).toBe(true);
    const query = select(DOCS.ref, a.value).from(DOCS, a);
    const ref = query.node.sources?.[0] as TableFunctionRef;
    expect(Object.isFrozen(ref)).toBe(true);
    expect(Object.isFrozen(ref.args)).toBe(true);
    expect(query.compile()).toEqual(select(DOCS.ref, b.value).from(DOCS, b).compile());
    expect(Object.isFrozen(pragmaTable)).toBe(true);
  });
});
