import { describe, expectTypeOf, it } from "vitest";
import { f, table } from "../src/index.js";
import type { SchemaSql } from "../src/jsvm.js";
import {
  alterTable,
  analyze,
  attach,
  begin,
  commit,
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
  type AdminQuery,
  type AdminStatement,
  type ExplainPlanRow,
  type ExplainRow,
  type PragmaReadName,
  type PragmaReadRow,
  type PragmaSetName,
  type SchemaStatement,
} from "../src/sql.js";

/** A stand-in with the SchemaSql signatures: createSchemaSql(app) needs the JSVM globals at run time. */
const schema: SchemaSql = { execute: () => undefined, fetch: () => [] };

const ITEMS = table("ad_items", { id: f.number(), name: f.text(), qty: f.number() });
const LOG = table("ad_log", { v: f.number() });

describe("administrative statement types", () => {
  it("types ATTACH, DETACH, VACUUM, ANALYZE and REINDEX as statements execute() takes and fetch() refuses [cov:syntax.attach-stmt.attach] [cov:syntax.detach-stmt.detach] [cov:syntax.vacuum-stmt.vacuum] [cov:syntax.vacuum-stmt.schema] [cov:syntax.vacuum-stmt.into] [cov:syntax.analyze-stmt.all] [cov:syntax.analyze-stmt.schema] [cov:syntax.analyze-stmt.table-or-index] [cov:syntax.reindex-stmt.all] [cov:syntax.reindex-stmt.collation] [cov:syntax.reindex-stmt.table-or-index] [cov:syntax.reindex-stmt.expressions]", () => {
    expectTypeOf(attach(":memory:", "aux")).toEqualTypeOf<AdminStatement>();
    expectTypeOf(detach("aux").allowAdmin()).toEqualTypeOf<AdminStatement>();
    expectTypeOf(vacuum({ schema: "main", into: "x.db" })).toEqualTypeOf<AdminStatement>();
    expectTypeOf(analyze("t").schema("main")).toEqualTypeOf<AdminStatement>();
    expectTypeOf(reindex("NOCASE")).toHaveProperty("schema");
    expectTypeOf(schema.execute).toBeCallableWith(vacuum().allowAdmin());
    expectTypeOf(schema.execute).toBeCallableWith(analyze().allowAdmin());
    if (Math.random() > 2) {
      // @ts-expect-error: fetch() reads only statements with rows
      schema.fetch(vacuum().allowAdmin());
      // @ts-expect-error: analyze() alone has no schema()
      analyze().schema("main");
      // @ts-expect-error: VACUUM INTO takes a file name string
      vacuum({ into: 1 });
      // @ts-expect-error: administrative statements have no allowSchemaChange()
      attach("x", "aux").allowSchemaChange();
    }
  });

  it("types EXPLAIN and EXPLAIN QUERY PLAN rows over queries, writes and statements [cov:syntax.sql-stmt.explain] [cov:syntax.sql-stmt.explain-query-plan]", () => {
    const query = select(ITEMS.name).from(ITEMS);
    expectTypeOf(explain(query)).toEqualTypeOf<AdminQuery<ExplainRow>>();
    expectTypeOf(schema.fetch(explainQueryPlan(query).allowAdmin())).toEqualTypeOf<ExplainPlanRow[]>();
    expectTypeOf(schema.fetch(explain((w) => w.update(ITEMS).set({ qty: 1 }).where(ITEMS.id.eq(1))).allowAdmin())).toEqualTypeOf<ExplainRow[]>();
    expectTypeOf(schema.fetch(explain(createTable("t").column("a")).allowAdmin())[0]).toEqualTypeOf<ExplainRow | undefined>();
    expectTypeOf<ExplainRow["p4"]>().toEqualTypeOf<string | null>();
    expectTypeOf<ExplainPlanRow["detail"]>().toEqualTypeOf<string>();
    if (Math.random() > 2) {
      // @ts-expect-error: a correlated subquery cannot be explained alone
      explain(select(LOG.v).from(LOG).where(LOG.v.eq(ITEMS.qty)));
      // @ts-expect-error: explain() takes statements, not their compiled text
      explain({ sql: "SELECT 1", params: {} });
    }
  });

  it("types PRAGMA reads, calls, assignments and schema-qualified pragmas [cov:syntax.pragma-stmt.read] [cov:syntax.pragma-stmt.call] [cov:syntax.pragma-stmt.assign] [cov:syntax.pragma-stmt.schema-qualified] [cov:syntax.pragma-value.signed-number] [cov:syntax.pragma-value.name] [cov:syntax.pragma-value.signed-literal]", () => {
    expectTypeOf(schema.fetch(pragmaRead("user_version").allowAdmin())).toEqualTypeOf<{ user_version: number }[]>();
    expectTypeOf(schema.fetch(pragmaRead("user_version").schema("main").allowAdmin())).toEqualTypeOf<{ user_version: number }[]>();
    expectTypeOf(schema.fetch(pragmaRead("table_info", "ad_items").allowAdmin())).toEqualTypeOf<
      { cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number }[]
    >();
    expectTypeOf(schema.fetch(pragmaRead("wal_checkpoint", "PASSIVE").allowAdmin())).toEqualTypeOf<{ busy: number; log: number; checkpointed: number }[]>();
    expectTypeOf(pragmaRead("table_list")).toEqualTypeOf(pragmaRead("table_list", "ad_items"));
    expectTypeOf(schema.execute).toBeCallableWith(pragmaSet("synchronous", { keyword: "NORMAL" }).allowAdmin());
    expectTypeOf(schema.execute).toBeCallableWith(pragmaSet("cache_size", -32000).schema("main").allowAdmin());
    expectTypeOf(schema.execute).toBeCallableWith(pragmaSet("temp_store", "MEMORY").allowAdmin());
    if (Math.random() > 2) {
      // @ts-expect-error: table_info needs a table name
      pragmaRead("table_info");
      // @ts-expect-error: a setting pragma read takes no argument
      pragmaRead("user_version", "t");
      // @ts-expect-error: unknown pragma
      pragmaRead("bogus");
      // @ts-expect-error: checkpoint modes are PASSIVE, FULL, RESTART and TRUNCATE
      pragmaRead("wal_checkpoint", "SOMETIMES");
      // @ts-expect-error: writable_schema is not assigned through pb-query
      pragmaSet("writable_schema", 1);
      // @ts-expect-error: a pragma value is a number, boolean, string or keyword
      pragmaSet("cache_size", null);
      // @ts-expect-error: an assignment returns no rows
      schema.fetch(pragmaSet("user_version", 1).allowAdmin());
    }
  });

  it("types every pragmaRead() and pragmaSet() name [cov:pragma.analysis_limit.read] [cov:pragma.application_id.read] [cov:pragma.auto_vacuum.read] [cov:pragma.automatic_index.read] [cov:pragma.busy_timeout.read] [cov:pragma.cache_size.read] [cov:pragma.cache_spill.read] [cov:pragma.cell_size_check.read] [cov:pragma.checkpoint_fullfsync.read] [cov:pragma.collation_list.read] [cov:pragma.compile_options.read] [cov:pragma.count_changes.read] [cov:pragma.data_version.read] [cov:pragma.database_list.read] [cov:pragma.default_cache_size.read] [cov:pragma.defer_foreign_keys.read] [cov:pragma.empty_result_callbacks.read] [cov:pragma.encoding.read] [cov:pragma.foreign_key_check.read] [cov:pragma.foreign_key_list.read] [cov:pragma.foreign_keys.read] [cov:pragma.freelist_count.read] [cov:pragma.full_column_names.read] [cov:pragma.fullfsync.read] [cov:pragma.function_list.read] [cov:pragma.hard_heap_limit.read] [cov:pragma.incremental_vacuum.read] [cov:pragma.index_info.read] [cov:pragma.index_list.read] [cov:pragma.index_xinfo.read] [cov:pragma.integrity_check.read] [cov:pragma.journal_mode.read] [cov:pragma.journal_size_limit.read] [cov:pragma.legacy_alter_table.read] [cov:pragma.lock_proxy_file.read] [cov:pragma.locking_mode.read] [cov:pragma.max_page_count.read] [cov:pragma.mmap_size.read] [cov:pragma.module_list.read] [cov:pragma.optimize.read] [cov:pragma.page_count.read] [cov:pragma.page_size.read] [cov:pragma.pragma_list.read] [cov:pragma.query_only.read] [cov:pragma.quick_check.read] [cov:pragma.read_uncommitted.read] [cov:pragma.recursive_triggers.read] [cov:pragma.reverse_unordered_selects.read] [cov:pragma.schema_version.read] [cov:pragma.secure_delete.read] [cov:pragma.short_column_names.read] [cov:pragma.shrink_memory.read] [cov:pragma.soft_heap_limit.read] [cov:pragma.synchronous.read] [cov:pragma.table_info.read] [cov:pragma.table_list.read] [cov:pragma.table_xinfo.read] [cov:pragma.temp_store.read] [cov:pragma.temp_store_directory.read] [cov:pragma.threads.read] [cov:pragma.trusted_schema.read] [cov:pragma.user_version.read] [cov:pragma.wal_autocheckpoint.read] [cov:pragma.wal_checkpoint.read] [cov:pragma.analysis_limit.set] [cov:pragma.application_id.set] [cov:pragma.auto_vacuum.set] [cov:pragma.automatic_index.set] [cov:pragma.busy_timeout.set] [cov:pragma.cache_size.set] [cov:pragma.cache_spill.set] [cov:pragma.case_sensitive_like.set] [cov:pragma.cell_size_check.set] [cov:pragma.checkpoint_fullfsync.set] [cov:pragma.count_changes.set] [cov:pragma.default_cache_size.set] [cov:pragma.defer_foreign_keys.set] [cov:pragma.empty_result_callbacks.set] [cov:pragma.encoding.set] [cov:pragma.foreign_keys.set] [cov:pragma.full_column_names.set] [cov:pragma.fullfsync.set] [cov:pragma.hard_heap_limit.set] [cov:pragma.ignore_check_constraints.set] [cov:pragma.journal_mode.set] [cov:pragma.journal_size_limit.set] [cov:pragma.legacy_alter_table.set] [cov:pragma.locking_mode.set] [cov:pragma.max_page_count.set] [cov:pragma.mmap_size.set] [cov:pragma.optimize.set] [cov:pragma.page_size.set] [cov:pragma.query_only.set] [cov:pragma.read_uncommitted.set] [cov:pragma.recursive_triggers.set] [cov:pragma.reverse_unordered_selects.set] [cov:pragma.secure_delete.set] [cov:pragma.short_column_names.set] [cov:pragma.soft_heap_limit.set] [cov:pragma.synchronous.set] [cov:pragma.temp_store.set] [cov:pragma.temp_store_directory.set] [cov:pragma.threads.set] [cov:pragma.trusted_schema.set] [cov:pragma.user_version.set] [cov:pragma.wal_autocheckpoint.set]", () => {
    expectTypeOf<PragmaReadName>().toEqualTypeOf<"analysis_limit" | "application_id" | "auto_vacuum" | "automatic_index" | "busy_timeout" | "cache_size" | "cache_spill" | "cell_size_check" | "checkpoint_fullfsync" | "collation_list" | "compile_options" | "count_changes" | "data_version" | "database_list" | "default_cache_size" | "defer_foreign_keys" | "empty_result_callbacks" | "encoding" | "foreign_key_check" | "foreign_key_list" | "foreign_keys" | "freelist_count" | "full_column_names" | "fullfsync" | "function_list" | "hard_heap_limit" | "incremental_vacuum" | "index_info" | "index_list" | "index_xinfo" | "integrity_check" | "journal_mode" | "journal_size_limit" | "legacy_alter_table" | "lock_proxy_file" | "locking_mode" | "max_page_count" | "mmap_size" | "module_list" | "optimize" | "page_count" | "page_size" | "pragma_list" | "query_only" | "quick_check" | "read_uncommitted" | "recursive_triggers" | "reverse_unordered_selects" | "schema_version" | "secure_delete" | "short_column_names" | "shrink_memory" | "soft_heap_limit" | "synchronous" | "table_info" | "table_list" | "table_xinfo" | "temp_store" | "temp_store_directory" | "threads" | "trusted_schema" | "user_version" | "wal_autocheckpoint" | "wal_checkpoint">();
    expectTypeOf<PragmaSetName>().toEqualTypeOf<"analysis_limit" | "application_id" | "auto_vacuum" | "automatic_index" | "busy_timeout" | "cache_size" | "cache_spill" | "case_sensitive_like" | "cell_size_check" | "checkpoint_fullfsync" | "count_changes" | "default_cache_size" | "defer_foreign_keys" | "empty_result_callbacks" | "encoding" | "foreign_keys" | "full_column_names" | "fullfsync" | "hard_heap_limit" | "ignore_check_constraints" | "journal_mode" | "journal_size_limit" | "legacy_alter_table" | "locking_mode" | "max_page_count" | "mmap_size" | "optimize" | "page_size" | "query_only" | "read_uncommitted" | "recursive_triggers" | "reverse_unordered_selects" | "secure_delete" | "short_column_names" | "soft_heap_limit" | "synchronous" | "temp_store" | "temp_store_directory" | "threads" | "trusted_schema" | "user_version" | "wal_autocheckpoint">();
    expectTypeOf<PragmaReadRow<"foreign_key_list">["on_delete"]>().toEqualTypeOf<string>();
    expectTypeOf<PragmaReadRow<"index_info">["name"]>().toEqualTypeOf<string | null>();
    expectTypeOf<PragmaReadRow<"optimize">>().toEqualTypeOf<Record<never, never>>();
  });
});

describe("transaction-control statement types", () => {
  it("types BEGIN, COMMIT, END and ROLLBACK as statements [cov:syntax.begin-stmt.begin] [cov:syntax.begin-stmt.deferred] [cov:syntax.begin-stmt.immediate] [cov:syntax.begin-stmt.exclusive] [cov:syntax.commit-stmt.commit] [cov:syntax.commit-stmt.end] [cov:syntax.rollback-stmt.rollback]", () => {
    expectTypeOf(begin()).toEqualTypeOf<AdminStatement>();
    expectTypeOf(begin("exclusive")).toEqualTypeOf<AdminStatement>();
    expectTypeOf(begin("deferred")).toEqualTypeOf<AdminStatement>();
    expectTypeOf(begin("immediate")).toEqualTypeOf<AdminStatement>();
    expectTypeOf(commit()).toEqualTypeOf<AdminStatement>();
    expectTypeOf(end()).toEqualTypeOf<AdminStatement>();
    expectTypeOf(rollback()).toEqualTypeOf<AdminStatement>();
    if (Math.random() > 2) {
      // @ts-expect-error: BEGIN modes are deferred, immediate and exclusive
      begin("exclusively");
    }
  });

  it("types SAVEPOINT, RELEASE and ROLLBACK TO by savepoint name [cov:syntax.savepoint-stmt.savepoint] [cov:syntax.release-stmt.release] [cov:syntax.rollback-stmt.to-savepoint]", () => {
    expectTypeOf(savepoint).toEqualTypeOf<(name: string) => AdminStatement>();
    expectTypeOf(release).toEqualTypeOf<(name: string) => AdminStatement>();
    expectTypeOf(rollbackTo).toEqualTypeOf<(name: string) => AdminStatement>();
    if (Math.random() > 2) {
      // @ts-expect-error: a savepoint needs a name
      savepoint();
    }
  });
});

describe("ALTER TABLE constraint types", () => {
  it("types ADD CHECK over the table's own columns, DROP CONSTRAINT and ALTER COLUMN SET/DROP NOT NULL as DDL [cov:syntax.alter-table-stmt.add-constraint-check] [cov:syntax.alter-table-stmt.drop-constraint] [cov:syntax.alter-table-stmt.alter-column-set-not-null] [cov:syntax.alter-table-stmt.alter-column-drop-not-null]", () => {
    expectTypeOf(alterTable("ad_items").addCheck(ITEMS.qty.gte(literal(0)), { name: "c" })).toEqualTypeOf<SchemaStatement>();
    expectTypeOf(alterTable("ad_items").dropConstraint("c")).toEqualTypeOf<SchemaStatement>();
    expectTypeOf(alterTable("ad_items").setNotNull("name").allowSchemaChange()).toEqualTypeOf<SchemaStatement>();
    expectTypeOf(alterTable("ad_items").dropNotNull("name")).toEqualTypeOf<SchemaStatement>();
    if (Math.random() > 2) {
      // @ts-expect-error: CHECK reads only the altered table's columns
      alterTable("ad_items").addCheck(LOG.v.gt(literal(0)));
      // @ts-expect-error: DDL has no allowAdmin()
      alterTable("ad_items").setNotNull("name").allowAdmin();
    }
  });
});
