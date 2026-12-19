import { collection, f, table } from "pb-query";
import { createSchemaSql, type JsvmSchemaApp } from "pb-query/jsvm";
import {
  alterTable,
  analyze,
  attach,
  begin,
  commit,
  detach,
  end,
  explain,
  explainQueryPlan,
  literal,
  pragmaRead,
  pragmaSet,
  reindex,
  release,
  rollback,
  rollbackTo,
  savepoint,
  select,
  vacuum,
  type AdminStatement,
  type PragmaReadName,
  type PragmaSetName,
  type ResultColumnNode,
  type SchemaStatement,
} from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

type App = JsvmSchemaApp & RawApp & { runInTransaction(fn: (txApp: App) => void): void };
type Row = Record<string, unknown>;

const ITEMS = table("ad_items", { id: f.number(), name: f.text(), qty: f.number() });
const ALTERED = table("ad_alter", { a: f.number(), b: f.text() });
const POSTS = collection("ad_posts", "base", { title: f.text() });

/** Every pragmaRead() name; those in NAMED take a table or index name. */
const READS: readonly PragmaReadName[] = [
  "analysis_limit", "application_id", "auto_vacuum", "automatic_index", "busy_timeout", "cache_size", "cache_spill", "cell_size_check",
  "checkpoint_fullfsync", "collation_list", "compile_options", "count_changes", "data_version", "database_list", "default_cache_size",
  "defer_foreign_keys", "empty_result_callbacks", "encoding", "foreign_key_check", "foreign_key_list", "foreign_keys", "freelist_count",
  "full_column_names", "fullfsync", "function_list", "hard_heap_limit", "incremental_vacuum", "index_info", "index_list", "index_xinfo",
  "integrity_check", "journal_mode", "journal_size_limit", "legacy_alter_table", "lock_proxy_file", "locking_mode", "max_page_count",
  "mmap_size", "module_list", "optimize", "page_count", "page_size", "pragma_list", "query_only", "quick_check", "read_uncommitted",
  "recursive_triggers", "reverse_unordered_selects", "schema_version", "secure_delete", "short_column_names", "shrink_memory",
  "soft_heap_limit", "synchronous", "table_info", "table_list", "table_xinfo", "temp_store", "temp_store_directory", "threads",
  "trusted_schema", "user_version", "wal_autocheckpoint", "wal_checkpoint",
];
const NAMED: Readonly<Record<string, string>> = { foreign_key_list: "ad_child", index_info: "ad_items_qty", index_list: "ad_items", index_xinfo: "ad_items_qty", table_info: "ad_items", table_xinfo: "ad_items" };

/** Every pragmaSet() name. */
const SETS: readonly PragmaSetName[] = [
  "analysis_limit", "application_id", "auto_vacuum", "automatic_index", "busy_timeout", "cache_size", "cache_spill", "case_sensitive_like",
  "cell_size_check", "checkpoint_fullfsync", "count_changes", "default_cache_size", "defer_foreign_keys", "empty_result_callbacks", "encoding",
  "foreign_keys", "full_column_names", "fullfsync", "hard_heap_limit", "ignore_check_constraints", "journal_mode", "journal_size_limit",
  "legacy_alter_table", "locking_mode", "max_page_count", "mmap_size", "optimize", "page_size", "query_only", "read_uncommitted",
  "recursive_triggers", "reverse_unordered_selects", "secure_delete", "short_column_names", "soft_heap_limit", "synchronous", "temp_store",
  "temp_store_directory", "threads", "trusted_schema", "user_version", "wal_autocheckpoint",
];
/** Values of the set-only pragmas, which have no read form to take the current value from. */
const SET_ONLY: Readonly<Record<string, number | string>> = { case_sensitive_like: 0, ignore_check_constraints: 0, optimize: 0x10002, temp_store_directory: "" };

declare const nullString: () => unknown;
declare const nullFloat: () => unknown;
declare const nullInt: () => unknown;

const exec = (app: RawApp, sql: string, params: Record<string, unknown> = {}): void => {
  app.db().newQuery(sql).bind(params).execute();
};

/** The scan shape of hand-written SQL that returns the given engine columns. */
function shapeOf(columns: readonly ResultColumnNode[]): Row {
  const slot = ({ type, nullable }: ResultColumnNode) =>
    type === "TEXT" ? (nullable ? nullString() : "") : type === "INTEGER" ? (nullable ? nullInt() : 0) : nullable ? nullFloat() : -0;
  return Object.fromEntries(columns.map((column) => [column.name, slot(column)]));
}

const columnsOf = (statement: AdminStatement) => (statement.node.statement as { readonly columns: readonly ResultColumnNode[] }).columns;
const handValue = (value: number | string) => (typeof value === "number" ? String(value) : `'${value}'`);

function setup(app: App): void {
  exec(app, "CREATE TABLE IF NOT EXISTS ad_items (id INTEGER PRIMARY KEY, name TEXT, qty INTEGER)");
  exec(app, "CREATE INDEX IF NOT EXISTS ad_items_qty ON ad_items (qty)");
  exec(app, "CREATE INDEX IF NOT EXISTS ad_items_lower ON ad_items (lower(name))");
  exec(app, "CREATE TABLE IF NOT EXISTS ad_child (id INTEGER PRIMARY KEY, item INTEGER REFERENCES ad_items (id) ON DELETE CASCADE)");
  exec(app, "DELETE FROM ad_items");
  exec(app, "INSERT INTO ad_items (id, name, qty) VALUES (1, 'a', 1), (2, 'b', 2), (3, 'c', 3)");
}

/** ANALYZE, REINDEX, VACUUM, EXPLAIN and PRAGMA reads on e.app, next to the hand-written statements. */
function adminCases(app: App) {
  setup(app);
  const schema = createSchemaSql(app);
  const run = (statement: AdminStatement) => attempt(() => schema.execute(statement.allowAdmin()));
  const pairs: [AdminStatement, string][] = [
    [analyze(), "ANALYZE"],
    [analyze("main"), "ANALYZE main"],
    [analyze("ad_items").schema("main"), "ANALYZE main.ad_items"],
    [reindex(), "REINDEX"],
    [reindex("NOCASE"), "REINDEX NOCASE"],
    [reindex("ad_items").schema("main"), "REINDEX main.ad_items"],
    [reindex("EXPRESSIONS"), "REINDEX EXPRESSIONS"],
    [vacuum(), "VACUUM"],
    [vacuum({ schema: "main" }), "VACUUM main"],
    [vacuum({ into: "file:ad_vacuum_dsl?mode=memory" }), "VACUUM INTO 'file:ad_vacuum_hand?mode=memory'"],
  ];
  const statements = pairs.map(([statement, sql]) => ({ dsl: run(statement), hand: attempt(() => exec(app, sql)) }));
  const stats = rawRows(app, "SELECT tbl, idx FROM sqlite_stat1 WHERE tbl = 'ad_items' ORDER BY idx", {}, { tbl: "", idx: nullString() });

  const query = select(ITEMS.name).from(ITEMS).where(ITEMS.qty.gt(1));
  const handQuery = "SELECT ad_items.name AS name FROM ad_items WHERE ad_items.qty > {:p0}";
  const plan = {
    dsl: attempt(() => schema.fetch(explainQueryPlan(query).allowAdmin())),
    hand: attempt(() => rawRows(app, `EXPLAIN QUERY PLAN ${handQuery}`, { p0: 1 }, shapeOf(columnsOf(explainQueryPlan(query))))),
  };
  const program = {
    dsl: attempt(() => schema.fetch(explain(query).allowAdmin())),
    hand: attempt(() => rawRows(app, `EXPLAIN ${handQuery}`, { p0: 1 }, shapeOf(columnsOf(explain(query))))),
  };
  const writePlan = {
    dsl: attempt(() => schema.fetch(explainQueryPlan((w) => w.update(ITEMS).set({ qty: 5 }).where(ITEMS.qty.eq(2))).allowAdmin())),
    hand: attempt(() => rawRows(app, "EXPLAIN QUERY PLAN UPDATE ad_items SET qty = {:p0} WHERE ad_items.qty = {:p1}", { p0: 5, p1: 2 }, shapeOf(columnsOf(explainQueryPlan(query))))),
  };
  return { statements, stats, plan, program, writePlan, items: rawRows(app, "SELECT id, qty FROM ad_items ORDER BY id", {}, { id: 0, qty: 0 }) };
}

/**
 * Every pragma read in statement form, DSL and hand-written on the same connection (one transaction); wal_checkpoint
 * runs on e.app, since a checkpoint inside a transaction finds the table locked.
 */
function pragmaReads(app: App) {
  setup(app);
  const out: Row = {};
  const outside = createSchemaSql(app);
  const checkpoint = pragmaRead("wal_checkpoint", "PASSIVE");
  out["wal_checkpoint"] = {
    dsl: attempt(() => outside.fetch(checkpoint.allowAdmin())),
    hand: attempt(() => rawRows(app, "PRAGMA wal_checkpoint(PASSIVE)", {}, shapeOf(columnsOf(checkpoint)))),
  };
  app.runInTransaction((tx) => {
    const schema = createSchemaSql(tx);
    for (const name of READS) {
      if (name === "wal_checkpoint") continue;
      const arg = NAMED[name];
      const statement = arg === undefined ? pragmaRead(name as "user_version") : pragmaRead(name as "table_info", arg);
      const dsl = attempt(() => schema.fetch(statement.allowAdmin()));
      const handSql = arg === undefined ? `PRAGMA ${name}` : `PRAGMA ${name}(${arg})`;
      // DynamicModel refuses an empty shape, so the pragmas without result columns run through execute().
      const hand = attempt(() => (columnsOf(statement).length === 0 ? (exec(tx, handSql), []) : rawRows(tx, handSql, {}, shapeOf(columnsOf(statement)))));
      out[name] = { dsl, hand };
    }
    out["schemaQualified"] = {
      dsl: attempt(() => schema.fetch(pragmaRead("user_version").schema("main").allowAdmin())),
      hand: attempt(() => rawRows(tx, "PRAGMA main.user_version", {}, { user_version: -0 })),
    };
  });
  return out;
}

/** The current value of a settable pragma, read through hand-written SQL. */
function currentValue(app: RawApp, name: PragmaSetName): number | string {
  if (Object.prototype.hasOwnProperty.call(SET_ONLY, name)) return SET_ONLY[name] as number | string;
  const columns = columnsOf(pragmaRead(name as "user_version"));
  const row = rawRows(app, `PRAGMA ${name}`, {}, shapeOf(columns))[0] ?? {};
  return row[columns[0]?.name ?? ""] as number | string;
}

/** Every pragma assignment inside a transaction, set to its current value through the DSL and the hand-written SQL. */
function pragmaSets(app: App) {
  const out: Row = {};
  app.runInTransaction((tx) => {
    const schema = createSchemaSql(tx);
    for (const name of SETS) {
      const value = currentValue(tx, name);
      const dsl = attempt(() => schema.execute(pragmaSet(name, value).allowAdmin()));
      const hand = attempt(() => exec(tx, `PRAGMA ${name} = ${handValue(value)}`));
      out[name] = { value, dsl, hand };
    }
    const cacheSize = currentValue(tx, "cache_size");
    const read = (name: "cache_size" | "user_version" | "locking_mode" | "encoding") => rawRows(tx, `PRAGMA ${name}`, {}, shapeOf(columnsOf(pragmaRead(name))));
    out["effects"] = {
      signedNumber: [attempt(() => schema.execute(pragmaSet("cache_size", -3000).allowAdmin())), read("cache_size")],
      signedNumberHand: [attempt(() => exec(tx, "PRAGMA cache_size = -3100")), read("cache_size")],
      restore: attempt(() => schema.execute(pragmaSet("cache_size", cacheSize).allowAdmin())),
      schemaQualified: [attempt(() => schema.execute(pragmaSet("user_version", 7).schema("main").allowAdmin())), read("user_version")],
      schemaQualifiedHand: [attempt(() => exec(tx, "PRAGMA main.user_version = 8")), read("user_version")],
      userVersionRestore: attempt(() => schema.execute(pragmaSet("user_version", 0).allowAdmin())),
      name: [attempt(() => schema.execute(pragmaSet("locking_mode", { keyword: "NORMAL" }).allowAdmin())), read("locking_mode")],
      nameHand: [attempt(() => exec(tx, "PRAGMA locking_mode = NORMAL")), read("locking_mode")],
      literal: [attempt(() => schema.execute(pragmaSet("encoding", "UTF-8").allowAdmin())), read("encoding")],
      literalHand: [attempt(() => exec(tx, "PRAGMA encoding = 'UTF-8'")), read("encoding")],
    };
  });
  return out;
}

/** Savepoints, ATTACH/DETACH and refused transaction ends inside runInTransaction; the outer transaction commits afterwards. */
function transactionCases(app: App) {
  setup(app);
  exec(app, "CREATE TABLE IF NOT EXISTS ad_hand (id INTEGER PRIMARY KEY, name TEXT)");
  exec(app, "DELETE FROM ad_hand");
  let inside: unknown;
  const outer = attempt(() =>
    app.runInTransaction((tx) => {
      const schema = createSchemaSql(tx);
      const run = (statement: AdminStatement) => attempt(() => schema.execute(statement.allowAdmin()));
      exec(tx, "INSERT INTO ad_items (id, name, qty) VALUES (10, 'outer', 10)");
      const dsl = [
        run(savepoint("ad_sp")),
        attempt(() => exec(tx, "INSERT INTO ad_items (id, name, qty) VALUES (11, 'undone', 11)")),
        run(rollbackTo("ad_sp")),
        run(release("ad_sp")),
        run(savepoint("ad_sp2")),
        attempt(() => exec(tx, "INSERT INTO ad_items (id, name, qty) VALUES (12, 'kept', 12)")),
        run(release("ad_sp2")),
      ];
      const hand = [
        attempt(() => exec(tx, "SAVEPOINT ad_hsp")),
        attempt(() => exec(tx, "INSERT INTO ad_hand (id, name) VALUES (11, 'undone')")),
        attempt(() => exec(tx, "ROLLBACK TO ad_hsp")),
        attempt(() => exec(tx, "RELEASE ad_hsp")),
        attempt(() => exec(tx, "SAVEPOINT ad_hsp2")),
        attempt(() => exec(tx, "INSERT INTO ad_hand (id, name) VALUES (12, 'kept')")),
        attempt(() => exec(tx, "RELEASE ad_hsp2")),
      ];
      const databases = () => rawRows(tx, "SELECT name FROM pragma_database_list ORDER BY seq", {}, { name: "" }).map((row) => row["name"]);
      const attached = {
        dsl: [run(attach(":memory:", "ad_aux")), databases(), run(detach("ad_aux")), databases()],
        hand: [attempt(() => exec(tx, "ATTACH ':memory:' AS ad_haux")), databases(), attempt(() => exec(tx, "DETACH ad_haux")), databases()],
      };
      const ends = [begin(), begin("deferred"), begin("immediate"), begin("exclusive"), commit(), end(), rollback()].map(run);
      const vacuumInside = run(vacuum());
      inside = { dsl, hand, attached, ends, vacuumInside, transactional: tx.isTransactional() };
    }),
  );
  const items = rawRows(app, "SELECT id, name FROM ad_items WHERE id >= 10 ORDER BY id", {}, { id: 0, name: "" });
  const handRows = rawRows(app, "SELECT id, name FROM ad_hand ORDER BY id", {}, { id: 0, name: "" });
  return { outer, inside, items, handRows };
}

/** Refusals on e.app: missing opt-in, transaction ends, connection-scoped statements, collections and _ names. */
function guardCases(app: App) {
  setup(app);
  const schema = createSchemaSql(app);
  const run = (statement: AdminStatement) => attempt(() => schema.execute(statement.allowAdmin()));
  const before = rawRows(app, "SELECT count(*) AS n FROM sqlite_stat1", {}, { n: 0 });
  return {
    noOptIn: attempt(() => schema.execute(analyze())),
    noOptInFetch: attempt(() => schema.fetch(pragmaRead("user_version"))),
    ends: [begin(), commit(), end(), rollback()].map(run),
    outside: [savepoint("ad_sp"), release("ad_sp"), rollbackTo("ad_sp"), attach(":memory:", "ad_aux"), detach("ad_aux"), pragmaSet("cache_size", -2000)].map(run),
    collection: run(analyze("ad_posts")),
    collectionIndex: run(reindex("idx_ad_posts_title")),
    system: run(reindex("_collections")),
    transactional: app.isTransactional(),
    statsUnchanged: rawRows(app, "SELECT count(*) AS n FROM sqlite_stat1", {}, { n: 0 })[0]?.["n"] === before[0]?.["n"],
  };
}

/** The four ALTER TABLE forms on ad_ tables next to hand-written ALTER TABLE on ah_ tables. */
function alterCases(app: App) {
  const schemaSql = createSchemaSql(app);
  const run = (statement: SchemaStatement) => attempt(() => schemaSql.execute(statement.allowSchemaChange()));
  for (const prefix of ["ad", "ah"]) {
    exec(app, `DROP TABLE IF EXISTS ${prefix}_alter`);
    exec(app, `CREATE TABLE ${prefix}_alter (a INTEGER, b TEXT NOT NULL)`);
  }
  const notnull = (prefix: string) => rawRows(app, `SELECT name, "notnull" FROM pragma_table_info('${prefix}_alter') ORDER BY cid`, {}, { name: "", notnull: 0 });
  const schemaText = (prefix: string) => String(rawRows(app, `SELECT sql FROM sqlite_schema WHERE name = '${prefix}_alter'`, {}, { sql: "" })[0]?.["sql"] ?? "");
  const dslSteps = [
    alterTable("ad_alter").addCheck(ALTERED.a.gte(literal(0)), { name: "ad_alter_ck" }),
    alterTable("ad_alter").addCheck(ALTERED.a.lt(literal(100))),
    alterTable("ad_alter").setNotNull("a"),
    alterTable("ad_alter").dropNotNull("b"),
  ];
  const handSteps = [
    "ALTER TABLE ah_alter ADD CONSTRAINT ad_alter_ck CHECK (ah_alter.a >= 0)",
    "ALTER TABLE ah_alter ADD CHECK (ah_alter.a < 100)",
    "ALTER TABLE ah_alter ALTER COLUMN a SET NOT NULL",
    "ALTER TABLE ah_alter ALTER COLUMN b DROP NOT NULL",
  ];
  const added = { dsl: dslSteps.map(run), hand: handSteps.map((sql) => attempt(() => exec(app, sql))) };
  const afterAdd = { dsl: schemaText("ad"), hand: schemaText("ah"), dslColumns: notnull("ad"), handColumns: notnull("ah") };
  const enforced = {
    dsl: [attempt(() => exec(app, "INSERT INTO ad_alter (a, b) VALUES (-1, 'x')")), attempt(() => exec(app, "INSERT INTO ad_alter (a, b) VALUES (NULL, 'x')")), attempt(() => exec(app, "INSERT INTO ad_alter (a, b) VALUES (1, NULL)"))],
    hand: [attempt(() => exec(app, "INSERT INTO ah_alter (a, b) VALUES (-1, 'x')")), attempt(() => exec(app, "INSERT INTO ah_alter (a, b) VALUES (NULL, 'x')")), attempt(() => exec(app, "INSERT INTO ah_alter (a, b) VALUES (1, NULL)"))],
  };
  const dropped = { dsl: run(alterTable("ad_alter").dropConstraint("ad_alter_ck")), hand: attempt(() => exec(app, "ALTER TABLE ah_alter DROP CONSTRAINT ad_alter_ck")) };
  const afterDrop = { dsl: schemaText("ad"), hand: schemaText("ah") };
  const refused = {
    noOptIn: attempt(() => schemaSql.execute(alterTable("ad_alter").setNotNull("b"))),
    collection: run(alterTable("ad_posts").addCheck(POSTS.title.ne(literal("")))),
    collectionNotNull: run(alterTable("ad_posts").setNotNull("title")),
  };
  const posts = rawRows(app, "SELECT sql FROM sqlite_schema WHERE name = 'ad_posts'", {}, { sql: "" })[0]?.["sql"];
  return { added, afterAdd, enforced, dropped, afterDrop, refused, afterRefused: { dsl: schemaText("ad"), posts } };
}

export function run(app: App, name: string): unknown {
  try {
    if (name === "admin") return adminCases(app);
    if (name === "reads") return pragmaReads(app);
    if (name === "sets") return pragmaSets(app);
    if (name === "transaction") return transactionCases(app);
    if (name === "guards") return guardCases(app);
    if (name === "alter") return alterCases(app);
    return { error: `unknown case ${name}` };
  } catch (error) {
    return { error: String(error) };
  }
}
