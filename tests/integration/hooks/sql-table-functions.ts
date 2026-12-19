import { collection, f } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { jsonEach, jsonTree, pragmaTable, star } from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

declare const nullString: () => unknown;
declare const nullFloat: () => unknown;

type App = JsvmApp & RawApp;

const DOCS = collection("tf_docs", "base", { id: f.text({ required: true }), ref: f.text({ required: true }), body: f.text({ required: true }) });

const pair = (pbq: () => unknown, hand: () => unknown) => ({ pbq: attempt(pbq), hand: attempt(hand) });

const JSON_SHAPE = {
  key: nullString(),
  value: nullString(),
  type: "",
  atom: nullString(),
  id: -0,
  parent: nullFloat(),
  fullkey: "",
  path: "",
};
const JSON_COLUMNS = "key, value, type, atom, id, parent, fullkey, path";

/** The read-only pragmas without arguments: the pragmaTable member, the pragma function and its columns, in order. */
const SETTINGS: readonly (readonly [member: keyof typeof pragmaTable, pragma: string, columns: Record<string, unknown>])[] = [
  ["analysisLimit", "analysis_limit", { analysis_limit: -0 }],
  ["applicationId", "application_id", { application_id: -0 }],
  ["autoVacuum", "auto_vacuum", { auto_vacuum: -0 }],
  ["automaticIndex", "automatic_index", { automatic_index: -0 }],
  ["busyTimeout", "busy_timeout", { timeout: -0 }],
  ["cacheSize", "cache_size", { cache_size: -0 }],
  ["cacheSpill", "cache_spill", { cache_spill: -0 }],
  ["cellSizeCheck", "cell_size_check", { cell_size_check: -0 }],
  ["checkpointFullfsync", "checkpoint_fullfsync", { checkpoint_fullfsync: -0 }],
  ["collationList", "collation_list", { seq: -0, name: "" }],
  ["compileOptions", "compile_options", { compile_options: "" }],
  ["countChanges", "count_changes", { count_changes: -0 }],
  ["dataVersion", "data_version", { data_version: -0 }],
  ["databaseList", "database_list", { seq: -0, name: "", file: "" }],
  ["defaultCacheSize", "default_cache_size", { cache_size: -0 }],
  ["deferForeignKeys", "defer_foreign_keys", { defer_foreign_keys: -0 }],
  ["emptyResultCallbacks", "empty_result_callbacks", { empty_result_callbacks: -0 }],
  ["encoding", "encoding", { encoding: "" }],
  ["foreignKeys", "foreign_keys", { foreign_keys: -0 }],
  ["freelistCount", "freelist_count", { freelist_count: -0 }],
  ["fullColumnNames", "full_column_names", { full_column_names: -0 }],
  ["fullfsync", "fullfsync", { fullfsync: -0 }],
  ["functionList", "function_list", { name: "", builtin: -0, type: "", enc: "", narg: -0, flags: -0 }],
  ["hardHeapLimit", "hard_heap_limit", { hard_heap_limit: -0 }],
  ["integrityCheck", "integrity_check", { integrity_check: "" }],
  ["journalMode", "journal_mode", { journal_mode: "" }],
  ["journalSizeLimit", "journal_size_limit", { journal_size_limit: -0 }],
  ["legacyAlterTable", "legacy_alter_table", { legacy_alter_table: -0 }],
  ["lockingMode", "locking_mode", { locking_mode: "" }],
  ["maxPageCount", "max_page_count", { max_page_count: -0 }],
  ["moduleList", "module_list", { name: "" }],
  ["pageCount", "page_count", { page_count: -0 }],
  ["pageSize", "page_size", { page_size: -0 }],
  ["pragmaList", "pragma_list", { name: "" }],
  ["queryOnly", "query_only", { query_only: -0 }],
  ["quickCheck", "quick_check", { quick_check: "" }],
  ["readUncommitted", "read_uncommitted", { read_uncommitted: -0 }],
  ["recursiveTriggers", "recursive_triggers", { recursive_triggers: -0 }],
  ["reverseUnorderedSelects", "reverse_unordered_selects", { reverse_unordered_selects: -0 }],
  ["schemaVersion", "schema_version", { schema_version: -0 }],
  ["secureDelete", "secure_delete", { secure_delete: -0 }],
  ["shortColumnNames", "short_column_names", { short_column_names: -0 }],
  ["softHeapLimit", "soft_heap_limit", { soft_heap_limit: -0 }],
  ["synchronous", "synchronous", { synchronous: -0 }],
  ["tempStore", "temp_store", { temp_store: -0 }],
  ["threads", "threads", { threads: -0 }],
  ["trustedSchema", "trusted_schema", { trusted_schema: -0 }],
  ["userVersion", "user_version", { user_version: -0 }],
];

function cases(app: App) {
  const db = createDbx(app);
  const e = jsonEach(DOCS.body).as("e");
  const t = jsonEach(DOCS.body, "$.tags").as("t");
  const tree = jsonTree(DOCS.body).as("tr");
  const sub = jsonTree(DOCS.body, "$.tags").as("s");
  const bound = jsonEach('[1,"a",null,{"k":[true]}]').as("j");
  const l = pragmaTable.tableList().as("l");
  const x = pragmaTable.tableXinfo(l.name).as("x");
  const i = pragmaTable.indexList("tf_docs").as("i");
  const ii = pragmaTable.indexInfo(i.name).as("ii");
  const ix = pragmaTable.indexXinfo(i.name).as("ix");
  const settings: Record<string, unknown> = {};
  for (const [member, pragma, columns] of SETTINGS) {
    const source = (pragmaTable[member] as () => { as(alias: string): never })().as("p");
    settings[pragma] = pair(
      () => db.select(star()).from(source).fetch(),
      () => rawRows(app, `SELECT ${Object.keys(columns).join(", ")} FROM pragma_${pragma}() p`, {}, columns),
    );
  }
  return {
    eachFrom: pair(
      () => db.select(DOCS.ref, e.key, e.value, e.type, e.atom, e.id, e.parent, e.fullkey, e.path).from(DOCS, e).orderBy(DOCS.ref.asc(), e.id.asc()).fetch(),
      () =>
        rawRows(
          app,
          `SELECT d.ref AS ref, ${JSON_COLUMNS.split(", ").map((column) => `e.${column} AS ${column}`).join(", ")} FROM tf_docs d, json_each(d.body) e ORDER BY d.ref, e.id`,
          {},
          { ref: "", ...JSON_SHAPE },
        ),
    ),
    eachJoin: pair(
      () => db.select(DOCS.ref, t.value).from(DOCS).innerJoin(t).on(t.type.eq("text")).orderBy(DOCS.ref.asc(), t.id.asc()).fetch(),
      () =>
        rawRows(app, "SELECT d.ref AS ref, t.value AS value FROM tf_docs d INNER JOIN json_each(d.body, {:path}) t ON t.type = {:type} ORDER BY d.ref, t.id", { path: "$.tags", type: "text" }, {
          ref: "",
          value: nullString(),
        }),
    ),
    treeLeft: pair(
      () =>
        db
          .select(DOCS.ref, sub.fullkey, sub.atom, sub.json, sub.root)
          .from(DOCS)
          .leftJoin(sub)
          .on(sub.type.eq("text"))
          .orderBy(DOCS.ref.asc(), sub.id.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT d.ref AS ref, s.fullkey AS fullkey, s.atom AS atom, s.json AS json, s.root AS root FROM tf_docs d LEFT JOIN json_tree(d.body, {:path}) s ON s.type = {:type} ORDER BY d.ref, s.id",
          { path: "$.tags", type: "text" },
          { ref: "", fullkey: nullString(), atom: nullString(), json: nullString(), root: nullString() },
        ),
    ),
    tree: pair(
      () => db.select(DOCS.ref, tree.fullkey, tree.type, tree.parent).from(DOCS, tree).orderBy(DOCS.ref.asc(), tree.id.asc()).fetch(),
      () =>
        rawRows(app, "SELECT d.ref AS ref, tr.fullkey AS fullkey, tr.type AS type, tr.parent AS parent FROM tf_docs d, json_tree(d.body) tr ORDER BY d.ref, tr.id", {}, {
          ref: "",
          fullkey: "",
          type: "",
          parent: nullFloat(),
        }),
    ),
    boundStar: pair(
      () => db.select(star()).from(bound).fetch(),
      () => rawRows(app, `SELECT ${JSON_COLUMNS} FROM json_each({:json}) j`, { json: '[1,"a",null,{"k":[true]}]' }, JSON_SHAPE),
    ),
    forward: pair(
      () => (db.select(e.value) as unknown as { from(...sources: unknown[]): { fetch(): unknown } }).from(e, DOCS).fetch(),
      () => rawRows(app, "SELECT e.value AS value FROM json_each(d.body) e CROSS JOIN tf_docs d", {}, { value: nullString() }),
    ),
    tableInfo: pair(
      () => db.select(star()).from(pragmaTable.tableInfo("tf_docs").as("c")).fetch(),
      () =>
        rawRows(app, "SELECT cid, name, type, \"notnull\", dflt_value, pk FROM pragma_table_info({:table})", { table: "tf_docs" }, {
          cid: -0,
          name: "",
          type: "",
          notnull: -0,
          dflt_value: nullString(),
          pk: -0,
        }),
    ),
    tableList: pair(
      () => db.select(l.schema, l.name, l.type, l.ncol, l.wr, l.strict, x.cid, x.hidden).from(l, x).where(l.name.eq("tf_docs")).orderBy(x.cid.asc()).fetch(),
      () =>
        rawRows(
          app,
          "SELECT l.schema AS schema, l.name AS name, l.type AS type, l.ncol AS ncol, l.wr AS wr, l.strict AS strict, x.cid AS cid, x.hidden AS hidden FROM pragma_table_list() l, pragma_table_xinfo(l.name) x WHERE l.name = {:name} ORDER BY x.cid",
          { name: "tf_docs" },
          { schema: "", name: "", type: "", ncol: -0, wr: -0, strict: -0, cid: -0, hidden: -0 },
        ),
    ),
    tableListOne: pair(
      () => db.select(star()).from(pragmaTable.tableList("tf_docs").as("l1")).fetch(),
      () => rawRows(app, "SELECT schema, name, type, ncol, wr, strict FROM pragma_table_list({:name})", { name: "tf_docs" }, { schema: "", name: "", type: "", ncol: -0, wr: -0, strict: -0 }),
    ),
    indexes: pair(
      () =>
        db
          .select(i.seq, i.name.as("index"), i.unique, i.origin, i.partial, ii.seqno, ii.cid, ii.name.as("column"), ix.desc, ix.coll, ix.key)
          .from(i)
          .innerJoin(ii)
          .on(ii.seqno.eq(0))
          .innerJoin(ix)
          .on(ix.seqno.eq(ii.seqno))
          .where(i.name.eq("idx_tf_docs_ref"))
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT i.seq AS seq, i.name AS \"index\", i.\"unique\" AS \"unique\", i.origin AS origin, i.partial AS partial, ii.seqno AS seqno, ii.cid AS cid, ii.name AS \"column\", ix.\"desc\" AS \"desc\", ix.coll AS coll, ix.key AS key " +
            "FROM pragma_index_list({:table}) i INNER JOIN pragma_index_info(i.name) ii ON ii.seqno = 0 INNER JOIN pragma_index_xinfo(i.name) ix ON ix.seqno = ii.seqno WHERE i.name = {:index}",
          { table: "tf_docs", index: "idx_tf_docs_ref" },
          { seq: -0, index: "", unique: -0, origin: "", partial: -0, seqno: -0, cid: -0, column: nullString(), desc: -0, coll: nullString(), key: -0 },
        ),
    ),
    foreignKeys: pair(
      () => {
        const fk = pragmaTable.foreignKeyList("tf_docs").as("fk");
        const k = pragmaTable.foreignKeyCheck("tf_docs").as("k");
        const all = pragmaTable.foreignKeyCheck().as("ka");
        return [
          db.select(star()).from(fk).fetch(),
          db.select(star()).from(k).fetch(),
          db.select(star()).from(all).fetch(),
        ];
      },
      () => [
        rawRows(app, 'SELECT id, seq, "table", "from", "to", on_update, on_delete, "match" FROM pragma_foreign_key_list({:t})', { t: "tf_docs" }, {
          id: -0,
          seq: -0,
          table: "",
          from: "",
          to: nullString(),
          on_update: "",
          on_delete: "",
          match: "",
        }),
        rawRows(app, 'SELECT "table", rowid, parent, fkid FROM pragma_foreign_key_check({:t})', { t: "tf_docs" }, { table: "", rowid: nullFloat(), parent: "", fkid: -0 }),
        rawRows(app, 'SELECT "table", rowid, parent, fkid FROM pragma_foreign_key_check()', {}, { table: "", rowid: nullFloat(), parent: "", fkid: -0 }),
      ],
    ),
    settings,
  };
}

export function run(app: App, name: string): unknown {
  try {
    if (name === "cases") return cases(app);
    return { error: `unknown case ${name}` };
  } catch (error) {
    return { error: String(error) };
  }
}
