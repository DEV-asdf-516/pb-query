import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InvalidIdentifierError, PbQueryError, UnsafeWriteError, collection, f, table } from "../src/index.js";
import { createSchemaSql, type JsvmSchemaApp } from "../src/jsvm.js";
import {
  alterTable,
  analyze,
  attach,
  begin,
  commit,
  compileSchema,
  createTable,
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
} from "../src/sql.js";

const ITEMS = table("ad_items", { id: f.number(), name: f.text(), qty: f.number() });
const POSTS = collection("posts", "base", { title: f.text() });

const READS: readonly PragmaReadName[] = ["analysis_limit", "application_id", "auto_vacuum", "automatic_index", "busy_timeout", "cache_size", "cache_spill", "cell_size_check", "checkpoint_fullfsync", "collation_list", "compile_options", "count_changes", "data_version", "database_list", "default_cache_size", "defer_foreign_keys", "empty_result_callbacks", "encoding", "foreign_key_check", "foreign_key_list", "foreign_keys", "freelist_count", "full_column_names", "fullfsync", "function_list", "hard_heap_limit", "incremental_vacuum", "index_info", "index_list", "index_xinfo", "integrity_check", "journal_mode", "journal_size_limit", "legacy_alter_table", "lock_proxy_file", "locking_mode", "max_page_count", "mmap_size", "module_list", "optimize", "page_count", "page_size", "pragma_list", "query_only", "quick_check", "read_uncommitted", "recursive_triggers", "reverse_unordered_selects", "schema_version", "secure_delete", "short_column_names", "shrink_memory", "soft_heap_limit", "synchronous", "table_info", "table_list", "table_xinfo", "temp_store", "temp_store_directory", "threads", "trusted_schema", "user_version", "wal_autocheckpoint", "wal_checkpoint"];
const SETS: readonly PragmaSetName[] = ["analysis_limit", "application_id", "auto_vacuum", "automatic_index", "busy_timeout", "cache_size", "cache_spill", "case_sensitive_like", "cell_size_check", "checkpoint_fullfsync", "count_changes", "default_cache_size", "defer_foreign_keys", "empty_result_callbacks", "encoding", "foreign_keys", "full_column_names", "fullfsync", "hard_heap_limit", "ignore_check_constraints", "journal_mode", "journal_size_limit", "legacy_alter_table", "locking_mode", "max_page_count", "mmap_size", "optimize", "page_size", "query_only", "read_uncommitted", "recursive_triggers", "reverse_unordered_selects", "secure_delete", "short_column_names", "soft_heap_limit", "synchronous", "temp_store", "temp_store_directory", "threads", "trusted_schema", "user_version", "wal_autocheckpoint"];
/** The pragmas whose read takes a table or index name. */
const NAMED: Readonly<Record<string, string>> = { foreign_key_list: "t", index_info: "i", index_list: "t", index_xinfo: "i", table_info: "t", table_xinfo: "t" };

describe("administrative statements", () => {
  it("compiles ATTACH, DETACH, VACUUM, ANALYZE and REINDEX [cov:syntax.attach-stmt.attach] [cov:syntax.detach-stmt.detach] [cov:syntax.vacuum-stmt.vacuum] [cov:syntax.vacuum-stmt.schema] [cov:syntax.vacuum-stmt.into] [cov:syntax.analyze-stmt.all] [cov:syntax.analyze-stmt.schema] [cov:syntax.analyze-stmt.table-or-index] [cov:syntax.reindex-stmt.all] [cov:syntax.reindex-stmt.collation] [cov:syntax.reindex-stmt.table-or-index] [cov:syntax.reindex-stmt.expressions]", () => {
    expect(attach(":memory:", "aux").compile()).toEqual({ sql: "ATTACH ':memory:' AS [[aux]]", params: {} });
    expect(attach("it's.db", "aux").compile().sql).toBe("ATTACH 'it''s.db' AS [[aux]]");
    expect(detach("aux").compile().sql).toBe("DETACH [[aux]]");
    expect(vacuum().compile().sql).toBe("VACUUM");
    expect(vacuum({ schema: "main" }).compile().sql).toBe("VACUUM [[main]]");
    expect(vacuum({ schema: "main", into: "file:copy?mode=memory" }).compile().sql).toBe("VACUUM [[main]] INTO 'file:copy?mode=memory'");
    expect(analyze().compile().sql).toBe("ANALYZE");
    expect(analyze("main").compile().sql).toBe("ANALYZE [[main]]");
    expect(analyze("ad_items").schema("main").compile().sql).toBe("ANALYZE [[main.ad_items]]");
    expect(reindex().compile().sql).toBe("REINDEX");
    expect(reindex("NOCASE").compile().sql).toBe("REINDEX [[NOCASE]]");
    expect(reindex("ad_items").schema("main").compile().sql).toBe("REINDEX [[main.ad_items]]");
    expect(reindex("EXPRESSIONS").compile().sql).toBe("REINDEX [[EXPRESSIONS]]");
    expect(compileSchema(vacuum().node).kind).toBe("admin");
  });

  it("refuses invalid names and file names dbx would rewrite while building", () => {
    expect(() => attach("x.db", "a b")).toThrow(InvalidIdentifierError);
    expect(() => attach("{:p0}", "aux")).toThrow(PbQueryError);
    expect(() => attach(1 as never, "aux")).toThrow(PbQueryError);
    expect(() => vacuum({ into: "[[x]]" })).toThrow(PbQueryError);
    expect(() => analyze("t;DROP")).toThrow(InvalidIdentifierError);
    expect(() => reindex("t").schema("m.x")).toThrow(InvalidIdentifierError);
    expect(() => detach("")).toThrow(InvalidIdentifierError);
  });

  it("compiles EXPLAIN and EXPLAIN QUERY PLAN over queries, writes and statements, keeping bound values [cov:syntax.sql-stmt.explain] [cov:syntax.sql-stmt.explain-query-plan]", () => {
    const query = select(ITEMS.name).from(ITEMS).where(ITEMS.qty.gt(2));
    expect(explainQueryPlan(query).compile()).toEqual({
      sql: "EXPLAIN QUERY PLAN SELECT [[ad_items.name]] AS [[name]] FROM {{ad_items}} WHERE [[ad_items.qty]] > {:p0}",
      params: { p0: 2 },
    });
    expect(explain(query).compile().sql).toBe("EXPLAIN SELECT [[ad_items.name]] AS [[name]] FROM {{ad_items}} WHERE [[ad_items.qty]] > {:p0}");
    expect(explainQueryPlan((w) => w.update(ITEMS).set({ qty: 1 }).where(ITEMS.id.eq(3))).compile()).toEqual({
      sql: "EXPLAIN QUERY PLAN UPDATE {{ad_items}} SET [[qty]] = {:p0} WHERE [[ad_items.id]] = {:p1}",
      params: { p0: 1, p1: 3 },
    });
    expect(explain((w) => w.deleteFrom(ITEMS).where(ITEMS.id.eq(1)).returning(ITEMS.id)).compile().sql).toBe(
      "EXPLAIN DELETE FROM {{ad_items}} WHERE [[ad_items.id]] = {:p0} RETURNING [[ad_items.id]] AS [[id]]",
    );
    expect(explain(createTable("ad_t").column("a")).compile().sql).toBe("EXPLAIN CREATE TABLE [[ad_t]] ([[a]])");
    expect(explain(analyze()).compile().sql).toBe("EXPLAIN ANALYZE");
    expect(compileSchema(explain(query).node).kind).toBe("admin");
  });

  it("refuses EXPLAIN of EXPLAIN, of unknown objects, of unguarded writes and of writes it would have to run", () => {
    const query = select(ITEMS.name).from(ITEMS);
    expect(() => explain(explain(query))).toThrow(new PbQueryError("explain() cannot take another explain()"));
    expect(() => explain({ compile: () => ({ sql: "SELECT 1; DROP TABLE x", params: {} }) } as never)).toThrow(PbQueryError);
    expect(() => explain((w) => w.deleteFrom(ITEMS))).toThrow(UnsafeWriteError);
    expect(() => explain(() => ({ compile: () => ({ sql: "DROP TABLE x", params: {} }) }))).toThrow(PbQueryError);
    expect(() => explain((w) => w.update(ITEMS).from(POSTS).set({ qty: 1 }).allRows())).toThrow(/update\(\)\.from\(\)/);
  });

  it("compiles PRAGMA reads, calls, assignments and schema-qualified pragmas [cov:syntax.pragma-stmt.read] [cov:syntax.pragma-stmt.call] [cov:syntax.pragma-stmt.assign] [cov:syntax.pragma-stmt.schema-qualified] [cov:syntax.pragma-value.signed-number] [cov:syntax.pragma-value.name] [cov:syntax.pragma-value.signed-literal]", () => {
    expect(pragmaRead("user_version").compile()).toEqual({ sql: "PRAGMA user_version", params: {} });
    expect(pragmaRead("user_version").schema("main").compile().sql).toBe("PRAGMA [[main]].user_version");
    expect(pragmaRead("table_info", "ad_items").compile().sql).toBe("PRAGMA table_info([[ad_items]])");
    expect(pragmaRead("table_list").compile().sql).toBe("PRAGMA table_list");
    expect(pragmaRead("wal_checkpoint", "PASSIVE").compile().sql).toBe("PRAGMA wal_checkpoint(PASSIVE)");
    expect(pragmaRead("incremental_vacuum", 1).compile().sql).toBe("PRAGMA incremental_vacuum(1)");
    expect(pragmaSet("busy_timeout", 10000).compile().sql).toBe("PRAGMA busy_timeout = 10000");
    expect(pragmaSet("cache_size", -32000).compile().sql).toBe("PRAGMA cache_size = -32000");
    expect(pragmaSet("synchronous", { keyword: "NORMAL" }).compile().sql).toBe("PRAGMA synchronous = NORMAL");
    expect(pragmaSet("temp_store", "MEMORY").compile().sql).toBe("PRAGMA temp_store = 'MEMORY'");
    expect(pragmaSet("recursive_triggers", true).compile().sql).toBe("PRAGMA recursive_triggers = 1");
    expect(pragmaSet("user_version", 7).schema("main").compile().sql).toBe("PRAGMA [[main]].user_version = 7");
    expect(pragmaRead("table_info", "ad_items").node.statement).toMatchObject({ columns: expect.arrayContaining([{ name: "dflt_value", type: "TEXT", nullable: true }, { name: "cid", type: "NUMERIC" }]) });
  });

  it("compiles every pragmaRead() name in statement form [cov:pragma.analysis_limit.read] [cov:pragma.application_id.read] [cov:pragma.auto_vacuum.read] [cov:pragma.automatic_index.read] [cov:pragma.busy_timeout.read] [cov:pragma.cache_size.read] [cov:pragma.cache_spill.read] [cov:pragma.cell_size_check.read] [cov:pragma.checkpoint_fullfsync.read] [cov:pragma.collation_list.read] [cov:pragma.compile_options.read] [cov:pragma.count_changes.read] [cov:pragma.data_version.read] [cov:pragma.database_list.read] [cov:pragma.default_cache_size.read] [cov:pragma.defer_foreign_keys.read] [cov:pragma.empty_result_callbacks.read] [cov:pragma.encoding.read] [cov:pragma.foreign_key_check.read] [cov:pragma.foreign_key_list.read] [cov:pragma.foreign_keys.read] [cov:pragma.freelist_count.read] [cov:pragma.full_column_names.read] [cov:pragma.fullfsync.read] [cov:pragma.function_list.read] [cov:pragma.hard_heap_limit.read] [cov:pragma.incremental_vacuum.read] [cov:pragma.index_info.read] [cov:pragma.index_list.read] [cov:pragma.index_xinfo.read] [cov:pragma.integrity_check.read] [cov:pragma.journal_mode.read] [cov:pragma.journal_size_limit.read] [cov:pragma.legacy_alter_table.read] [cov:pragma.lock_proxy_file.read] [cov:pragma.locking_mode.read] [cov:pragma.max_page_count.read] [cov:pragma.mmap_size.read] [cov:pragma.module_list.read] [cov:pragma.optimize.read] [cov:pragma.page_count.read] [cov:pragma.page_size.read] [cov:pragma.pragma_list.read] [cov:pragma.query_only.read] [cov:pragma.quick_check.read] [cov:pragma.read_uncommitted.read] [cov:pragma.recursive_triggers.read] [cov:pragma.reverse_unordered_selects.read] [cov:pragma.schema_version.read] [cov:pragma.secure_delete.read] [cov:pragma.short_column_names.read] [cov:pragma.shrink_memory.read] [cov:pragma.soft_heap_limit.read] [cov:pragma.synchronous.read] [cov:pragma.table_info.read] [cov:pragma.table_list.read] [cov:pragma.table_xinfo.read] [cov:pragma.temp_store.read] [cov:pragma.temp_store_directory.read] [cov:pragma.threads.read] [cov:pragma.trusted_schema.read] [cov:pragma.user_version.read] [cov:pragma.wal_autocheckpoint.read] [cov:pragma.wal_checkpoint.read]", () => {
    for (const name of READS) {
      const named = NAMED[name];
      const statement = named === undefined ? pragmaRead(name as "user_version") : pragmaRead(name as "table_info", named);
      expect(statement.compile().sql).toBe(named === undefined ? `PRAGMA ${name}` : `PRAGMA ${name}([[${named}]])`);
      expect((statement.node.statement as { columns?: unknown }).columns).toBeDefined();
    }
  });

  it("compiles every pragmaSet() name as an assignment [cov:pragma.analysis_limit.set] [cov:pragma.application_id.set] [cov:pragma.auto_vacuum.set] [cov:pragma.automatic_index.set] [cov:pragma.busy_timeout.set] [cov:pragma.cache_size.set] [cov:pragma.cache_spill.set] [cov:pragma.case_sensitive_like.set] [cov:pragma.cell_size_check.set] [cov:pragma.checkpoint_fullfsync.set] [cov:pragma.count_changes.set] [cov:pragma.default_cache_size.set] [cov:pragma.defer_foreign_keys.set] [cov:pragma.empty_result_callbacks.set] [cov:pragma.encoding.set] [cov:pragma.foreign_keys.set] [cov:pragma.full_column_names.set] [cov:pragma.fullfsync.set] [cov:pragma.hard_heap_limit.set] [cov:pragma.ignore_check_constraints.set] [cov:pragma.journal_mode.set] [cov:pragma.journal_size_limit.set] [cov:pragma.legacy_alter_table.set] [cov:pragma.locking_mode.set] [cov:pragma.max_page_count.set] [cov:pragma.mmap_size.set] [cov:pragma.optimize.set] [cov:pragma.page_size.set] [cov:pragma.query_only.set] [cov:pragma.read_uncommitted.set] [cov:pragma.recursive_triggers.set] [cov:pragma.reverse_unordered_selects.set] [cov:pragma.secure_delete.set] [cov:pragma.short_column_names.set] [cov:pragma.soft_heap_limit.set] [cov:pragma.synchronous.set] [cov:pragma.temp_store.set] [cov:pragma.temp_store_directory.set] [cov:pragma.threads.set] [cov:pragma.trusted_schema.set] [cov:pragma.user_version.set] [cov:pragma.wal_autocheckpoint.set]", () => {
    for (const name of SETS) expect(pragmaSet(name, 0).compile().sql).toBe(`PRAGMA ${name} = 0`);
  });

  it("refuses unknown pragmas, wrong argument counts, writable_schema and invalid values", () => {
    const read = pragmaRead as (name: string, ...args: unknown[]) => unknown;
    expect(() => read("bogus")).toThrow(PbQueryError);
    expect(() => read("tableInfo", "t")).toThrow(PbQueryError);
    expect(() => read("constructor")).toThrow(PbQueryError);
    expect(() => read("table_info")).toThrow(PbQueryError);
    expect(() => read("user_version", "t")).toThrow(PbQueryError);
    expect(() => pragmaRead("table_info", "a;b")).toThrow(InvalidIdentifierError);
    expect(() => pragmaRead("wal_checkpoint", "BOGUS" as never)).toThrow(PbQueryError);
    expect(() => pragmaRead("incremental_vacuum", "1" as never)).toThrow(PbQueryError);
    expect(() => pragmaSet("writable_schema" as never, 1)).toThrow(PbQueryError);
    expect(() => pragmaSet("schema_version" as never, 1)).toThrow(PbQueryError);
    expect(() => pragmaSet("synchronous", { keyword: "NORMAL; DROP" })).toThrow(InvalidIdentifierError);
    expect(() => pragmaSet("temp_store_directory", "{:x}")).toThrow(PbQueryError);
    expect(() => pragmaSet("cache_size", 2 ** 60)).toThrow(PbQueryError);
    expect(() => pragmaSet("cache_size", null as never)).toThrow(PbQueryError);
  });
});

describe("transaction-control statements", () => {
  it("compiles BEGIN, COMMIT, END and ROLLBACK [cov:syntax.begin-stmt.begin] [cov:syntax.begin-stmt.deferred] [cov:syntax.begin-stmt.immediate] [cov:syntax.begin-stmt.exclusive] [cov:syntax.commit-stmt.commit] [cov:syntax.commit-stmt.end] [cov:syntax.rollback-stmt.rollback]", () => {
    expect(begin().compile()).toEqual({ sql: "BEGIN", params: {} });
    expect(begin("deferred").compile().sql).toBe("BEGIN DEFERRED");
    expect(begin("immediate").compile().sql).toBe("BEGIN IMMEDIATE");
    expect(begin("exclusive").compile().sql).toBe("BEGIN EXCLUSIVE");
    expect(commit().compile().sql).toBe("COMMIT");
    expect(end().compile().sql).toBe("END");
    expect(rollback().compile().sql).toBe("ROLLBACK");
    expect(compileSchema(commit().node).kind).toBe("transactionControl");
    expect(() => begin("bogus" as never)).toThrow(PbQueryError);
  });

  it("compiles SAVEPOINT, RELEASE and ROLLBACK TO [cov:syntax.savepoint-stmt.savepoint] [cov:syntax.release-stmt.release] [cov:syntax.rollback-stmt.to-savepoint]", () => {
    expect(savepoint("sp1").compile().sql).toBe("SAVEPOINT [[sp1]]");
    expect(release("sp1").compile().sql).toBe("RELEASE [[sp1]]");
    expect(rollbackTo("sp1").compile().sql).toBe("ROLLBACK TO [[sp1]]");
    expect(compileSchema(savepoint("sp1").node).kind).toBe("transactionControl");
    expect(() => savepoint("sp 1")).toThrow(InvalidIdentifierError);
  });
});

describe("ALTER TABLE constraints and NOT NULL", () => {
  it("compiles ADD CHECK, DROP CONSTRAINT and ALTER COLUMN SET/DROP NOT NULL [cov:syntax.alter-table-stmt.add-constraint-check] [cov:syntax.alter-table-stmt.drop-constraint] [cov:syntax.alter-table-stmt.alter-column-set-not-null] [cov:syntax.alter-table-stmt.alter-column-drop-not-null]", () => {
    expect(alterTable("ad_items").addCheck(ITEMS.qty.gte(literal(0)), { name: "qty_min" }).compile()).toEqual({
      sql: "ALTER TABLE [[ad_items]] ADD CONSTRAINT [[qty_min]] CHECK ([[ad_items.qty]] >= 0)",
      params: {},
    });
    expect(alterTable("ad_items").addCheck(ITEMS.qty.lt(literal(10))).compile().sql).toBe("ALTER TABLE [[ad_items]] ADD CHECK ([[ad_items.qty]] < 10)");
    expect(alterTable("ad_items").schema("main").dropConstraint("qty_min").compile().sql).toBe("ALTER TABLE [[main.ad_items]] DROP CONSTRAINT [[qty_min]]");
    expect(alterTable("ad_items").setNotNull("name").compile().sql).toBe("ALTER TABLE [[ad_items]] ALTER COLUMN [[name]] SET NOT NULL");
    expect(alterTable("ad_items").dropNotNull("name").compile().sql).toBe("ALTER TABLE [[ad_items]] ALTER COLUMN [[name]] DROP NOT NULL");
    expect(compileSchema(alterTable("ad_items").setNotNull("name").node).kind).toBe("ddl");
  });

  it("refuses a bound CHECK value and invalid names while building", () => {
    expect(() => alterTable("ad_items").addCheck(ITEMS.qty.gte(0))).toThrow(PbQueryError);
    expect(() => alterTable("ad_items").addCheck(ITEMS.qty.gte(literal(0)), { name: "a b" })).toThrow(InvalidIdentifierError);
    expect(() => alterTable("ad_items").dropConstraint("x;y")).toThrow(InvalidIdentifierError);
    expect(() => alterTable("ad_items").setNotNull("")).toThrow(InvalidIdentifierError);
    expect(() => alterTable("ad_items").dropNotNull("a-b")).toThrow(InvalidIdentifierError);
  });
});

describe("freezing and determinism", () => {
  it("freezes statements and nodes, returns a new statement per step and compiles the same input alike", () => {
    const statements: AdminStatement[] = [attach(":memory:", "aux"), vacuum({ schema: "main" }), analyze("t"), pragmaRead("table_info", "t"), pragmaSet("user_version", 1), begin(), savepoint("s")];
    for (const statement of statements) {
      expect(Object.isFrozen(statement)).toBe(true);
      expect(Object.isFrozen(statement.node)).toBe(true);
      expect(Object.isFrozen(statement.node.statement)).toBe(true);
      const allowed = statement.allowAdmin();
      expect(allowed).not.toBe(statement);
      expect(statement.node.allowAdmin).toBeUndefined();
      expect(allowed.node.allowAdmin).toBe(true);
      expect(allowed.compile()).toEqual(statement.compile());
    }
    const read = pragmaRead("user_version");
    expect(read.schema("main")).not.toBe(read);
    expect(read.compile().sql).toBe("PRAGMA user_version");
    expect(read.columns).toEqual(["user_version"]);
    expect(read.allowAdmin().columns).toEqual(["user_version"]);
    expect(Object.isFrozen(read.columns)).toBe(true);
    expect(explainQueryPlan(select(ITEMS.id).from(ITEMS)).columns).toEqual(["id", "parent", "notused", "detail"]);
    expect(explainQueryPlan(select(ITEMS.id).from(ITEMS).where(ITEMS.id.eq(1))).compile()).toEqual(explainQueryPlan(select(ITEMS.id).from(ITEMS).where(ITEMS.id.eq(1))).compile());
    const alter = alterTable("ad_items").addCheck(ITEMS.qty.gte(literal(0)));
    expect(Object.isFrozen(alter.node.statement)).toBe(true);
  });
});

describe("createSchemaSql with administrative statements", () => {
  type Call = { sql: string; params: Record<string, unknown>; run: "all" | "execute" };
  const globals = globalThis as unknown as Record<string, unknown>;
  const names = ["DynamicModel", "arrayOf", "nullString", "nullInt", "nullFloat", "nullBool"];

  beforeEach(() => {
    globals["DynamicModel"] = function () {};
    globals["arrayOf"] = () => [];
    for (const name of names.slice(2)) globals[name] = () => ({});
  });
  afterEach(() => {
    for (const name of names) delete globals[name];
  });

  /** An app whose lookup returns the given names and whose other reads return rows; every query is recorded. */
  function fakeApp(transactional: boolean, owned: string[] = [], rows: Record<string, unknown>[] = []) {
    const calls: Call[] = [];
    const app = {
      isTransactional: () => transactional,
      db: () => ({
        newQuery: (sql: string) => ({
          bind: (params: Record<string, unknown>) => ({
            all: (out: Record<string, unknown>[]) => {
              calls.push({ sql, params, run: "all" });
              out.push(...(sql.includes("[[_collections]]") ? owned.map((n) => ({ n })) : rows));
            },
            execute: () => {
              calls.push({ sql, params, run: "execute" });
            },
          }),
        }),
      }),
    } as unknown as JsvmSchemaApp;
    return { app, calls };
  }

  it("refuses a statement without allowAdmin() and DDL with only allowAdmin-like flags before any query", () => {
    const { app, calls } = fakeApp(true);
    const schema = createSchemaSql(app);
    expect(() => schema.execute(vacuum())).toThrow(new UnsafeWriteError("Administrative and transaction-control statements run only after allowAdmin()"));
    expect(() => schema.fetch(pragmaRead("user_version"))).toThrow(UnsafeWriteError);
    expect(() => schema.execute({ node: { statement: alterTable("t").setNotNull("a").node.statement, allowAdmin: true } } as never)).toThrow(
      new UnsafeWriteError("Schema statements run only after allowSchemaChange()"),
    );
    expect(calls).toEqual([]);
  });

  it("always refuses BEGIN, COMMIT, END and ROLLBACK, inside and outside a transaction", () => {
    for (const transactional of [false, true]) {
      const { app, calls } = fakeApp(transactional);
      const schema = createSchemaSql(app);
      for (const statement of [begin(), begin("immediate"), commit(), end(), rollback()]) {
        expect(() => schema.execute(statement.allowAdmin())).toThrow(UnsafeWriteError);
      }
      expect(calls).toEqual([]);
    }
  });

  it("runs savepoints, ATTACH/DETACH and PRAGMA assignments only on a transactional app", () => {
    const connectionScoped = [savepoint("s"), release("s"), rollbackTo("s"), attach(":memory:", "aux"), detach("aux"), pragmaSet("cache_size", -2000)];
    const outside = fakeApp(false);
    for (const statement of connectionScoped) expect(() => createSchemaSql(outside.app).execute(statement.allowAdmin())).toThrow(/is refused outside a transaction/);
    expect(outside.calls).toEqual([]);
    const inside = fakeApp(true);
    for (const statement of connectionScoped) createSchemaSql(inside.app).execute(statement.allowAdmin());
    expect(inside.calls.map((call) => call.sql)).toEqual(["SAVEPOINT [[s]]", "RELEASE [[s]]", "ROLLBACK TO [[s]]", "ATTACH ':memory:' AS [[aux]]", "DETACH [[aux]]", "PRAGMA cache_size = -2000"]);
    expect(inside.calls.every((call) => call.run === "execute")).toBe(true);
  });

  it("runs VACUUM, ANALYZE, REINDEX, EXPLAIN and PRAGMA reads on either app, looking up only named targets", () => {
    const { app, calls } = fakeApp(false);
    const schema = createSchemaSql(app);
    schema.execute(vacuum().allowAdmin());
    schema.execute(analyze().allowAdmin());
    schema.execute(reindex("ad_items").allowAdmin());
    expect(calls.map((call) => [call.run, call.sql.startsWith("SELECT [[n]]") ? "lookup" : call.sql])).toEqual([
      ["execute", "VACUUM"],
      ["execute", "ANALYZE"],
      ["all", "lookup"],
      ["execute", "REINDEX [[ad_items]]"],
    ]);
  });

  it("refuses ANALYZE and REINDEX of _ names and PocketBase collections", () => {
    const { app, calls } = fakeApp(true, ["posts"]);
    const schema = createSchemaSql(app);
    expect(() => schema.execute(analyze("_collections").allowAdmin())).toThrow(/cannot target _collections/);
    expect(calls).toEqual([]);
    expect(() => schema.execute(reindex("posts").allowAdmin())).toThrow(/cannot target posts: it is a PocketBase collection/);
    expect(calls.map((call) => call.run)).toEqual(["all"]);
  });

  it("refuses ALTER TABLE constraint changes without allowSchemaChange() or against a collection", () => {
    const { app, calls } = fakeApp(true, ["posts"]);
    const schema = createSchemaSql(app);
    expect(() => schema.execute(alterTable("ad_items").setNotNull("name"))).toThrow(new UnsafeWriteError("Schema statements run only after allowSchemaChange()"));
    expect(calls).toEqual([]);
    expect(() => schema.execute(alterTable("posts").addCheck(POSTS.title.ne(literal(""))).allowSchemaChange())).toThrow(/cannot target posts/);
    expect(() => schema.execute(alterTable("posts").dropConstraint("c").allowSchemaChange())).toThrow(UnsafeWriteError);
    expect(calls.map((call) => call.run)).toEqual(["all", "all"]);
  });

  it("fetches EXPLAIN QUERY PLAN and PRAGMA rows through one bound query, scanning nullable columns through the null helpers", () => {
    const { app, calls } = fakeApp(false, [], [{ id: 2, parent: 0, notused: 0, detail: "SCAN ad_items" }]);
    const schema = createSchemaSql(app);
    const plan = schema.fetch(explainQueryPlan(select(ITEMS.id).from(ITEMS).where(ITEMS.id.eq(4))).allowAdmin());
    expect(plan).toEqual([{ id: 2, parent: 0, notused: 0, detail: "SCAN ad_items" }]);
    expect(calls).toEqual([{ sql: "EXPLAIN QUERY PLAN SELECT [[ad_items.id]] AS [[id]] FROM {{ad_items}} WHERE [[ad_items.id]] = {:p0}", params: { p0: 4 }, run: "all" }]);
    const nulls = fakeApp(false, [], [{ cid: 0, name: "a", type: "", notnull: 0, dflt_value: null, pk: 0 }]);
    expect(createSchemaSql(nulls.app).fetch(pragmaRead("table_info", "ad_items").allowAdmin())).toEqual([{ cid: 0, name: "a", type: "", notnull: 0, dflt_value: null, pk: 0 }]);
    expect(() => schema.fetch(vacuum().allowAdmin() as never)).toThrow(PbQueryError);
    expect(() => schema.fetch(pragmaSet("user_version", 1).allowAdmin() as never)).toThrow(PbQueryError);
  });
});
