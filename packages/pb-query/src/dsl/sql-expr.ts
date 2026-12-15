import { InvalidIdentifierError, PbQueryError } from "../ast/errors.js";
import type { CompareOp, ConditionNode, FieldNode, Scalar, ValueNode } from "../ast/nodes.js";
import {
  aggNode,
  arithNode,
  betweenNode,
  caseNode,
  collateNode,
  existsNode,
  exprAliasNode,
  exprCompareNode,
  exprInNode,
  exprInQueryNode,
  exprIsNullNode,
  exprSortNode,
  findParam,
  isParamNode,
  fnNode,
  globNode,
  matchNode,
  negNode,
  paramNode,
  scalarNode,
  scanKind,
  unaryPlusNode,
  type AggFn,
  type ArithOp,
  type CaseBranch,
  type CaseNode,
  type Collation,
  type ExprAliasNode,
  type ExprNode,
  type FnName,
  type ParamNode,
  type ParamSlot,
  type SqlConditionNode,
  type SqlQueryNode,
} from "../ast/sql.js";
import type { DefInfo, FieldSpec } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { META, type TableMeta } from "../schema/tables.js";
import { EMPTY_CONDITION, and, boundMethods, condition, or, type SqlCondition } from "./conditions.js";
import {
  isField,
  listLength,
  scalarOf,
  valueNode,
  type DomainOf,
  type FieldBase,
  type FieldInfo,
  type FieldInfoOf,
  type FieldOperand,
  type NotRecordPath,
  type SqlFieldOperand,
  type Sort,
  type SubqueryOperand,
} from "./field.js";
import type { StoredColumn } from "./names.js";
import type { AliasOf } from "./record.js";

/** Type-level facts of an SQL expression: value, SQL NULL-ability, referenced tables, tables whose LEFT JOIN makes it NULL. */
export interface ExprInfo<V = unknown, N extends boolean = boolean, T extends string = string, L extends string = string> {
  value: V;
  nullable: N;
  tables: T;
  left: L;
}

/**
 * Marks an expression that SQLite scans as text although its declared value is not a string: an untyped sql`...` and
 * the wrappers that keep their operand's scan (collate, unaryPlus, min, max, coalesce, nullif, caseWhen). It cannot be
 * aliased into a select list.
 */
export interface TextScan {
  readonly textScan: true;
}

/** TextScan when X carries it, so a wrapper that scans as X keeps the select-list restriction. */
type ScanOf<X> = ExprOf<X> extends TextScan ? TextScan : unknown;

declare const EXPR: unique symbol;
declare const SLOT_NAME: unique symbol;

export type ExprLike<V> = SqlExpr<ExprInfo<V | null>> | SqlFieldOperand<DomainOf<V>> | RawSql<V | null, string, boolean>;
type ExprOperand<V> = NonNullable<V> | ExprLike<NonNullable<V>> | Param<string, NonNullable<V>, string>;
type HasParam<L extends readonly unknown[]> = [Extract<L[number], Param>] extends [never] ? never : unknown;

type SingleKey<K, A = K> = K extends unknown ? ([A] extends [K] ? true : false) : never;
/** Accepts a subquery that selects exactly one column; a zero-column or multi-column subquery becomes never. */
type SingleColumn<Q> = Q extends { readonly row?: infer R }
  ? [keyof NonNullable<R>] extends [never]
    ? never
    : [SingleKey<keyof NonNullable<R>>] extends [true]
      ? unknown
      : never
  : never;
type OuterOf<Q> = Q extends { readonly outer?: infer F extends string } ? F : never;

export interface SqlExpr<E extends ExprInfo = ExprInfo> {
  readonly node: ExprNode;
  readonly [EXPR]?: E;
  as<const A extends string>(alias: A & (E extends TextScan ? never : unknown)): AliasedExpr<E, A>;
  eq<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  ne<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  lt<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  lte<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  gt<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  gte<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<E["tables"] | ExprOf<V>["tables"]>;
  in<const Q extends SubqueryOperand<NonNullable<E["value"]>>>(query: Q & SingleColumn<Q>): SqlCondition<E["tables"] | OuterOf<Q>>;
  in<const L extends readonly (NonNullable<E["value"]> | Param<string, NonNullable<E["value"]>, string>)[]>(
    values: L & HasParam<L>,
  ): SqlCondition<E["tables"] | ExprOf<L[number]>["tables"]>;
  in(values: readonly NonNullable<E["value"]>[]): SqlCondition<E["tables"]>;
  notIn<const Q extends SubqueryOperand<NonNullable<E["value"]>>>(query: Q & SingleColumn<Q>): SqlCondition<E["tables"] | OuterOf<Q>>;
  notIn<const L extends readonly (NonNullable<E["value"]> | Param<string, NonNullable<E["value"]>, string>)[]>(
    values: L & HasParam<L>,
  ): SqlCondition<E["tables"] | ExprOf<L[number]>["tables"]>;
  notIn(values: readonly NonNullable<E["value"]>[]): SqlCondition<E["tables"]>;
  between<const L extends ExprOperand<E["value"]>, const H extends ExprOperand<E["value"]>>(
    low: L,
    high: H,
  ): SqlCondition<E["tables"] | ExprOf<L>["tables"] | ExprOf<H>["tables"]>;
  notBetween<const L extends ExprOperand<E["value"]>, const H extends ExprOperand<E["value"]>>(
    low: L,
    high: H,
  ): SqlCondition<E["tables"] | ExprOf<L>["tables"] | ExprOf<H>["tables"]>;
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
export type RawSql<T = unknown, R extends string = never, Typed extends boolean = false> = Omit<SqlExpr<RawInfo<T, R, Typed>>, "node" | "as"> &
  SqlCondition<R> & {
    as<const A extends string>(alias: A & (RawInfo<T, R, Typed> extends TextScan ? never : unknown)): AliasedExpr<ExprInfo<T, Typed, R, never>, A>;
  };

type RawInfo<T, R extends string, Typed extends boolean> = ExprInfo<T, Typed, R, never> &
  (Typed extends true ? unknown : [T] extends [string | null] ? unknown : TextScan);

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

/**
 * A named slot: a comparison, BETWEEN, IN, GLOB or MATCH operand that prepareDbxExp() binds on every call. Its marker M
 * travels in the tables of the condition, so only a prepared plan accepts the condition and infers its bindings.
 */
export interface Param<N extends string = string, V = unknown, M extends string = string> {
  readonly node: ParamNode;
  readonly [EXPR]?: ExprInfo<V, false, M, never>;
  readonly [SLOT_NAME]?: N;
}

type ScalarSlot = Exclude<ParamSlot, "oneOf">;
type SlotValue<K extends string> = K extends "text" ? string : K extends "int" | "number" ? number : K extends "bool" ? boolean : K extends "date" ? string | Date : never;
type OneOfMarker<N extends string, V> = V extends string ? `pbq.slot ${N} = ${V}` : V extends number ? `pbq.slot ${N} # ${V}` : never;
type MarkerName<M> = M extends `pbq.slot ${infer N} ${string}` ? N : never;
type MarkerRest<M> = M extends `pbq.slot ${string} ${infer R}` ? R : never;
type MarkerValue<M> = MarkerRest<M> extends `= ${infer V}` ? V : MarkerRest<M> extends `# ${infer V extends number}` ? V : SlotValue<MarkerRest<M>>;
type MarkerClass<M> = MarkerRest<M> extends `= ${string}` ? "=" : MarkerRest<M> extends `# ${string}` ? "#" : MarkerRest<M>;
type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;

/** The value type of every slot named in the tables X of a condition. */
export type Bindings<X extends string> = { [M in X as MarkerName<M>]: MarkerValue<M> };

/** The names of slots used with more than one kind in X. */
export type SlotConflicts<X extends string> = {
  [N in MarkerName<X>]: true extends IsUnion<MarkerClass<Extract<X, `pbq.slot ${N} ${string}`>>> ? N : never;
}[MarkerName<X>];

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

export type AnyExpr = ({ readonly node: ExprNode } & NotRecordPath) | RawSql<unknown, string, boolean>;
export type ExprArg = AnyExpr | string | number | boolean | Date;
type TextArg = string | ExprLike<string>;
type NumberArg = number | ExprLike<number>;

const EXPR_KINDS = new Set(["field", "agg", "fn", "scalar", "raw", "arith", "neg", "case", "collate", "unaryPlus"]);

export function isExprNode(value: unknown): value is { readonly node: ExprNode } {
  return typeof value === "object" && value !== null && EXPR_KINDS.has((value as { node?: { kind?: string } }).node?.kind ?? "");
}

export function operandNode(value: unknown): ExprNode | ValueNode {
  return isExprNode(value) ? value.node : valueNode(value);
}

export function isParam(value: unknown): value is { readonly node: ParamNode } {
  return typeof value === "object" && value !== null && isParamNode((value as { readonly node?: unknown }).node);
}

function fieldBelow(node: ExprNode): FieldNode | undefined {
  if (node.kind === "field") return node;
  if (node.kind === "unaryPlus") return fieldBelow(node.operand);
  if (node.kind === "collate") return fieldBelow(node.expr);
  return undefined;
}

function fits(spec: FieldSpec, slot: ParamNode): boolean {
  if (spec.multi || spec.kind === "json" || spec.kind === "geoPoint" || spec.kind === "password") return true;
  const { values } = spec;
  if (values !== undefined) return slot.slot === "oneOf" && (slot.values as readonly Scalar[]).every((value) => values.includes(value as string));
  const domain = slot.slot !== "oneOf" ? slot.slot : typeof slot.values?.[0] === "number" ? "number" : "text";
  switch (spec.kind) {
    case "number":
      return domain === "int" || domain === "number";
    case "bool":
      return domain === "bool";
    case "date":
    case "autodate":
      return domain === "text" || domain === "date";
    default:
      return domain === "text";
  }
}

/** A slot compared with a stored field, also below unaryPlus() or collate(), takes that field's values, as its type requires. */
export function fitSlot(left: ExprNode, slot: ParamNode): ParamNode {
  const field = fieldBelow(left);
  if (field === undefined || fits(field.spec, slot)) return slot;
  const allowed = field.spec.values === undefined ? "" : `; use param.oneOf() over ${JSON.stringify(field.spec.values)}`;
  throw new PbQueryError(`param.${slot.slot}("${slot.name}") does not fit the ${field.spec.kind} field ${field.name}${allowed}`);
}

/** MATCH queries and GLOB patterns are text, so a slot there is param.text() or a param.oneOf() of strings. */
function textSlot(slot: ParamNode, where: string): ParamNode {
  if (slot.slot === "text" || (slot.slot === "oneOf" && typeof slot.values?.[0] === "string")) return slot;
  throw new PbQueryError(`${where} needs a text slot, got param.${slot.slot}("${slot.name}")`);
}

/** A comparison or BETWEEN operand against left: a slot that fits it, or what operandNode() accepts. */
export function slotOperand(value: unknown, left: ExprNode): ExprNode | ValueNode | ParamNode {
  return isParam(value) ? fitSlot(left, value.node) : operandNode(value);
}

export function sqlCondition<S extends string = string>(node: SqlConditionNode): SqlCondition<S> {
  return condition<"sql", S>(node as ConditionNode);
}

interface Bound {
  readonly node: ExprNode;
}

const inList = (negated: boolean) =>
  function (this: Bound, values: readonly unknown[] | { readonly node: SqlQueryNode }) {
    if (!Array.isArray(values)) return sqlCondition(exprInQueryNode(negated, this.node, (values as { readonly node: SqlQueryNode }).node));
    const count = listLength(values);
    // An empty list drops its operand, so a slot below it stays in an empty exprIn instead.
    if (negated && count === 0) return findParam(this.node) === undefined ? EMPTY_CONDITION : sqlCondition(exprInNode(true, this.node, Object.freeze([])));
    // Copied by index, as field in()/notIn() do: an overridden slice() could empty a checked notIn() list.
    const scalars: (Scalar | ParamNode)[] = [];
    for (let i = 0; i < count; i++) {
      const value: unknown = values[i];
      scalars.push(typeof value === "string" ? value : isParam(value) ? fitSlot(this.node, value.node) : scalarOf(value));
    }
    return sqlCondition(exprInNode(negated, this.node, Object.freeze(scalars)));
  };
const between = (negated: boolean) =>
  function (this: Bound, low: unknown, high: unknown) {
    return sqlCondition(betweenNode(negated, this.node, slotOperand(low, this.node), slotOperand(high, this.node)));
  };
const compare = (op: CompareOp) =>
  function (this: Bound, value: unknown) {
    return sqlCondition(exprCompareNode(op, this.node, slotOperand(value, this.node)));
  };
const sort = (direction: "asc" | "desc") =>
  function (this: Bound) {
    return Object.freeze({ node: exprSortNode(this.node, direction) });
  };

export const EXPR_METHODS = Object.freeze({
  as(this: Bound, alias: string) {
    assertIdentifier(alias, "alias");
    return Object.freeze({ node: exprAliasNode(this.node, alias) });
  },
  eq: compare("eq"),
  ne: compare("ne"),
  lt: compare("lt"),
  lte: compare("lte"),
  gt: compare("gt"),
  gte: compare("gte"),
  in: inList(false),
  notIn: inList(true),
  between: between(false),
  notBetween: between(true),
  isNull(this: Bound) {
    return sqlCondition(exprIsNullNode(false, this.node));
  },
  isNotNull(this: Bound) {
    return sqlCondition(exprIsNullNode(true, this.node));
  },
  asc: sort("asc"),
  desc: sort("desc"),
});
const EXPR_PROTO = boundMethods(Object.prototype, EXPR_METHODS);

/** An own frozen node over proto; the AST builders already freeze their nodes. */
export function withNode<N>(proto: object, node: N): unknown {
  const self = Object.create(proto) as { node: N };
  self.node = Object.freeze(node);
  return Object.freeze(self);
}

export function expr<E extends ExprInfo>(node: ExprNode): SqlExpr<E> {
  return withNode(EXPR_PROTO, node) as SqlExpr<E>;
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

export function min<X extends AnyExpr>(value: X): SqlExpr<ExprInfo<NonNullable<ExprOf<X>["value"]>, true, ExprOf<X>["tables"], never> & ScanOf<X>> {
  return aggregate("min", value) as never;
}

export function max<X extends AnyExpr>(value: X): SqlExpr<ExprInfo<NonNullable<ExprOf<X>["value"]>, true, ExprOf<X>["tables"], never> & ScanOf<X>> {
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
    call("coalesce", values) as SqlExpr<ExprInfo<CoalesceValue<A>, CoalesceNullable<A>, ArgsTables<A>, CoalesceLeft<A>> & ScanOf<A[0]>>,
  nullif: <X extends AnyExpr, Y extends ExprArg>(value: X, other: Y) =>
    call("nullif", [value, other]) as SqlExpr<Derived<NonNullable<ExprOf<X>["value"]>, [X, Y], true> & ScanOf<X>>,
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

const globCondition = (negated: boolean, value: unknown, pattern: unknown) =>
  sqlCondition(
    globNode(negated, exprNodeOf(value, negated ? "notGlob" : "glob"), isParam(pattern) ? textSlot(pattern.node, negated ? "notGlob()" : "glob()") : operandNode(pattern)),
  );

export function glob<X extends ExprLike<string>, P extends string | ExprLike<string> | Param<string, string, string>>(
  value: X,
  pattern: P,
): SqlCondition<ExprOf<X>["tables"] | ExprOf<P>["tables"]> {
  return globCondition(false, value, pattern);
}

export function notGlob<X extends ExprLike<string>, P extends string | ExprLike<string> | Param<string, string, string>>(
  value: X,
  pattern: P,
): SqlCondition<ExprOf<X>["tables"] | ExprOf<P>["tables"]> {
  return globCondition(true, value, pattern);
}

/**
 * FTS5 MATCH, bound unchanged. A table() declaration (or its alias) matches through the hidden column named after the
 * stored table, qualified by the query alias; a stored string column matches that column only.
 */
export function match<T extends { readonly [META]: TableMeta<string, string, "table"> }>(table: T, query: string): SqlCondition<AliasOf<T>>;
export function match<F extends FieldOperand<"string">>(column: F & StoredColumn<F>, query: string): SqlCondition<FieldInfoOf<F>["table"]>;
export function match<T extends { readonly [META]: TableMeta<string, string, "table"> }, Q extends Param<string, string, string>>(
  table: T,
  query: Q,
): SqlCondition<AliasOf<T> | ExprOf<Q>["tables"]>;
export function match<F extends FieldOperand<"string">, Q extends Param<string, string, string>>(
  column: F & StoredColumn<F>,
  query: Q,
): SqlCondition<FieldInfoOf<F>["table"] | ExprOf<Q>["tables"]>;
export function match(target: unknown, query: unknown): SqlCondition {
  const node = matchTarget(target);
  if (isParam(query)) return sqlCondition(matchNode(node.name, node.alias, node.column, textSlot(query.node, "match()")));
  if (typeof query !== "string") throw new PbQueryError(`match() needs a string query, got ${typeof query}`);
  return sqlCondition(matchNode(node.name, node.alias, node.column, valueNode(query)));
}

function matchTarget(target: unknown): { name: string; alias: string; column: string } {
  if (typeof target === "object" && target !== null && META in target) {
    const meta = (target as { readonly [META]: TableMeta })[META];
    if (meta.kind !== "table") throw new PbQueryError(`match() takes a table() declaration, not the ${meta.kind} collection ${meta.name}`);
    return { name: meta.name, alias: meta.alias, column: meta.name };
  }
  if (isField(target)) {
    if (target.node.recordPath === true) throw new PbQueryError(`match(): ${target.node.name} is a path() or via() field: a Record API filter name, not an SQL column`);
    return { name: target.node.table, alias: target.node.alias, column: target.node.name };
  }
  throw new PbQueryError("match() takes a table() declaration or one of its columns");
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

const COLLATIONS: ReadonlySet<string> = new Set<Collation>(["BINARY", "NOCASE", "RTRIM"]);

function exprNodeOf(value: unknown, what: string): ExprNode {
  if (!isExprNode(value)) throw new PbQueryError(`${what}() needs a field or SQL expression`);
  return value.node;
}

export function collate<X extends AnyExpr>(value: X, collation: Collation): SqlExpr<ExprOf<X>> {
  const operand = exprNodeOf(value, "collate");
  if (!COLLATIONS.has(collation)) throw new InvalidIdentifierError(`Invalid collation ${JSON.stringify(collation)}: must be one of BINARY, NOCASE, RTRIM`);
  return expr(collateNode(operand, collation));
}

export function unaryPlus<X extends AnyExpr>(value: X): SqlExpr<ExprOf<X>> {
  return expr(unaryPlusNode(exprNodeOf(value, "unaryPlus")));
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
export interface CaseExpr<V, N extends boolean, T extends string, L extends string, K extends string, S = unknown> extends SqlExpr<ExprInfo<V, true, T, L> & S> {
  when<X extends string = never, const W extends CaseArg = never>(
    condition: SqlCondition<X>,
    value: W & SameKind<W, K>,
  ): CaseExpr<V | CaseValue<W>, Or<N, ExprOf<W>["nullable"]>, T | X | ExprOf<W>["tables"], L | ExprOf<W>["left"], K, S>;
  else<const W extends CaseArg>(
    value: W & SameKind<W, K>,
  ): SqlExpr<ExprInfo<V | CaseValue<W>, Or<N, ExprOf<W>["nullable"]>, T | ExprOf<W>["tables"], L | ExprOf<W>["left"]> & S>;
}

function branchValue(branches: readonly CaseBranch[], value: unknown): ExprNode | ValueNode {
  const kind = scanKind((branches[0] as CaseBranch).then);
  const node = operandNode(value);
  if (scanKind(node) !== kind) throw new PbQueryError(`caseWhen() branches must all be ${kind} values, got ${scanKind(node)}`);
  return node;
}

const CASE_PROTO = boundMethods(EXPR_PROTO, {
  when(this: { readonly node: CaseNode }, condition: SqlCondition, value: unknown) {
    const branches = this.node.branches;
    return caseExpr([...branches, Object.freeze({ when: condition.node, then: branchValue(branches, value) })]);
  },
  else(this: { readonly node: CaseNode }, value: unknown) {
    return expr(caseNode(this.node.branches, branchValue(this.node.branches, value)));
  },
});

function caseExpr(branches: readonly CaseBranch[]): unknown {
  return withNode(CASE_PROTO, caseNode(branches));
}

export function caseWhen<X extends string = never, const W extends CaseArg = never>(
  condition: SqlCondition<X>,
  value: W,
): CaseExpr<CaseValue<W>, ExprOf<W>["nullable"], X | ExprOf<W>["tables"], ExprOf<W>["left"], CaseKind<W>, ScanOf<W>> {
  return caseExpr([Object.freeze({ when: condition.node, then: operandNode(value) })]) as never;
}

function slot(name: string, kind: ParamSlot, values?: readonly unknown[]): unknown {
  assertIdentifier(name, "param name");
  if (name === "__proto__") throw new InvalidIdentifierError('Invalid param name "__proto__": it cannot be a bindings key');
  return Object.freeze({ node: paramNode(name, kind, kind === "oneOf" ? allowedValues(values) : undefined) });
}

const scalarSlot =
  <K extends ScalarSlot>(kind: K) =>
  <const N extends string>(name: N) =>
    slot(name, kind) as Param<N, SlotValue<K>, `pbq.slot ${N} ${K}`>;

function allowedValues(values: readonly unknown[] | undefined): readonly Scalar[] {
  if (!Array.isArray(values)) throw new PbQueryError("param.oneOf() needs a list of allowed values");
  const count = listLength(values);
  if (count === 0) throw new PbQueryError("param.oneOf() needs at least one allowed value");
  // Copied by index, as in() lists are: the slot keeps the values checked here.
  const copy: Scalar[] = [];
  const type = typeof values[0];
  for (let i = 0; i < count; i++) {
    const value: unknown = values[i];
    if (type === "string" ? typeof value !== "string" : typeof value !== "number" || !Number.isFinite(value)) {
      throw new PbQueryError(`param.oneOf() values must all be strings or all finite numbers; value ${i} is ${String(value)}`);
    }
    copy.push(value as Scalar);
  }
  return Object.freeze(copy);
}

/**
 * Named slots for prepareDbxExp(): text, int (safe integer), number (finite), bool, date (string or Date) and oneOf (one of
 * the listed strings or numbers). None accepts NULL. A slot is a comparison, BETWEEN, IN, GLOB or MATCH operand only.
 */
export const param = Object.freeze({
  text: scalarSlot("text"),
  int: scalarSlot("int"),
  number: scalarSlot("number"),
  bool: scalarSlot("bool"),
  date: scalarSlot("date"),
  oneOf: <const N extends string, const V extends readonly [string, ...string[]] | readonly [number, ...number[]]>(name: N, values: V) =>
    slot(name, "oneOf", values) as Param<N, V[number], OneOfMarker<N, V[number]>>,
});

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

