import { NoRowsError, PbQueryError, TooManyRowsError } from "../../ast/errors.js";
import { EMPTY_NODE, type ConditionNode, type FieldNode } from "../../ast/nodes.js";
import { compileCondition } from "../../compiler/sql.js";
import { and, type Condition, type SqlCondition } from "../../dsl/conditions.js";
import type { FieldSorts, Sort } from "../../dsl/field.js";
import type { AliasOf } from "../../dsl/record.js";
import { assertIdentifier } from "../../schema/identifiers.js";
import { META, type AnyRecordCollection, type AnyTable } from "../../schema/tables.js";
import type { JsvmDbx } from "./dbx.js";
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
 * subset saves zero values over the unselected columns.
 */
export interface RecordSqlQuery<C extends AnyRecordCollection> {
  where<X extends AliasOf<C> = never>(condition: SqlCondition<X>): RecordSqlQuery<C>;
  orderBy<const S extends readonly Sort<AliasOf<C>>[]>(...sorts: S & FieldSorts<S>): RecordSqlQuery<C>;
  limit(count: number): RecordSqlQuery<C>;
  offset(count: number): RecordSqlQuery<C>;
  fetch(): JsvmWritableRecord[];
  fetchFirst(): JsvmWritableRecord | null;
  fetchOne(): JsvmWritableRecord;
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

export function createRecordSql(app: JsvmRecordSqlApp, dbx: JsvmDbx, options?: RecordSqlOptions): RecordSql {
  /** One statement: the whole condition in one andWhere, then sorting and paging. */
  const run = (state: State, limit: number | undefined): JsvmWritableRecord[] => {
    const NativeRecord = recordConstructor(options?.helpers?.Record);
    const records = arrayOfHelper(options?.helpers)(new NativeRecord(undefined));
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
      limit: (count: number) => next(state, { limit: count }),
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

/**
 * Compiles an SQL condition on C (subqueries allowed) into dbx.exp(sql, params) for native queries over C, which must
 * expose C under its stored name or alias. Parameters are named <prefix>_pN: expressions combined in one native query
 * need distinct prefixes, because PocketBase binds a reused parameter name to its last value.
 */
export function dbxExp<C extends AnyRecordCollection, const P extends string, X extends AliasOf<C> = never>(
  dbx: JsvmDbx,
  collection: C,
  condition: SqlCondition<X>,
  prefix: P & ValidPrefix<P>,
): unknown;
/**
 * The same over a joined scope: the condition may reference every listed table (Record collections or table()
 * declarations, aliases included), which the native query must expose under its stored name or alias.
 */
export function dbxExp<const S extends readonly [AnyTable, ...AnyTable[]], const P extends string, X extends AliasOf<S[number]> = never>(
  dbx: JsvmDbx,
  scope: S,
  condition: SqlCondition<X>,
  prefix: P & ValidPrefix<P>,
): unknown;
export function dbxExp(dbx: JsvmDbx, scope: AnyTable | readonly AnyTable[], condition: SqlCondition, prefix: string): unknown {
  assertIdentifier(prefix, "dbxExp prefix");
  if (Array.isArray(scope) && (scope.length === 0 || !scope.every((table: unknown) => typeof table === "object" && table !== null && META in table))) {
    throw new PbQueryError("dbxExp() scope must list at least one declared table");
  }
  const { sql, params } = compileCondition(condition.node, prefix);
  return dbx.exp(sql, params);
}
