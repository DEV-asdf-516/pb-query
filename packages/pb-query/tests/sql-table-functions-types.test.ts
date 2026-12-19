import { describe, expectTypeOf, it } from "vitest";
import { f, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { jsonEach, jsonTree, pragmaTable, scalar, select, star, type JsonTreeRow } from "../src/sql.js";
import type { JsonType } from "../src/sql.js";

declare const app: JsvmApp;

const DOCS = table("docs", { ref: f.text(), body: f.text() });
const NOTES = table("notes", { ref: f.text(), text: f.text() });

describe("jsonEach and jsonTree types", () => {
  it("type the json_each and json_tree columns, hidden ones by name, and star() over the visible ones [cov:fn.json_each/2] [cov:fn.json_tree/1] [cov:fn.json_tree/2] [cov:syntax.table-or-subquery.table-function-alias]", () => {
    const check = () => {
      const db = createDbx(app);
      const e = jsonEach('{"a":[1]}', "$.a").as("e");
      const row = db.select(e.key, e.value, e.type, e.atom, e.id, e.parent, e.fullkey, e.path).from(e).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{
        key: string | null;
        value: string | null;
        type: JsonType;
        atom: string | null;
        id: number;
        parent: number | null;
        fullkey: string;
        path: string;
      }>();
      const t = jsonTree('{"a":1}').as("t");
      expectTypeOf(db.select(t.json, t.root).from(t).fetchOne()).toEqualTypeOf<{ json: string; root: string }>();
      expectTypeOf(db.select(star()).from(jsonTree("[1]", "$").as("s")).fetchOne()).toEqualTypeOf<JsonTreeRow>();
      // @ts-expect-error: json_each reads JSON text, not a number
      jsonEach(1);
      // @ts-expect-error: a path is text
      jsonTree("[1]", 1);
    };
    void check;
  });

  it("accept arguments over sources to the left only, and null-extend a LEFT JOINed table function [cov:syntax.table-or-subquery.table-function-correlated]", () => {
    const check = () => {
      const db = createDbx(app);
      const e = jsonEach(DOCS.body).as("e");
      expectTypeOf(db.select(DOCS.ref, e.value).from(DOCS, e).fetchOne()).toEqualTypeOf<{ ref: string; value: string | null }>();
      expectTypeOf(db.select(DOCS.ref, e.id).from(DOCS).leftJoin(e).on(e.type.eq("text")).fetchOne()).toEqualTypeOf<{ ref: string; id: number | null }>();
      select(DOCS.ref, e.id).from(DOCS).innerJoin(e).on(e.id.gt(0)).compile();
      // @ts-expect-error: docs comes after the table function that reads it
      select(e.value).from(e, DOCS);
      // @ts-expect-error: docs is not a source to the left of the joined table function
      select(NOTES.ref).from(NOTES).innerJoin(e);
      // @ts-expect-error: a table function cannot read itself
      select(NOTES.ref).from(jsonEach(DOCS.body).as("docs"));
      // @ts-expect-error: an enclosing query's table is not a source to its left
      scalar(select(e.value).from(e));
      // @ts-expect-error: the createDbx from() checks the same
      db.select(e.value).from(e, DOCS);
    };
    void check;
  });
});

describe("pragmaTable types", () => {
  it("type the lookup pragmas' columns and arguments [cov:pragma.table_info.table] [cov:pragma.table_xinfo.table] [cov:pragma.index_list.table] [cov:pragma.index_info.table] [cov:pragma.index_xinfo.table] [cov:pragma.foreign_key_list.table] [cov:pragma.foreign_key_check.table] [cov:pragma.table_list.table]", () => {
    const check = () => {
      const db = createDbx(app);
      expectTypeOf(db.select(star()).from(pragmaTable.tableInfo("docs").as("c")).fetchOne()).toEqualTypeOf<{
        cid: number;
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }>();
      const l = pragmaTable.tableList().as("l");
      const x = pragmaTable.tableXinfo(l.name).as("x");
      expectTypeOf(db.select(l.schema, l.strict, x.hidden).from(l, x).fetchOne()).toEqualTypeOf<{ schema: string; strict: number; hidden: number }>();
      const i = pragmaTable.indexList("docs").as("i");
      const ii = pragmaTable.indexInfo(i.name).as("ii");
      const ix = pragmaTable.indexXinfo(i.name).as("ix");
      expectTypeOf(db.select(i.unique, ii.name, ix.coll).from(i, ii, ix).fetchOne()).toEqualTypeOf<{ unique: number; name: string | null; coll: string | null }>();
      const fk = pragmaTable.foreignKeyList("docs").as("fk");
      const k = pragmaTable.foreignKeyCheck("docs").as("k");
      expectTypeOf(db.select(fk.to, fk.on_delete, k.rowid).from(fk, k).fetchOne()).toEqualTypeOf<{ to: string | null; on_delete: string; rowid: number | null }>();
      expectTypeOf(db.select(star()).from(pragmaTable.tableList("docs").as("t")).fetchOne()).toEqualTypeOf<{
        schema: string;
        name: string;
        type: string;
        ncol: number;
        wr: number;
        strict: number;
      }>();
      // @ts-expect-error: table_info needs a table name
      pragmaTable.tableInfo();
      // @ts-expect-error: the name is text
      pragmaTable.indexList(1);
      // @ts-expect-error: x reads l, which comes after it
      select(x.cid).from(x, l);
    };
    void check;
  });

  it("type the setting and list pragmas read-only, without arguments [cov:pragma.analysis_limit.table] [cov:pragma.application_id.table] [cov:pragma.auto_vacuum.table] [cov:pragma.automatic_index.table] [cov:pragma.busy_timeout.table] [cov:pragma.cache_size.table] [cov:pragma.cache_spill.table] [cov:pragma.cell_size_check.table] [cov:pragma.checkpoint_fullfsync.table] [cov:pragma.collation_list.table] [cov:pragma.compile_options.table] [cov:pragma.count_changes.table] [cov:pragma.data_version.table] [cov:pragma.database_list.table] [cov:pragma.default_cache_size.table] [cov:pragma.defer_foreign_keys.table] [cov:pragma.empty_result_callbacks.table] [cov:pragma.encoding.table] [cov:pragma.foreign_keys.table] [cov:pragma.freelist_count.table] [cov:pragma.full_column_names.table] [cov:pragma.fullfsync.table] [cov:pragma.function_list.table] [cov:pragma.hard_heap_limit.table] [cov:pragma.integrity_check.table] [cov:pragma.journal_mode.table] [cov:pragma.journal_size_limit.table] [cov:pragma.legacy_alter_table.table] [cov:pragma.locking_mode.table] [cov:pragma.max_page_count.table] [cov:pragma.module_list.table] [cov:pragma.page_count.table] [cov:pragma.page_size.table] [cov:pragma.pragma_list.table] [cov:pragma.query_only.table] [cov:pragma.quick_check.table] [cov:pragma.read_uncommitted.table] [cov:pragma.recursive_triggers.table] [cov:pragma.reverse_unordered_selects.table] [cov:pragma.schema_version.table] [cov:pragma.secure_delete.table] [cov:pragma.short_column_names.table] [cov:pragma.soft_heap_limit.table] [cov:pragma.synchronous.table] [cov:pragma.temp_store.table] [cov:pragma.threads.table] [cov:pragma.trusted_schema.table] [cov:pragma.user_version.table]", () => {
    const check = () => {
      const db = createDbx(app);
      const p = pragmaTable;
      expectTypeOf(p.analysisLimit().as("a")).toHaveProperty("analysis_limit");
      const settings = db
        .select(star())
        .from(
          p.applicationId().as("a1"),
          p.autoVacuum().as("a2"),
          p.automaticIndex().as("a3"),
          p.busyTimeout().as("a4"),
          p.cacheSize().as("a5"),
          p.cacheSpill().as("a6"),
          p.cellSizeCheck().as("a7"),
          p.checkpointFullfsync().as("a8"),
          p.countChanges().as("a9"),
          p.dataVersion().as("b1"),
          p.deferForeignKeys().as("b2"),
          p.emptyResultCallbacks().as("b3"),
          p.foreignKeys().as("b4"),
          p.freelistCount().as("b5"),
          p.fullColumnNames().as("b6"),
          p.fullfsync().as("b7"),
          p.hardHeapLimit().as("b8"),
          p.journalSizeLimit().as("b9"),
          p.legacyAlterTable().as("c1"),
          p.maxPageCount().as("c2"),
          p.pageCount().as("c3"),
          p.pageSize().as("c4"),
          p.queryOnly().as("c5"),
          p.readUncommitted().as("c6"),
          p.recursiveTriggers().as("c7"),
          p.reverseUnorderedSelects().as("c8"),
          p.schemaVersion().as("c9"),
          p.secureDelete().as("d1"),
          p.shortColumnNames().as("d2"),
          p.softHeapLimit().as("d3"),
          p.synchronous().as("d4"),
          p.tempStore().as("d5"),
          p.threads().as("d6"),
          p.trustedSchema().as("d7"),
          p.userVersion().as("d8"),
          p.analysisLimit().as("d9"),
        )
        .fetchOne();
      expectTypeOf(settings).toEqualTypeOf<{
        application_id: number;
        auto_vacuum: number;
        automatic_index: number;
        timeout: number;
        cache_size: number;
        cache_spill: number;
        cell_size_check: number;
        checkpoint_fullfsync: number;
        count_changes: number;
        data_version: number;
        defer_foreign_keys: number;
        empty_result_callbacks: number;
        foreign_keys: number;
        freelist_count: number;
        full_column_names: number;
        fullfsync: number;
        hard_heap_limit: number;
        journal_size_limit: number;
        legacy_alter_table: number;
        max_page_count: number;
        page_count: number;
        page_size: number;
        query_only: number;
        read_uncommitted: number;
        recursive_triggers: number;
        reverse_unordered_selects: number;
        schema_version: number;
        secure_delete: number;
        short_column_names: number;
        soft_heap_limit: number;
        synchronous: number;
        temp_store: number;
        threads: number;
        trusted_schema: number;
        user_version: number;
        analysis_limit: number;
      }>();
      const texts = db
        .select(star())
        .from(p.compileOptions().as("t1"), p.encoding().as("t2"), p.integrityCheck().as("t3"), p.journalMode().as("t4"), p.lockingMode().as("t5"), p.quickCheck().as("t6"))
        .fetchOne();
      expectTypeOf(texts).toEqualTypeOf<{ compile_options: string; encoding: string; integrity_check: string; journal_mode: string; locking_mode: string; quick_check: string }>();
      expectTypeOf(db.select(star()).from(p.defaultCacheSize().as("d")).fetchOne()).toEqualTypeOf<{ cache_size: number }>();
      expectTypeOf(db.select(star()).from(p.collationList().as("c")).fetchOne()).toEqualTypeOf<{ seq: number; name: string }>();
      expectTypeOf(db.select(star()).from(p.databaseList().as("d")).fetchOne()).toEqualTypeOf<{ seq: number; name: string; file: string }>();
      expectTypeOf(db.select(star()).from(p.moduleList().as("m")).fetchOne()).toEqualTypeOf<{ name: string }>();
      expectTypeOf(db.select(star()).from(p.pragmaList().as("m")).fetchOne()).toEqualTypeOf<{ name: string }>();
      expectTypeOf(db.select(star()).from(p.functionList().as("f")).fetchOne()).toEqualTypeOf<{
        name: string;
        builtin: number;
        type: string;
        enc: string;
        narg: number;
        flags: number;
      }>();
      // @ts-expect-error: an argument would assign the setting
      p.userVersion(5);
      // @ts-expect-error: optimize is not a read-only source
      void p.optimize;
    };
    void check;
  });
});
