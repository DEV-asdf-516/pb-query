import { querySlots, type Slot, type SqlCompoundNode, type SqlSelectNode } from "../../ast/sql.js";
import { NoRowsError, PbQueryError, TooManyRowsError } from "../../ast/errors.js";
import { compileQuery, compileSelectParts, compileWrite, select as sqlSelect, selectDistinct as sqlSelectDistinct, selectSql } from "../../compiler/sql.js";
import type { SqlCondition } from "../../dsl/conditions.js";
import type { Sort } from "../../dsl/field.js";
import {
  type AnySqlCompound,
  type AnySqlSelect,
  type AnyDerivedTable,
  type GroupInScope,
  type GroupItem,
  type JoinSource,
  type OuterOf,
  type ScopeCheck,
  type SelectItem,
  type SelectOf,
  type SourceAlias,
  type SqlCompound,
  type SqlRow,
  type SqlSelect,
  type UniqueKeys,
  type NoOuterRefs,
  type ItemTables,
} from "../../dsl/sql.js";
import { createWriteStart, type SqlWriteStart } from "../../dsl/sql-write.js";
import type { AnyTable } from "../../schema/tables.js";
import type { JsonRowsSource } from "../../dsl/json-rows.js";
import { toArray } from "./records.js";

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
function jsvmHelpers(injected: Partial<JsvmDbxHelpers>): JsvmDbxHelpers {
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

interface RowPlan {
  readonly shape: Record<string, unknown>;
  /** Set when a key is not scannable: the query names its output columns c0, c1, ... and the rows are mapped back to these keys. */
  readonly keys?: readonly string[];
}

function rowPlan(node: SqlSelectNode | SqlCompoundNode, helpers: Helpers): RowPlan {
  const slots = querySlots(node);
  const shape: Record<string, unknown> = {};
  for (const [key, slot] of slots) {
    if (!isScannable(key)) return positionalPlan(slots, helpers);
    shape[key] = slotValue(helpers, slot);
  }
  return { shape };
}

function positionalPlan(slots: ReturnType<typeof querySlots>, helpers: Helpers): RowPlan {
  const shape: Record<string, unknown> = {};
  slots.forEach(([, slot], i) => (shape[`c${i}`] = slotValue(helpers, slot)));
  return { shape, keys: slots.map(([key]) => key) };
}

type Row = Record<string, unknown>;

function scan(helpers: Helpers, { shape, keys }: RowPlan, execute: (rows: unknown) => void): Row[] {
  const rows = helpers.arrayOf(new helpers.DynamicModel(shape));
  execute(rows);
  const names = Object.keys(shape);
  // null* helpers are the only object slots; a non-NULL value in them scans as a Go wrapper whose valueOf() is the primitive.
  const nullable = names.map((name) => typeof shape[name] === "object");
  const scanned = toArray(rows).map((model) => {
    const row: Row = {};
    names.forEach((name, i) => {
      const value = model[name];
      row[name] = nullable[i] ? (value === null || value === undefined ? null : (value as { valueOf(): unknown }).valueOf()) : value;
    });
    return row;
  });
  return keys === undefined ? scanned : scanned.map((row) => renamed(row, keys));
}

/** defineProperty, because an assignment to a __proto__ key would be lost. */
function renamed(row: Row, keys: readonly string[]): Row {
  const out: Row = {};
  keys.forEach((key, i) => Object.defineProperty(out, key, { value: row[`c${i}`], enumerable: true, writable: true, configurable: true }));
  return out;
}

/** max/probe cap the compiled limit like capped() without building a new limited query. */
function runSelect({ app, helpers: injected }: Target, dbx: JsvmDbx, node: SqlSelectNode, max?: number, probe = false): Row[] {
  const helpers = jsvmHelpers(injected);
  const plan = rowPlan(node, helpers);
  const parts = compileSelectParts(node, plan.keys !== undefined);
  if (max !== undefined) parts.limit = probe ? max : Math.min(node.limit ?? max, max);
  return scan(helpers, plan, (rows) => app.db().newQuery(selectSql(parts)).bind(parts.params).all(rows));
}

function runCompound({ app, helpers: injected }: Target, node: SqlCompoundNode): Row[] {
  const helpers = jsvmHelpers(injected);
  const plan = rowPlan(node, helpers);
  const { sql, params } = compileQuery(node, plan.keys !== undefined);
  return scan(helpers, plan, (rows) => app.db().newQuery(sql).bind(params).all(rows));
}

/** fetchFirst only tightens an existing limit; the fetchOne probe replaces it so two matching rows are always seen. */
function capped<Q extends { readonly node: { readonly limit?: number }; limit(count: number): Q }>(query: Q, max?: number, probe = false): Q {
  return max === undefined ? query : query.limit(probe ? max : Math.min(query.node.limit ?? max, max));
}

function fetchOneOf(rows: Row[], from: string): Row {
  if (rows.length === 0) throw new NoRowsError(`fetchOne(): no ${from} row matched`);
  if (rows.length > 1) throw new TooManyRowsError(`fetchOne(): more than one ${from} row matched`);
  return rows[0] as Row;
}

type UnionInput<R, F extends string = string> = SelectOf<R, F> | { readonly query: SelectOf<R, F> };

export interface DbxCompound<R, Free extends string = never> {
  readonly query: SqlCompound<R, Free>;
  union<F extends string = never>(query: UnionInput<R, F>): DbxCompound<R, Free | F>;
  unionAll<F extends string = never>(query: UnionInput<R, F>): DbxCompound<R, Free | F>;
  limit(count: number): DbxCompound<R, Free>;
  offset(count: number): DbxCompound<R, Free>;
  fetch(...check: NoOuterRefs<Free>): R[];
  fetchFirst(...check: NoOuterRefs<Free>): R | null;
  fetchOne(...check: NoOuterRefs<Free>): R;
}

export interface DbxJoinStep<S extends readonly SelectItem[], Scope extends string, Left extends string, Refs extends string> {
  on<X extends string = never>(condition: SqlCondition<X>): DbxSelect<S, Scope, Left, Refs | X>;
}

export interface DbxSelect<S extends readonly SelectItem[], Scope extends string, Left extends string, Refs extends string = never> {
  readonly query: SqlSelect<S, Scope, Left, Refs>;
  innerJoin<T extends AnyTable | AnyDerivedTable>(table: JoinSource<T, Scope>): DbxJoinStep<S, Scope | SourceAlias<T>, Left, Refs | OuterOf<T>>;
  leftJoin<T extends AnyTable | AnyDerivedTable>(
    table: JoinSource<T, Scope>,
  ): DbxJoinStep<S, Scope | SourceAlias<T>, Left | SourceAlias<T>, Refs | OuterOf<T>>;
  crossJoin<T extends AnyTable | AnyDerivedTable>(table: JoinSource<T, Scope>): DbxJoinStep<S, Scope | SourceAlias<T>, Left, Refs | OuterOf<T>>;
  where<X extends string = never>(condition: SqlCondition<X>): DbxSelect<S, Scope, Left, Refs | X>;
  groupBy<const G extends readonly GroupItem[]>(...items: G & GroupInScope<G, Scope>): DbxSelect<S, Scope, Left, Refs>;
  having<X extends string = never>(condition: SqlCondition<X>): DbxSelect<S, Scope, Left, Refs | X>;
  orderBy(...sorts: Sort<Scope, string, unknown>[]): DbxSelect<S, Scope, Left, Refs>;
  limit(count: number): DbxSelect<S, Scope, Left, Refs>;
  offset(count: number): DbxSelect<S, Scope, Left, Refs>;
  union<F extends string = never>(query: UnionInput<SqlRow<S, Left>, F>): DbxCompound<SqlRow<S, Left>, Exclude<Refs, Scope> | F>;
  unionAll<F extends string = never>(query: UnionInput<SqlRow<S, Left>, F>): DbxCompound<SqlRow<S, Left>, Exclude<Refs, Scope> | F>;
  fetch(...check: ScopeCheck<Refs, Scope>): SqlRow<S, Left>[];
  fetchFirst(...check: ScopeCheck<Refs, Scope>): SqlRow<S, Left> | null;
  fetchOne(...check: ScopeCheck<Refs, Scope>): SqlRow<S, Left>;
}

export interface DbxSelectStep<S extends readonly SelectItem[]> {
  from<T extends AnyTable | JsonRowsSource | AnyDerivedTable>(table: T): DbxSelect<S, SourceAlias<T>, never, ItemTables<S> | OuterOf<T>>;
}

/**
 * Server-only SQL access. insertInto/update/deleteFrom write straight to SQLite: they bypass Record validation,
 * hooks and API rules, and refuse protected tables or condition-less update/delete without explicit opt-ins.
 */
export interface Dbx extends SqlWriteStart {
  select<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): DbxSelectStep<S>;
  selectDistinct<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): DbxSelectStep<S>;
}

const unionMember = (input: UnionInput<unknown>): SelectOf<unknown> => ("query" in input ? input.query : input);

// The target and dbx sit under symbols so the shared methods reach them without making them enumerable builder fields.
const APP = Symbol("app");
const DBX = Symbol("dbx");

interface CompoundState {
  readonly [APP]: Target;
  readonly query: AnySqlCompound;
}

const compoundMethods = {
  union(this: CompoundState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.union(unionMember(other)));
  },
  unionAll(this: CompoundState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.unionAll(unionMember(other)));
  },
  limit(this: CompoundState, count: number) {
    return wrapCompound(this[APP], this.query.limit(count));
  },
  offset(this: CompoundState, count: number) {
    return wrapCompound(this[APP], this.query.offset(count));
  },
  fetch(this: CompoundState) {
    return runCompound(this[APP], this.query.node);
  },
  fetchFirst(this: CompoundState) {
    return runCompound(this[APP], capped(this.query, 1).node)[0] ?? null;
  },
  fetchOne(this: CompoundState) {
    return fetchOneOf(runCompound(this[APP], capped(this.query, 2, true).node), this.query.node.first.from.name);
  },
};

function wrapCompound(app: Target, query: AnySqlCompound): DbxCompound<unknown, string> {
  return Object.freeze(Object.assign(Object.create(compoundMethods) as object, { [APP]: app, query })) as unknown as DbxCompound<unknown, string>;
}

interface SelectState {
  readonly [APP]: Target;
  readonly [DBX]: JsvmDbx;
  readonly query: AnySqlSelect;
}

const join = (state: SelectState, step: { on(condition: SqlCondition): AnySqlSelect }) =>
  Object.freeze({ on: (condition: SqlCondition) => wrap(state[APP], state[DBX], step.on(condition)) });

const selectMethods = {
  innerJoin(this: SelectState, table: AnyTable) {
    return join(this, this.query.innerJoin(table as never));
  },
  leftJoin(this: SelectState, table: AnyTable) {
    return join(this, this.query.leftJoin(table as never));
  },
  crossJoin(this: SelectState, table: AnyTable) {
    return join(this, this.query.crossJoin(table as never));
  },
  where(this: SelectState, condition: SqlCondition) {
    return wrap(this[APP], this[DBX], this.query.where(condition));
  },
  groupBy(this: SelectState, ...items: GroupItem[]) {
    return wrap(this[APP], this[DBX], this.query.groupBy(...(items as never[])));
  },
  having(this: SelectState, condition: SqlCondition) {
    return wrap(this[APP], this[DBX], this.query.having(condition));
  },
  orderBy(this: SelectState, ...sorts: Sort[]) {
    return wrap(this[APP], this[DBX], this.query.orderBy(...(sorts as Sort<string>[])));
  },
  limit(this: SelectState, count: number) {
    return wrap(this[APP], this[DBX], this.query.limit(count));
  },
  offset(this: SelectState, count: number) {
    return wrap(this[APP], this[DBX], this.query.offset(count));
  },
  union(this: SelectState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.union(unionMember(other) as never) as AnySqlCompound);
  },
  unionAll(this: SelectState, other: UnionInput<unknown>) {
    return wrapCompound(this[APP], this.query.unionAll(unionMember(other) as never) as AnySqlCompound);
  },
  fetch(this: SelectState) {
    return runSelect(this[APP], this[DBX], this.query.node);
  },
  fetchFirst(this: SelectState) {
    return runSelect(this[APP], this[DBX], this.query.node, 1)[0] ?? null;
  },
  fetchOne(this: SelectState) {
    return fetchOneOf(runSelect(this[APP], this[DBX], this.query.node, 2, true), this.query.node.from.name);
  },
};

function wrap(app: Target, dbx: JsvmDbx, query: AnySqlSelect): DbxSelect<readonly SelectItem[], string, string, string> {
  return Object.freeze(Object.assign(Object.create(selectMethods) as object, { [APP]: app, [DBX]: dbx, query })) as unknown as DbxSelect<
    readonly SelectItem[],
    string,
    string,
    string
  >;
}

type Begin = (...items: SelectItem[]) => { from(table: AnyTable | JsonRowsSource | AnyDerivedTable): unknown };

export function createDbx(app: JsvmDbApp, dbx: JsvmDbx, options?: DbxOptions): Dbx {
  const writes = createWriteStart(compileWrite, ({ sql, params }) => {
    app.db().newQuery(sql).bind(params).execute();
  });
  const target: Target = Object.freeze({ app, helpers: options?.helpers ?? {} });
  // Closures, so `const { select } = createDbx(...)` works like the destructured write starts.
  const start = (begin: Begin) => (...items: SelectItem[]) =>
    Object.freeze({ from: (table: AnyTable | JsonRowsSource | AnyDerivedTable) => wrap(target, dbx, begin(...items).from(table) as AnySqlSelect) });
  return Object.freeze(Object.assign({ select: start(sqlSelect as Begin), selectDistinct: start(sqlSelectDistinct as Begin) }, writes)) as unknown as Dbx;
}
