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
type Outcome = { rows: unknown } | { error: string };
type Pair = { dsl: Outcome; hand: Outcome };

const ok = { rows: null };
const errorOf = (outcome: unknown) => (outcome as { error?: string }).error;
const refusedEnd = (sql: string) => `${sql} is refused: PocketBase owns the transactions of its connections; use app.runInTransaction() and savepoint() inside it`;

describe("administrative and transaction-control statements through createSchemaSql on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  const results: Record<string, Record<string, unknown>> = {};

  const route = async (name: string): Promise<Record<string, unknown>> => {
    const response = await fetch(`${server.url}/api/pb-query-test/sql-admin/${name}/-`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["error"]).toBeUndefined();
    return body;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-admin-hooks-"));
    await bundleHooks(join(hooksSource, "sql-admin.ts"), "esbuild", join(bundleDir, "sql-admin.js"));
    await copyFile(join(hooksSource, "sql-admin-routes.pb.js"), join(bundleDir, "sql-admin-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });
    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "ad_posts",
      type: "base",
      fields: [{ name: "title", type: "text" }],
      indexes: ["CREATE INDEX idx_ad_posts_title ON ad_posts (title)"],
    });
    for (const name of ["guards", "admin", "reads", "sets", "transaction", "alter"]) results[name] = await route(name);
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("runs ANALYZE, REINDEX and VACUUM outside a transaction like the hand-written statements [cov:syntax.analyze-stmt.all] [cov:syntax.analyze-stmt.schema] [cov:syntax.analyze-stmt.table-or-index] [cov:syntax.reindex-stmt.all] [cov:syntax.reindex-stmt.collation] [cov:syntax.reindex-stmt.table-or-index] [cov:syntax.reindex-stmt.expressions] [cov:syntax.vacuum-stmt.vacuum] [cov:syntax.vacuum-stmt.schema] [cov:syntax.vacuum-stmt.into]", () => {
    const admin = results["admin"] as Record<string, unknown>;
    expect(admin["statements"]).toEqual(Array.from({ length: 10 }, () => ({ dsl: ok, hand: ok })));
    expect(admin["stats"]).toEqual([
      { tbl: "ad_items", idx: "ad_items_lower" },
      { tbl: "ad_items", idx: "ad_items_qty" },
    ]);
    expect(admin["items"]).toEqual([
      { id: 1, qty: 1 },
      { id: 2, qty: 2 },
      { id: 3, qty: 3 },
    ]);
  });

  it("reads EXPLAIN and EXPLAIN QUERY PLAN rows of queries and writes as the hand-written EXPLAIN returns them [cov:syntax.sql-stmt.explain] [cov:syntax.sql-stmt.explain-query-plan]", () => {
    const admin = results["admin"] as Record<string, Pair>;
    for (const name of ["plan", "program", "writePlan"]) {
      const pair = admin[name] as Pair;
      expect(pair.dsl).toEqual(pair.hand);
      expect(((pair.dsl as { rows: Row[] }).rows ?? []).length).toBeGreaterThan(0);
    }
    expect((admin["writePlan"]?.dsl as { rows: Row[] }).rows[0]?.["detail"]).toBe("SEARCH ad_items USING INDEX ad_items_qty (qty=?)");
    expect((admin["program"]?.dsl as { rows: Row[] }).rows[0]).toMatchObject({ addr: 0, opcode: "Init", p4: null, comment: null });
  });

  it("reads every pragma in statement form, typed rows equal to the hand-written PRAGMA, a table name argument included [cov:syntax.pragma-stmt.read] [cov:syntax.pragma-stmt.call] [cov:pragma.analysis_limit.read] [cov:pragma.application_id.read] [cov:pragma.auto_vacuum.read] [cov:pragma.automatic_index.read] [cov:pragma.busy_timeout.read] [cov:pragma.cache_size.read] [cov:pragma.cache_spill.read] [cov:pragma.cell_size_check.read] [cov:pragma.checkpoint_fullfsync.read] [cov:pragma.collation_list.read] [cov:pragma.compile_options.read] [cov:pragma.count_changes.read] [cov:pragma.data_version.read] [cov:pragma.database_list.read] [cov:pragma.default_cache_size.read] [cov:pragma.defer_foreign_keys.read] [cov:pragma.empty_result_callbacks.read] [cov:pragma.encoding.read] [cov:pragma.foreign_key_check.read] [cov:pragma.foreign_key_list.read] [cov:pragma.foreign_keys.read] [cov:pragma.freelist_count.read] [cov:pragma.full_column_names.read] [cov:pragma.fullfsync.read] [cov:pragma.function_list.read] [cov:pragma.hard_heap_limit.read] [cov:pragma.incremental_vacuum.read] [cov:pragma.index_info.read] [cov:pragma.index_list.read] [cov:pragma.index_xinfo.read] [cov:pragma.integrity_check.read] [cov:pragma.journal_mode.read] [cov:pragma.journal_size_limit.read] [cov:pragma.legacy_alter_table.read] [cov:pragma.lock_proxy_file.read] [cov:pragma.locking_mode.read] [cov:pragma.max_page_count.read] [cov:pragma.mmap_size.read] [cov:pragma.module_list.read] [cov:pragma.optimize.read] [cov:pragma.page_count.read] [cov:pragma.page_size.read] [cov:pragma.pragma_list.read] [cov:pragma.query_only.read] [cov:pragma.quick_check.read] [cov:pragma.read_uncommitted.read] [cov:pragma.recursive_triggers.read] [cov:pragma.reverse_unordered_selects.read] [cov:pragma.schema_version.read] [cov:pragma.secure_delete.read] [cov:pragma.short_column_names.read] [cov:pragma.shrink_memory.read] [cov:pragma.soft_heap_limit.read] [cov:pragma.synchronous.read] [cov:pragma.table_info.read] [cov:pragma.table_list.read] [cov:pragma.table_xinfo.read] [cov:pragma.temp_store.read] [cov:pragma.temp_store_directory.read] [cov:pragma.threads.read] [cov:pragma.trusted_schema.read] [cov:pragma.user_version.read] [cov:pragma.wal_autocheckpoint.read] [cov:pragma.wal_checkpoint.read]", () => {
    const reads = results["reads"] as Record<string, Pair>;
    expect(Object.keys(reads)).toHaveLength(65);
    for (const [name, pair] of Object.entries(reads)) {
      expect({ name, dsl: pair.dsl }).toEqual({ name, dsl: pair.hand });
      expect({ name, rows: "rows" in pair.dsl }).toEqual({ name, rows: true });
    }
    expect((reads["table_info"]?.dsl as { rows: Row[] }).rows.map((row) => row["name"])).toEqual(["id", "name", "qty"]);
    expect((reads["foreign_key_list"]?.dsl as { rows: Row[] }).rows).toEqual([
      { id: 0, seq: 0, table: "ad_items", from: "item", to: "id", on_update: "NO ACTION", on_delete: "CASCADE", match: "NONE" },
    ]);
    expect((reads["user_version"]?.dsl as { rows: Row[] }).rows).toEqual([{ user_version: 0 }]);
    expect((reads["wal_checkpoint"]?.dsl as { rows: Row[] }).rows[0]).toMatchObject({ busy: 0 });
  });

  it("reads a schema-qualified pragma [cov:syntax.pragma-stmt.schema-qualified]", () => {
    const pair = (results["reads"] as Record<string, Pair>)["schemaQualified"] as Pair;
    expect(pair.dsl).toEqual(pair.hand);
    expect(pair.dsl).toEqual({ rows: [{ user_version: 0 }] });
  });

  it("assigns every pragma inside a transaction like the hand-written assignment, with signed numbers, names, literals and a schema prefix taking effect [cov:syntax.pragma-stmt.assign] [cov:syntax.pragma-value.signed-number] [cov:syntax.pragma-value.name] [cov:syntax.pragma-value.signed-literal] [cov:pragma.analysis_limit.set] [cov:pragma.application_id.set] [cov:pragma.auto_vacuum.set] [cov:pragma.automatic_index.set] [cov:pragma.busy_timeout.set] [cov:pragma.cache_size.set] [cov:pragma.cache_spill.set] [cov:pragma.case_sensitive_like.set] [cov:pragma.cell_size_check.set] [cov:pragma.checkpoint_fullfsync.set] [cov:pragma.count_changes.set] [cov:pragma.default_cache_size.set] [cov:pragma.defer_foreign_keys.set] [cov:pragma.empty_result_callbacks.set] [cov:pragma.encoding.set] [cov:pragma.foreign_keys.set] [cov:pragma.full_column_names.set] [cov:pragma.fullfsync.set] [cov:pragma.hard_heap_limit.set] [cov:pragma.ignore_check_constraints.set] [cov:pragma.journal_mode.set] [cov:pragma.journal_size_limit.set] [cov:pragma.legacy_alter_table.set] [cov:pragma.locking_mode.set] [cov:pragma.max_page_count.set] [cov:pragma.mmap_size.set] [cov:pragma.optimize.set] [cov:pragma.page_size.set] [cov:pragma.query_only.set] [cov:pragma.read_uncommitted.set] [cov:pragma.recursive_triggers.set] [cov:pragma.reverse_unordered_selects.set] [cov:pragma.secure_delete.set] [cov:pragma.short_column_names.set] [cov:pragma.soft_heap_limit.set] [cov:pragma.temp_store.set] [cov:pragma.temp_store_directory.set] [cov:pragma.threads.set] [cov:pragma.trusted_schema.set] [cov:pragma.user_version.set] [cov:pragma.wal_autocheckpoint.set]", () => {
    const sets = results["sets"] as Record<string, { value: unknown; dsl: Outcome; hand: Outcome }>;
    expect(Object.keys(sets)).toHaveLength(43);
    for (const [name, set] of Object.entries(sets)) {
      if (name === "effects" || name === "synchronous") continue;
      expect({ name, dsl: set.dsl, hand: set.hand }).toEqual({ name, dsl: ok, hand: ok });
    }
    expect(sets["effects"]).toEqual({
      signedNumber: [ok, [{ cache_size: -3000 }]],
      signedNumberHand: [ok, [{ cache_size: -3100 }]],
      restore: ok,
      schemaQualified: [ok, [{ user_version: 7 }]],
      schemaQualifiedHand: [ok, [{ user_version: 8 }]],
      userVersionRestore: ok,
      name: [ok, [{ locking_mode: "normal" }]],
      nameHand: [ok, [{ locking_mode: "normal" }]],
      literal: [ok, [{ encoding: "UTF-8" }]],
      literalHand: [ok, [{ encoding: "UTF-8" }]],
    });
  });

  it("surfaces SQLite's refusal to change synchronous inside a transaction, the only context createSchemaSql assigns pragmas in [cov:pragma.synchronous.set]", () => {
    const synchronous = (results["sets"] as Record<string, { dsl: Outcome; hand: Outcome }>)["synchronous"];
    expect(synchronous?.dsl).toEqual(synchronous?.hand);
    expect(errorOf(synchronous?.dsl)).toMatch(/Safety level may not be changed inside a transaction/);
  });

  it("runs SAVEPOINT, ROLLBACK TO and RELEASE inside runInTransaction like the hand-written ones, and the outer transaction commits [cov:syntax.savepoint-stmt.savepoint] [cov:syntax.release-stmt.release] [cov:syntax.rollback-stmt.to-savepoint]", () => {
    const transaction = results["transaction"] as Record<string, unknown>;
    const inside = transaction["inside"] as Record<string, unknown>;
    expect(transaction["outer"]).toEqual(ok);
    expect(inside["transactional"]).toBe(true);
    expect(inside["dsl"]).toEqual(inside["hand"]);
    expect(inside["dsl"]).toEqual(Array.from({ length: 7 }, () => ok));
    expect(transaction["items"]).toEqual([
      { id: 10, name: "outer" },
      { id: 12, name: "kept" },
    ]);
    expect(transaction["handRows"]).toEqual([{ id: 12, name: "kept" }]);
  });

  it("attaches and detaches a database inside runInTransaction like the hand-written ATTACH and DETACH [cov:syntax.attach-stmt.attach] [cov:syntax.detach-stmt.detach]", () => {
    const inside = (results["transaction"] as Record<string, unknown>)["inside"] as Record<string, Record<string, unknown[]>>;
    expect(inside["attached"]?.["dsl"]).toEqual([ok, ["main", "temp", "ad_aux"], ok, ["main", "temp"]]);
    expect(inside["attached"]?.["hand"]).toEqual([ok, ["main", "temp", "ad_haux"], ok, ["main", "temp"]]);
  });

  it("refuses BEGIN, COMMIT, END and ROLLBACK inside runInTransaction, which still commits, and VACUUM there fails with SQLite's error [cov:syntax.begin-stmt.begin] [cov:syntax.begin-stmt.deferred] [cov:syntax.begin-stmt.immediate] [cov:syntax.begin-stmt.exclusive] [cov:syntax.commit-stmt.commit] [cov:syntax.commit-stmt.end] [cov:syntax.rollback-stmt.rollback]", () => {
    const transaction = results["transaction"] as Record<string, unknown>;
    const inside = transaction["inside"] as Record<string, unknown>;
    expect((inside["ends"] as Outcome[]).map(errorOf)).toEqual(["BEGIN", "BEGIN DEFERRED", "BEGIN IMMEDIATE", "BEGIN EXCLUSIVE", "COMMIT", "END", "ROLLBACK"].map(refusedEnd));
    expect(errorOf(inside["vacuumInside"])).toMatch(/cannot VACUUM from within a transaction/);
    expect(transaction["outer"]).toEqual(ok);
    expect((transaction["items"] as Row[]).map((row) => row["id"])).toEqual([10, 12]);
  });

  it("refuses a missing allowAdmin(), transaction ends, connection-scoped statements outside a transaction, collections and _ names before running them", () => {
    const guards = results["guards"] as Record<string, unknown>;
    expect(guards["transactional"]).toBe(false);
    expect(errorOf(guards["noOptIn"])).toBe("Administrative and transaction-control statements run only after allowAdmin()");
    expect(errorOf(guards["noOptInFetch"])).toBe("Administrative and transaction-control statements run only after allowAdmin()");
    expect((guards["ends"] as Outcome[]).map(errorOf)).toEqual(["BEGIN", "COMMIT", "END", "ROLLBACK"].map(refusedEnd));
    for (const outcome of guards["outside"] as Outcome[]) expect(errorOf(outcome)).toMatch(/is refused outside a transaction: it is scoped to one pooled connection/);
    expect(errorOf(guards["collection"])).toMatch(/cannot target ad_posts: it is a PocketBase collection/);
    expect(errorOf(guards["collectionIndex"])).toMatch(/cannot target ad_posts/);
    expect(errorOf(guards["system"])).toMatch(/cannot target _collections/);
    expect(guards["statsUnchanged"]).toBe(true);
  });

  it("adds and drops CHECK constraints and sets and drops NOT NULL, leaving the schema text and NOT NULL flags of the hand-written ALTER TABLE [cov:syntax.alter-table-stmt.add-constraint-check] [cov:syntax.alter-table-stmt.drop-constraint] [cov:syntax.alter-table-stmt.alter-column-set-not-null] [cov:syntax.alter-table-stmt.alter-column-drop-not-null]", () => {
    const alter = results["alter"] as Record<string, Record<string, unknown>>;
    const normalized = (text: unknown) => String(text).replace(/[`"]/g, "").replace(/\bah_alter\b/g, "ad_alter");
    expect(alter["added"]).toEqual({ dsl: [ok, ok, ok, ok], hand: [ok, ok, ok, ok] });
    expect(normalized(alter["afterAdd"]?.["dsl"])).toBe(normalized(alter["afterAdd"]?.["hand"]));
    expect(normalized(alter["afterAdd"]?.["dsl"])).toBe("CREATE TABLE ad_alter (a INTEGER NOT NULL, b TEXT, CONSTRAINT ad_alter_ck CHECK (ad_alter.a >= 0), CHECK (ad_alter.a < 100))");
    expect(alter["afterAdd"]?.["dslColumns"]).toEqual(alter["afterAdd"]?.["handColumns"]);
    expect(alter["afterAdd"]?.["dslColumns"]).toEqual([
      { name: "a", notnull: 1 },
      { name: "b", notnull: 0 },
    ]);
    const enforced = alter["enforced"] as Record<"dsl" | "hand", Outcome[]>;
    expect(enforced.dsl.map((outcome) => normalized(errorOf(outcome) ?? "ok"))).toEqual(enforced.hand.map((outcome) => normalized(errorOf(outcome) ?? "ok")));
    expect(errorOf(enforced.dsl[0])).toMatch(/CHECK constraint failed: ad_alter_ck/);
    expect(alter["dropped"]).toEqual({ dsl: ok, hand: ok });
    expect(normalized(alter["afterDrop"]?.["dsl"])).toBe(normalized(alter["afterDrop"]?.["hand"]));
    expect(normalized(alter["afterDrop"]?.["dsl"])).not.toContain("ad_alter_ck");
  });

  it("refuses ALTER TABLE constraint changes without allowSchemaChange() or against a collection, leaving both tables unchanged", () => {
    const alter = results["alter"] as Record<string, Record<string, unknown>>;
    expect(errorOf(alter["refused"]?.["noOptIn"])).toBe("Schema statements run only after allowSchemaChange()");
    expect(errorOf(alter["refused"]?.["collection"])).toMatch(/cannot target ad_posts/);
    expect(errorOf(alter["refused"]?.["collectionNotNull"])).toMatch(/cannot target ad_posts/);
    expect(alter["afterRefused"]?.["dsl"]).toBe(alter["afterDrop"]?.["dsl"]);
    expect(String(alter["afterRefused"]?.["posts"])).not.toContain("CHECK");
  });
});
