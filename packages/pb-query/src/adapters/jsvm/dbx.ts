import { fromSources, querySlots, returningQuery, type Slot, type SqlCompoundNode, type SqlQueryNode, type SqlSelectNode, type SqlValuesNode, type TableSource, type WriteNode } from "../../ast/sql.js";
import { NoRowsError, PbQueryError, TooManyRowsError } from "../../ast/errors.js";
import {
  compileQuery,
  compileSelectParts,
  compileWrite,
  select as sqlSelect,
  selectDistinct as sqlSelectDistinct,
  selectSql,
  values as sqlValues,
  withCtes as sqlWithCtes,
} from "../../compiler/sql.js";
import type { SqlCondition } from "../../dsl/conditions.js";
import type { Sort } from "../../dsl/field.js";
import {
  type AnySqlCompound,
  type AnySqlSelect,
  type ColsOf,
  type CompoundOrderTerm,
  type PagingCount,
  type DistinctAliases,
  type FromSource,
  type GroupInScope,
  type GroupItem,
  type JoinableSource,
  type JoinSides,
  type JoinSidesOf,
  type JoinSource,
  type LeftOf,
  type MergedCols,
  type NullMerged,
  type SelectJoinMethod,
  type UsingColumn,
  type OuterOf,
  type SameArity,
  type SelectCheck,
  type SelectColumns,
  type SelectItem,
  type SelectOf,
  type SourceAlias,
  type SqlSelectStart,
  type SqlCompound,
  type SqlRow,
  type SqlSelect,
  type SqlValues,
  type UniqueKeys,
  type NoOuterRefs,
  type ItemTables,
  type ValuesColumnTypes,
  type ValuesMember,
  type ValuesRow,
  type ValuesRowOf,
} from "../../dsl/sql.js";
import { createWriteStart, type SqlWriteStart, type WriteRuntime } from "../../dsl/sql-write.js";
import { cteClause, type AnyCteTable } from "../../dsl/sql-with.js";
import { value } from "../../dsl/sql-expr.js";

export interface JsvmDbx {
  exp(sql: string, params?: Record<string, unknown>): unknown;
}

export interface JsvmSelectQuery {
  from(...tables: string[]): JsvmSelectQuery;
  innerJoin(table: string, on: unknown): JsvmSelectQuery;
  leftJoin(table: string, on: unknown): JsvmSelectQuery;
  where(condition: unknown): JsvmSelectQuery;
  groupBy(...columns: string[]): JsvmSelectQuery;
  having(condition: unknown): JsvmSelectQuery;
  orderBy(...columns: string[]): JsvmSelectQuery;
  limit(count: number): JsvmSelectQuery;
  offset(count: number): JsvmSelectQuery;
  distinct(distinct: boolean): JsvmSelectQuery;
  bind(params: Record<string, unknown>): JsvmSelectQuery;
  all(rows: unknown): void;
}

export interface JsvmRawQuery {
  bind(params: Record<string, unknown>): JsvmRawQuery;
  all(rows: unknown): void;
  execute(): unknown;
}

export interface JsvmDb {
  select(...columns: string[]): JsvmSelectQuery;
  newQuery(sql: string): JsvmRawQuery;
}

/** The minimal app createDbx needs: e.app, a txApp from runInTransaction or any object with db(). */
export interface JsvmDbApp {
  db(): JsvmDb;
}

/** JSVM globals the SQL reads scan with; createDbx options may inject them instead of the globals. */
export interface JsvmDbxHelpers {
  DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
  arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;
  nullString: () => unknown;
  nullInt: () => unknown;
  nullFloat: () => unknown;
  nullBool: () => unknown;
}

export interface DbxOptions {
  helpers?: Partial<JsvmDbxHelpers>;
}

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;
declare const nullString: () => unknown;
declare const nullInt: () => unknown;
declare const nullFloat: () => unknown;
declare const nullBool: () => unknown;

/** Resolved at execution: an injected helper wins, else the JSVM global. */
export function jsvmHelpers(injected: Partial<JsvmDbxHelpers>): JsvmDbxHelpers {
  const helpers = {
    DynamicModel: injected.DynamicModel ?? (typeof DynamicModel === "undefined" ? undefined : DynamicModel),
    arrayOf: injected.arrayOf ?? (typeof arrayOf === "undefined" ? undefined : arrayOf),
    nullString: injected.nullString ?? (typeof nullString === "undefined" ? undefined : nullString),
    nullInt: injected.nullInt ?? (typeof nullInt === "undefined" ? undefined : nullInt),
    nullFloat: injected.nullFloat ?? (typeof nullFloat === "undefined" ? undefined : nullFloat),
    nullBool: injected.nullBool ?? (typeof nullBool === "undefined" ? undefined : nullBool),
  };
  if (
    helpers.DynamicModel === undefined ||
    helpers.arrayOf === undefined ||
    helpers.nullString === undefined ||
    helpers.nullInt === undefined ||
    helpers.nullFloat === undefined ||
    helpers.nullBool === undefined
  ) {
    throw new PbQueryError("createDbx needs the PocketBase JSVM globals DynamicModel, arrayOf, nullString, nullInt, nullFloat and nullBool");
  }
  return helpers as JsvmDbxHelpers;
}

/** What a builder executes against: the caller's app and the helpers injected into createDbx. */
interface Target {
  readonly app: JsvmDbApp;
  readonly helpers: Partial<JsvmDbxHelpers>;
}

type Helpers = JsvmDbxHelpers;

function slotValue(helpers: Helpers, { type, nullable }: Slot): unknown {
  switch (type) {
    case "NUMERIC":
      // -0 keeps a float slot; 0 would scan as an integer and reject fractional values.
      return nullable ? helpers.nullFloat() : -0;
    case "INTEGER":
      return nullable ? helpers.nullInt() : 0;
    case "BOOLEAN":
      return nullable ? helpers.nullBool() : false;
    default:
      return nullable ? helpers.nullString() : "";
  }
}

/**
 * DynamicModel turns each key into a Go struct field and exposes it under PocketBase's own JS name, so some valid output
 * keys cannot be read back: sF arrives as sf, oAuth2 as oauth2, and _x or a case-only pair makes the request fail. These
 * keys keep their name.
 */
const SCANNABLE_KEY = /^[a-z][0-9_]*(?:[A-Z]?[a-z][A-Za-z0-9_]*)?$/;
const isScannable = (key: string) => key !== "oAuth2" && SCANNABLE_KEY.test(key);

export interface RowPlan {
  readonly shape: Record<string, unknown>;
  /** Set when a key is not scannable: the query names its output columns c0, c1, ... and the rows are mapped back to these keys. */
  readonly keys?: readonly string[];
  /** Shape names of the BLOB columns, which the compiler wraps in hex(): their text is decoded into a Uint8Array. */
  readonly blobs?: ReadonlySet<string>;
}

function rowPlan(node: SqlQueryNode, helpers: Helpers): RowPlan {
  const slots = querySlots(node);
  const shape: Record<string, unknown> = {};
  for (const [key, slot] of slots) {
    if (!isScannable(key)) return positionalPlan(slots, helpers);
    shape[key] = slotValue(helpers, slot);
  }
  return withBlobs({ shape }, slots);
}

function positionalPlan(slots: ReturnType<typeof querySlots>, helpers: Helpers): RowPlan {
  const shape: Record<string, unknown> = {};
  slots.forEach(([, slot], i) => (shape[`c${i}`] = slotValue(helpers, slot)));
  return withBlobs({ shape, keys: slots.map(([key]) => key) }, slots);
}

/** The shape names follow the slot order. */
function withBlobs(plan: RowPlan, slots: ReturnType<typeof querySlots>): RowPlan {
  const blobs = Object.keys(plan.shape).filter((_, i) => slots[i]?.[1].blob === true);
  return blobs.length === 0 ? plan : Object.assign({ blobs: new Set(blobs) }, plan);
}

/** The bytes of hex() text; the empty text of a zero-length BLOB is an empty Uint8Array. */
function bytesOf(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return bytes;
}

type Row = Record<string, unknown>;

export function scan(helpers: Helpers, { shape, keys, blobs }: RowPlan, execute: (rows: unknown) => void): Row[] {
  const rows = helpers.arrayOf(new helpers.DynamicModel(shape));
  execute(rows);
  const names = Object.keys(shape);
  // null* helpers are the only object slots; a non-NULL value in them scans as a Go wrapper whose valueOf() is the primitive.
  const nullable = names.map((name) => typeof shape[name] === "object");
  const blob = names.map((name) => blobs?.has(name) === true);
  const count = rows.length;
  const width = names.length;
  const scanned: Row[] = [];
  for (let r = 0; r < count; r++) {
    const model = rows[r] as Row;
    const row: Row = {};
    for (let i = 0; i < width; i++) {
      const name = names[i] as string;
      const value = model[name];
      const scanned = nullable[i] ? (value === null || value === undefined ? null : (value as { valueOf(): unknown }).valueOf()) : value;
      row[name] = blob[i] && scanned !== null ? bytesOf(scanned as string) : scanned;
    }
    scanned.push(keys === undefined ? row : renamed(row, keys));
  }
  return scanned;
}

/** defineProperty, because an assignment to a __proto__ key would be lost. */
function renamed(row: Row, keys: readonly string[]): Row {
  const out: Row = {};
  keys.forEach((key, i) => Object.defineProperty(out, key, { value: row[`c${i}`], enumerable: true, writable: true, configurable: true }));
  return out;
}

/**
 * max/probe cap the compiled limit like capped() without building a new limited query. A limit(expr) is kept for
 * fetchFirst, which reads the first row of its result; the fetchOne probe replaces it like a literal limit.
 */
function runSelect({ app, helpers: injected }: Target, node: SqlSelectNode, max?: number, probe = false): Row[] {
  const helpers = jsvmHelpers(injected);
  const plan = rowPlan(node, helpers);
  const parts = compileSelectParts(node, plan.keys !== undefined);
  if (max !== undefined && (probe || node.limitExpr === undefined)) parts.limit = probe ? max : Math.min(node.limit ?? max, max);
  return scan(helpers, plan, (rows) => app.db().newQuery(selectSql(parts)).bind(parts.params).all(rows));
}

function runCompound({ app, helpers: injected }: Target, node: SqlCompoundNode | SqlValuesNode): Row[] {
  const helpers = jsvmHelpers(injected);
  const plan = rowPlan(node, helpers);
  const { sql, params } = compileQuery(node, plan.keys !== undefined);
  return scan(helpers, plan, (rows) => app.db().newQuery(sql).bind(params).all(rows));
}

/**
 * fetchFirst only tightens an existing limit (a limit(expr) stays, and the first row of its result is read); the fetchOne
 * probe replaces it so two matching rows are always seen.
 */
function capped<Q extends { readonly node: { readonly limit?: number; readonly limitExpr?: unknown }; limit(count: number): Q }>(query: Q, max?: number, probe = false): Q {
  if (max === undefined || (!probe && query.node.limitExpr !== undefined)) return query;
  return query.limit(probe ? max : Math.min(query.node.limit ?? max, max));
}

/** The table a fetchOne() message names: the first FROM source's, "select" without FROM. */
function sourceName(source: TableSource | undefined): string {
  if (source === undefined) return "select";
  return "joins" in source ? sourceName(source.from) : source.name;
}

function fetchOneOf(rows: Row[], from: string): Row {
  if (rows.length === 0) throw new NoRowsError(`fetchOne(): no ${from} row matched`);
  if (rows.length > 1) throw new TooManyRowsError(`fetchOne(): more than one ${from} row matched`);
  return rows[0] as Row;
}

/** A compound member: a select, or a VALUES query matched by position (C), or a createDbx builder holding one. */
type UnionInput<R, F extends string = string, C = unknown> =
  | SelectOf<R, F>
  | ValuesMember<C>
  | { readonly query: SelectOf<R, F> | ValuesMember<C> };

/** C: the first member's column value types by position, which every VALUES member is checked against. */
export interface DbxCompound<R, Free extends string = never, C = never> {
  readonly query: SqlCompound<R, Free, C>;
  union<F extends string = never>(query: UnionInput<R, F, C>): DbxCompound<R, Free | F, C>;
  unionAll<F extends string = never>(query: UnionInput<R, F, C>): DbxCompound<R, Free | F, C>;
  intersect<F extends string = never>(query: UnionInput<R, F, C>): DbxCompound<R, Free | F, C>;
  except<F extends string = never>(query: UnionInput<R, F, C>): DbxCompound<R, Free | F, C>;
  orderBy(...terms: CompoundOrderTerm<R>[]): DbxCompound<R, Free, C>;
  limit(count: PagingCount): DbxCompound<R, Free, C>;
  offset(count: PagingCount): DbxCompound<R, Free, C>;
  fetch(...check: NoOuterRefs<Free>): R[];
  fetchFirst(...check: NoOuterRefs<Free>): R | null;
  fetchOne(...check: NoOuterRefs<Free>): R;
}

export interface DbxJoinStep<S extends readonly SelectItem[], Scope extends string, Left extends string, Refs extends string, Cols = unknown, J extends JoinSides = never> {
  on<X extends string = never>(condition: SqlCondition<X>): DbxSelect<S, Scope, Left, Refs | X, Cols>;
  using<const C extends readonly [UsingColumn<J>, ...UsingColumn<J>[]]>(...columns: C): DbxSelect<S, Scope, Left, Refs, MergedCols<Cols, J, C[number]>>;
  withoutOn(): DbxSelect<S, Scope, Left, Refs, Cols>;
}

export interface DbxSelect<S extends readonly SelectItem[], Scope extends string, Left extends string, Refs extends string = never, Cols = unknown> {
  readonly query: SqlSelect<S, Scope, Left, Refs, Cols>;
  innerJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): DbxJoinStep<S, Scope | SourceAlias<T>, Left | LeftOf<T>, Refs | OuterOf<T>, Cols & ColsOf<T>, JoinSidesOf<"inner", Cols, Left, T>>;
  leftJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): DbxJoinStep<S, Scope | SourceAlias<T>, Left | SourceAlias<T>, Refs | OuterOf<T>, Cols & ColsOf<T>, JoinSidesOf<"left", Cols, Left, T>>;
  crossJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): DbxJoinStep<S, Scope | SourceAlias<T>, Left | LeftOf<T>, Refs | OuterOf<T>, Cols & ColsOf<T>, JoinSidesOf<"cross", Cols, Left, T>>;
  rightJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): DbxJoinStep<S, Scope | SourceAlias<T>, Left | Scope | LeftOf<T>, Refs | OuterOf<T>, NullMerged<Cols> & ColsOf<T>, JoinSidesOf<"right", Cols, Left, T>>;
  fullJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): DbxJoinStep<S, Scope | SourceAlias<T>, Left | Scope | SourceAlias<T>, Refs | OuterOf<T>, NullMerged<Cols> & ColsOf<T>, JoinSidesOf<"full", Cols, Left, T>>;
  naturalJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): DbxSelect<S, Scope | SourceAlias<T>, Left | LeftOf<T>, Refs | OuterOf<T>, MergedCols<Cols & ColsOf<T>, JoinSidesOf<"inner", Cols, Left, T>, UsingColumn<JoinSidesOf<"inner", Cols, Left, T>>>>;
  naturalLeftJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): DbxSelect<S, Scope | SourceAlias<T>, Left | SourceAlias<T>, Refs | OuterOf<T>, MergedCols<Cols & ColsOf<T>, JoinSidesOf<"left", Cols, Left, T>, UsingColumn<JoinSidesOf<"left", Cols, Left, T>>>>;
  naturalRightJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): DbxSelect<
    S,
    Scope | SourceAlias<T>,
    Left | Scope | LeftOf<T>,
    Refs | OuterOf<T>,
    MergedCols<NullMerged<Cols> & ColsOf<T>, JoinSidesOf<"right", Cols, Left, T>, UsingColumn<JoinSidesOf<"right", Cols, Left, T>>>
  >;
  naturalFullJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): DbxSelect<
    S,
    Scope | SourceAlias<T>,
    Left | Scope | SourceAlias<T>,
    Refs | OuterOf<T>,
    MergedCols<NullMerged<Cols> & ColsOf<T>, JoinSidesOf<"full", Cols, Left, T>, UsingColumn<JoinSidesOf<"full", Cols, Left, T>>>
  >;
  where<X extends string = never>(condition: SqlCondition<X>): DbxSelect<S, Scope, Left, Refs | X, Cols>;
  groupBy<const G extends readonly GroupItem[]>(...items: G & GroupInScope<G, Scope>): DbxSelect<S, Scope, Left, Refs, Cols>;
  having<X extends string = never>(condition: SqlCondition<X>): DbxSelect<S, Scope, Left, Refs | X, Cols>;
  orderBy(...sorts: Sort<Scope, string, unknown>[]): DbxSelect<S, Scope, Left, Refs, Cols>;
  limit(count: PagingCount): DbxSelect<S, Scope, Left, Refs, Cols>;
  offset(count: PagingCount): DbxSelect<S, Scope, Left, Refs, Cols>;
  union<F extends string = never>(
    query: UnionInput<SqlRow<S, Left, Cols>, F, SelectColumns<S, Left>>,
  ): DbxCompound<SqlRow<S, Left, Cols>, Exclude<Refs, Scope> | F, SelectColumns<S, Left>>;
  unionAll<F extends string = never>(
    query: UnionInput<SqlRow<S, Left, Cols>, F, SelectColumns<S, Left>>,
  ): DbxCompound<SqlRow<S, Left, Cols>, Exclude<Refs, Scope> | F, SelectColumns<S, Left>>;
  intersect<F extends string = never>(
    query: UnionInput<SqlRow<S, Left, Cols>, F, SelectColumns<S, Left>>,
  ): DbxCompound<SqlRow<S, Left, Cols>, Exclude<Refs, Scope> | F, SelectColumns<S, Left>>;
  except<F extends string = never>(
    query: UnionInput<SqlRow<S, Left, Cols>, F, SelectColumns<S, Left>>,
  ): DbxCompound<SqlRow<S, Left, Cols>, Exclude<Refs, Scope> | F, SelectColumns<S, Left>>;
  fetch(...check: SelectCheck<Refs, Scope, S, Cols>): SqlRow<S, Left, Cols>[];
  fetchFirst(...check: SelectCheck<Refs, Scope, S, Cols>): SqlRow<S, Left, Cols> | null;
  fetchOne(...check: SelectCheck<Refs, Scope, S, Cols>): SqlRow<S, Left, Cols>;
}

type UnionToIntersection<U> = (U extends unknown ? (u: U) => void : never) extends (i: infer I) => void ? I : never;

/** dbx.select(...) before from(): it runs as a select without FROM, and from() takes one or more sources. */
export interface DbxSelectStep<S extends readonly SelectItem[]> extends Omit<DbxSelect<S, never, never, ItemTables<S>>, SelectJoinMethod> {
  from<const T extends readonly [FromSource, ...FromSource[]]>(
    ...sources: T & DistinctAliases<T>
  ): DbxSelect<S, SourceAlias<T[number]>, LeftOf<T[number]>, ItemTables<S> | OuterOf<T[number]>, UnionToIntersection<ColsOf<T[number]>>>;
}

/** dbx.values(...rows): a VALUES query that runs on the bound app. */
export interface DbxValues<R, C = unknown> {
  readonly query: SqlValues<R, C>;
  fetch(): R[];
  fetchFirst(): R | null;
  fetchOne(): R;
}

/** dbx.withCtes(...ctes): the select and write starters of a statement that starts with the CTEs' WITH clause, run on the bound app. */
export interface DbxWithStart extends SqlWriteStart {
  select<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): DbxSelectStep<S>;
  selectDistinct<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): DbxSelectStep<S>;
  values<const R extends readonly [ValuesRow, ...ValuesRow[]]>(...rows: R & SameArity<R>): DbxValues<ValuesRowOf<R>, ValuesColumnTypes<R>>;
}

/**
 * Server-only SQL access. insertInto/update/deleteFrom write straight to SQLite: they bypass Record validation,
 * hooks and API rules, and refuse protected tables or condition-less update/delete without explicit opt-ins.
 */
export interface Dbx extends SqlWriteStart {
  select<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): DbxSelectStep<S>;
  selectDistinct<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): DbxSelectStep<S>;
  values<const R extends readonly [ValuesRow, ...ValuesRow[]]>(...rows: R & SameArity<R>): DbxValues<ValuesRowOf<R>, ValuesColumnTypes<R>>;
  /** WITH [RECURSIVE] over cte() and recursiveCte() declarations, each reading only those before it. */
  withCtes<const T extends readonly [AnyCteTable, ...AnyCteTable[]]>(...ctes: T & DistinctAliases<T>): DbxWithStart;
}

const unionMember = (input: UnionInput<unknown>): SelectOf<unknown> | ValuesMember<unknown> => ("query" in input ? input.query : input);

// The target sits under a symbol so the shared methods reach it without making it an enumerable builder field.
const APP = Symbol("app");

interface CompoundState {
  readonly [APP]: Target;
  readonly query: AnySqlCompound;
}

const compoundMethods = {
  union(this: CompoundState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.union(unionMember(other) as never));
  },
  unionAll(this: CompoundState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.unionAll(unionMember(other) as never));
  },
  intersect(this: CompoundState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.intersect(unionMember(other) as never));
  },
  except(this: CompoundState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.except(unionMember(other) as never));
  },
  orderBy(this: CompoundState, ...terms: CompoundOrderTerm<unknown>[]) {
    return wrapCompound(this[APP], this.query.orderBy(...terms));
  },
  limit(this: CompoundState, count: PagingCount) {
    return wrapCompound(this[APP], this.query.limit(count));
  },
  offset(this: CompoundState, count: PagingCount) {
    return wrapCompound(this[APP], this.query.offset(count));
  },
  fetch(this: CompoundState) {
    return runCompound(this[APP], this.query.node);
  },
  fetchFirst(this: CompoundState) {
    return runCompound(this[APP], capped(this.query, 1).node)[0] ?? null;
  },
  fetchOne(this: CompoundState) {
    return fetchOneOf(runCompound(this[APP], capped(this.query, 2, true).node), sourceName(this.query.node.first.from));
  },
};

function wrapCompound(target: Target, query: AnySqlCompound): DbxCompound<unknown, string> {
  return Object.freeze({ __proto__: compoundMethods, [APP]: target, query }) as unknown as DbxCompound<unknown, string>;
}

interface SelectState {
  readonly [APP]: Target;
  readonly query: AnySqlSelect;
}

interface JoinStepState {
  on(condition: SqlCondition): AnySqlSelect;
  using(...columns: string[]): AnySqlSelect;
  withoutOn(): AnySqlSelect;
}

const join = (state: SelectState, step: JoinStepState) =>
  Object.freeze({
    on: (condition: SqlCondition) => wrap(state[APP], step.on(condition)),
    using: (...columns: string[]) => wrap(state[APP], step.using(...columns)),
    withoutOn: () => wrap(state[APP], step.withoutOn()),
  });

const selectMethods = {
  innerJoin(this: SelectState, table: JoinableSource) {
    return join(this, this.query.innerJoin(table as never));
  },
  leftJoin(this: SelectState, table: JoinableSource) {
    return join(this, this.query.leftJoin(table as never));
  },
  crossJoin(this: SelectState, table: JoinableSource) {
    return join(this, this.query.crossJoin(table as never));
  },
  rightJoin(this: SelectState, table: JoinableSource) {
    return join(this, this.query.rightJoin(table as never));
  },
  fullJoin(this: SelectState, table: JoinableSource) {
    return join(this, this.query.fullJoin(table as never));
  },
  naturalJoin(this: SelectState, table: JoinableSource) {
    return wrap(this[APP], this.query.naturalJoin(table as never));
  },
  naturalLeftJoin(this: SelectState, table: JoinableSource) {
    return wrap(this[APP], this.query.naturalLeftJoin(table as never));
  },
  naturalRightJoin(this: SelectState, table: JoinableSource) {
    return wrap(this[APP], this.query.naturalRightJoin(table as never));
  },
  naturalFullJoin(this: SelectState, table: JoinableSource) {
    return wrap(this[APP], this.query.naturalFullJoin(table as never));
  },
  where(this: SelectState, condition: SqlCondition) {
    return wrap(this[APP], this.query.where(condition));
  },
  groupBy(this: SelectState, ...items: GroupItem[]) {
    return wrap(this[APP], this.query.groupBy(...(items as never[])));
  },
  having(this: SelectState, condition: SqlCondition) {
    return wrap(this[APP], this.query.having(condition));
  },
  orderBy(this: SelectState, ...sorts: Sort[]) {
    return wrap(this[APP], this.query.orderBy(...(sorts as Sort<string>[])));
  },
  limit(this: SelectState, count: PagingCount) {
    return wrap(this[APP], this.query.limit(count));
  },
  offset(this: SelectState, count: PagingCount) {
    return wrap(this[APP], this.query.offset(count));
  },
  union(this: SelectState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.union(unionMember(other) as never) as AnySqlCompound);
  },
  unionAll(this: SelectState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.unionAll(unionMember(other) as never) as AnySqlCompound);
  },
  intersect(this: SelectState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.intersect(unionMember(other) as never) as AnySqlCompound);
  },
  except(this: SelectState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.except(unionMember(other) as never) as AnySqlCompound);
  },
  fetch(this: SelectState) {
    return runSelect(this[APP], this.query.node);
  },
  fetchFirst(this: SelectState) {
    return runSelect(this[APP], this.query.node, 1)[0] ?? null;
  },
  fetchOne(this: SelectState) {
    return fetchOneOf(runSelect(this[APP], this.query.node, 2, true), sourceName(this.query.node.from));
  },
};

function wrap(target: Target, query: AnySqlSelect): DbxSelect<readonly SelectItem[], string, string, string> {
  return Object.freeze({ __proto__: selectMethods, [APP]: target, query }) as unknown as DbxSelect<readonly SelectItem[], string, string, string>;
}

type Begin = (...items: SelectItem[]) => AnySqlSelect & { from(...sources: FromSource[]): unknown };

interface ValuesState {
  readonly [APP]: Target;
  readonly query: SqlValues<unknown>;
}

// VALUES takes no LIMIT in SQLite, so fetchFirst and fetchOne read the rows a literal list gives.
const valuesMethods = {
  fetch(this: ValuesState) {
    return runCompound(this[APP], this.query.node);
  },
  fetchFirst(this: ValuesState) {
    return runCompound(this[APP], this.query.node)[0] ?? null;
  },
  fetchOne(this: ValuesState) {
    return fetchOneOf(runCompound(this[APP], this.query.node), "values");
  },
};

/** A write's RETURNING rows: the statement runs once through newQuery(...).all() and its rows scan like a select's. */
function runReturning({ app, helpers: injected }: Target, node: WriteNode): Row[] {
  const helpers = jsvmHelpers(injected);
  const plan = rowPlan(returningQuery(node), helpers);
  const { sql, params } = compileWrite(node, plan.keys !== undefined);
  return scan(helpers, plan, (rows) => app.db().newQuery(sql).bind(params).all(rows));
}

/** The FROM sources of an UPDATE, converted by the select builder's own from(), which checks them like a select's. */
function updateSources(sources: readonly unknown[]): readonly TableSource[] {
  const probe = (sqlSelect as unknown as Begin)(value(1).as("x")).from(...(sources as FromSource[])) as AnySqlSelect;
  return fromSources(probe.node);
}

export function createDbx(app: JsvmDbApp, options?: DbxOptions): Dbx {
  const target: Target = Object.freeze({ app, helpers: options?.helpers ?? {} });
  // compile() returns { sql, params } only; the statement kind stays with the adapter.
  const runtime: WriteRuntime = {
    compile: (node: WriteNode) => {
      const { sql, params } = compileWrite(node);
      return { sql, params };
    },
    execute: ({ sql, params }) => {
      app.db().newQuery(sql).bind(params).execute();
    },
    returning: (node: WriteNode) => ({
      fetch: () => runReturning(target, node),
      fetchFirst: () => runReturning(target, node)[0] ?? null,
      fetchOne: () => fetchOneOf(runReturning(target, node), node.table.name),
    }),
    sources: updateSources,
  };
  const writes = createWriteStart(runtime);
  // Closures, so `const { select } = createDbx(...)` works like the destructured write starts.
  // The step runs as a select without FROM; its from() stays an own closure. The items are checked when the step is
  // first used, as createDbx always did.
  const start = (begin: Begin) => (...items: SelectItem[]) =>
    Object.freeze({
      __proto__: selectMethods,
      [APP]: target,
      get query() {
        return begin(...items);
      },
      from: (...sources: FromSource[]) => wrap(target, begin(...items).from(...sources) as AnySqlSelect),
    });
  const values = (begin: SqlSelectStart["values"]) => (...rows: ValuesRow[]) =>
    Object.freeze({ __proto__: valuesMethods, [APP]: target, query: (begin as (...rows: ValuesRow[]) => SqlValues<unknown>)(...rows) });
  const withCtes = (...ctes: AnyCteTable[]) => {
    const starts = (sqlWithCtes as (...ctes: AnyCteTable[]) => SqlSelectStart)(...ctes);
    return Object.freeze(
      Object.assign(
        { select: start(starts.select as unknown as Begin), selectDistinct: start(starts.selectDistinct as unknown as Begin), values: values(starts.values) },
        createWriteStart(runtime, cteClause(ctes)),
      ),
    );
  };
  return Object.freeze(
    Object.assign({ select: start(sqlSelect as unknown as Begin), selectDistinct: start(sqlSelectDistinct as unknown as Begin), values: values(sqlValues), withCtes }, writes),
  ) as unknown as Dbx;
}
