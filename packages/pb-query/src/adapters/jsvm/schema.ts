import { PbQueryError, UnsafeWriteError } from "../../ast/errors.js";
import { schemaTargets, type AdminNode, type ResultColumnNode, type SchemaStatementNode } from "../../ast/sql-schema.js";
import { compileSchema } from "../../compiler/sql-schema.js";
import type { AdminQuery, AdminStatement, SchemaStatement } from "../../dsl/sql-schema.js";
import { jsvmHelpers, scan, type JsvmDb, type JsvmDbxHelpers } from "./dbx.js";

/** The app createSchemaSql runs on: e.app or a txApp. */
export interface JsvmSchemaApp {
  db(): JsvmDb;
  isTransactional(): boolean;
}

/** The explicit execution entry of schema, administrative and transaction-control statements. */
export interface SchemaSql {
  /** Runs one opted-in statement after its guards; nothing runs when a guard refuses it. */
  execute(statement: SchemaStatement | AdminStatement): void;
  /** Runs one opted-in EXPLAIN, EXPLAIN QUERY PLAN or pragmaRead() after its guards and returns its typed rows. */
  fetch<R>(statement: AdminQuery<R>): R[];
}

const STATEMENT_KINDS: ReadonlySet<string> = new Set([
  "createTable",
  "alterTable",
  "createIndex",
  "createView",
  "createTrigger",
  "createVirtualTable",
  "drop",
  "attach",
  "detach",
  "vacuum",
  "analyze",
  "reindex",
  "explain",
  "pragma",
  "begin",
  "commit",
  "end",
  "rollback",
  "savepoint",
  "release",
  "rollbackTo",
]);
/** Statements that end or replace PocketBase's transaction, refused on every app. */
const TRANSACTION_ENDS: ReadonlySet<string> = new Set(["begin", "commit", "end", "rollback"]);
/** Statements scoped to one pooled connection: they run only on a txApp, whose connection is fixed. */
const CONNECTION_SCOPED: ReadonlySet<string> = new Set(["savepoint", "release", "rollbackTo", "attach", "detach"]);

function statementNode(statement: SchemaStatement | AdminStatement): SchemaStatementNode {
  const node = (statement as { readonly node?: Partial<SchemaStatementNode> } | undefined)?.node;
  const kind = (node?.statement as { readonly kind?: unknown } | undefined)?.kind;
  if (typeof kind !== "string" || !STATEMENT_KINDS.has(kind)) {
    throw new PbQueryError("createSchemaSql() takes a statement of createTable(), alterTable(), ..., vacuum(), pragmaRead(), savepoint(), ... from pb-query/sql");
  }
  return node as SchemaStatementNode;
}

/** The scan slot of a result column, like the dbx adapter's slots: nullable columns scan through the null* helpers. */
function slotOf(helpers: JsvmDbxHelpers, { type, nullable }: ResultColumnNode): unknown {
  switch (type) {
    case "INTEGER":
      return nullable === true ? helpers.nullInt() : 0;
    case "NUMERIC":
      return nullable === true ? helpers.nullFloat() : -0;
    case "TEXT":
      return nullable === true ? helpers.nullString() : "";
  }
}

/**
 * The names among targets that PocketBase owns: one bound SELECT that also resolves the table an index or trigger of
 * that name is on, matching a name starting with _ or listed in _collections, case-insensitively.
 */
function protectedTargets(app: JsvmSchemaApp, targets: readonly string[]): string[] {
  const params: Record<string, string> = {};
  const placeholders = targets.map((target, i) => {
    params[`t${i}`] = target;
    return `{:t${i}}`;
  });
  const names = placeholders.map((placeholder) => `SELECT ${placeholder} AS [[n]]`).join(" UNION ALL ");
  const sql =
    `SELECT [[n]] FROM (${names} UNION ALL SELECT [[tbl_name]] FROM [[sqlite_schema]] WHERE [[name]] COLLATE NOCASE IN (${placeholders.join(", ")})) ` +
    "WHERE substr([[n]], 1, 1) = '_' OR [[n]] COLLATE NOCASE IN (SELECT [[name]] FROM [[_collections]])";
  const rows = scan(jsvmHelpers({}), { shape: { n: "" } }, (out) => app.db().newQuery(sql).bind(params).all(out));
  return rows.map((row) => row["n"] as string);
}

/**
 * createSchemaSql(app): runs statements built with pb-query/sql on app (e.app or a txApp). DDL needs allowSchemaChange(),
 * administrative and transaction-control statements need allowAdmin(). BEGIN, COMMIT, END and ROLLBACK are always refused;
 * SAVEPOINT, RELEASE, ROLLBACK TO, ATTACH, DETACH and PRAGMA assignments run only on a transactional app. A target named
 * with a leading _ or one that is a PocketBase collection (or an index or trigger on one) is refused. Every refusal throws
 * UnsafeWriteError before the statement's SQL runs. One statement runs through app.db(); no transaction is opened or ended.
 */
export function createSchemaSql(app: JsvmSchemaApp): SchemaSql {
  const guarded = (statement: SchemaStatement | AdminStatement) => {
    const node = statementNode(statement);
    const compiled = compileSchema(node);
    if (compiled.kind === "ddl" && node.allowSchemaChange !== true) throw new UnsafeWriteError("Schema statements run only after allowSchemaChange()");
    if (compiled.kind !== "ddl" && node.allowAdmin !== true) throw new UnsafeWriteError("Administrative and transaction-control statements run only after allowAdmin()");
    const kind = node.statement.kind;
    if (TRANSACTION_ENDS.has(kind)) {
      throw new UnsafeWriteError(`${compiled.sql} is refused: PocketBase owns the transactions of its connections; use app.runInTransaction() and savepoint() inside it`);
    }
    const assignment = kind === "pragma" && (node.statement as AdminNode & { kind: "pragma" }).value !== undefined;
    if ((CONNECTION_SCOPED.has(kind) || assignment) && !app.isTransactional()) {
      throw new UnsafeWriteError(`${compiled.sql} is refused outside a transaction: it is scoped to one pooled connection, so run it on the txApp of app.runInTransaction()`);
    }
    const targets = schemaTargets(node.statement);
    const system = targets.find((target) => target.startsWith("_"));
    if (system !== undefined) throw new UnsafeWriteError(`Schema statements cannot target ${system}: names starting with _ belong to PocketBase`);
    const owned = targets.length === 0 ? [] : protectedTargets(app, targets);
    if (owned.length > 0) throw new UnsafeWriteError(`Schema statements cannot target ${owned[0]}: it is a PocketBase collection or system table; change collections through PocketBase`);
    return { node, compiled };
  };
  return Object.freeze({
    execute(statement: SchemaStatement | AdminStatement): void {
      const { compiled } = guarded(statement);
      app.db().newQuery(compiled.sql).bind(compiled.params).execute();
    },
    fetch<R>(statement: AdminQuery<R>): R[] {
      const { node, compiled } = guarded(statement);
      const columns = (node.statement as { readonly columns?: readonly ResultColumnNode[] }).columns;
      if (columns === undefined) throw new PbQueryError("createSchemaSql().fetch() takes explain(), explainQueryPlan() or pragmaRead(); run other statements with execute()");
      // DynamicModel refuses an empty shape, and a pragma without result columns (optimize, shrink_memory) returns no rows.
      if (columns.length === 0) {
        app.db().newQuery(compiled.sql).bind(compiled.params).execute();
        return [];
      }
      const helpers = jsvmHelpers({});
      const shape = Object.fromEntries(columns.map((column) => [column.name, slotOf(helpers, column)]));
      return scan(helpers, { shape }, (out) => app.db().newQuery(compiled.sql).bind(compiled.params).all(out)) as R[];
    },
  });
}
