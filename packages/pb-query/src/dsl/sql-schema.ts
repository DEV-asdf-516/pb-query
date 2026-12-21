import { PbQueryError } from "../ast/errors.js";
import type {
  AdminNode,
  AlterActionNode,
  ColumnConstraintNode,
  ColumnDefNode,
  ConflictAction,
  CreateTableNode,
  CreateTriggerNode,
  DdlCollation,
  DdlNode,
  Deferrable,
  DropObject,
  ExplainedNode,
  ForeignKeyAction,
  ForeignKeyNode,
  IndexedColumnNode,
  ModuleArgNode,
  PragmaValueNode,
  RaiseAction,
  RaiseNode,
  SchemaName,
  SchemaStatementNode,
  ResultColumnNode,
  TableConstraintNode,
  TransactionControlNode,
  TransactionMode,
  TriggerEvent,
  TriggerStatementNode,
  TriggerTiming,
} from "../ast/sql-schema.js";
import type { FieldNode } from "../ast/nodes.js";
import type { ExprNode, LiteralNode, SqlConditionNode, SqlQueryNode, WriteNode } from "../ast/sql.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { META, type AnyTable } from "../schema/tables.js";
import type { SqlCondition } from "./conditions.js";
import type { AliasOf } from "./record.js";
import { isExprNode, literal, type ExprInfo, type LiteralInput, type SqlExpr } from "./sql-expr.js";
import { createWriteStart, type InsertSelectRow, type SetCheck, type SetRow, type SqlWriteStart, type WriteRuntime } from "./sql-write.js";
import type { CompiledSql, SelectOf } from "./sql.js";
import { pragmaTable, TABLE_FUNCTION, type AnyTableFunction, type PragmaTables, type TableFunctionCall } from "./table-functions.js";
import { alias, type Aliased } from "./tables.js";

/** A schema statement: compile-only; createSchemaSql(app).execute() runs it after allowSchemaChange(). */
export interface SchemaStatement {
  readonly node: SchemaStatementNode;
  compile(): CompiledSql;
  /** Opts in to running this statement through createSchemaSql(app).execute(). */
  allowSchemaChange(): SchemaStatement;
}

/** What the compiler injects: rendering, and the checks that run when a builder step takes a condition, query or write. */
export interface SchemaCompiler {
  compile(node: SchemaStatementNode): CompiledSql;
  /** Throws when the condition would bind a value. */
  condition(node: SqlConditionNode, where: string): void;
  /** Throws when the expression would bind a value; it renders its columns without the table name. */
  expression(node: ExprNode, where: string): void;
  /** Throws when the query would bind a value (unless bound is true) or returns a BLOB column. */
  query(node: SqlQueryNode, where: string, bound: boolean): void;
  /** Throws when the write would bind a value or fails a write guard. */
  write(node: WriteNode): void;
}

type Columns<T> = Exclude<keyof T, typeof META> & string;

export interface ForeignKeyOptions {
  readonly columns?: readonly string[];
  readonly onDelete?: ForeignKeyAction;
  readonly onUpdate?: ForeignKeyAction;
  readonly match?: string;
  readonly deferrable?: Deferrable;
}

/** REFERENCES table [(columns)] with its actions. */
export interface References extends ForeignKeyOptions {
  readonly table: string;
}

type Named = { readonly name?: string };

/** Column constraints of column()/addColumn(); CHECK reads columns of the table N through a table() declaration of it. */
export interface ColumnOptions<N extends string = string> {
  readonly primaryKey?: true | (Named & { readonly order?: "asc" | "desc"; readonly conflict?: ConflictAction; readonly autoincrement?: boolean });
  readonly notNull?: true | (Named & { readonly conflict?: ConflictAction });
  readonly null?: true;
  readonly unique?: true | (Named & { readonly conflict?: ConflictAction });
  readonly check?: SqlCondition<N> | (Named & { readonly condition: SqlCondition<N> });
  /** DEFAULT: a literal value written into the SQL text, or DEFAULT (expr) for an expression over no column. */
  readonly default?: LiteralInput | SqlExpr<ExprInfo<unknown, boolean, never, string>>;
  /** GENERATED ALWAYS AS (expr) VIRTUAL, or STORED with { as, stored: true }; the expression reads the table's columns. */
  readonly generated?: SqlExpr<ExprInfo<unknown, boolean, N, string>> | (Named & { readonly as: SqlExpr<ExprInfo<unknown, boolean, N, string>>; readonly stored?: boolean });
  readonly collate?: DdlCollation;
  readonly references?: References & Named;
}

export interface CreateTable<N extends string> extends SchemaStatement {
  schema(name: string): CreateTable<N>;
  temp(): CreateTable<N>;
  ifNotExists(): CreateTable<N>;
  column(name: string, type?: string | null, options?: ColumnOptions<N>): CreateTable<N>;
  primaryKey(columns: readonly [string, ...string[]], options?: Named & { readonly conflict?: ConflictAction; readonly autoincrement?: boolean }): CreateTable<N>;
  unique(columns: readonly [string, ...string[]], options?: Named & { readonly conflict?: ConflictAction }): CreateTable<N>;
  check<X extends N = never>(condition: SqlCondition<X>, options?: Named): CreateTable<N>;
  foreignKey(columns: readonly [string, ...string[]], references: References, options?: Named): CreateTable<N>;
  strict(): CreateTable<N>;
  withoutRowid(): CreateTable<N>;
  /** CREATE TABLE ... AS SELECT: the columns come from the query, which may bind values. */
  as(query: SelectOf<unknown, never>): SchemaStatement;
}

export interface AlterTable<N extends string> {
  schema(name: string): AlterTable<N>;
  renameTo(name: string): SchemaStatement;
  renameColumn(from: string, to: string): SchemaStatement;
  addColumn(name: string, type?: string | null, options?: ColumnOptions<N>): SchemaStatement;
  dropColumn(name: string): SchemaStatement;
  /** ADD [CONSTRAINT name] CHECK (condition) over the table's own columns, with literal() values. */
  addCheck<X extends N = never>(condition: SqlCondition<X>, options?: Named): SchemaStatement;
  dropConstraint(name: string): SchemaStatement;
  /** ALTER COLUMN column SET NOT NULL. */
  setNotNull(column: string): SchemaStatement;
  /** ALTER COLUMN column DROP NOT NULL. */
  dropNotNull(column: string): SchemaStatement;
}

/** An indexed column: its name, or the name with a collation and order. */
export type IndexColumn<T> =
  | Columns<T>
  | ((
      | { readonly column: Columns<T> }
      /** An expression index over the table's columns, with literal() values. */
      | { readonly expr: SqlExpr<ExprInfo<unknown, boolean, AliasOf<T>, string>> }
    ) & { readonly collate?: DdlCollation; readonly order?: "asc" | "desc" });

export interface CreateIndexStart {
  schema(name: string): CreateIndexStart;
  unique(): CreateIndexStart;
  ifNotExists(): CreateIndexStart;
  on<T extends AnyTable>(table: T, ...columns: [IndexColumn<T>, ...IndexColumn<T>[]]): CreateIndex<T>;
}

export interface CreateIndex<T extends AnyTable> extends SchemaStatement {
  /** A partial index: WHERE over the table's columns, with literal() values. */
  where<X extends AliasOf<T> = never>(condition: SqlCondition<X>): CreateIndex<T>;
}

export interface CreateViewStart {
  schema(name: string): CreateViewStart;
  temp(): CreateViewStart;
  ifNotExists(): CreateViewStart;
  columns(...names: [string, ...string[]]): CreateViewStart;
  /** The view's query; it cannot bind values, so values in it are literal(). */
  as(query: { readonly node: SqlQueryNode; readonly outer?: { readonly tables: never } }): SchemaStatement;
}

declare const TRIGGER_WRITE: unique symbol;
declare const OUTER: unique symbol;
const RAISE: unique symbol = Symbol("pb-query.raise");

/** An INSERT, UPDATE or DELETE built from a trigger body's writes. */
export interface TriggerWrite {
  readonly [TRIGGER_WRITE]?: true;
  compile(): CompiledSql;
}

export interface TriggerUpdate<T, S extends string> extends TriggerWrite {
  set<const V extends SetRow<T>>(values: V & SetCheck<T, V, S>): TriggerUpdate<T, S>;
  where(condition: SqlCondition<S>): TriggerUpdate<T, S>;
  allRows(): TriggerUpdate<T, S>;
}

export interface TriggerUpdateStep<T, S extends string> {
  set<const V extends SetRow<T>>(values: V & SetCheck<T, V, S>): TriggerUpdate<T, S>;
}

export interface TriggerDelete<S extends string> extends TriggerWrite {
  where(condition: SqlCondition<S>): TriggerDelete<S>;
  allRows(): TriggerDelete<S>;
}

export interface TriggerInsertStep<T, S extends string> {
  values<const V extends SetRow<T>>(rows: (V & SetCheck<T, V, S>) | readonly (V & SetCheck<T, V, S>)[]): TriggerWrite;
  select<F extends S = never>(query: SelectOf<InsertSelectRow<T>, F>): TriggerWrite;
  defaultValues(): TriggerWrite;
}

/** The writes of a trigger body: their values and conditions may read the trigger's new/old row. */
export interface TriggerWrites<R extends string> {
  insertInto<T extends AnyTable>(table: T): TriggerInsertStep<T, R>;
  insertOr<T extends AnyTable>(mode: ConflictAction, table: T): TriggerInsertStep<T, R>;
  replaceInto<T extends AnyTable>(table: T): TriggerInsertStep<T, R>;
  update<T extends AnyTable>(table: T): TriggerUpdateStep<T, AliasOf<T> | R>;
  /** UPDATE OR <mode>: the same step as update(). */
  updateOr<T extends AnyTable>(mode: ConflictAction, table: T): TriggerUpdateStep<T, AliasOf<T> | R>;
  deleteFrom<T extends AnyTable>(table: T): TriggerDelete<AliasOf<T> | R>;
}

/** raise(): SELECT RAISE(...) [WHERE condition]; a statement of a trigger body only. */
export interface RaiseStatement<F extends string = never> {
  readonly [RAISE]: RaiseNode;
  readonly [OUTER]?: F;
  when<X extends string = never>(condition: SqlCondition<X>): RaiseStatement<F | X>;
}

/** The trigger's row aliases: new for INSERT and UPDATE, old for UPDATE and DELETE. */
export type RowAliases<E extends TriggerEvent> = (E extends "insert" | "update" ? "new" : never) | (E extends "update" | "delete" ? "old" : never);

/** The new and old rows of a trigger on T, typed like T. */
export type TriggerRows<T extends AnyTable, E extends TriggerEvent> = (E extends "insert" | "update" ? { readonly new: Aliased<T, "new"> } : unknown) &
  (E extends "update" | "delete" ? { readonly old: Aliased<T, "old"> } : unknown);

/** A trigger body statement: a write of the body's writes, a SELECT or raise(), reading the trigger's rows R. */
export type TriggerStatement<R extends string> = TriggerWrite | SelectOf<unknown, R> | RaiseStatement<R>;

export interface CreateTriggerOn<T extends AnyTable, E extends TriggerEvent> {
  /** UPDATE OF columns; UPDATE triggers only. */
  of(...columns: E extends "update" ? [Columns<T>, ...Columns<T>[]] : never): CreateTriggerOn<T, E>;
  forEachRow(): CreateTriggerOn<T, E>;
  when<X extends RowAliases<E> = never>(condition: (rows: TriggerRows<T, E>) => SqlCondition<X>): CreateTriggerOn<T, E>;
  /** BEGIN ... END: INSERT, UPDATE and DELETE from the given writes, SELECT and raise(), none binding a value. */
  begin(body: (rows: TriggerRows<T, E> & TriggerWrites<RowAliases<E>>) => readonly [TriggerStatement<RowAliases<E>>, ...TriggerStatement<RowAliases<E>>[]]): SchemaStatement;
}

export interface CreateTriggerEvent<E extends TriggerEvent> {
  on<T extends AnyTable>(table: T): CreateTriggerOn<T, E>;
}

export interface CreateTriggerStart {
  schema(name: string): CreateTriggerStart;
  temp(): CreateTriggerStart;
  ifNotExists(): CreateTriggerStart;
  before<E extends TriggerEvent>(event: E): CreateTriggerEvent<E>;
  after<E extends TriggerEvent>(event: E): CreateTriggerEvent<E>;
  insteadOf<E extends TriggerEvent>(event: E): CreateTriggerEvent<E>;
}

/** A module argument: a column name, or [option, value] for option = 'value'. */
export type ModuleArg = string | readonly [option: string, value: LiteralInput];

const MODULE_SPEC: unique symbol = Symbol("pb-query.moduleSpec");

/** A module and its arguments, built by fts5(), fts5vocab(), rtree() or geopoly() of pb-query/sql. */
export interface ModuleSpec<M extends string = string> {
  readonly [MODULE_SPEC]: { readonly module: M; readonly args: readonly ModuleArgNode[] };
}

export interface CreateVirtualTableStart {
  schema(name: string): CreateVirtualTableStart;
  ifNotExists(): CreateVirtualTableStart;
  using(module: string, ...args: ModuleArg[]): SchemaStatement;
  /** USING the module and arguments of a module spec. */
  using(spec: ModuleSpec): SchemaStatement;
}

export interface DropStatement extends SchemaStatement {
  schema(name: string): DropStatement;
  ifExists(): DropStatement;
}

/** An administrative or transaction-control statement: compile-only; createSchemaSql(app) runs it after allowAdmin(). */
export interface AdminStatement {
  readonly node: SchemaStatementNode;
  compile(): CompiledSql;
  /** Opts in to running this statement through createSchemaSql(app). */
  allowAdmin(): AdminStatement;
}

declare const ROWS: unique symbol;

/** An administrative statement that returns rows R: createSchemaSql(app).fetch() reads them. */
export interface AdminQuery<R> extends AdminStatement {
  readonly [ROWS]?: R;
  /** The names of the result columns, in the engine's order. */
  readonly columns: readonly string[];
  allowAdmin(): AdminQuery<R>;
}

/** ANALYZE or REINDEX of a name, which schema(name) qualifies. */
export interface AdminTarget extends AdminStatement {
  schema(name: string): AdminStatement;
}

export interface PragmaRead<R> extends AdminQuery<R> {
  schema(name: string): AdminQuery<R>;
}

export interface PragmaSet extends AdminStatement {
  schema(name: string): AdminStatement;
}

/** VACUUM [schema] [INTO file]. */
export interface VacuumOptions {
  readonly schema?: string;
  readonly into?: string;
}

/** A row of EXPLAIN: one bytecode instruction. */
export interface ExplainRow {
  addr: number;
  opcode: string;
  p1: number;
  p2: number;
  p3: number;
  p4: string | null;
  p5: number;
  comment: string | null;
}

/** A row of EXPLAIN QUERY PLAN. */
export interface ExplainPlanRow {
  id: number;
  parent: number;
  notused: number;
  detail: string;
}

/** What EXPLAIN runs over: a query, a schema or administrative statement, or a write built from the given writes. */
export type Explainable =
  | { readonly node: SqlQueryNode; readonly outer?: { readonly tables: never } }
  | SchemaStatement
  | AdminStatement
  | ((writes: SqlWriteStart) => { compile(): CompiledSql });

type Snake<S extends string> = S extends `${infer H}${infer R}` ? `${H extends Lowercase<H> ? H : `_${Lowercase<H>}`}${Snake<R>}` : S;
type TablePragmas = { [K in keyof PragmaTables & string as Snake<K>]: PragmaTables[K] };
type TablePragmaRow<F> = F extends (...args: never[]) => TableFunctionCall<infer R, unknown, string> ? R : never;
type TablePragmaArgs<F> = F extends (...args: infer P) => unknown ? (P extends [] ? [] : P extends [unknown] ? [arg: string] : [arg?: string]) : never;

/** The rows of the pragmas read in statement form only, beyond those pragmaTable declares. */
interface StatementPragmaRows {
  incremental_vacuum: Record<never, never>;
  lock_proxy_file: { lock_proxy_file: string };
  mmap_size: { mmap_size: number };
  optimize: Record<never, never>;
  shrink_memory: Record<never, never>;
  temp_store_directory: { temp_store_directory: string };
  wal_autocheckpoint: { wal_autocheckpoint: number };
  wal_checkpoint: { busy: number; log: number; checkpointed: number };
}

interface StatementPragmaArgs {
  incremental_vacuum: [pages?: number];
  lock_proxy_file: [];
  mmap_size: [];
  optimize: [];
  shrink_memory: [];
  temp_store_directory: [];
  wal_autocheckpoint: [];
  wal_checkpoint: [mode?: "PASSIVE" | "FULL" | "RESTART" | "TRUNCATE"];
}

/** The pragmas pragmaRead() reads: the table-valued ones and those with a statement form only. */
export type PragmaReadName = keyof TablePragmas | keyof StatementPragmaRows;
export type PragmaReadRow<N extends PragmaReadName> = N extends keyof StatementPragmaRows ? StatementPragmaRows[N] : N extends keyof TablePragmas ? TablePragmaRow<TablePragmas[N]> : never;
export type PragmaReadArgs<N extends PragmaReadName> = N extends keyof StatementPragmaArgs ? StatementPragmaArgs[N] : N extends keyof TablePragmas ? TablePragmaArgs<TablePragmas[N]> : never;

const SETTABLE_PRAGMAS = [
  "analysis_limit",
  "application_id",
  "auto_vacuum",
  "automatic_index",
  "busy_timeout",
  "cache_size",
  "cache_spill",
  "case_sensitive_like",
  "cell_size_check",
  "checkpoint_fullfsync",
  "count_changes",
  "default_cache_size",
  "defer_foreign_keys",
  "empty_result_callbacks",
  "encoding",
  "foreign_keys",
  "full_column_names",
  "fullfsync",
  "hard_heap_limit",
  "ignore_check_constraints",
  "journal_mode",
  "journal_size_limit",
  "legacy_alter_table",
  "locking_mode",
  "max_page_count",
  "mmap_size",
  "optimize",
  "page_size",
  "query_only",
  "read_uncommitted",
  "recursive_triggers",
  "reverse_unordered_selects",
  "secure_delete",
  "short_column_names",
  "soft_heap_limit",
  "synchronous",
  "temp_store",
  "temp_store_directory",
  "threads",
  "trusted_schema",
  "user_version",
  "wal_autocheckpoint",
] as const;

/**
 * The pragmas pragmaSet() assigns: those of the runtime's pragma list with a set form, without writable_schema and
 * schema_version, whose assignment can corrupt the database.
 */
export type PragmaSetName = (typeof SETTABLE_PRAGMAS)[number];

/** A PRAGMA value: a number or boolean (1/0), a quoted string, or a bare keyword such as { keyword: "NORMAL" }. */
export type PragmaSetValue = number | boolean | string | { readonly keyword: string };

export interface SchemaStart {
  createTable<const N extends string>(name: N): CreateTable<N>;
  alterTable<const N extends string>(name: N): AlterTable<N>;
  createIndex(name: string): CreateIndexStart;
  createView(name: string): CreateViewStart;
  createTrigger(name: string): CreateTriggerStart;
  createVirtualTable(name: string): CreateVirtualTableStart;
  dropTable(name: string): DropStatement;
  dropIndex(name: string): DropStatement;
  dropView(name: string): DropStatement;
  dropTrigger(name: string): DropStatement;
  /** ATTACH 'file' AS schema; file is written into the SQL text as a literal. */
  attach(file: string, schema: string): AdminStatement;
  detach(schema: string): AdminStatement;
  vacuum(options?: VacuumOptions): AdminStatement;
  /** ANALYZE, or ANALYZE of a schema, table or index name. */
  analyze(): AdminStatement;
  analyze(target: string): AdminTarget;
  /** REINDEX, or REINDEX of a collation, table or index name, or EXPRESSIONS. */
  reindex(): AdminStatement;
  reindex(target: string): AdminTarget;
  explain(statement: Explainable): AdminQuery<ExplainRow>;
  explainQueryPlan(statement: Explainable): AdminQuery<ExplainPlanRow>;
  /** PRAGMA name [(arg)]: its rows typed like the pragma's table-valued form. */
  pragmaRead<N extends PragmaReadName>(name: N, ...arg: PragmaReadArgs<N>): PragmaRead<PragmaReadRow<N>>;
  pragmaSet(name: PragmaSetName, value: PragmaSetValue): PragmaSet;
  begin(mode?: TransactionMode): AdminStatement;
  commit(): AdminStatement;
  end(): AdminStatement;
  rollback(): AdminStatement;
  savepoint(name: string): AdminStatement;
  release(name: string): AdminStatement;
  rollbackTo(name: string): AdminStatement;
}

const CONFLICTS: ReadonlySet<string> = new Set<ConflictAction>(["rollback", "abort", "fail", "ignore", "replace"]);
const FK_ACTIONS: ReadonlySet<string> = new Set<ForeignKeyAction>(["setNull", "setDefault", "cascade", "restrict", "noAction"]);
const DEFERRABLES: ReadonlySet<string> = new Set<Deferrable>(["initiallyDeferred", "initiallyImmediate", "deferrable", "notDeferrable"]);
const COLLATIONS: ReadonlySet<string> = new Set<DdlCollation>(["BINARY", "NOCASE", "RTRIM"]);
const RAISE_ACTIONS: ReadonlySet<string> = new Set<RaiseAction>(["ignore", "rollback", "abort", "fail"]);
const EVENTS: ReadonlySet<string> = new Set<TriggerEvent>(["insert", "update", "delete"]);
const MODES: ReadonlySet<string> = new Set<TransactionMode>(["deferred", "immediate", "exclusive"]);
const CHECKPOINT_MODES: ReadonlySet<string> = new Set(["PASSIVE", "FULL", "RESTART", "TRUNCATE"]);
const SETTABLE: ReadonlySet<string> = new Set(SETTABLE_PRAGMAS);
const QUERY_KINDS: ReadonlySet<string> = new Set(["sqlSelect", "sqlCompound", "sqlValues"]);

const column = (name: string, type: ResultColumnNode["type"], nullable = false): ResultColumnNode => Object.freeze(nullable ? { name, type, nullable: true as const } : { name, type });

/** The statement-form-only pragmas: their argument (none, a page count or a checkpoint mode) and rows. */
const STATEMENT_PRAGMAS: Readonly<Record<string, { readonly arg?: "number" | "mode"; readonly columns: readonly ResultColumnNode[] }>> = {
  incremental_vacuum: { arg: "number", columns: Object.freeze([]) },
  lock_proxy_file: { columns: Object.freeze([column("lock_proxy_file", "TEXT")]) },
  mmap_size: { columns: Object.freeze([column("mmap_size", "NUMERIC")]) },
  optimize: { columns: Object.freeze([]) },
  shrink_memory: { columns: Object.freeze([]) },
  temp_store_directory: { columns: Object.freeze([column("temp_store_directory", "TEXT")]) },
  wal_autocheckpoint: { columns: Object.freeze([column("wal_autocheckpoint", "NUMERIC")]) },
  wal_checkpoint: { arg: "mode", columns: Object.freeze([column("busy", "NUMERIC"), column("log", "NUMERIC"), column("checkpointed", "NUMERIC")]) },
};

const EXPLAIN_COLUMNS: readonly ResultColumnNode[] = Object.freeze([
  column("addr", "INTEGER"),
  column("opcode", "TEXT"),
  column("p1", "INTEGER"),
  column("p2", "INTEGER"),
  column("p3", "INTEGER"),
  column("p4", "TEXT", true),
  column("p5", "INTEGER"),
  column("comment", "TEXT", true),
]);
const EXPLAIN_PLAN_COLUMNS: readonly ResultColumnNode[] = Object.freeze([column("id", "INTEGER"), column("parent", "INTEGER"), column("notused", "INTEGER"), column("detail", "TEXT")]);
/** A type name: words, optionally with one or two signed numbers in parentheses, e.g. VARCHAR(20) or DECIMAL(10, 2). */
const TYPE_NAME = /^[A-Za-z_][A-Za-z0-9_]*(?: [A-Za-z_][A-Za-z0-9_]*)*(?:\(\s*[+-]?\d+\s*(?:,\s*[+-]?\d+\s*)?\))?$/;

function oneOf<T extends string>(allowed: ReadonlySet<string>, value: unknown, what: string): T {
  if (typeof value !== "string" || !allowed.has(value)) throw new PbQueryError(`${what} must be one of ${[...allowed].join(", ")}, got ${String(value)}`);
  return value as T;
}

function identifiers(names: readonly string[], what: string): readonly string[] {
  if (!Array.isArray(names) || names.length === 0) throw new PbQueryError(`${what} needs at least one column`);
  for (const name of names) assertIdentifier(name, what);
  return Object.freeze([...names]);
}

const freezeNode = <N extends object>(node: N): N => Object.freeze(node);

function named<N extends object>(name: string | undefined, node: N): N & { readonly name?: string } {
  if (name === undefined) return freezeNode(node);
  assertIdentifier(name, "constraint name");
  return freezeNode(Object.assign({ name }, node));
}

function foreignKey(references: References): ForeignKeyNode {
  if (typeof references !== "object" || references === null) throw new PbQueryError("references needs { table, columns?, onDelete?, onUpdate?, match?, deferrable? }");
  assertIdentifier(references.table, "referenced table");
  const node: { -readonly [K in keyof ForeignKeyNode]: ForeignKeyNode[K] } = { table: references.table };
  if (references.columns !== undefined) node.columns = identifiers(references.columns, "referenced column");
  if (references.onDelete !== undefined) node.onDelete = oneOf(FK_ACTIONS, references.onDelete, "onDelete");
  if (references.onUpdate !== undefined) node.onUpdate = oneOf(FK_ACTIONS, references.onUpdate, "onUpdate");
  if (references.match !== undefined) {
    assertIdentifier(references.match, "MATCH name");
    node.match = references.match;
  }
  if (references.deferrable !== undefined) node.deferrable = oneOf(DEFERRABLES, references.deferrable, "deferrable");
  return freezeNode(node);
}

function conflictOf(options: { readonly conflict?: ConflictAction } | true): { conflict?: ConflictAction } {
  return options === true || options.conflict === undefined ? {} : { conflict: oneOf(CONFLICTS, options.conflict, "conflict") };
}

function nameOf(options: unknown): string | undefined {
  return typeof options === "object" && options !== null ? (options as Named).name : undefined;
}

function schemaName(name: string, schema: string | undefined, what: string): SchemaName {
  assertIdentifier(name, what);
  if (schema === undefined) return freezeNode({ name });
  assertIdentifier(schema, "schema name");
  return freezeNode({ name, schema });
}

export function createSchemaStart(compiler: SchemaCompiler): SchemaStart {
  const conditionOf = (condition: SqlCondition<string>, where: string): SqlConditionNode => {
    const node = condition?.node as SqlConditionNode | undefined;
    if (node === undefined) throw new PbQueryError(`${where} takes a condition`);
    compiler.condition(node, where);
    return node;
  };

  /** An expression stored in the schema: it may read only the table's own columns (none for DEFAULT) and binds nothing. */
  const ownExpression = (value: unknown, table: string | undefined, where: string): ExprNode => {
    if (!isExprNode(value)) throw new PbQueryError(`${where} takes an expression`);
    const foreign = fieldOutside(value.node, table);
    if (foreign !== undefined) {
      throw new PbQueryError(table === undefined ? `${where} cannot read the column ${foreign.name}` : `${where} reads ${foreign.alias}.${foreign.name}, not a column of ${table}`);
    }
    compiler.expression(value.node, where);
    return value.node;
  };

  const columnDef = (table: string, name: string, type: string | null | undefined, options: ColumnOptions | undefined): ColumnDefNode => {
    assertIdentifier(name, "column name");
    if (type !== undefined && type !== null && (typeof type !== "string" || !TYPE_NAME.test(type))) {
      throw new PbQueryError(`Invalid column type ${JSON.stringify(type)}: words with an optional (n) or (n, m)`);
    }
    const constraints: ColumnConstraintNode[] = [];
    const o = options ?? {};
    if (o.primaryKey !== undefined) {
      const pk = o.primaryKey;
      const node: { kind: "primaryKey"; order?: "asc" | "desc"; conflict?: ConflictAction; autoincrement?: true } = { kind: "primaryKey", ...conflictOf(pk) };
      if (pk !== true && pk.order !== undefined) node.order = oneOf(new Set(["asc", "desc"]), pk.order, "primaryKey order");
      if (pk !== true && pk.autoincrement === true) node.autoincrement = true;
      constraints.push(named(nameOf(pk), node));
    }
    if (o.notNull !== undefined) constraints.push(named(nameOf(o.notNull), { kind: "notNull" as const, ...conflictOf(o.notNull) }));
    if (o.null === true) constraints.push(named(undefined, { kind: "null" as const }));
    if (o.unique !== undefined) constraints.push(named(nameOf(o.unique), { kind: "unique" as const, ...conflictOf(o.unique) }));
    if (o.check !== undefined) {
      const condition = "condition" in o.check ? o.check.condition : o.check;
      constraints.push(named("condition" in o.check ? o.check.name : undefined, { kind: "check" as const, condition: conditionOf(condition, "CHECK") }));
    }
    if (o.default !== undefined) {
      const value = isExprNode(o.default) && o.default.node.kind !== "literal" ? ownExpression(o.default, undefined, "DEFAULT (expr)") : literal(o.default as LiteralInput).node;
      constraints.push(named(undefined, { kind: "default" as const, value }));
    }
    if (o.generated !== undefined) {
      const spec = isExprNode(o.generated) ? { as: o.generated } : o.generated;
      const generated: { kind: "generated"; expr: ExprNode; stored?: true } = { kind: "generated", expr: ownExpression(spec.as, table, "A generated column") };
      if ("stored" in spec && spec.stored === true) generated.stored = true;
      constraints.push(named(nameOf(spec), generated));
    }
    if (o.collate !== undefined) constraints.push(named(undefined, { kind: "collate" as const, collation: oneOf<DdlCollation>(COLLATIONS, o.collate, "collate") }));
    if (o.references !== undefined) constraints.push(named(o.references.name, { kind: "references" as const, foreignKey: foreignKey(o.references) }));
    const node: { name: string; type?: string; constraints: readonly ColumnConstraintNode[] } = { name, constraints: Object.freeze(constraints) };
    if (typeof type === "string") node.type = type;
    return freezeNode(node);
  };

  const statement = (node: DdlNode, allowed = false, extra?: object): SchemaStatement => {
    const wrapped: SchemaStatementNode = freezeNode(allowed ? { statement: node, allowSchemaChange: true as const } : { statement: node });
    return Object.freeze(
      Object.assign(
        {
          node: wrapped,
          compile: () => compiler.compile(wrapped),
          allowSchemaChange: () => statement(node, true),
        },
        extra,
      ),
    );
  };

  const createTable = (node: CreateTableNode): CreateTable<string> => {
    const next = (patch: Partial<CreateTableNode>) => createTable(freezeNode({ ...node, ...patch }));
    const constraint = (added: TableConstraintNode) => next({ constraints: Object.freeze([...node.constraints, added]) });
    return statement(node, false, {
      schema: (schema: string) => next({ name: schemaName(node.name.name, schema, "table name") }),
      temp: () => next({ temp: true }),
      ifNotExists: () => next({ ifNotExists: true }),
      column: (name: string, type?: string | null, options?: ColumnOptions) => {
        if (node.columns.some((column) => column.name === name)) throw new PbQueryError(`createTable() already has the column ${name}`);
        return next({ columns: Object.freeze([...node.columns, columnDef(node.name.name, name, type, options)]) });
      },
      primaryKey: (columns: readonly string[], options?: Named & { conflict?: ConflictAction; autoincrement?: boolean }) => {
        const pk: { kind: "primaryKey"; columns: readonly string[]; conflict?: ConflictAction; autoincrement?: true } = {
          kind: "primaryKey",
          columns: identifiers(columns, "PRIMARY KEY"),
          ...conflictOf(options ?? true),
        };
        if (options?.autoincrement === true) {
          if (pk.columns.length !== 1) throw new PbQueryError("AUTOINCREMENT needs a single INTEGER PRIMARY KEY column");
          pk.autoincrement = true;
        }
        return constraint(named(options?.name, pk));
      },
      unique: (columns: readonly string[], options?: Named & { conflict?: ConflictAction }) =>
        constraint(named(options?.name, { kind: "unique" as const, columns: identifiers(columns, "UNIQUE"), ...conflictOf(options ?? true) })),
      check: (condition: SqlCondition<string>, options?: Named) => constraint(named(options?.name, { kind: "check" as const, condition: conditionOf(condition, "CHECK") })),
      foreignKey: (columns: readonly string[], references: References, options?: Named) =>
        constraint(named(options?.name, { kind: "foreignKey" as const, columns: identifiers(columns, "FOREIGN KEY"), foreignKey: foreignKey(references) })),
      strict: () => next({ strict: true }),
      withoutRowid: () => next({ withoutRowid: true }),
      as: (query: SelectOf<unknown, never>) => {
        if (node.columns.length > 0 || node.constraints.length > 0 || node.strict === true || node.withoutRowid === true) {
          throw new PbQueryError("createTable().as() takes its columns from the query: it has no columns, constraints or table options");
        }
        compiler.query(query?.node, "CREATE TABLE ... AS", true);
        return statement(freezeNode({ ...node, as: query.node }));
      },
    }) as CreateTable<string>;
  };

  const alterTable = (name: SchemaName): AlterTable<string> => {
    const action = (added: AlterActionNode) => statement(freezeNode({ kind: "alterTable" as const, name, action: freezeNode(added) }));
    return Object.freeze({
      schema: (schema: string) => alterTable(schemaName(name.name, schema, "table name")),
      renameTo: (to: string) => {
        assertIdentifier(to, "table name");
        return action({ kind: "renameTo", to });
      },
      renameColumn: (from: string, to: string) => {
        assertIdentifier(from, "column name");
        assertIdentifier(to, "column name");
        return action({ kind: "renameColumn", from, to });
      },
      addColumn: (column: string, type?: string | null, options?: ColumnOptions) => action({ kind: "addColumn", column: columnDef(name.name, column, type, options) }),
      dropColumn: (column: string) => {
        assertIdentifier(column, "column name");
        return action({ kind: "dropColumn", column });
      },
      addCheck: (condition: SqlCondition<string>, options?: Named) => {
        const node = conditionOf(condition, "CHECK");
        if (options?.name === undefined) return action({ kind: "addCheck", condition: node });
        assertIdentifier(options.name, "constraint name");
        return action({ kind: "addCheck", condition: node, name: options.name });
      },
      dropConstraint: (constraint: string) => {
        assertIdentifier(constraint, "constraint name");
        return action({ kind: "dropConstraint", name: constraint });
      },
      setNotNull: (column: string) => {
        assertIdentifier(column, "column name");
        return action({ kind: "setNotNull", column });
      },
      dropNotNull: (column: string) => {
        assertIdentifier(column, "column name");
        return action({ kind: "dropNotNull", column });
      },
    });
  };

  type IndexState = { readonly name: SchemaName; readonly unique?: true; readonly ifNotExists?: true };
  const createIndex = (state: IndexState): CreateIndexStart =>
    Object.freeze({
      schema: (schema: string) => createIndex({ ...state, name: schemaName(state.name.name, schema, "index name") }),
      unique: () => createIndex({ ...state, unique: true }),
      ifNotExists: () => createIndex({ ...state, ifNotExists: true }),
      on: (table: AnyTable, ...columns: IndexColumn<AnyTable>[]) => {
        const meta = sameAlias(table, "createIndex().on()");
        if (columns.length === 0) throw new PbQueryError("createIndex().on() needs at least one column");
        const indexed = columns.map((column): IndexedColumnNode => {
          const spec = typeof column === "string" ? { column } : column;
          const node: { column: string } | { expr: ExprNode } = "expr" in spec ? { expr: ownExpression(spec.expr, meta.name, "An index expression") } : { column: spec.column };
          if ("column" in node && !Object.prototype.hasOwnProperty.call(meta.fields, node.column)) throw new PbQueryError(`${String(node.column)} is not a field of ${meta.name}`);
          const extra: { collate?: DdlCollation; order?: "asc" | "desc" } = {};
          if (spec.collate !== undefined) extra.collate = oneOf(COLLATIONS, spec.collate, "collate");
          if (spec.order !== undefined) extra.order = oneOf(new Set(["asc", "desc"]), spec.order, "order");
          return freezeNode({ ...node, ...extra });
        });
        return index(freezeNode({ kind: "createIndex" as const, ...state, table: meta.name, columns: Object.freeze(indexed) }));
      },
    }) as CreateIndexStart;
  const index = (node: Extract<DdlNode, { kind: "createIndex" }>): CreateIndex<AnyTable> =>
    statement(node, false, {
      where: (condition: SqlCondition<string>) => {
        const added = conditionOf(condition, "A partial index WHERE");
        if (node.where !== undefined) throw new PbQueryError("createIndex().where() is already set");
        return index(freezeNode({ ...node, where: added }));
      },
    }) as CreateIndex<AnyTable>;

  type ViewState = { readonly name: SchemaName; readonly temp?: true; readonly ifNotExists?: true; readonly columns?: readonly string[] };
  const createView = (state: ViewState): CreateViewStart =>
    Object.freeze({
      schema: (schema: string) => createView({ ...state, name: schemaName(state.name.name, schema, "view name") }),
      temp: () => createView({ ...state, temp: true }),
      ifNotExists: () => createView({ ...state, ifNotExists: true }),
      columns: (...names: string[]) => createView({ ...state, columns: identifiers(names, "view column") }),
      as: (query: { readonly node: SqlQueryNode }) => {
        compiler.query(query?.node, "A view", false);
        return statement(freezeNode({ kind: "createView" as const, ...state, query: query.node }));
      },
    }) as CreateViewStart;

  type TriggerState = { readonly name: SchemaName; readonly temp?: true; readonly ifNotExists?: true };
  const createTrigger = (state: TriggerState): CreateTriggerStart => {
    const timed = (timing: TriggerTiming) => (event: TriggerEvent) => {
      const checked = oneOf<TriggerEvent>(EVENTS, event, "trigger event");
      return Object.freeze({
        on: (table: AnyTable) => {
          const meta = sameAlias(table, "createTrigger().on()");
          const rows = triggerRows(table, checked);
          return triggerOn(table, rows, freezeNode({ kind: "createTrigger" as const, ...state, timing, event: checked, table: meta.name, body: Object.freeze([]) }));
        },
      });
    };
    return Object.freeze({
      schema: (schema: string) => createTrigger({ ...state, name: schemaName(state.name.name, schema, "trigger name") }),
      temp: () => createTrigger({ ...state, temp: true }),
      ifNotExists: () => createTrigger({ ...state, ifNotExists: true }),
      before: timed("before"),
      after: timed("after"),
      insteadOf: timed("insteadOf"),
    }) as CreateTriggerStart;
  };

  const triggerOn = (table: AnyTable, rows: Readonly<Record<string, AnyTable>>, node: CreateTriggerNode): object =>
    Object.freeze({
      of: (...columns: string[]) => {
        if (node.event !== "update") throw new PbQueryError("createTrigger() takes of(...columns) for UPDATE triggers only");
        for (const column of identifiers(columns, "UPDATE OF")) {
          if (!Object.prototype.hasOwnProperty.call(table[META].fields, column)) throw new PbQueryError(`${column} is not a field of ${table[META].name}`);
        }
        return triggerOn(table, rows, freezeNode({ ...node, of: Object.freeze([...columns]) }));
      },
      forEachRow: () => triggerOn(table, rows, freezeNode({ ...node, forEachRow: true as const })),
      when: (condition: (rows: object) => SqlCondition<string>) => triggerOn(table, rows, freezeNode({ ...node, when: conditionOf(condition(rows), "A trigger WHEN") })),
      begin: (body: (context: object) => readonly unknown[]) => {
        let captured: WriteNode | undefined;
        const runtime: WriteRuntime = {
          compile: (write) => {
            captured = write;
            return { sql: "", params: {} };
          },
          execute: () => {
            throw new PbQueryError("A trigger body statement runs only inside its trigger");
          },
          returning: () => {
            throw new PbQueryError("A trigger body cannot use RETURNING");
          },
          sources: () => {
            throw new PbQueryError("A trigger body cannot use update().from()");
          },
        };
        const statements = body(Object.freeze({ ...rows, ...createWriteStart(runtime) }));
        if (!Array.isArray(statements) || statements.length === 0) throw new PbQueryError("createTrigger().begin() needs at least one statement");
        const nodes = statements.map((item): TriggerStatementNode => {
          if (typeof item === "object" && item !== null && RAISE in item) {
            const raised = (item as RaiseStatement)[RAISE];
            if (raised.when !== undefined) compiler.condition(raised.when, "A raise() WHERE");
            if (typeof raised.message === "object") compiler.expression(raised.message, "A raise() message");
            return raised;
          }
          const query = typeof item === "object" && item !== null ? (item as { readonly node?: { readonly kind?: unknown } }).node : undefined;
          if (query?.kind === "sqlSelect" || query?.kind === "sqlCompound" || query?.kind === "sqlValues") {
            const select = query as SqlQueryNode;
            if ("with" in select && select.with !== undefined) throw new PbQueryError("A trigger body SELECT cannot have a WITH clause");
            compiler.query(select, "A trigger body", false);
            return select;
          }
          captured = undefined;
          (item as Partial<TriggerWrite>).compile?.();
          const write = captured as WriteNode | undefined;
          if (write === undefined) throw new PbQueryError("A trigger body takes writes from its begin() argument, SELECT queries and raise()");
          if (write.table.alias !== write.table.name) throw new PbQueryError("A trigger body write cannot alias its target table");
          if (write.table.indexedBy !== undefined) throw new PbQueryError("A trigger body write cannot use INDEXED BY or NOT INDEXED");
          compiler.write(write);
          return write;
        });
        return statement(freezeNode({ ...node, body: Object.freeze(nodes) }));
      },
    });

  type VirtualState = { readonly name: SchemaName; readonly ifNotExists?: true };
  const createVirtualTable = (state: VirtualState): CreateVirtualTableStart =>
    Object.freeze({
      schema: (schema: string) => createVirtualTable({ ...state, name: schemaName(state.name.name, schema, "table name") }),
      ifNotExists: () => createVirtualTable({ ...state, ifNotExists: true }),
      using: (module: string | ModuleSpec, ...args: ModuleArg[]) => {
        if (typeof module === "object" && module !== null && MODULE_SPEC in module) {
          if (args.length > 0) throw new PbQueryError("using(spec) takes its arguments from the spec");
          const spec = module[MODULE_SPEC];
          return statement(freezeNode({ kind: "createVirtualTable" as const, ...state, module: spec.module, args: spec.args }));
        }
        assertIdentifier(module, "module name");
        const nodes = args.map((arg): ModuleArgNode => {
          if (typeof arg === "string") {
            assertIdentifier(arg, "module argument");
            return freezeNode({ column: arg });
          }
          if (!Array.isArray(arg) || arg.length !== 2) throw new PbQueryError("A module argument is a column name or [option, value]");
          assertIdentifier(arg[0], "module option");
          return freezeNode({ option: arg[0], value: literal(arg[1]).node });
        });
        return statement(freezeNode({ kind: "createVirtualTable" as const, ...state, module, args: Object.freeze(nodes) }));
      },
    });

  const drop = (object: DropObject, name: SchemaName, ifExists?: true): DropStatement => {
    const node = freezeNode(ifExists === undefined ? { kind: "drop" as const, object, name } : { kind: "drop" as const, object, name, ifExists });
    return statement(node, false, {
      schema: (schema: string) => drop(object, schemaName(name.name, schema, `${object} name`), ifExists),
      ifExists: () => drop(object, name, true),
    }) as DropStatement;
  };

  const adminStatement = (node: AdminNode | TransactionControlNode, allowed = false, extra?: object): AdminStatement => {
    const wrapped: SchemaStatementNode = freezeNode(allowed ? { statement: node, allowAdmin: true as const } : { statement: node });
    const columns = "columns" in node && node.columns !== undefined ? { columns: Object.freeze(node.columns.map((column) => column.name)) } : undefined;
    return Object.freeze(Object.assign({ node: wrapped, compile: () => compiler.compile(wrapped), allowAdmin: () => adminStatement(node, true) }, columns, extra));
  };
  const qualified = (node: (schema: string | undefined) => AdminNode): AdminStatement =>
    adminStatement(node(undefined), false, { schema: (schema: string) => (assertIdentifier(schema, "schema name"), adminStatement(node(schema))) });
  const targetOf = (kind: "analyze" | "reindex", target: string | undefined): AdminStatement => {
    if (target === undefined) return adminStatement(freezeNode({ kind }));
    assertIdentifier(target, `${kind} target`);
    return qualified((schema) => freezeNode({ kind, target: schemaName(target, schema, `${kind} target`) }));
  };
  const savepointOf = (kind: "savepoint" | "release" | "rollbackTo", name: string): AdminStatement => {
    assertIdentifier(name, "savepoint name");
    return adminStatement(freezeNode({ kind, name }));
  };
  const explained = (statement: Explainable, queryPlan: boolean): AdminStatement => {
    const target = explainedNode(statement);
    const node: AdminNode = freezeNode(
      queryPlan ? { kind: "explain" as const, queryPlan: true as const, statement: target, columns: EXPLAIN_PLAN_COLUMNS } : { kind: "explain" as const, statement: target, columns: EXPLAIN_COLUMNS },
    );
    compiler.compile(freezeNode({ statement: node }));
    return adminStatement(node);
  };

  return Object.freeze({
    attach: (file: string, schema: string) => {
      if (typeof file !== "string") throw new PbQueryError("attach() takes the file name as a string");
      assertIdentifier(schema, "schema name");
      return adminStatement(freezeNode({ kind: "attach" as const, file: literal(file).node, schema }));
    },
    detach: (schema: string) => {
      assertIdentifier(schema, "schema name");
      return adminStatement(freezeNode({ kind: "detach" as const, schema }));
    },
    vacuum: (options?: VacuumOptions) => {
      const node: { kind: "vacuum"; schema?: string; into?: LiteralNode } = { kind: "vacuum" };
      if (options?.schema !== undefined) {
        assertIdentifier(options.schema, "schema name");
        node.schema = options.schema;
      }
      if (options?.into !== undefined) {
        if (typeof options.into !== "string") throw new PbQueryError("vacuum({ into }) takes the file name as a string");
        node.into = literal(options.into).node;
      }
      return adminStatement(freezeNode(node));
    },
    analyze: (target?: string) => targetOf("analyze", target),
    reindex: (target?: string) => targetOf("reindex", target),
    explain: (statement: Explainable) => explained(statement, false),
    explainQueryPlan: (statement: Explainable) => explained(statement, true),
    pragmaRead: (name: string, ...args: unknown[]) => {
      const { arg, columns } = pragmaReadParts(name, args);
      return qualified((schema) => {
        const node: { kind: "pragma"; name: string; schema?: string; arg?: PragmaValueNode; columns: readonly ResultColumnNode[] } = { kind: "pragma", name, columns };
        if (schema !== undefined) node.schema = schema;
        if (arg !== undefined) node.arg = arg;
        return freezeNode(node);
      });
    },
    pragmaSet: (name: string, value: PragmaSetValue) => {
      if (!SETTABLE.has(name)) throw new PbQueryError(`pragmaSet() takes one of ${[...SETTABLE].join(", ")}, got ${String(name)}`);
      const assigned = pragmaValueOf(value);
      return qualified((schema) => freezeNode(schema === undefined ? { kind: "pragma" as const, name, value: assigned } : { kind: "pragma" as const, name, schema, value: assigned }));
    },
    begin: (mode?: TransactionMode) => adminStatement(freezeNode(mode === undefined ? { kind: "begin" as const } : { kind: "begin" as const, mode: oneOf<TransactionMode>(MODES, mode, "begin() mode") })),
    commit: () => adminStatement(freezeNode({ kind: "commit" as const })),
    end: () => adminStatement(freezeNode({ kind: "end" as const })),
    rollback: () => adminStatement(freezeNode({ kind: "rollback" as const })),
    savepoint: (name: string) => savepointOf("savepoint", name),
    release: (name: string) => savepointOf("release", name),
    rollbackTo: (name: string) => savepointOf("rollbackTo", name),
    createTable: (name: string) => createTable(freezeNode({ kind: "createTable" as const, name: schemaName(name, undefined, "table name"), columns: Object.freeze([]), constraints: Object.freeze([]) })),
    alterTable: (name: string) => alterTable(schemaName(name, undefined, "table name")),
    createIndex: (name: string) => createIndex({ name: schemaName(name, undefined, "index name") }),
    createView: (name: string) => createView({ name: schemaName(name, undefined, "view name") }),
    createTrigger: (name: string) => createTrigger({ name: schemaName(name, undefined, "trigger name") }),
    createVirtualTable: (name: string) => createVirtualTable({ name: schemaName(name, undefined, "table name") }),
    dropTable: (name: string) => drop("table", schemaName(name, undefined, "table name")),
    dropIndex: (name: string) => drop("index", schemaName(name, undefined, "index name")),
    dropView: (name: string) => drop("view", schemaName(name, undefined, "view name")),
    dropTrigger: (name: string) => drop("trigger", schemaName(name, undefined, "trigger name")),
  }) as unknown as SchemaStart;
}

/**
 * A module spec of pb-query/sql: module and frozen argument nodes, built only by dsl/sql-modules.ts through moduleColumn()
 * and moduleOption(), so every argument is a checked structure.
 */
export function moduleSpec<M extends string>(module: M, args: readonly ModuleArgNode[]): ModuleSpec<M> {
  assertIdentifier(module, "module name");
  return Object.freeze({ [MODULE_SPEC]: Object.freeze({ module, args: Object.freeze([...args]) }) }) as ModuleSpec<M>;
}

/** A column declaration module argument: [+]name [type], the type passing the column type-name rule. */
export function moduleColumn(name: string, type?: string, auxiliary = false): ModuleArgNode {
  assertIdentifier(name, "module column");
  if (type !== undefined && (typeof type !== "string" || !TYPE_NAME.test(type))) throw new PbQueryError(`Invalid column type ${JSON.stringify(type)}: words with an optional (n) or (n, m)`);
  const node: { column: string; type?: string; auxiliary?: true } = { column: name };
  if (type !== undefined) node.type = type;
  if (auxiliary) node.auxiliary = true;
  return freezeNode(node);
}

/** A name = 'literal' module argument. */
export function moduleOption(option: string, value: LiteralInput): ModuleArgNode {
  assertIdentifier(option, "module option");
  return freezeNode({ option, value: literal(value).node });
}

/** The statement under explain(): a query, a schema or administrative statement, or the write the callback builds. */
function explainedNode(statement: Explainable): ExplainedNode {
  if (typeof statement === "function") return capturedWrite(statement);
  const node = typeof statement === "object" && statement !== null ? (statement as { readonly node?: unknown }).node : undefined;
  const kind = typeof node === "object" && node !== null ? (node as { readonly kind?: unknown }).kind : undefined;
  if (typeof kind === "string" && QUERY_KINDS.has(kind)) return node as SqlQueryNode;
  const inner = typeof node === "object" && node !== null ? (node as { readonly statement?: { readonly kind?: unknown } }).statement : undefined;
  if (inner?.kind === "explain") throw new PbQueryError("explain() cannot take another explain()");
  if (typeof inner?.kind !== "string") throw new PbQueryError("explain() takes a query, a statement of pb-query/sql or (writes) => write");
  return inner as ExplainedNode;
}

/** The write a callback builds from the given writes; it is only compiled, never run. */
function capturedWrite(body: (writes: SqlWriteStart) => { compile(): CompiledSql }): WriteNode {
  let captured: WriteNode | undefined;
  const notRun = () => {
    throw new PbQueryError("explain() compiles its statement; it does not run it");
  };
  const runtime: WriteRuntime = {
    compile: (write) => {
      captured = write;
      return { sql: "", params: {} };
    },
    execute: notRun,
    returning: () => ({ fetch: notRun, fetchFirst: notRun, fetchOne: notRun }),
    sources: () => {
      throw new PbQueryError("explain() cannot take update().from()");
    },
  };
  const write = body(createWriteStart(runtime));
  write?.compile?.();
  if (captured === undefined) throw new PbQueryError("explain((writes) => ...) must return a write built from its argument");
  return captured;
}

function pragmaValueOf(value: PragmaSetValue): PragmaValueNode {
  if (typeof value === "object" && value !== null && "keyword" in value) {
    assertIdentifier(value.keyword, "pragma keyword");
    return freezeNode({ kind: "keyword" as const, name: value.keyword });
  }
  if (typeof value !== "number" && typeof value !== "boolean" && typeof value !== "string") throw new PbQueryError("pragmaSet() takes a number, boolean, string or { keyword }");
  return literal(value).node;
}

const camelCase = (name: string) => name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** The argument node and result columns of pragmaRead(name, ...args); table-valued pragmas take their columns from pragmaTable. */
function pragmaReadParts(name: string, args: readonly unknown[]): { arg?: PragmaValueNode; columns: readonly ResultColumnNode[] } {
  const given = args.length === 1 && args[0] === undefined ? [] : args;
  const statementOnly = typeof name === "string" && Object.prototype.hasOwnProperty.call(STATEMENT_PRAGMAS, name) ? STATEMENT_PRAGMAS[name] : undefined;
  if (statementOnly !== undefined) {
    if (given.length > (statementOnly.arg === undefined ? 0 : 1)) throw new PbQueryError(`pragmaRead('${name}') takes ${statementOnly.arg === undefined ? "no argument" : "at most one argument"}`);
    const { columns } = statementOnly;
    if (given.length === 0) return { columns };
    const arg = given[0];
    if (statementOnly.arg === "number") {
      if (typeof arg !== "number") throw new PbQueryError(`pragmaRead('${name}') takes a page count`);
      return { arg: literal(arg).node, columns };
    }
    const mode = oneOf<string>(CHECKPOINT_MODES, arg, `pragmaRead('${name}') mode`);
    return { arg: freezeNode({ kind: "keyword" as const, name: mode }), columns };
  }
  const reads = pragmaTable as unknown as Record<string, (...values: unknown[]) => { as(alias: string): AnyTableFunction }>;
  const key = typeof name === "string" && /^[a-z_]+$/.test(name) ? camelCase(name) : undefined;
  const read = key !== undefined && Object.prototype.hasOwnProperty.call(reads, key) ? reads[key] : undefined;
  if (read === undefined) throw new PbQueryError(`pragmaRead() takes a pragma of the runtime's pragma list, got ${String(name)}`);
  for (const arg of given) assertIdentifier(arg as string, `pragmaRead('${name}') argument`);
  let source: AnyTableFunction;
  try {
    source = read(...given).as("pragma");
  } catch {
    throw new PbQueryError(`pragmaRead('${name}') takes ${given.length === 0 ? "an argument" : "no argument or a different number of arguments"}`);
  }
  const columns = Object.freeze(source[TABLE_FUNCTION].columns.map(({ name: columnName, spec }) => column(columnName, spec.sqlType === "TEXT" ? "TEXT" : "NUMERIC", !spec.notNull)));
  return given.length === 0 ? { columns } : { arg: freezeNode({ kind: "identifier" as const, name: given[0] as string }), columns };
}

/** The first column below node that is not one of table's (any column when table is undefined). */
function fieldOutside(node: unknown, table: string | undefined): FieldNode | undefined {
  if (typeof node !== "object" || node === null) return undefined;
  if ((node as { readonly kind?: unknown }).kind === "field" && (node as FieldNode).alias !== table) return node as FieldNode;
  for (const entry of Object.values(node)) {
    const found = fieldOutside(entry, table);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** DDL renders a table's columns qualified by its name, so the declaration must not be an alias. */
function sameAlias(table: AnyTable, where: string) {
  if (typeof table !== "object" || table === null || !(META in table)) throw new PbQueryError(`${where} takes a table() or collection() declaration`);
  const meta = table[META];
  if (meta.alias !== meta.name) throw new PbQueryError(`${where} takes the table declaration itself, not the alias ${meta.alias}`);
  return meta;
}

function triggerRows(table: AnyTable, event: TriggerEvent): Readonly<Record<string, AnyTable>> {
  const rows: Record<string, AnyTable> = {};
  if (event !== "delete") rows["new"] = alias(table, "new");
  if (event !== "insert") rows["old"] = alias(table, "old");
  return Object.freeze(rows);
}

function raiseStatement(node: RaiseNode): RaiseStatement<string> {
  return Object.freeze(
    Object.defineProperties(
      { [RAISE]: node, when: (condition: SqlCondition<string>) => raiseStatement(Object.freeze({ ...node, when: whenOf(node, condition) })) },
      {
        // A raise() read as an expression (select items, operands) fails here: RAISE runs only inside a trigger body.
        node: {
          get(): never {
            throw new PbQueryError("raise() is usable only as a statement of a createTrigger() body");
          },
        },
      },
    ),
  ) as RaiseStatement<string>;
}

function whenOf(node: RaiseNode, condition: SqlCondition<string>): SqlConditionNode {
  if (node.when !== undefined) throw new PbQueryError("raise().when() is already set");
  const added = condition?.node as SqlConditionNode | undefined;
  if (added === undefined) throw new PbQueryError("raise().when() takes a condition");
  return added;
}

/**
 * RAISE(IGNORE) or RAISE(ROLLBACK | ABORT | FAIL, message) as a trigger body statement, SELECT RAISE(...) [WHERE ...];
 * anywhere else it throws PbQueryError. The message is a literal text or a text expression, which may read the trigger's
 * new/old rows (X) and binds no value.
 */
export function raise(action: "ignore"): RaiseStatement;
export function raise(action: "rollback" | "abort" | "fail", message: string): RaiseStatement;
export function raise<X extends string = never>(action: "rollback" | "abort" | "fail", message: SqlExpr<ExprInfo<string, boolean, X>>): RaiseStatement<X>;
export function raise(action: RaiseAction, message?: string | SqlExpr<ExprInfo<string, boolean, string>>): RaiseStatement<string> {
  const checked = oneOf<RaiseAction>(RAISE_ACTIONS, action, "raise() action");
  if (checked === "ignore") {
    if (message !== undefined) throw new PbQueryError("raise('ignore') takes no message");
    return raiseStatement(Object.freeze({ kind: "raise" as const, action: checked })) as RaiseStatement;
  }
  if (isExprNode(message)) return raiseStatement(Object.freeze({ kind: "raise" as const, action: checked, message: message.node }));
  if (typeof message !== "string") throw new PbQueryError(`raise('${checked}') needs a message`);
  const text = literal(message).node.value as string;
  return raiseStatement(Object.freeze({ kind: "raise" as const, action: checked, message: text })) as RaiseStatement;
}
