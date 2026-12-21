import { NoRowsError, PbQueryError, TooManyRowsError } from "../../ast/errors.js";
import { EMPTY_NODE, type ConditionNode, type FieldNode, type Scalar } from "../../ast/nodes.js";
import { compileCondition, prepareCondition, type SlotSpec } from "../../compiler/sql.js";
import { and, type Condition, type SqlCondition } from "../../dsl/conditions.js";
import { scalarOf, type FieldSorts, type Sort } from "../../dsl/field.js";
import type { AliasOf } from "../../dsl/record.js";
import type { Bindings, SlotConflicts } from "../../dsl/sql-expr.js";
import type { SqlParams } from "../../dsl/sql.js";
import { assertIdentifier } from "../../schema/identifiers.js";
import { META, type AnyRecordCollection, type AnyTable } from "../../schema/tables.js";
import type { JsvmDbx } from "./dbx.js";
import type { NativeRecord } from "./native.js";
import { recordConstructor, toArray, type RecordConstructor, type JsvmWritableRecord } from "./records.js";

/** The native app.recordQuery(collection) builder (a dbx select over the collection that scans into Records). */
export interface JsvmRecordQuery {
  andWhere(expression: unknown): JsvmRecordQuery;
  orderBy(...columns: string[]): JsvmRecordQuery;
  limit(count: number): JsvmRecordQuery;
  offset(count: number): JsvmRecordQuery;
  all(records: unknown): void;
}

export interface JsvmRecordSqlApp {
  recordQuery(collection: string): JsvmRecordQuery;
}

export interface RecordSqlOptions {
  helpers?: { Record?: RecordConstructor; arrayOf?: (model: JsvmWritableRecord) => ArrayLike<JsvmWritableRecord> };
}

/**
 * Full native Records of C selected by an SQL condition (subqueries allowed): hooks serialize them natively and
 * createRecords().update() saves them without a re-read. There is no projection, because a Record loaded from a column
 * subset reads as zero values in the unselected columns.
 */
export interface RecordSqlQuery<C extends AnyRecordCollection> {
  where<X extends AliasOf<C> = never>(condition: SqlCondition<X>): RecordSqlQuery<C>;
  orderBy<const S extends readonly Sort<AliasOf<C>>[]>(...sorts: S & FieldSorts<S>): RecordSqlQuery<C>;
  limit(count: number): RecordSqlQuery<C>;
  offset(count: number): RecordSqlQuery<C>;
  fetch(): NativeRecord<C>[];
  fetchFirst(): NativeRecord<C> | null;
  fetchOne(): NativeRecord<C>;
}

export interface RecordSql {
  from<C extends AnyRecordCollection>(collection: C): RecordSqlQuery<C>;
}

interface State {
  readonly name: string;
  readonly alias: string;
  readonly where: ConditionNode;
  readonly orderBy: readonly string[];
  readonly limit?: number;
  readonly offset?: number;
}

declare const arrayOf: (model: JsvmWritableRecord) => ArrayLike<JsvmWritableRecord>;

function arrayOfHelper(injected: RecordSqlOptions["helpers"]): (model: JsvmWritableRecord) => ArrayLike<JsvmWritableRecord> {
  if (injected?.arrayOf !== undefined) return injected.arrayOf;
  if (typeof arrayOf === "undefined") throw new PbQueryError("createRecordSql needs the PocketBase JSVM global arrayOf");
  return arrayOf;
}

function sortColumn(table: string, sort: Sort): string {
  const field = sort.node.expr as FieldNode | { kind: string };
  if (field.kind !== "field") throw new PbQueryError("createRecordSql orderBy() takes field sorts");
  if ((field as FieldNode).recordPath === true) throw new PbQueryError(`createRecordSql orderBy(): ${(field as FieldNode).name} is a path() or via() field: a Record API filter name, not an SQL column`);
  return `[[${table}.${(field as FieldNode).name}]] ${sort.node.direction === "desc" ? "DESC" : "ASC"}`;
}

const isDbx = (value: unknown): value is JsvmDbx =>
  typeof value === "object" && value !== null && typeof (value as { exp?: unknown }).exp === "function";

/** The injected dbx, else the $dbx global of the running hook, read when a query runs. */
function dbxOf(injected: JsvmDbx | undefined): JsvmDbx {
  if (injected !== undefined) return injected;
  const global = (globalThis as { $dbx?: unknown }).$dbx;
  if (!isDbx(global)) throw new PbQueryError("createRecordSql needs $dbx: pass it or run inside a PocketBase hook");
  return global;
}

/**
 * createRecordSql(app, options?) reads $dbx when a query runs; createRecordSql(app, dbx, options?) uses the dbx given.
 * A second argument with an exp function is the dbx, anything else the options.
 */
export function createRecordSql(app: JsvmRecordSqlApp, options?: RecordSqlOptions): RecordSql;
export function createRecordSql(app: JsvmRecordSqlApp, dbx: JsvmDbx, options?: RecordSqlOptions): RecordSql;
export function createRecordSql(app: JsvmRecordSqlApp, second?: JsvmDbx | RecordSqlOptions, third?: RecordSqlOptions): RecordSql {
  const injected = isDbx(second) ? second : undefined;
  const options = injected === undefined ? (second as RecordSqlOptions | undefined) : third;
  /** One statement: the whole condition in one andWhere, then sorting and paging. */
  const run = (state: State, limit: number | undefined): JsvmWritableRecord[] => {
    const dbx = dbxOf(injected);
    const RecordClass = recordConstructor(options?.helpers?.Record);
    const records = arrayOfHelper(options?.helpers)(new RecordClass(undefined));
    const { sql, params } = compileCondition(state.where, undefined, { alias: state.alias, name: state.name });
    let query = app.recordQuery(state.name).andWhere(dbx.exp(sql, params));
    if (state.orderBy.length > 0) query = query.orderBy(...state.orderBy);
    if (limit !== undefined) query = query.limit(limit);
    if (state.offset !== undefined) query = query.offset(state.offset);
    query.all(records);
    return toArray(records);
  };

  const next = (state: State, patch: Partial<State>) => builder(Object.freeze(Object.assign({}, state, patch)));
  const builder = (state: State): RecordSqlQuery<AnyRecordCollection> =>
    Object.freeze({
      where: (condition: Condition) => next(state, { where: and({ node: state.where } as Condition, condition).node }),
      orderBy: (...sorts: Sort[]) => next(state, { orderBy: Object.freeze([...state.orderBy, ...sorts.map((sort) => sortColumn(state.name, sort))]) }),
      limit: (count: number) => {
        // dbx reads every row for a negative limit, so fetchFirst() would load the whole collection.
        if (count < 0) throw new PbQueryError(`limit() must be a non-negative count, got ${count}`);
        return next(state, { limit: count });
      },
      offset: (count: number) => next(state, { offset: count }),
      fetch: () => run(state, state.limit),
      fetchFirst: () => run(state, Math.min(state.limit ?? 1, 1))[0] ?? null,
      fetchOne: () => {
        const records = run(state, 2);
        if (records.length === 0) throw new NoRowsError(`fetchOne(): no ${state.name} record matched`);
        if (records.length > 1) throw new TooManyRowsError(`fetchOne(): more than one ${state.name} record matched`);
        return records[0] as JsvmWritableRecord;
      },
    }) as unknown as RecordSqlQuery<AnyRecordCollection>;

  return Object.freeze({
    from: (collection: AnyRecordCollection) => builder(Object.freeze({ name: collection[META].name, alias: collection[META].alias, where: EMPTY_NODE, orderBy: Object.freeze([]) })),
  }) as unknown as RecordSql;
}

type IdentifierRest<S extends string> = S extends `${infer H}${infer R}`
  ? H extends "_" | "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
    ? IdentifierRest<R>
    : Lowercase<H> extends Uppercase<H>
      ? false
      : IdentifierRest<R>
  : true;
type IsIdentifier<S extends string> = S extends `${infer H}${infer R}`
  ? H extends "_"
    ? IdentifierRest<R>
    : Lowercase<H> extends Uppercase<H>
      ? false
      : IdentifierRest<R>
  : false;

/** A literal prefix must be an identifier; a non-literal string is checked at runtime. */
export type ValidPrefix<P extends string> = string extends P ? unknown : IsIdentifier<P> extends true ? unknown : never;

/** The prefix and scope checks of dbxExp() and prepareDbxExp(). */
function checkScope(scope: AnyTable | readonly AnyTable[], prefix: string): void {
  assertIdentifier(prefix, "dbxExp prefix");
  if (Array.isArray(scope)) {
    if (scope.length === 0) throw new PbQueryError("dbxExp() scope must list at least one declared table");
    for (let i = 0; i < scope.length; i++) {
      const table: unknown = scope[i];
      if (typeof table !== "object" || table === null || !(META in table)) throw new PbQueryError("dbxExp() scope must list at least one declared table");
    }
  }
}

/** What exp() of the given dbx returns, so native query builders take the expression without a cast. */
type ExpressionOf<D extends JsvmDbx> = ReturnType<D["exp"]>;

/**
 * Compiles an SQL condition on C (subqueries allowed) into dbx.exp(sql, params) for native queries over C, which must
 * expose C under its stored name or alias. Parameters are named <prefix>_pN: expressions combined in one native query
 * need distinct prefixes, because PocketBase binds a reused parameter name to its last value.
 */
export function dbxExp<C extends AnyRecordCollection, const P extends string, X extends AliasOf<C> = never, D extends JsvmDbx = JsvmDbx>(
  dbx: D,
  collection: C,
  condition: SqlCondition<X>,
  prefix: P & ValidPrefix<P>,
): ExpressionOf<D>;
/**
 * The same over a joined scope: the condition may reference every listed table (Record collections or table()
 * declarations, aliases included), which the native query must expose under its stored name or alias.
 */
export function dbxExp<const S extends readonly [AnyTable, ...AnyTable[]], const P extends string, X extends AliasOf<S[number]> = never, D extends JsvmDbx = JsvmDbx>(
  dbx: D,
  scope: S,
  condition: SqlCondition<X>,
  prefix: P & ValidPrefix<P>,
): ExpressionOf<D>;
export function dbxExp(dbx: JsvmDbx, scope: AnyTable | readonly AnyTable[], condition: SqlCondition, prefix: string): unknown {
  checkScope(scope, prefix);
  const { sql, params } = compileCondition(condition.node, prefix);
  return dbx.exp(sql, params);
}

type SlotMarker = `pbq.slot ${string}`;
/** A condition that uses one slot name with two kinds cannot be prepared. */
type SlotsAgree<X extends string> = [SlotConflicts<X>] extends [never] ? unknown : never;
/** Without slots only an empty object binds: {} alone would accept any object literal. */
type PlanBindings<X extends string> = [keyof Bindings<X>] extends [never] ? Record<string, never> : Bindings<X>;

/**
 * A condition compiled once by prepareDbxExp(). bind() checks the values of the slots, builds a new parameter object
 * and returns dbx.exp(sql, params) on the dbx it is given; it neither reads the condition nor renders SQL again.
 */
export interface PreparedDbxExp<B> {
  readonly sql: string;
  /** The slot names, in order of first use. */
  readonly slots: readonly string[];
  bind<D extends JsvmDbx>(dbx: D, bindings: B): ExpressionOf<D>;
}

const SLOT_RULES: Record<SlotSpec["slot"], string> = {
  text: "a string",
  int: "a safe integer",
  number: "a finite number",
  bool: "a boolean",
  date: "a date string or a valid Date",
  oneOf: "one of the allowed values",
};

function slotValue(spec: SlotSpec, value: unknown): Scalar {
  switch (spec.slot) {
    case "text":
      if (typeof value === "string") return value;
      break;
    case "int":
      if (Number.isSafeInteger(value)) return value as number;
      break;
    case "number":
      if (typeof value === "number" && Number.isFinite(value)) return value;
      break;
    case "bool":
      if (typeof value === "boolean") return value;
      break;
    case "date":
      if (typeof value === "string") return value;
      if (value instanceof Date && !Number.isNaN(value.getTime())) return scalarOf(value);
      break;
    case "oneOf":
      if ((spec.values as readonly unknown[]).indexOf(value) !== -1) return value as Scalar;
      break;
  }
  const shown = typeof value === "string" ? JSON.stringify(value) : value instanceof Date ? "an invalid Date" : String(value);
  throw new PbQueryError(`param() slot ${spec.name} must be ${SLOT_RULES[spec.slot]}, got ${shown}`);
}

/**
 * dbxExp() compiled once: the same scope, prefix and SQL, with param() slots that each bind() call fills. Keep the plan
 * for the life of the JSVM runtime and call bind(dbx, values) per request with that request's dbx.
 */
export function prepareDbxExp<C extends AnyRecordCollection, const P extends string, X extends AliasOf<C> | SlotMarker = never>(
  collection: C,
  condition: SqlCondition<X> & SlotsAgree<X>,
  prefix: P & ValidPrefix<P>,
): PreparedDbxExp<PlanBindings<X>>;
export function prepareDbxExp<const S extends readonly [AnyTable, ...AnyTable[]], const P extends string, X extends AliasOf<S[number]> | SlotMarker = never>(
  scope: S,
  condition: SqlCondition<X> & SlotsAgree<X>,
  prefix: P & ValidPrefix<P>,
): PreparedDbxExp<PlanBindings<X>>;
export function prepareDbxExp(scope: AnyTable | readonly AnyTable[], condition: SqlCondition, prefix: string): PreparedDbxExp<Record<string, unknown>> {
  checkScope(scope, prefix);
  const { sql, fixed, slotParams, slots } = prepareCondition(condition.node, prefix);
  const names = Object.freeze(slots.map((slot) => slot.name));
  const bind = <D extends JsvmDbx>(dbx: D, bindings: Record<string, unknown>): ExpressionOf<D> => {
    if (typeof bindings !== "object" || bindings === null || Array.isArray(bindings)) {
      throw new PbQueryError("prepareDbxExp() bind() needs an object of slot values");
    }
    // Every own key, symbols and non-enumerable ones too, is checked before any value is read, so no getter can hide one.
    for (const key of Reflect.ownKeys(bindings)) {
      if (typeof key !== "string" || !names.includes(key)) {
        throw new PbQueryError(`${typeof key === "string" ? JSON.stringify(key) : String(key)} is not a slot of this prepared condition`);
      }
    }
    const values: Scalar[] = [];
    for (const spec of slots) {
      if (!Object.prototype.hasOwnProperty.call(bindings, spec.name)) throw new PbQueryError(`param() slot ${spec.name} is missing`);
      values.push(slotValue(spec, bindings[spec.name]));
    }
    const params: SqlParams = {};
    for (const [name, value] of fixed) params[name] = value;
    for (const [name, slot] of slotParams) params[name] = values[slot] as Scalar;
    return dbx.exp(sql, params) as ExpressionOf<D>;
  };
  return Object.freeze({ sql, slots: names, bind });
}
