import type { ValueNode } from "../../ast/nodes.js";
import { itemExpr, outputKey, type ExprNode, type SqlCompoundNode, type SqlSelectNode } from "../../ast/sql.js";
import { NoRowsError, PbQueryError, TooManyRowsError } from "../../ast/errors.js";
import { compileQuery, compileSelectParts, compileWrite, select as sqlSelect, selectDistinct as sqlSelectDistinct, selectSql } from "../../compiler/sql.js";
import type { SqlCondition } from "../../dsl/conditions.js";
import type { Sort } from "../../dsl/field.js";
import type { AliasOf } from "../../dsl/record.js";
import {
  type AnySqlCompound,
  type AnySqlSelect,
  type GroupInScope,
  type GroupItem,
  type NewAlias,
  type ScopeCheck,
  type SelectItem,
  type SelectOf,
  type SqlCompound,
  type SqlRow,
  type SqlSelect,
  type UniqueKeys,
  type NoOuterRefs,
  type ItemTables,
} from "../../dsl/sql.js";
import { createWriteStart, type SqlWriteStart } from "../../dsl/sql-write.js";
import type { AnyTable } from "../../schema/tables.js";
import { toArray, type JsvmApp } from "./records.js";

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

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;
declare const nullString: () => unknown;
declare const nullInt: () => unknown;
declare const nullFloat: () => unknown;
declare const nullBool: () => unknown;

function jsvmHelpers() {
  if (
    typeof DynamicModel === "undefined" ||
    typeof arrayOf === "undefined" ||
    typeof nullString === "undefined" ||
    typeof nullInt === "undefined" ||
    typeof nullFloat === "undefined" ||
    typeof nullBool === "undefined"
  ) {
    throw new PbQueryError("createDbx needs the PocketBase JSVM globals DynamicModel, arrayOf, nullString, nullInt, nullFloat and nullBool");
  }
  return { DynamicModel, arrayOf, nullString, nullInt, nullFloat, nullBool };
}

type Helpers = ReturnType<typeof jsvmHelpers>;

interface Slot {
  type: "TEXT" | "NUMERIC" | "INTEGER" | "BOOLEAN";
  nullable: boolean;
}

function leftAliases(node: SqlSelectNode): Set<string> {
  return new Set(node.joins.filter((j) => j.kind === "left").map((j) => j.table.alias));
}

function firstSelect(node: SqlSelectNode | SqlCompoundNode): SqlSelectNode {
  return node.kind === "sqlSelect" ? node : node.first;
}

/** SQLite result type and NULL-ability of an expression, following the storage table and aggregate/function NULL rules. */
function slotOf(node: ExprNode | ValueNode, left: Set<string>): Slot {
  const args = (list: readonly (ExprNode | ValueNode)[]) => list.map((arg) => slotOf(arg, left));
  switch (node.kind) {
    case "value":
      return { type: typeof node.value === "number" ? "NUMERIC" : typeof node.value === "boolean" ? "BOOLEAN" : "TEXT", nullable: false };
    case "field": {
      const type = node.spec.sqlType === "NUMERIC" || node.spec.sqlType === "BOOLEAN" ? node.spec.sqlType : "TEXT";
      return { type, nullable: !node.spec.notNull || left.has(node.alias) };
    }
    case "agg":
      if (node.fn === "count" || node.fn === "countDistinct") return { type: "INTEGER", nullable: false };
      if (node.fn === "sum" || node.fn === "avg") return { type: "NUMERIC", nullable: true };
      return { type: slotOf(node.arg as ExprNode, left).type, nullable: true };
    case "fn": {
      const slots = args(node.args);
      const anyNullable = slots.some((slot) => slot.nullable);
      switch (node.name) {
        case "length":
          return { type: "INTEGER", nullable: anyNullable };
        case "abs":
        case "round":
          return { type: "NUMERIC", nullable: anyNullable };
        case "coalesce":
          return { type: (slots[0] as Slot).type, nullable: slots.every((slot) => slot.nullable) };
        case "nullif":
          return { type: (slots[0] as Slot).type, nullable: true };
        case "date":
        case "datetime":
        case "strftime":
          return { type: "TEXT", nullable: true };
        default:
          return { type: "TEXT", nullable: anyNullable };
      }
    }
    case "scalar": {
      const inner = firstSelect(node.query);
      return { type: slotOf(itemExpr(inner.items[0] as SqlSelectNode["items"][number]), leftAliases(inner)).type, nullable: true };
    }
    case "raw":
      return { type: node.scan, nullable: true };
  }
}

function selectSlots(node: SqlSelectNode): Slot[] {
  const left = leftAliases(node);
  return node.items.map((item) => slotOf(itemExpr(item), left));
}

function rowShape(node: SqlSelectNode | SqlCompoundNode, helpers: Helpers): Record<string, unknown> {
  const first = firstSelect(node);
  const members = node.kind === "sqlSelect" ? [] : node.rest.map((m) => selectSlots(m.query));
  const shape: Record<string, unknown> = {};
  selectSlots(first).forEach((slot, i) => {
    const nullable = slot.nullable || members.some((slots) => slots[i]?.nullable === true);
    const key = outputKey(first.items[i] as SqlSelectNode["items"][number]);
    switch (slot.type) {
      case "NUMERIC":
        // -0 keeps a float slot; 0 would scan as an integer and reject fractional values.
        shape[key] = nullable ? helpers.nullFloat() : -0;
        break;
      case "INTEGER":
        shape[key] = nullable ? helpers.nullInt() : 0;
        break;
      case "BOOLEAN":
        shape[key] = nullable ? helpers.nullBool() : false;
        break;
      default:
        shape[key] = nullable ? helpers.nullString() : "";
    }
  });
  return shape;
}

type Row = Record<string, unknown>;

function scan(helpers: Helpers, shape: Record<string, unknown>, execute: (rows: unknown) => void): Row[] {
  const rows = helpers.arrayOf(new helpers.DynamicModel(shape));
  execute(rows);
  return toArray(rows).map((model) => {
    const row: Row = {};
    for (const key of Object.keys(shape)) row[key] = model[key];
    return row;
  });
}

function runSelect(app: JsvmApp, dbx: JsvmDbx, node: SqlSelectNode): Row[] {
  const helpers = jsvmHelpers();
  const parts = compileSelectParts(node);
  const shape = rowShape(node, helpers);
  if (parts.raw) return scan(helpers, shape, (rows) => app.db().newQuery(selectSql(parts)).bind(parts.params).all(rows));
  let builder = app.db().select(...parts.select).from(parts.from);
  for (const join of parts.joins) {
    builder = join.kind === "left" ? builder.leftJoin(join.table, dbx.exp(join.on)) : builder.innerJoin(join.table, dbx.exp(join.on));
  }
  if (parts.where !== "") builder = builder.where(dbx.exp(parts.where));
  if (parts.groupBy.length > 0) builder = builder.groupBy(...parts.groupBy);
  if (parts.having !== "") builder = builder.having(dbx.exp(parts.having));
  if (parts.orderBy.length > 0) builder = builder.orderBy(...parts.orderBy);
  if (parts.limit !== undefined) builder = builder.limit(parts.limit);
  if (parts.offset !== undefined) builder = builder.offset(parts.offset);
  if (parts.distinct) builder = builder.distinct(true);
  const ready = builder.bind(parts.params);
  return scan(helpers, shape, (rows) => ready.all(rows));
}

function runCompound(app: JsvmApp, node: SqlCompoundNode): Row[] {
  const helpers = jsvmHelpers();
  const { sql, params } = compileQuery(node);
  return scan(helpers, rowShape(node, helpers), (rows) => app.db().newQuery(sql).bind(params).all(rows));
}

/** run(max, probe): fetchFirst only tightens an existing limit; the fetchOne probe replaces it so two matching rows are always seen. */
function fetchers(run: (max?: number, probe?: boolean) => Row[], from: string) {
  return {
    fetch: () => run(),
    fetchFirst: () => run(1)[0] ?? null,
    fetchOne: () => {
      const rows = run(2, true);
      if (rows.length === 0) throw new NoRowsError(`fetchOne(): no ${from} row matched`);
      if (rows.length > 1) throw new TooManyRowsError(`fetchOne(): more than one ${from} row matched`);
      return rows[0];
    },
  };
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
  innerJoin<T extends AnyTable>(table: T & NewAlias<T, Scope>): DbxJoinStep<S, Scope | AliasOf<T>, Left, Refs>;
  leftJoin<T extends AnyTable>(table: T & NewAlias<T, Scope>): DbxJoinStep<S, Scope | AliasOf<T>, Left | AliasOf<T>, Refs>;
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
  from<T extends AnyTable>(table: T): DbxSelect<S, AliasOf<T>, never, ItemTables<S>>;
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

function wrapCompound(app: JsvmApp, query: AnySqlCompound): DbxCompound<unknown, string> {
  const capped = (max?: number, probe = false) =>
    max === undefined ? query : query.limit(probe ? max : Math.min(query.node.limit ?? max, max));
  return Object.freeze({
    query,
    union: (other: UnionInput<unknown>) => wrapCompound(app, query.union(unionMember(other))),
    unionAll: (other: UnionInput<unknown>) => wrapCompound(app, query.unionAll(unionMember(other))),
    limit: (count: number) => wrapCompound(app, query.limit(count)),
    offset: (count: number) => wrapCompound(app, query.offset(count)),
    ...fetchers((max, probe) => runCompound(app, capped(max, probe).node), query.node.first.from.name),
  }) as unknown as DbxCompound<unknown, string>;
}

function wrap(app: JsvmApp, dbx: JsvmDbx, query: AnySqlSelect): DbxSelect<readonly SelectItem[], string, string, string> {
  const capped = (max?: number, probe = false) =>
    max === undefined ? query : query.limit(probe ? max : Math.min(query.node.limit ?? max, max));
  const join = (step: { on(condition: SqlCondition): AnySqlSelect }) =>
    Object.freeze({ on: (condition: SqlCondition) => wrap(app, dbx, step.on(condition)) });
  return Object.freeze({
    query,
    innerJoin: (table: AnyTable) => join(query.innerJoin(table as never)),
    leftJoin: (table: AnyTable) => join(query.leftJoin(table as never)),
    where: (condition: SqlCondition) => wrap(app, dbx, query.where(condition)),
    groupBy: (...items: GroupItem[]) => wrap(app, dbx, query.groupBy(...(items as never[]))),
    having: (condition: SqlCondition) => wrap(app, dbx, query.having(condition)),
    orderBy: (...sorts: Sort[]) => wrap(app, dbx, query.orderBy(...(sorts as Sort<string>[]))),
    limit: (count: number) => wrap(app, dbx, query.limit(count)),
    offset: (count: number) => wrap(app, dbx, query.offset(count)),
    union: (other: UnionInput<unknown>) => wrapCompound(app, query.union(unionMember(other) as never) as AnySqlCompound),
    unionAll: (other: UnionInput<unknown>) => wrapCompound(app, query.unionAll(unionMember(other) as never) as AnySqlCompound),
    ...fetchers((max, probe) => runSelect(app, dbx, capped(max, probe).node), query.node.from.name),
  }) as unknown as DbxSelect<readonly SelectItem[], string, string, string>;
}

export function createDbx(app: JsvmApp, dbx: JsvmDbx): Dbx {
  const start = (begin: (...items: SelectItem[]) => { from(table: AnyTable): unknown }) => (...items: SelectItem[]) =>
    Object.freeze({ from: (table: AnyTable) => wrap(app, dbx, begin(...items).from(table) as AnySqlSelect) });
  const writes = createWriteStart(compileWrite, ({ sql, params }) => {
    app.db().newQuery(sql).bind(params).execute();
  });
  return Object.freeze({ ...writes, select: start(sqlSelect as never), selectDistinct: start(sqlSelectDistinct as never) }) as unknown as Dbx;
}
