import { PbQueryError } from "../ast/errors.js";
import type { CompareOp, ConditionNode, FieldNode, ValueNode } from "../ast/nodes.js";
import {
  aggNode,
  arithNode,
  caseNode,
  existsNode,
  exprAliasNode,
  exprCompareNode,
  exprIsNullNode,
  exprSortNode,
  fnNode,
  negNode,
  scalarNode,
  scanKind,
  type AggFn,
  type ArithOp,
  type CaseBranch,
  type ExprAliasNode,
  type ExprNode,
  type FnName,
  type SqlConditionNode,
  type SqlQueryNode,
} from "../ast/sql.js";
import type { DefInfo } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { and, condition, or, type SqlCondition } from "./conditions.js";
import { valueNode, type DomainOf, type FieldBase, type FieldInfo, type FieldOperand, type Sort } from "./field.js";

/** Type-level facts of an SQL expression: value, SQL NULL-ability, referenced tables, tables whose LEFT JOIN makes it NULL. */
export interface ExprInfo<V = unknown, N extends boolean = boolean, T extends string = string, L extends string = string> {
  value: V;
  nullable: N;
  tables: T;
  left: L;
}

declare const EXPR: unique symbol;

export type ExprLike<V> = SqlExpr<ExprInfo<V | null>> | FieldOperand<DomainOf<V>> | RawSql<V | null, string, boolean>;
type ExprOperand<V> = NonNullable<V> | ExprLike<NonNullable<V>>;

export interface SqlExpr<E extends ExprInfo = ExprInfo> {
  readonly node: ExprNode;
  readonly [EXPR]?: E;
  as<const A extends string>(alias: A): AliasedExpr<E, A>;
  eq<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  ne<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  lt<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  lte<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  gt<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  gte<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  isNull(): SqlCondition<E["tables"]>;
  isNotNull(): SqlCondition<E["tables"]>;
  asc(): Sort<E["tables"], never, never>;
  desc(): Sort<E["tables"], never, never>;
}

export interface AliasedExpr<E extends ExprInfo = ExprInfo, A extends string = string> {
  readonly node: ExprAliasNode;
  readonly [EXPR]?: E;
  readonly outputKey?: A;
}

/**
 * Raw SQL from the sql`...` tags: an expression of the caller-declared type T and an SQL condition at once. R are the
 * tables its interpolated fields, tables, expressions and conditions reference. sql`...` is scanned as text, so only
 * text-typed plain raw expressions can be aliased into a select list; the typed variants (Typed = true) carry their own
 * scan type and are nullable.
 */
export type RawSql<T = unknown, R extends string = never, Typed extends boolean = false> = Omit<SqlExpr<ExprInfo<T, Typed, R, never>>, "node" | "as"> &
  SqlCondition<R> & {
    as<const A extends string>(
      alias: A & (Typed extends true ? unknown : [T] extends [string | null] ? unknown : never),
    ): AliasedExpr<ExprInfo<T, Typed, R, never>, A>;
  };

export type StoredValue<D extends DefInfo> = D["multi"] extends true
  ? string
  : D["kind"] extends "json" | "geoPoint" | "password"
    ? string
    : D["value"];

type FieldExpr<I extends FieldInfo> = ExprInfo<StoredValue<I["def"]>, I["def"]["nullable"], I["table"], I["table"]>;

/** Expression facts of a field, expression or plain value argument. */
export type ExprOf<X> =
  X extends FieldBase<infer I>
    ? FieldExpr<I>
    : X extends { readonly [EXPR]?: infer E extends ExprInfo }
      ? E
      : ExprInfo<X, false, never, never>;

type ArgsNullable<A extends readonly unknown[]> = true extends ExprOf<A[number]>["nullable"] ? true : false;
type ArgsTables<A extends readonly unknown[]> = ExprOf<A[number]>["tables"];
type ArgsLeft<A extends readonly unknown[]> = ExprOf<A[number]>["left"];

/** Result facts of a function over A: NULL in, NULL out, unless the function can return NULL by itself. */
export type Derived<V, A extends readonly unknown[], AlwaysNullable extends boolean = false> = ExprInfo<
  V,
  AlwaysNullable extends true ? true : ArgsNullable<A>,
  ArgsTables<A>,
  ArgsLeft<A>
>;

export type AnyExpr = { readonly node: ExprNode } | RawSql<unknown, string, boolean>;
export type ExprArg = AnyExpr | string | number | boolean | Date;
type TextArg = string | ExprLike<string>;
type NumberArg = number | ExprLike<number>;

const EXPR_KINDS = new Set(["field", "agg", "fn", "scalar", "raw", "arith", "neg", "case"]);

export function isExprNode(value: unknown): value is { readonly node: ExprNode } {
  return typeof value === "object" && value !== null && EXPR_KINDS.has((value as { node?: { kind?: string } }).node?.kind ?? "");
}

export function operandNode(value: unknown): ExprNode | ValueNode {
  return isExprNode(value) ? value.node : valueNode(value);
}

export function sqlCondition<S extends string = string>(node: SqlConditionNode): SqlCondition<S> {
  return condition<"sql", S>(node as ConditionNode);
}

export function expr<E extends ExprInfo>(node: ExprNode): SqlExpr<E> {
  const frozen = Object.freeze(node);
  const compare = (op: CompareOp) => (value: unknown) => sqlCondition(exprCompareNode(op, frozen, operandNode(value)));
  const sort = (direction: "asc" | "desc") => () => Object.freeze({ node: exprSortNode(frozen, direction) });
  return Object.freeze({
    node: frozen,
    as: (alias: string) => {
      assertIdentifier(alias, "alias");
      return Object.freeze({ node: exprAliasNode(frozen, alias) });
    },
    eq: compare("eq"),
    ne: compare("ne"),
    lt: compare("lt"),
    lte: compare("lte"),
    gt: compare("gt"),
    gte: compare("gte"),
    isNull: () => sqlCondition(exprIsNullNode(false, frozen)),
    isNotNull: () => sqlCondition(exprIsNullNode(true, frozen)),
    asc: sort("asc"),
    desc: sort("desc"),
  }) as unknown as SqlExpr<E>;
}

const aggregate = (fn: AggFn, arg?: AnyExpr) => expr(aggNode(fn, arg === undefined ? undefined : (arg.node as ExprNode)));

export function count(): SqlExpr<ExprInfo<number, false, never, never>>;
export function count<X extends AnyExpr>(value: X): SqlExpr<ExprInfo<number, false, ExprOf<X>["tables"], never>>;
export function count(value?: AnyExpr): SqlExpr {
  return aggregate("count", value);
}

export function countDistinct<X extends AnyExpr>(value: X): SqlExpr<ExprInfo<number, false, ExprOf<X>["tables"], never>> {
  return aggregate("countDistinct", value) as never;
}

export function sum<X extends AnyExpr & NumberArg>(value: X): SqlExpr<ExprInfo<NonNullable<ExprOf<X>["value"]>, true, ExprOf<X>["tables"], never>> {
  return aggregate("sum", value) as never;
}

export function avg<X extends AnyExpr & NumberArg>(value: X): SqlExpr<ExprInfo<number, true, ExprOf<X>["tables"], never>> {
  return aggregate("avg", value) as never;
}

export function min<X extends AnyExpr>(value: X): SqlExpr<ExprInfo<NonNullable<ExprOf<X>["value"]>, true, ExprOf<X>["tables"], never>> {
  return aggregate("min", value) as never;
}

export function max<X extends AnyExpr>(value: X): SqlExpr<ExprInfo<NonNullable<ExprOf<X>["value"]>, true, ExprOf<X>["tables"], never>> {
  return aggregate("max", value) as never;
}

const call = (name: FnName, args: readonly unknown[]) => expr(fnNode(name, args.map(operandNode)));

type CoalesceValue<A extends readonly unknown[]> = NonNullable<ExprOf<A[number]>["value"]>;
type CoalesceNullable<A extends readonly unknown[]> = false extends ExprOf<A[number]>["nullable"] ? false : true;
type CoalesceLeft<A extends readonly unknown[]> = CoalesceNullable<A> extends true ? ArgsLeft<A> : never;

export const fn = Object.freeze({
  lower: <X extends TextArg>(value: X) => call("lower", [value]) as SqlExpr<Derived<string, [X]>>,
  upper: <X extends TextArg>(value: X) => call("upper", [value]) as SqlExpr<Derived<string, [X]>>,
  trim: <X extends TextArg>(value: X) => call("trim", [value]) as SqlExpr<Derived<string, [X]>>,
  length: <X extends TextArg>(value: X) => call("length", [value]) as SqlExpr<Derived<number, [X]>>,
  substr: <X extends TextArg>(value: X, start: number, length?: number) =>
    call("substr", length === undefined ? [value, start] : [value, start, length]) as SqlExpr<Derived<string, [X]>>,
  replace: <X extends TextArg, F extends TextArg, T extends TextArg>(value: X, from: F, to: T) =>
    call("replace", [value, from, to]) as SqlExpr<Derived<string, [X, F, T]>>,
  abs: <X extends NumberArg>(value: X) => call("abs", [value]) as SqlExpr<Derived<number, [X]>>,
  round: <X extends NumberArg>(value: X, digits?: number) =>
    call("round", digits === undefined ? [value] : [value, digits]) as SqlExpr<Derived<number, [X]>>,
  coalesce: <const A extends readonly [ExprArg, ExprArg, ...ExprArg[]]>(...values: A) =>
    call("coalesce", values) as SqlExpr<ExprInfo<CoalesceValue<A>, CoalesceNullable<A>, ArgsTables<A>, CoalesceLeft<A>>>,
  nullif: <X extends AnyExpr, Y extends ExprArg>(value: X, other: Y) =>
    call("nullif", [value, other]) as SqlExpr<Derived<NonNullable<ExprOf<X>["value"]>, [X, Y], true>>,
  date: <X extends TextArg>(value: X, ...modifiers: string[]) => call("date", [value, ...modifiers]) as SqlExpr<Derived<string, [X], true>>,
  datetime: <X extends TextArg>(value: X, ...modifiers: string[]) =>
    call("datetime", [value, ...modifiers]) as SqlExpr<Derived<string, [X], true>>,
  strftime: <X extends TextArg>(format: string, value: X, ...modifiers: string[]) =>
    call("strftime", [format, value, ...modifiers]) as SqlExpr<Derived<string, [X], true>>,
});

/** A compiled-later subquery: anything carrying an SQL query node, its row type and the tables it references from the enclosing query. */
export interface Subquery<R = unknown, F extends string = string> {
  readonly node: SqlQueryNode;
  readonly row?: R;
  readonly outer?: F;
}

export function scalar<R, F extends string = never>(query: Subquery<R, F>): SqlExpr<ExprInfo<R[keyof R], true, F, never>> {
  const items = query.node.kind === "sqlSelect" ? query.node.items : query.node.first.items;
  if (items.length !== 1) throw new PbQueryError(`scalar() needs a subquery with exactly one column, got ${items.length}`);
  return expr(scalarNode(query.node));
}

export function exists<F extends string = never>(query: Subquery<unknown, F>): SqlCondition<F> {
  return sqlCondition<F>(existsNode(false, query.node));
}

export function notExists<F extends string = never>(query: Subquery<unknown, F>): SqlCondition<F> {
  return sqlCondition<F>(existsNode(true, query.node));
}

type KeysetCursor<S extends readonly Sort[]> = {
  [K in S[number] as K extends Sort<string, infer N, unknown> ? N : never]: K extends Sort<string, string, infer V> ? V : never;
};

type SortTables<S extends readonly Sort[]> = S[number] extends infer X ? (X extends Sort<infer T, string, unknown> ? T : never) : never;

/**
 * Rows strictly after the cursor in the order of sorts: (a > x) OR (a = x AND b > y) ..., with < for descending sorts.
 * With two or more sorts the first sort's bound a >= x (a <= x descending) is added, so SQLite can SEARCH an index on a.
 */
export function keyset<const S extends readonly Sort[]>(sorts: S, cursor: KeysetCursor<S>): SqlCondition<SortTables<S>> {
  const fields = sorts.map((sort) => {
    const field = sort.node.expr as FieldNode | ExprNode;
    if (field.kind !== "field") throw new PbQueryError("keyset() sorts must be field sorts");
    const value = (cursor as Record<string, unknown>)[field.name];
    return { field, direction: sort.node.direction, value: valueNode(value) };
  });
  const branches = fields.map((current, i) =>
    and(
      ...fields.slice(0, i).map((previous) => condition<"sql", SortTables<S>>({ kind: "compare", op: "eq", left: previous.field, right: previous.value })),
      condition<"sql", SortTables<S>>({ kind: "compare", op: current.direction === "desc" ? "lt" : "gt", left: current.field, right: current.value }),
    ),
  );
  const lexicographic = or(...branches);
  if (fields.length < 2) return lexicographic;
  const first = fields[0] as (typeof fields)[number];
  const bound = condition<"sql", SortTables<S>>({ kind: "compare", op: first.direction === "desc" ? "lte" : "gte", left: first.field, right: first.value });
  return and(bound, lexicographic);
}

const arith = (op: ArithOp, a: unknown, b: unknown) => expr(arithNode(op, operandNode(a), operandNode(b)));

export function add<A extends NumberArg, B extends NumberArg>(a: A, b: B): SqlExpr<Derived<number, [A, B]>> {
  return arith("+", a, b) as never;
}

export function sub<A extends NumberArg, B extends NumberArg>(a: A, b: B): SqlExpr<Derived<number, [A, B]>> {
  return arith("-", a, b) as never;
}

export function mul<A extends NumberArg, B extends NumberArg>(a: A, b: B): SqlExpr<Derived<number, [A, B]>> {
  return arith("*", a, b) as never;
}

/** SQLite division: NULL on division by zero, and integer division when both operands are integers. */
export function div<A extends NumberArg, B extends NumberArg>(a: A, b: B): SqlExpr<Derived<number, [A, B], true>> {
  return arith("/", a, b) as never;
}

export function neg<A extends NumberArg>(a: A): SqlExpr<Derived<number, [A]>> {
  return expr(negNode(operandNode(a))) as never;
}

/** A CASE branch value: a plain value (bound) or an expression. */
export type CaseArg = string | number | boolean | AnyExpr;

type CaseKind<W> = DomainOf<NonNullable<ExprOf<W>["value"]>>;
type SameKind<W, K extends string> = [CaseKind<W>] extends [K] ? unknown : never;
type Or<A extends boolean, B extends boolean> = true extends A | B ? true : false;
type CaseValue<W> = NonNullable<ExprOf<W>["value"]>;

/**
 * CASE WHEN ... THEN ... [WHEN ...] END, nullable until else(); V is the union of the branch values, all of one kind K
 * (text, number or boolean).
 */
export interface CaseExpr<V, N extends boolean, T extends string, L extends string, K extends string> extends SqlExpr<ExprInfo<V, true, T, L>> {
  when<X extends string = never, const W extends CaseArg = never>(
    condition: SqlCondition<X>,
    value: W & SameKind<W, K>,
  ): CaseExpr<V | CaseValue<W>, Or<N, ExprOf<W>["nullable"]>, T | X | ExprOf<W>["tables"], L | ExprOf<W>["left"], K>;
  else<const W extends CaseArg>(
    value: W & SameKind<W, K>,
  ): SqlExpr<ExprInfo<V | CaseValue<W>, Or<N, ExprOf<W>["nullable"]>, T | ExprOf<W>["tables"], L | ExprOf<W>["left"]>>;
}

function caseExpr(branches: readonly CaseBranch[]): unknown {
  const kind = scanKind((branches[0] as CaseBranch).then);
  const branchValue = (value: unknown) => {
    const node = operandNode(value);
    if (scanKind(node) !== kind) throw new PbQueryError(`caseWhen() branches must all be ${kind} values, got ${scanKind(node)}`);
    return node;
  };
  return Object.freeze(
    Object.assign({}, expr(caseNode(branches)), {
      when: (condition: SqlCondition, value: unknown) => caseExpr([...branches, Object.freeze({ when: condition.node, then: branchValue(value) })]),
      else: (value: unknown) => expr(caseNode(branches, branchValue(value))),
    }),
  );
}

export function caseWhen<X extends string = never, const W extends CaseArg = never>(
  condition: SqlCondition<X>,
  value: W,
): CaseExpr<CaseValue<W>, ExprOf<W>["nullable"], X | ExprOf<W>["tables"], ExprOf<W>["left"], CaseKind<W>> {
  return caseExpr([Object.freeze({ when: condition.node, then: operandNode(value) })]) as never;
}

type NullableOf<D extends DefInfo> = D["nullable"] extends true ? true : false;

/**
 * Whether X may be assigned by update().set() to a column of definition D on a table aliased S: plain values of the stored
 * type, or expressions of that type that reference only S, and non-nullable unless the column is nullable.
 */
export type SetOperandOk<X, D extends DefInfo, S extends string> = X extends AnyExpr
  ? [ExprOf<X>["value"]] extends [StoredValue<D> | (NullableOf<D> extends true ? null : never)]
    ? [ExprOf<X>["tables"]] extends [S]
      ? NullableOf<D> extends true
        ? unknown
        : [ExprOf<X>["nullable"]] extends [false]
          ? unknown
          : never
      : never
    : never
  : unknown;

