import { PbQueryError } from "../ast/errors.js";
import { patchNode, type Scalar } from "../ast/nodes.js";
import {
  compoundMember,
  joinNode,
  outputKey,
  sqlCompoundNode,
  sqlSelectNode,
  tableRef,
  type ExprNode,
  type JoinNode,
  type SelectItemNode,
  type SqlCompoundNode,
  type SqlQueryNode,
  type SqlSelectNode,
} from "../ast/sql.js";
import { META, type AnyTable } from "../schema/tables.js";
import { and, type Condition, type SqlCondition } from "./conditions.js";
import type { AliasedField, FieldBase, FieldInfo, Sort } from "./field.js";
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

export type NewAlias<T, Scope extends string> = [AliasOf<T>] extends [Scope] ? never : unknown;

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
}

export interface SqlSelect<S extends readonly SelectItem[], Scope extends string, Left extends string, Refs extends string = never> {
  readonly node: SqlSelectNode;
  readonly row?: SqlRow<S, Left>;
  readonly outer?: Exclude<Refs, Scope>;
  innerJoin<T extends AnyTable>(table: T & NewAlias<T, Scope>): SqlJoinStep<S, Scope | AliasOf<T>, Left, Refs>;
  leftJoin<T extends AnyTable>(table: T & NewAlias<T, Scope>): SqlJoinStep<S, Scope | AliasOf<T>, Left | AliasOf<T>, Refs>;
  where<X extends string = never>(condition: SqlCondition<X>): SqlSelect<S, Scope, Left, Refs | X>;
  groupBy<const G extends readonly GroupItem[]>(...items: G & GroupInScope<G, Scope>): SqlSelect<S, Scope, Left, Refs>;
  having<X extends string = never>(condition: SqlCondition<X>): SqlSelect<S, Scope, Left, Refs | X>;
  orderBy(...sorts: Sort<Scope, string, unknown>[]): SqlSelect<S, Scope, Left, Refs>;
  limit(count: number): SqlSelect<S, Scope, Left, Refs>;
  offset(count: number): SqlSelect<S, Scope, Left, Refs>;
  union<F extends string = never>(query: SelectOf<SqlRow<S, Left>, F>): SqlCompound<SqlRow<S, Left>, Exclude<Refs, Scope> | F>;
  unionAll<F extends string = never>(query: SelectOf<SqlRow<S, Left>, F>): SqlCompound<SqlRow<S, Left>, Exclude<Refs, Scope> | F>;
  compile(...check: ScopeCheck<Refs, Scope>): CompiledSql;
}

export interface SqlSelectStep<S extends readonly SelectItem[]> {
  from<T extends AnyTable>(table: T): SqlSelect<S, AliasOf<T>, never, ItemTables<S>>;
}

export interface SqlSelectStart {
  select<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): SqlSelectStep<S>;
  selectDistinct<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): SqlSelectStep<S>;
}

export type AnySqlSelect = SqlSelect<readonly SelectItem[], string, string, string>;
export type AnySqlCompound = SqlCompound<unknown, string>;

function refOf(table: AnyTable) {
  const meta = table[META];
  return tableRef(meta.name, meta.alias);
}

function count(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new PbQueryError(`${what} must be a non-negative integer, got ${value}`);
  return value;
}

/** Builds the immutable SQL select builder; the compiler injects compile so dsl never imports it. */
export function createSelectStart(compile: (node: SqlQueryNode) => CompiledSql): SqlSelectStart {
  const compound = (node: SqlCompoundNode): AnySqlCompound => {
    const next = (patch: Partial<SqlCompoundNode>) => compound(patchNode(node, patch));
    const add = (all: boolean) => (other: SelectOf<unknown>) => next({ rest: Object.freeze([...node.rest, compoundMember(all, other.node)]) });
    return Object.freeze({
      node,
      union: add(false),
      unionAll: add(true),
      limit: (value: number) => next({ limit: count(value, "limit") }),
      offset: (value: number) => next({ offset: count(value, "offset") }),
      compile: () => compile(node),
    }) as unknown as AnySqlCompound;
  };

  const query = (node: SqlSelectNode): AnySqlSelect => {
    const next = (patch: Partial<SqlSelectNode>) => query(patchNode(node, patch));
    const join = (kind: JoinNode["kind"]) => (table: AnyTable) => {
      const ref = refOf(table);
      if (ref.alias === node.from.alias || node.joins.some((j) => j.table.alias === ref.alias)) {
        throw new PbQueryError(`Table alias ${ref.alias} is already in the query; use alias() to join it again`);
      }
      return Object.freeze({
        on: (condition: Condition) => next({ joins: Object.freeze([...node.joins, joinNode(kind, ref, condition.node)]) }),
      });
    };
    const startCompound = (all: boolean) => (other: SelectOf<unknown>) =>
      compound(sqlCompoundNode(node, [compoundMember(all, other.node)]));
    return Object.freeze({
      node,
      innerJoin: join("inner"),
      leftJoin: join("left"),
      where: (condition: Condition) => next({ where: and({ node: node.where } as Condition, condition).node }),
      groupBy: (...items: GroupItem[]) => next({ groupBy: Object.freeze([...node.groupBy, ...items.map((item) => item.node as ExprNode)]) }),
      having: (condition: Condition) => next({ having: and({ node: node.having } as Condition, condition).node }),
      orderBy: (...sorts: Sort[]) => next({ orderBy: Object.freeze([...node.orderBy, ...sorts.map((s) => s.node)]) }),
      limit: (value: number) => next({ limit: count(value, "limit") }),
      offset: (value: number) => next({ offset: count(value, "offset") }),
      union: startCompound(false),
      unionAll: startCompound(true),
      compile: () => compile(node),
    }) as unknown as AnySqlSelect;
  };

  const start = (distinct: boolean) => (...items: SelectItem[]) => {
    if (items.length === 0) throw new PbQueryError("select() needs at least one column or expression");
    const keys = new Set<string>();
    for (const item of items) {
      const key = outputKey(item.node);
      if (keys.has(key)) throw new PbQueryError(`Duplicate output key ${key}; alias one of the columns with .as()`);
      keys.add(key);
    }
    return Object.freeze({
      from: (table: AnyTable) => query(sqlSelectNode(distinct, items.map((item) => item.node), refOf(table))),
    });
  };

  return Object.freeze({ select: start(false), selectDistinct: start(true) }) as unknown as SqlSelectStart;
}
