import { PbQueryError } from "../ast/errors.js";
import { patchNode, type Scalar } from "../ast/nodes.js";
import {
  insertValuesNode,
  outputKey,
  querySlots,
  resultColumns,
  returningViolation,
  setValue,
  sqlWriteNode,
  starNode,
  writeTableRef,
  type ExprNode,
  type InsertMode,
  type InsertValuesNode,
  type RowNode,
  type SelectItemNode,
  type SetRowValue,
  type SetValue,
  type SqlQueryNode,
  type TableSource,
  type UpsertNode,
  type WithClause,
  type WriteNode,
} from "../ast/sql.js";
import type { DefInfo } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { META, type AnyTable } from "../schema/tables.js";
import { and, type Condition, type SqlCondition } from "./conditions.js";
import { listLength, scalarOf, type FieldInfoOf } from "./field.js";
import type { AliasOf } from "./record.js";
import { isExprNode, operandNode, starOf, type AliasedExpr, type AnyExpr, type RowValue, type SetOperandOk, type StoredValue, type Windowed, type Aggregated } from "./sql-expr.js";
import type { ColsOf, CompiledSql, DistinctAliases, FromSource, ItemTables, SelectItem, SelectOf, SourceAlias, SqlRow, UniqueKeys } from "./sql.js";
import { alias, schemaOf, type Aliased } from "./tables.js";

/** Column values in SQL storage form (multi and JSON columns take their JSON text), keyed by field name. */
export type WriteRow<T> = {
  [K in Exclude<keyof T, typeof META> & string]?: StoredValue<FieldInfoOf<T[K]>["def"]>;
};

type Columns<T> = Exclude<keyof T, typeof META> & string;

/** update().set() values: per column a stored value or an SQL expression (field, fn.*, add/neg/caseWhen, scalar(), sql`...`). */
export type SetRow<T> = {
  [K in Columns<T>]?: StoredValue<FieldInfoOf<T[K]>["def"]> | AnyExpr;
};

/**
 * Rejects unknown columns and expressions of the wrong type, nullability or table scope (DES-006). S: the tables the
 * expressions may reference, the target's alias unless the statement adds FROM sources or excluded.
 */
export type SetCheck<T, V, S extends string = AliasOf<T>> = {
  [K in keyof V]: K extends Columns<T> ? V[K] & SetOperandOk<V[K], FieldInfoOf<T[K]>["def"], S> : never;
};

export interface SqlWrite {
  /** Runs the write guards and renders the statement without executing it. */
  compile(): CompiledSql;
  execute(): void;
}

/**
 * A write with RETURNING. compile() renders it; fetch(), fetchFirst() and fetchOne() run the whole statement once with
 * newQuery(...).all() on the app the createDbx was built for and read its RETURNING rows (fetchFirst and fetchOne do
 * not limit the write: every matched row is written first).
 */
export interface SqlReturning<R> {
  compile(): CompiledSql;
  fetch(): R[];
  fetchFirst(): R | null;
  fetchOne(): R;
}

/** An aliased window or aggregate result, which SQLite refuses in RETURNING. */
type WindowItem<I> = I extends AliasedExpr<infer E> ? (E extends Windowed | Aggregated ? true : never) : never;

/** RETURNING items reference only the target alias A and hold no window or aggregate expression. */
export type ReturningCheck<S extends readonly SelectItem[], A extends string> = [Exclude<ItemTables<S>, A>] extends [never]
  ? [WindowItem<S[number]>] extends [never]
    ? unknown
    : never
  : never;

interface Returns<T> {
  /** RETURNING items: fields and expressions of the target table, aliased expressions and star() (*). */
  returning<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S> & ReturningCheck<S, AliasOf<T>>): SqlReturning<SqlRow<S, never, ColsOf<T>>>;
}

type OpenConflict<Closed extends boolean> = Closed extends true ? never : unknown;

/** Closed: a clause without a conflict target was added, which must be the last one. */
export interface SqlInsert<T = AnyTable, Closed extends boolean = false> extends SqlWrite, Returns<T> {
  allowProtectedTable(): SqlInsert<T, Closed>;
  /** ON CONFLICT (columns): repeatable; only the last clause may name no columns. */
  onConflict<const C extends readonly Columns<T>[]>(...columns: C & OpenConflict<Closed>): SqlConflictStep<T, C extends readonly [] ? true : Closed>;
}

export interface SqlConflictStep<T, Closed extends boolean> {
  /** WHERE of the conflict target (a partial unique index); only after columns. */
  where(condition: SqlCondition<AliasOf<T>>): SqlConflictStep<T, Closed>;
  doNothing(): SqlInsert<T, Closed>;
  /** DO UPDATE SET: values may reference the target and excluded(table), the row that failed to insert. */
  doUpdate<const V extends SetRow<T>>(values: V & SetCheck<T, V, AliasOf<T> | "excluded">): SqlUpsertUpdate<T, Closed>;
  /** DO UPDATE SET (a, b, ...) = a row() or a subquery, over the target and excluded(table). */
  doUpdateRow<const C extends readonly [Columns<T>, ...Columns<T>[]]>(columns: C, value: RowSource<T, C, AliasOf<T> | "excluded">): SqlUpsertUpdate<T, Closed>;
}

export interface SqlUpsertUpdate<T, Closed extends boolean> extends SqlInsert<T, Closed> {
  /** A further DO UPDATE assignment (a, b, ...) = a row() or a subquery, after the column ones. */
  setRow<const C extends readonly [Columns<T>, ...Columns<T>[]]>(columns: C, value: RowSource<T, C, AliasOf<T> | "excluded">): SqlUpsertUpdate<T, Closed>;
  /** DO UPDATE ... WHERE: the conflicting row is updated only where it holds. */
  where(condition: SqlCondition<AliasOf<T> | "excluded">): SqlInsert<T, Closed>;
}

type InsertValue<D extends DefInfo> = StoredValue<D> | (D["nullable"] extends true ? null : never);

/** Rows an INSERT ... SELECT may produce for T: output keys are fields of T with their stored value types. */
export type InsertSelectRow<T> = { [K in Columns<T>]?: InsertValue<FieldInfoOf<T[K]>["def"]> };

type KnownKeys<T, R> = [Exclude<keyof R, Columns<T>>] extends [never] ? unknown : never;

export interface SqlInsertStep<T> {
  /** INSERT INTO T (output keys) SELECT ...: one statement; output keys must be fields of T. */
  select<R extends InsertSelectRow<T>>(query: SelectOf<R, never> & KnownKeys<T, R>): SqlInsert<T>;
  /** One row or several of the same columns; a cell is a stored value (bound) or an expression over no table. */
  values<const V extends SetRow<T>>(rows: (V & SetCheck<T, V, never>) | readonly (V & SetCheck<T, V, never>)[]): SqlInsert<T>;
  /** DEFAULT VALUES: one row of column defaults. */
  defaultValues(): SqlInsert<T>;
}

/** The value types of columns C of T, by position: what setRow() takes. */
type ColumnValues<T, C extends readonly unknown[]> = { -readonly [I in keyof C]: C[I] extends Columns<T> ? InsertValue<FieldInfoOf<T[C[I]]>["def"]> : never };

/** setRow() value: a row() of the columns' types or a subquery with those column types. */
type RowSource<T, C extends readonly unknown[], S extends string> =
  | RowValue<ColumnValues<T, C>, S>
  | { readonly node: SqlQueryNode; readonly columns?: { readonly types: ColumnValues<T, C> }; readonly outer?: { readonly tables: S } };

/** S: the tables SET and WHERE may reference, the target and the FROM sources. */
export interface SqlUpdate<T, S extends string = AliasOf<T>> extends SqlWrite, Returns<T> {
  set<const V extends SetRow<T>>(values: V & SetCheck<T, V, S>): SqlUpdate<T, S>;
  /** (a, b, ...) = a row() or a subquery with as many columns. */
  setRow<const C extends readonly [Columns<T>, ...Columns<T>[]]>(columns: C, value: RowSource<T, C, S>): SqlUpdate<T, S>;
  /** UPDATE ... FROM sources, which SET and WHERE may reference; RETURNING may not. */
  from<const F extends readonly [FromSource, ...FromSource[]]>(...sources: F & DistinctAliases<F>): SqlUpdate<T, S | SourceAlias<F[number]>>;
  where(condition: SqlCondition<S>): SqlUpdate<T, S>;
  /** Opts in to updating every row when there is no condition. */
  allRows(): SqlUpdate<T, S>;
  /** Opts in to writing auth collections and PocketBase system tables. */
  allowProtectedTable(): SqlUpdate<T, S>;
  /** INDEXED BY index on the target. */
  indexedBy(index: string): SqlUpdate<T, S>;
  /** NOT INDEXED on the target. */
  notIndexed(): SqlUpdate<T, S>;
}

export interface SqlUpdateStep<T, S extends string = AliasOf<T>> {
  set<const V extends SetRow<T>>(values: V & SetCheck<T, V, S>): SqlUpdate<T, S>;
  setRow<const C extends readonly [Columns<T>, ...Columns<T>[]]>(columns: C, value: RowSource<T, C, S>): SqlUpdate<T, S>;
  /** UPDATE ... FROM sources before the assignments that read them; SQL renders FROM after SET. */
  from<const F extends readonly [FromSource, ...FromSource[]]>(...sources: F & DistinctAliases<F>): SqlUpdateStep<T, S | SourceAlias<F[number]>>;
}

export interface SqlDelete<T extends AnyTable = AnyTable> extends SqlWrite, Returns<T> {
  where(condition: SqlCondition<AliasOf<T>>): SqlDelete<T>;
  allRows(): SqlDelete<T>;
  allowProtectedTable(): SqlDelete<T>;
  indexedBy(index: string): SqlDelete<T>;
  notIndexed(): SqlDelete<T>;
}

export interface SqlWriteStart {
  insertInto<T extends AnyTable>(table: T): SqlInsertStep<T>;
  /** INSERT OR ABORT | FAIL | IGNORE | REPLACE | ROLLBACK INTO table. */
  insertOr<T extends AnyTable>(mode: InsertMode, table: T): SqlInsertStep<T>;
  /** REPLACE INTO table. */
  replaceInto<T extends AnyTable>(table: T): SqlInsertStep<T>;
  update<T extends AnyTable>(table: T): SqlUpdateStep<T>;
  /** UPDATE OR ABORT | FAIL | IGNORE | REPLACE | ROLLBACK table; the write guards apply as to update(). */
  updateOr<T extends AnyTable>(mode: InsertMode, table: T): SqlUpdateStep<T>;
  deleteFrom<T extends AnyTable>(table: T): SqlDelete<T>;
}

/** excluded.<column> in onConflict().doUpdate(): the row the INSERT could not write. */
export function excluded<T extends AnyTable>(table: T): Aliased<T, "excluded"> {
  return alias(table, "excluded");
}

type InputRow = Readonly<Record<string, unknown>>;
type Row = Record<string, unknown>;

/** What createDbx injects: compile with the guards, execution, the RETURNING read terminals and the FROM source conversion. */
export interface WriteRuntime {
  compile(node: WriteNode): CompiledSql;
  execute(compiled: CompiledSql): void;
  returning(node: WriteNode): { fetch(): Row[]; fetchFirst(): Row | null; fetchOne(): Row };
  sources(sources: readonly unknown[]): readonly TableSource[];
}

const INSERT_MODES: ReadonlySet<string> = new Set<InsertMode>(["abort", "fail", "ignore", "replace", "rollback"]);

function checkedMode(mode: InsertMode, what: string): InsertMode {
  if (!INSERT_MODES.has(mode)) throw new PbQueryError(`${what} mode must be abort, fail, ignore, replace or rollback, got ${String(mode)}`);
  return mode;
}

function assertColumn(table: AnyTable, column: string): void {
  if (!Object.prototype.hasOwnProperty.call(table[META].fields, column)) throw new PbQueryError(`${column} is not a field of ${table[META].name}`);
}

/** set() keeps plain values bound; only expression objects become SQL. */
function setValues(table: AnyTable, values: InputRow): SetValue[] {
  const columns = Object.keys(values);
  for (const column of columns) assertColumn(table, column);
  return columns.map((column) => setValue(column, operandNode(values[column])));
}

/** One pass over the rows into a flat cell list; unknown columns and bad values of any row are reported before shape errors. */
function insertValues(table: AnyTable, rows: readonly InputRow[]): InsertValuesNode {
  const count = listLength(rows);
  if (count === 0) throw new PbQueryError("insertInto().values() needs at least one row");
  const columns = Object.keys(rows[0] as InputRow);
  for (let c = 0; c < columns.length; c++) assertColumn(table, columns[c] as string);
  const cells: (Scalar | ExprNode)[] = [];
  let emptyRow = false;
  let sameColumns = true;
  for (let r = 0; r < count; r++) {
    const row = rows[r] as InputRow;
    const keys = r === 0 ? columns : Object.keys(row);
    if (keys.length === 0) emptyRow = true;
    if (keys.length !== columns.length) sameColumns = false;
    for (let c = 0; c < keys.length; c++) {
      if (keys[c] === columns[c]) continue;
      assertColumn(table, keys[c] as string);
      sameColumns = false;
    }
    for (let c = 0; c < keys.length; c++) {
      const value = row[keys[c] as string];
      cells.push(typeof value === "string" ? value : isExprNode(value) ? value.node : scalarOf(value));
    }
  }
  if (emptyRow) throw new PbQueryError("insertInto().values() rows need at least one column");
  if (!sameColumns) throw new PbQueryError("insertInto().values() rows must have the same columns in the same order");
  return insertValuesNode(columns, cells);
}

/** what: the call named in errors, update().setRow() or the upsert's doUpdateRow()/setRow(). */
function rowAssignment(table: AnyTable, columns: readonly string[], value: unknown, what = "update().setRow()"): SetRowValue {
  if (!Array.isArray(columns) || columns.length === 0) throw new PbQueryError(`${what} needs at least one column`);
  for (const column of columns) assertColumn(table, column);
  const node = typeof value === "object" && value !== null ? (value as { readonly node?: RowNode | SqlQueryNode }).node : undefined;
  if (node === undefined || (node.kind !== "row" && node.kind !== "sqlSelect" && node.kind !== "sqlCompound" && node.kind !== "sqlValues")) {
    throw new PbQueryError(`${what} takes a row() value or a subquery`);
  }
  const width = node.kind === "row" ? node.values.length : querySlots(node).length;
  if (width !== columns.length) throw new PbQueryError(`${what} assigns ${columns.length} columns from ${width} values`);
  return Object.freeze([Object.freeze([...columns]), node] as const);
}

/** RETURNING items: star() stands for the target's columns; output keys must differ and SQLite's restrictions hold. */
function returningItems(table: AnyTable, items: readonly SelectItem[]): readonly SelectItemNode[] {
  const nodes = items.map((item) =>
    item.node.kind === "star" && item.node.alias === undefined ? starNode(undefined, starOf(table as never).node.columns) : item.node,
  );
  if (nodes.length === 0) throw new PbQueryError("returning() needs at least one item");
  const keys = resultColumns(nodes).map(outputKey);
  const repeated = keys.find((key, i) => keys.indexOf(key) !== i);
  if (repeated !== undefined) throw new PbQueryError(`returning() names the output column ${repeated} twice; alias one with .as()`);
  const violation = returningViolation(nodes, table[META].alias);
  if (violation !== undefined) throw new PbQueryError(`RETURNING cannot hold ${violation}: SQLite allows only non-aggregate expressions over the target table`);
  return Object.freeze(nodes);
}

/** Builds the immutable SQL write builders; the adapter injects compile (with the guards), execution and reads. clause: a WITH prefix. */
export function createWriteStart(runtime: WriteRuntime, clause?: WithClause): SqlWriteStart {
  const base = (table: AnyTable, kind: WriteNode["kind"], patch?: Partial<WriteNode>): WriteNode => {
    const meta = table[META];
    const node = sqlWriteNode(kind, writeTableRef(meta.name, meta.alias, meta.kind, schemaOf(table)));
    const extra = clause === undefined ? patch : Object.assign({ with: clause }, patch);
    return extra === undefined ? node : patchNode(node, extra);
  };

  /** upsert: the builder after doUpdate(), whose where() is the DO UPDATE WHERE of the last clause. */
  const updateStep = (table: AnyTable, node: WriteNode): object =>
    Object.freeze({
      set: (values: InputRow) => (builder(table, node) as { set(v: InputRow): unknown }).set(values),
      setRow: (columns: readonly string[], value: unknown) => (builder(table, node) as { setRow(c: readonly string[], v: unknown): unknown }).setRow(columns, value),
      from: (...sources: unknown[]) => updateStep(table, withSources(node, sources)),
    });

  const withSources = (node: WriteNode, sources: readonly unknown[]): WriteNode => {
    if (sources.length === 0) throw new PbQueryError("update().from() needs at least one source");
    return patchNode(node, { from: Object.freeze([...(node.from ?? []), ...runtime.sources(sources)]) });
  };

  const builder = (table: AnyTable, node: WriteNode, upsert = false): object => {
    const next = (patch: Partial<WriteNode>) => builder(table, patchNode(node, patch));
    const hint = (index: string | null) => next({ table: Object.freeze(Object.assign({}, node.table, { indexedBy: index })) });
    /** The last upsert clause, patched; the builder keeps its DO UPDATE methods. */
    const patchLast = (patch: (last: UpsertNode) => Partial<UpsertNode>, updating: boolean) => {
      const upserts = node.upserts as readonly UpsertNode[];
      const last = upserts[upserts.length - 1] as UpsertNode;
      return builder(table, patchNode(node, { upserts: Object.freeze([...upserts.slice(0, -1), patchNode(last, patch(last))]) }), updating);
    };
    const upsertWhere = (condition: Condition) =>
      patchLast((last) => ({ where: last.where === undefined ? condition.node : and({ node: last.where } as Condition, condition).node }), false);
    const upsertSetRow = (columns: readonly string[], value: unknown) =>
      patchLast((last) => ({ setRows: Object.freeze([...(last.setRows ?? []), rowAssignment(table, columns, value, "doUpdate().setRow()")]) }), true);
    return Object.freeze({
      set: (values: InputRow) => {
        const assignments = setValues(table, values);
        if (assignments.length === 0) throw new PbQueryError("update().set() needs at least one column");
        return next({ set: Object.freeze([...node.set, ...assignments]) });
      },
      setRow: (columns: readonly string[], value: unknown) =>
        upsert ? upsertSetRow(columns, value) : next({ setRows: Object.freeze([...(node.setRows ?? []), rowAssignment(table, columns, value)]) }),
      from: (...sources: unknown[]) => builder(table, withSources(node, sources)),
      where: (condition: Condition) => (upsert ? upsertWhere(condition) : next({ where: and({ node: node.where } as Condition, condition).node })),
      allRows: () => next({ allRows: true }),
      allowProtectedTable: () => next({ allowProtectedTable: true }),
      indexedBy: (index: string) => {
        assertIdentifier(index, "index name");
        return hint(index);
      },
      notIndexed: () => hint(null),
      onConflict: (...columns: string[]) => {
        if (node.upserts?.some((upsertClause) => upsertClause.target === undefined)) {
          throw new PbQueryError("onConflict(): only the last ON CONFLICT clause may omit its columns");
        }
        for (const column of columns) assertColumn(table, column);
        return conflictStep(table, node, Object.freeze(columns.length === 0 ? {} : { target: Object.freeze([...columns]) }));
      },
      returning: (...items: SelectItem[]) => {
        const returning = patchNode(node, { returning: returningItems(table, items) });
        const reads = runtime.returning(returning);
        return Object.freeze({ compile: () => runtime.compile(returning), fetch: reads.fetch, fetchFirst: reads.fetchFirst, fetchOne: reads.fetchOne });
      },
      compile: () => runtime.compile(node),
      execute: () => runtime.execute(runtime.compile(node)),
    });
  };

  const conflictStep = (table: AnyTable, node: WriteNode, upsert: UpsertNode): object => {
    const added = (done: UpsertNode, updating: boolean) =>
      builder(table, patchNode(node, { upserts: Object.freeze([...(node.upserts ?? []), Object.freeze(done)]) }), updating);
    return Object.freeze({
      where: (condition: Condition) => {
        if (upsert.target === undefined) throw new PbQueryError("onConflict().where() needs conflict columns");
        const targetWhere = upsert.targetWhere === undefined ? condition.node : and({ node: upsert.targetWhere } as Condition, condition).node;
        return conflictStep(table, node, patchNode(upsert, { targetWhere }));
      },
      doNothing: () => added(upsert, false),
      doUpdate: (values: InputRow) => {
        const set = setValues(table, values);
        if (set.length === 0) throw new PbQueryError("onConflict().doUpdate() needs at least one column");
        return added(patchNode(upsert, { set: Object.freeze(set) }), true);
      },
      doUpdateRow: (columns: readonly string[], value: unknown) => {
        const setRows = Object.freeze([rowAssignment(table, columns, value, "onConflict().doUpdateRow()")]);
        return added(patchNode(upsert, { set: Object.freeze([]), setRows }), true);
      },
    });
  };

  const insertStep = (table: AnyTable, patch?: Partial<WriteNode>) =>
    Object.freeze({
      values: (rows: InputRow | readonly InputRow[]) => {
        const list = Array.isArray(rows) ? rows : [rows as InputRow];
        return builder(table, base(table, "insert", Object.assign({ values: insertValues(table, list) }, patch)));
      },
      select: (query: SelectOf<unknown>) => {
        for (const item of resultColumns(query.node.items)) assertColumn(table, outputKey(item));
        return builder(table, base(table, "insert", Object.assign({ select: query.node }, patch)));
      },
      defaultValues: () => builder(table, base(table, "insert", Object.assign({ defaultValues: true as const }, patch))),
    });

  return Object.freeze({
    insertInto: (table: AnyTable) => insertStep(table),
    insertOr: (mode: InsertMode, table: AnyTable) => insertStep(table, { mode: checkedMode(mode, "insertOr()") }),
    replaceInto: (table: AnyTable) => insertStep(table, { replaceInto: true }),
    update: (table: AnyTable) => updateStep(table, base(table, "update")),
    updateOr: (mode: InsertMode, table: AnyTable) => updateStep(table, base(table, "update", { mode: checkedMode(mode, "updateOr()") })),
    deleteFrom: (table: AnyTable) => builder(table, base(table, "delete")),
  }) as unknown as SqlWriteStart;
}
