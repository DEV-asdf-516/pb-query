import { PbQueryError } from "../ast/errors.js";
import { patchNode, type ConditionNode, type Scalar } from "../ast/nodes.js";
import {
  compoundMember,
  copySelectNode,
  derivedRef,
  joinNode,
  outputKey,
  querySlots,
  sqlCompoundNode,
  sqlSelectNode,
  tableRef,
  type ExprNode,
  type JoinNode,
  type SelectItemNode,
  type SqlCompoundNode,
  type SqlQueryNode,
  type SqlSelectNode,
  type TableRef,
} from "../ast/sql.js";
import type { DefInfo, FieldSpec } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { META, type AnyTable } from "../schema/tables.js";
import { and, type Condition, type SqlCondition } from "./conditions.js";
import { JSON_ROWS, type JsonRowsSource } from "./json-rows.js";
import { bindField, type AliasedField, type Field, type FieldBase, type FieldInfo, type Sort } from "./field.js";
import type { AliasOf } from "./record.js";
import type { AliasedExpr, ExprInfo, RawSql, SqlExpr, StoredValue } from "./sql-expr.js";

export type SqlParams = Record<string, Scalar>;

export interface CompiledSql {
  sql: string;
  params: SqlParams;
}

export type SelectItem = { readonly node: SelectItemNode };

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type InfoOf<I> = I extends AliasedField<infer X> ? X : I extends FieldBase<infer X> ? X : never;
type KeyOf<I> = I extends AliasedExpr<ExprInfo, infer A> ? A : I extends AliasedField<FieldInfo, infer A> ? A : InfoOf<I>["name"];
type TableOf<I> = I extends AliasedExpr<infer E> ? E["tables"] : InfoOf<I>["table"];

type ExprValue<E extends ExprInfo, Left extends string> =
  | E["value"]
  | (E["nullable"] extends true ? null : never)
  | ([Extract<E["left"], Left>] extends [never] ? never : null);

type ItemValue<I, Left extends string> =
  I extends AliasedExpr<infer E>
    ? ExprValue<E, Left>
    :
        | StoredValue<InfoOf<I>["def"]>
        | (InfoOf<I>["def"]["nullable"] extends true ? null : [TableOf<I>] extends [Left] ? null : never);

/** Output row: one key per select item (field name or .as() alias); LEFT JOINed columns and nullable storage add null. */
export type SqlRow<S extends readonly SelectItem[], Left extends string> = Simplify<{
  [I in S[number] as KeyOf<I>]: ItemValue<I, Left>;
}>;

type HasDuplicateKey<S extends readonly unknown[], Seen = never> = S extends readonly [infer H, ...infer R]
  ? [KeyOf<H>] extends [Seen]
    ? true
    : HasDuplicateKey<R, Seen | KeyOf<H>>
  : false;

/** Rejects select lists whose output keys collide until one of them is aliased with .as(). */
export type UniqueKeys<S extends readonly unknown[]> = HasDuplicateKey<S> extends true ? never : unknown;

/** Tables referenced by the select items, as the initial Refs of a query. */
export type ItemTables<S extends readonly SelectItem[]> = TableOf<S[number]>;

/**
 * Refs are every table the query's columns and conditions reference. Terminal calls take an impossible argument while a
 * referenced table is missing from FROM/JOIN; a subquery's missing tables are its correlated references to the enclosing query.
 */
export type ScopeCheck<Refs extends string, Scope extends string> = [Exclude<Refs, Scope>] extends [never]
  ? []
  : [tableNotInFromOrJoin: Exclude<Refs, Scope>];

/** Terminal check for compound queries, whose members' unresolved tables were already collected. */
export type NoOuterRefs<Free extends string> = [Free] extends [never] ? [] : [tableNotInFromOrJoin: Free];

export type NewAlias<T, Scope extends string> = [SourceAlias<T>] extends [Scope] ? never : unknown;

export const DERIVED: unique symbol = Symbol("pb-query.derived");
declare const OUTER: unique symbol;
/** Marks the fields of a derived table: they are query output keys, not stored columns. */
export declare const DERIVED_FIELD: unique symbol;

type DerivedKind<V> = [V] extends [string] ? "text" : [V] extends [number] ? "number" : [V] extends [boolean] ? "bool" : "json";
type DerivedDef<V> = DefInfo<DerivedKind<NonNullable<V>>, NonNullable<V>, false, null extends V ? true : false, false, false, never, never, false>;

/**
 * A subquery as a FROM/JOIN source, (SELECT ...) [[A]]: each output key of row R is a field of alias A with the
 * subquery's value type and nullability. F: tables the subquery references from the enclosing query.
 */
export type DerivedTable<A extends string = string, R = unknown, F extends string = string> = {
  readonly [DERIVED]: TableRef & { readonly alias: A; readonly [OUTER]?: (outer: F) => void };
} & { readonly [K in keyof R & string]: Field<A, K, DerivedDef<R[K]>> & { readonly [DERIVED_FIELD]?: true } };

export type AnyDerivedTable = { readonly [DERIVED]: TableRef };

/** Enclosing-query tables a derived table references; none for stored tables. */
export type OuterOf<T> = T extends { readonly [DERIVED]: { readonly [OUTER]?: (outer: infer F extends string) => void } } ? F : never;

/** SQLite has no LATERAL: a joined derived table may reference enclosing queries, not the tables it is joined to. */
export type NoSiblingRefs<T, Scope extends string> = [Extract<OuterOf<T>, Scope>] extends [never] ? unknown : never;

/** A JOIN source: a table or a derived table that is new to the query and does not reference its siblings. */
export type JoinSource<T, Scope extends string> = T & NewAlias<T, Scope> & NoSiblingRefs<T, Scope>;

export type GroupItem = { readonly node: ExprNode } | RawSql<unknown, string, boolean>;
type GroupTables<G> = G extends FieldBase<infer I> ? I["table"] : G extends SqlExpr<infer E> ? E["tables"] : never;

/** Rejects GROUP BY expressions over tables missing from FROM/JOIN. */
export type GroupInScope<G extends readonly unknown[], Scope extends string> = [Exclude<GroupTables<G[number]>, Scope>] extends [never]
  ? unknown
  : never;

export interface SqlJoinStep<S extends readonly SelectItem[], Scope extends string, Left extends string, Refs extends string> {
  on<X extends string = never>(condition: SqlCondition<X>): SqlSelect<S, Scope, Left, Refs | X>;
}

/** Any select whose row type is R; the members of a compound query. F: tables it references from an enclosing query. */
export interface SelectOf<R, F extends string = string> {
  readonly node: SqlSelectNode;
  readonly row?: R;
  readonly outer?: F;
}

export interface SqlCompound<R, Free extends string = never> {
  readonly node: SqlCompoundNode;
  readonly row?: R;
  readonly outer?: Free;
  union<F extends string = never>(query: SelectOf<R, F>): SqlCompound<R, Free | F>;
  unionAll<F extends string = never>(query: SelectOf<R, F>): SqlCompound<R, Free | F>;
  limit(count: number): SqlCompound<R, Free>;
  offset(count: number): SqlCompound<R, Free>;
  compile(...check: NoOuterRefs<Free>): CompiledSql;
  as<const A extends string>(alias: A): DerivedTable<A, R, Free>;
}

export interface SqlSelect<S extends readonly SelectItem[], Scope extends string, Left extends string, Refs extends string = never> {
  readonly node: SqlSelectNode;
  readonly row?: SqlRow<S, Left>;
  readonly outer?: Exclude<Refs, Scope>;
  innerJoin<T extends AnyTable | AnyDerivedTable>(table: JoinSource<T, Scope>): SqlJoinStep<S, Scope | SourceAlias<T>, Left, Refs | OuterOf<T>>;
  leftJoin<T extends AnyTable | AnyDerivedTable>(
    table: JoinSource<T, Scope>,
  ): SqlJoinStep<S, Scope | SourceAlias<T>, Left | SourceAlias<T>, Refs | OuterOf<T>>;
  /** CROSS JOIN ... ON: SQLite keeps the written left-to-right loop order instead of reordering the join. */
  crossJoin<T extends AnyTable | AnyDerivedTable>(table: JoinSource<T, Scope>): SqlJoinStep<S, Scope | SourceAlias<T>, Left, Refs | OuterOf<T>>;
  where<X extends string = never>(condition: SqlCondition<X>): SqlSelect<S, Scope, Left, Refs | X>;
  groupBy<const G extends readonly GroupItem[]>(...items: G & GroupInScope<G, Scope>): SqlSelect<S, Scope, Left, Refs>;
  having<X extends string = never>(condition: SqlCondition<X>): SqlSelect<S, Scope, Left, Refs | X>;
  orderBy(...sorts: Sort<Scope, string, unknown>[]): SqlSelect<S, Scope, Left, Refs>;
  limit(count: number): SqlSelect<S, Scope, Left, Refs>;
  offset(count: number): SqlSelect<S, Scope, Left, Refs>;
  union<F extends string = never>(query: SelectOf<SqlRow<S, Left>, F>): SqlCompound<SqlRow<S, Left>, Exclude<Refs, Scope> | F>;
  unionAll<F extends string = never>(query: SelectOf<SqlRow<S, Left>, F>): SqlCompound<SqlRow<S, Left>, Exclude<Refs, Scope> | F>;
  compile(...check: ScopeCheck<Refs, Scope>): CompiledSql;
  as<const A extends string>(alias: A): DerivedTable<A, SqlRow<S, Left>, Exclude<Refs, Scope>>;
}

/** Alias of a FROM source: a table's alias, a jsonRows() alias or a derived table's alias. */
export type SourceAlias<T> = T extends JsonRowsSource<infer A>
  ? A
  : T extends { readonly [DERIVED]: { readonly alias: infer A extends string } }
    ? A
    : AliasOf<T>;

export interface SqlSelectStep<S extends readonly SelectItem[]> {
  from<T extends AnyTable | JsonRowsSource | AnyDerivedTable>(table: T): SqlSelect<S, SourceAlias<T>, never, ItemTables<S> | OuterOf<T>>;
}

export interface SqlSelectStart {
  select<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): SqlSelectStep<S>;
  selectDistinct<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): SqlSelectStep<S>;
}

export type AnySqlSelect = SqlSelect<readonly SelectItem[], string, string, string>;
export type AnySqlCompound = SqlCompound<unknown, string>;

function refOf(table: AnyTable | JsonRowsSource | AnyDerivedTable): TableRef {
  if (JSON_ROWS in table) return table[JSON_ROWS];
  if (DERIVED in table) return table[DERIVED];
  const meta = table[META];
  return tableRef(meta.name, meta.alias);
}

function count(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new PbQueryError(`${what} must be a non-negative integer, got ${value}`);
  return value;
}

const DERIVED_SPECS: Record<"TEXT" | "NUMERIC" | "BOOLEAN", Pick<FieldSpec, "kind" | "valueType" | "sqlType">> = {
  TEXT: { kind: "text", valueType: "string", sqlType: "TEXT" },
  NUMERIC: { kind: "number", valueType: "number", sqlType: "NUMERIC" },
  BOOLEAN: { kind: "bool", valueType: "boolean", sqlType: "BOOLEAN" },
};

/** The derived table's fields carry specs built from the subquery's scan slots, so the outer query scans them the same way. */
function derived(node: SqlQueryNode, alias: string): AnyDerivedTable {
  assertIdentifier(alias, "alias");
  const table: Record<string | symbol, unknown> = { [DERIVED]: derivedRef(alias, node) };
  for (const [key, slot] of querySlots(node)) {
    const base = DERIVED_SPECS[slot.type === "INTEGER" ? "NUMERIC" : slot.type];
    const spec: FieldSpec = Object.freeze(
      Object.assign({}, base, { required: false, notNull: !slot.nullable, multi: false, hidden: false, autogenerate: false }),
    );
    table[key] = bindField(alias, alias, key, spec);
  }
  return Object.freeze(table) as unknown as AnyDerivedTable;
}

/** The where or having node after one more condition; undefined, which untyped callers pass, adds none. */
function added(current: ConditionNode, condition: Condition): ConditionNode {
  if (current.kind === "empty" && condition !== undefined) return condition.node;
  return and({ node: current } as Condition, condition).node;
}

/** Builds the immutable SQL select builder; the compiler injects compile so dsl never imports it. */
export function createSelectStart(compile: (node: SqlQueryNode) => CompiledSql): SqlSelectStart {
  // Methods are shared per start and read the immutable node from `this`, so a chained call allocates one frozen object.
  const compoundMethods = {
    union(this: { node: SqlCompoundNode }, other: SelectOf<unknown>) {
      return compound(patchNode(this.node, { rest: Object.freeze([...this.node.rest, compoundMember(false, other.node)]) }));
    },
    unionAll(this: { node: SqlCompoundNode }, other: SelectOf<unknown>) {
      return compound(patchNode(this.node, { rest: Object.freeze([...this.node.rest, compoundMember(true, other.node)]) }));
    },
    limit(this: { node: SqlCompoundNode }, value: number) {
      return compound(patchNode(this.node, { limit: count(value, "limit") }));
    },
    offset(this: { node: SqlCompoundNode }, value: number) {
      return compound(patchNode(this.node, { offset: count(value, "offset") }));
    },
    compile(this: { node: SqlCompoundNode }) {
      return compile(this.node);
    },
    as(this: { node: SqlCompoundNode }, alias: string) {
      return derived(this.node, alias);
    },
  };
  const compound = (node: SqlCompoundNode): AnySqlCompound =>
    Object.freeze({ __proto__: compoundMethods, node }) as unknown as AnySqlCompound;

  const join = (node: SqlSelectNode, kind: JoinNode["kind"], table: AnyTable | AnyDerivedTable) => {
    const ref = refOf(table);
    if (ref.alias === node.from.alias || node.joins.some((j) => j.table.alias === ref.alias)) {
      throw new PbQueryError(`Table alias ${ref.alias} is already in the query; use alias() to join it again`);
    }
    return Object.freeze({
      on: (condition: Condition) => {
        const joined = copySelectNode(node);
        joined.joins = Object.freeze([...joined.joins, joinNode(kind, ref, condition.node)]);
        return query(Object.freeze(joined));
      },
    });
  };
  const selectMethods = {
    innerJoin(this: { node: SqlSelectNode }, table: AnyTable) {
      return join(this.node, "inner", table);
    },
    leftJoin(this: { node: SqlSelectNode }, table: AnyTable) {
      return join(this.node, "left", table);
    },
    crossJoin(this: { node: SqlSelectNode }, table: AnyTable) {
      return join(this.node, "cross", table);
    },
    where(this: { node: SqlSelectNode }, condition: Condition) {
      const node = copySelectNode(this.node);
      node.where = added(node.where, condition);
      return query(Object.freeze(node));
    },
    groupBy(this: { node: SqlSelectNode }, ...items: GroupItem[]) {
      const node = copySelectNode(this.node);
      const groupBy = [...node.groupBy];
      for (let i = 0; i < items.length; i++) groupBy.push((items[i] as GroupItem).node as ExprNode);
      node.groupBy = Object.freeze(groupBy);
      return query(Object.freeze(node));
    },
    having(this: { node: SqlSelectNode }, condition: Condition) {
      const node = copySelectNode(this.node);
      node.having = added(node.having, condition);
      return query(Object.freeze(node));
    },
    orderBy(this: { node: SqlSelectNode }, ...sorts: Sort[]) {
      const node = copySelectNode(this.node);
      const orderBy = [...node.orderBy];
      for (let i = 0; i < sorts.length; i++) orderBy.push((sorts[i] as Sort).node);
      node.orderBy = Object.freeze(orderBy);
      return query(Object.freeze(node));
    },
    limit(this: { node: SqlSelectNode }, value: number) {
      const node = copySelectNode(this.node);
      node.limit = count(value, "limit");
      return query(Object.freeze(node));
    },
    offset(this: { node: SqlSelectNode }, value: number) {
      const node = copySelectNode(this.node);
      node.offset = count(value, "offset");
      return query(Object.freeze(node));
    },
    union(this: { node: SqlSelectNode }, other: SelectOf<unknown>) {
      return compound(sqlCompoundNode(this.node, [compoundMember(false, other.node)]));
    },
    unionAll(this: { node: SqlSelectNode }, other: SelectOf<unknown>) {
      return compound(sqlCompoundNode(this.node, [compoundMember(true, other.node)]));
    },
    compile(this: { node: SqlSelectNode }) {
      return compile(this.node);
    },
    as(this: { node: SqlSelectNode }, alias: string) {
      return derived(this.node, alias);
    },
  };
  const query = (node: SqlSelectNode): AnySqlSelect =>
    Object.freeze({ __proto__: selectMethods, node }) as unknown as AnySqlSelect;

  const start = (distinct: boolean) => (...items: SelectItem[]) => {
    if (items.length === 0) throw new PbQueryError("select() needs at least one column or expression");
    const keys: string[] = [];
    const nodes: SelectItem["node"][] = [];
    for (const item of items) {
      const key = outputKey(item.node);
      if (keys.includes(key)) throw new PbQueryError(`Duplicate output key ${key}; alias one of the columns with .as()`);
      keys.push(key);
      nodes.push(item.node);
    }
    return Object.freeze({
      from: (table: AnyTable | JsonRowsSource | AnyDerivedTable) => query(sqlSelectNode(distinct, nodes, refOf(table))),
    });
  };

  return Object.freeze({ select: start(false), selectDistinct: start(true) }) as unknown as SqlSelectStart;
}
