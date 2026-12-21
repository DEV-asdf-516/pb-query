import { InvalidIdentifierError, PbQueryError } from "../ast/errors.js";
import { patchNode, type CompareOp, type ConditionNode, type FieldNode, type Scalar, type SortNode, type ValueNode } from "../ast/nodes.js";
import {
  aggNode,
  arithNode,
  betweenNode,
  bitNotNode,
  caseNode,
  concatNode,
  currentTimeNode,
  exprIsNode,
  exprLikeNode,
  jsonExtractNode,
  rowCompareNode,
  rowInNode,
  rowInQueryNode,
  rowNode,
  simpleCaseNode,
  type IsOp,
  type RowNode,
  type SimpleCaseBranch,
  type SimpleCaseNode,
  castNode,
  collateNode,
  existsNode,
  exprAliasNode,
  exprCompareNode,
  exprInNode,
  exprInQueryNode,
  exprInTableNode,
  tableRef,
  exprIsNullNode,
  exprSortNode,
  findParam,
  isParamNode,
  fnNode,
  globNode,
  literalNode,
  matchNode,
  negNode,
  paramNode,
  querySlots,
  scalarNode,
  starNode,
  scanKind,
  unaryPlusNode,
  overNode,
  windowFnNode,
  type AggFn,
  type AggNode,
  type WindowFnName,
  type WindowFnNode,
  type ArithOp,
  type CaseBranch,
  type CaseNode,
  type CastType,
  type Collation,
  type ExprAliasNode,
  type ExprNode,
  type FnName,
  type LiteralNode,
  type ParamNode,
  type ParamSlot,
  type SqlConditionNode,
  type SqlQueryNode,
  type StarNode,
} from "../ast/sql.js";
import type { DefInfo, FieldSpec } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { META, type AnyTable, type TableMeta } from "../schema/tables.js";
import { EMPTY_CONDITION, and, boundMethods, condition, or, type SqlCondition } from "./conditions.js";
import {
  hasExactJsonForm,
  isField,
  listLength,
  scalarOf,
  sortOf,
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
import type { AnyDerivedTable, SourceAlias } from "./sql.js";
import type { AliasOf } from "./record.js";
import type { WindowSpec } from "./sql-window.js";
import { TABLE_FUNCTION, type AnyTableFunction, type TableFunctionTables } from "./table-functions.js";
import { schemaOf } from "./tables.js";
import { dataFunctions, scalarFunctions } from "./sql-functions.js";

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
export type ScanOf<X> = ExprOf<X> extends TextScan ? TextScan : unknown;

/** Marks an expression with OVER: its conditions carry WindowMarker, which WHERE, GROUP BY, HAVING and ON never accept. */
export interface Windowed {
  readonly windowed: true;
}

/** Marks an aggregate result (count, sum, ...), also after .as(): RETURNING refuses it. */
export interface Aggregated {
  readonly aggregated: true;
}

/** The table a condition over a window expression references; no FROM declares it, so terminal checks report it. */
export type WindowMarker = "pbq.window: not allowed in WHERE, GROUP BY, HAVING or ON";
type WindowTag<E> = E extends Windowed ? WindowMarker : never;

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
type OuterOf<Q> = Q extends { readonly outer?: { readonly tables: infer F extends string } } ? F : never;

export interface SqlExpr<E extends ExprInfo = ExprInfo> {
  readonly node: ExprNode;
  readonly [EXPR]?: E;
  as<const A extends string>(alias: A & (E extends TextScan ? never : unknown)): AliasedExpr<E, A>;
  eq<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<WindowTag<E> | E["tables"] | ExprOf<V>["tables"]>;
  ne<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<WindowTag<E> | E["tables"] | ExprOf<V>["tables"]>;
  lt<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<WindowTag<E> | E["tables"] | ExprOf<V>["tables"]>;
  lte<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<WindowTag<E> | E["tables"] | ExprOf<V>["tables"]>;
  gt<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<WindowTag<E> | E["tables"] | ExprOf<V>["tables"]>;
  gte<const V extends ExprOperand<E["value"]>>(value: V): SqlCondition<WindowTag<E> | E["tables"] | ExprOf<V>["tables"]>;
  in<const Q extends SubqueryOperand<NonNullable<E["value"]>>>(query: Q & SingleColumn<Q>): SqlCondition<WindowTag<E> | E["tables"] | OuterOf<Q>>;
  in<const L extends readonly (NonNullable<E["value"]> | Param<string, NonNullable<E["value"]>, string>)[]>(
    values: L & HasParam<L>,
  ): SqlCondition<WindowTag<E> | E["tables"] | ExprOf<L[number]>["tables"]>;
  in(values: readonly NonNullable<E["value"]>[]): SqlCondition<WindowTag<E> | E["tables"]>;
  notIn<const Q extends SubqueryOperand<NonNullable<E["value"]>>>(query: Q & SingleColumn<Q>): SqlCondition<WindowTag<E> | E["tables"] | OuterOf<Q>>;
  notIn<const L extends readonly (NonNullable<E["value"]> | Param<string, NonNullable<E["value"]>, string>)[]>(
    values: L & HasParam<L>,
  ): SqlCondition<WindowTag<E> | E["tables"] | ExprOf<L[number]>["tables"]>;
  notIn(values: readonly NonNullable<E["value"]>[]): SqlCondition<WindowTag<E> | E["tables"]>;
  between<const L extends ExprOperand<E["value"]>, const H extends ExprOperand<E["value"]>>(
    low: L,
    high: H,
  ): SqlCondition<WindowTag<E> | E["tables"] | ExprOf<L>["tables"] | ExprOf<H>["tables"]>;
  notBetween<const L extends ExprOperand<E["value"]>, const H extends ExprOperand<E["value"]>>(
    low: L,
    high: H,
  ): SqlCondition<WindowTag<E> | E["tables"] | ExprOf<L>["tables"] | ExprOf<H>["tables"]>;
  isNull(): SqlCondition<WindowTag<E> | E["tables"]>;
  isNotNull(): SqlCondition<WindowTag<E> | E["tables"]>;
  /** expr IN table: the table's rows (by its stored name, schema-qualified for inSchema()); SQLite checks it has one column. */
  inTable(table: AnyTable): SqlCondition<WindowTag<E> | E["tables"]>;
  notInTable(table: AnyTable): SqlCondition<WindowTag<E> | E["tables"]>;
  /** expr IN name(args): a table-valued function's rows, its arguments bound as the source binds them. */
  inTableFunction<const T extends AnyTableFunction>(source: T): SqlCondition<WindowTag<E> | E["tables"] | TableFunctionTables<T>>;
  notInTableFunction<const T extends AnyTableFunction>(source: T): SqlCondition<WindowTag<E> | E["tables"] | TableFunctionTables<T>>;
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

export type ArgsNullable<A extends readonly unknown[]> = true extends ExprOf<A[number]>["nullable"] ? true : false;
export type ArgsTables<A extends readonly unknown[]> = ExprOf<A[number]>["tables"];
export type ArgsLeft<A extends readonly unknown[]> = ExprOf<A[number]>["left"];

/** Result facts of a function over A: NULL in, NULL out, unless the function can return NULL by itself. */
export type Derived<V, A extends readonly unknown[], AlwaysNullable extends boolean = false> = ExprInfo<
  V,
  AlwaysNullable extends true ? true : ArgsNullable<A>,
  ArgsTables<A>,
  ArgsLeft<A>
>;

export type AnyExpr = ({ readonly node: ExprNode } & NotRecordPath) | RawSql<unknown, string, boolean>;
export type ExprArg = AnyExpr | string | number | boolean | Date | Uint8Array;
export type TextArg = string | ExprLike<string>;
export type NumberArg = number | ExprLike<number>;

const EXPR_KINDS = new Set([
  "field",
  "agg",
  "fn",
  "scalar",
  "raw",
  "arith",
  "neg",
  "case",
  "collate",
  "unaryPlus",
  "literal",
  "cast",
  "over",
  "value",
  "bitNot",
  "concat",
  "jsonExtract",
  "simpleCase",
  "currentTime",
]);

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
const inTable = (negated: boolean) =>
  function (this: Bound, table: AnyTable) {
    if (typeof table !== "object" || table === null || !(META in table)) throw new PbQueryError("inTable() takes a table() or collection() declaration");
    return sqlCondition(exprInTableNode(negated, this.node, tableRef(table[META].name, table[META].name, schemaOf(table))));
  };
const inTableFunction = (negated: boolean) =>
  function (this: Bound, source: AnyTableFunction) {
    if (typeof source !== "object" || source === null || !(TABLE_FUNCTION in source)) throw new PbQueryError("inTableFunction() takes a table function source such as jsonEach(...).as(alias)");
    return sqlCondition(exprInTableNode(negated, this.node, source[TABLE_FUNCTION].ref));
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
    return sortOf(exprSortNode(this.node, direction) as unknown as SortNode);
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
  inTable: inTable(false),
  notInTable: inTable(true),
  inTableFunction: inTableFunction(false),
  notInTableFunction: inTableFunction(true),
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

/** E with the tables X added, keeping its text-scan mark. */
type WithTables<E extends ExprInfo, X extends string> = [X] extends [never]
  ? E
  : ExprInfo<E["value"], E["nullable"], E["tables"] | X, E["left"]> & (E extends TextScan ? TextScan : unknown);

/** An aggregate: filter() adds FILTER (WHERE ...), over() makes it a window aggregate. */
export interface AggregateExpr<E extends ExprInfo = ExprInfo> extends SqlExpr<E & Aggregated> {
  filter<X extends string = never>(condition: SqlCondition<X>): AggregateExpr<WithTables<E, X>>;
  over<T extends string = never>(window: WindowSpec<T> | string): SqlExpr<WithTables<E, T> & Windowed>;
}

/** A window function (fn.rowNumber() and the others), usable only through over(). */
export interface WindowFunction<E extends ExprInfo = ExprInfo> {
  readonly node: WindowFnNode;
  over<T extends string = never>(window: WindowSpec<T> | string): SqlExpr<WithTables<E, T> & Windowed>;
}

/** The last argument of an aggregate: fn(DISTINCT x) and fn(x ORDER BY ...). S: the tables the sorts reference. */
export interface AggregateOptions<S extends string = string> {
  readonly distinct?: boolean;
  readonly orderBy?: readonly Sort<S, string, unknown>[];
}

/** over(window): an inline windowSpec() or the name of a window the select defines with window(). */
function over(this: { readonly node: AggNode | WindowFnNode }, window: unknown) {
  if (typeof window === "string") {
    assertIdentifier(window, "window name");
    return expr(overNode(this.node, window));
  }
  const node = typeof window === "object" && window !== null ? (window as { readonly node?: { readonly kind?: unknown } }).node : undefined;
  if (node?.kind !== "window") throw new PbQueryError("over() takes a windowSpec() or a window name");
  return expr(overNode(this.node, node as never));
}

const AGG_PROTO = boundMethods(EXPR_PROTO, {
  filter(this: { readonly node: AggNode }, condition: SqlCondition) {
    const current = this.node.filter;
    const filter = current === undefined ? condition.node : and(sqlCondition(current), condition).node;
    return withNode(AGG_PROTO, patchNode(this.node, { filter }));
  },
  over,
});

const WINDOW_FN_PROTO = boundMethods(Object.prototype, { over });

/** An aggregate over arg, then the extra arguments (a separator, an object value), with the last { distinct?, orderBy? } argument. */
export function aggregate(fn: AggFn, arg?: AnyExpr, options?: AggregateOptions, extra?: readonly unknown[]): unknown {
  const node = arg === undefined ? undefined : (arg.node as ExprNode);
  const args = extra === undefined ? undefined : Object.freeze(extra.map(operandNode));
  if (options === undefined) return withNode(AGG_PROTO, args === undefined ? aggNode(fn, node) : aggNode(fn, node, { extra: args }));
  if (typeof options !== "object" || options === null) throw new PbQueryError(`${fn}() options must be { distinct?, orderBy? }`);
  const modifiers: { extra?: readonly (ExprNode | ValueNode)[]; distinct?: true; orderBy?: readonly SortNode[] } = args === undefined ? {} : { extra: args };
  // SQLite takes DISTINCT only in an aggregate of one argument.
  if (options.distinct === true && args !== undefined) throw new PbQueryError(`${fn}() takes { distinct: true } only with a single argument`);
  if (options.distinct === true) modifiers.distinct = true;
  if (options.orderBy !== undefined && options.orderBy.length > 0) modifiers.orderBy = Object.freeze(options.orderBy.map((sort) => sort.node));
  return withNode(AGG_PROTO, aggNode(fn, node, modifiers));
}

export function count(): AggregateExpr<ExprInfo<number, false, never, never>>;
export function count<X extends AnyExpr, S extends string = never>(value: X, options?: AggregateOptions<S>): AggregateExpr<ExprInfo<number, false, ExprOf<X>["tables"] | S, never>>;
export function count(value?: AnyExpr, options?: AggregateOptions): unknown {
  return aggregate("count", value, options);
}

export function countDistinct<X extends AnyExpr>(value: X): AggregateExpr<ExprInfo<number, false, ExprOf<X>["tables"], never>> {
  return aggregate("countDistinct", value) as never;
}

export function sum<X extends AnyExpr & NumberArg, S extends string = never>(
  value: X,
  options?: AggregateOptions<S>,
): AggregateExpr<ExprInfo<NonNullable<ExprOf<X>["value"]>, true, ExprOf<X>["tables"] | S, never>> {
  return aggregate("sum", value, options) as never;
}

export function avg<X extends AnyExpr & NumberArg, S extends string = never>(
  value: X,
  options?: AggregateOptions<S>,
): AggregateExpr<ExprInfo<number, true, ExprOf<X>["tables"] | S, never>> {
  return aggregate("avg", value, options) as never;
}

export function min<X extends AnyExpr, S extends string = never>(
  value: X,
  options?: AggregateOptions<S>,
): AggregateExpr<ExprInfo<NonNullable<ExprOf<X>["value"]>, true, ExprOf<X>["tables"] | S, never> & ScanOf<X>> {
  return aggregate("min", value, options) as never;
}

export function max<X extends AnyExpr, S extends string = never>(
  value: X,
  options?: AggregateOptions<S>,
): AggregateExpr<ExprInfo<NonNullable<ExprOf<X>["value"]>, true, ExprOf<X>["tables"] | S, never> & ScanOf<X>> {
  return aggregate("max", value, options) as never;
}

const windowFn = (name: WindowFnName, args: readonly unknown[]) => withNode(WINDOW_FN_PROTO, windowFnNode(name, args.map(operandNode)));

type Counted = WindowFunction<ExprInfo<number, false, never, never>>;
/** A value of another row of the frame: X's value, NULL when that row does not exist. */
type FrameValue<X> = WindowFunction<ExprInfo<NonNullable<ExprOf<X>["value"]>, true, ExprOf<X>["tables"], never> & ScanOf<X>>;
type ShiftValue<X, D> = WindowFunction<
  ExprInfo<NonNullable<ExprOf<X>["value"] | ExprOf<D>["value"]>, true, ExprOf<X>["tables"] | ExprOf<D>["tables"], never> & ScanOf<X> & ([D] extends [never] ? unknown : ScanOf<D>)
>;
type ShiftDomain<V> = V extends string ? string : V extends number ? number : V extends boolean ? boolean : V;
type ShiftDefault<X, D> = D & ([NonNullable<ExprOf<D>["value"]>] extends [ShiftDomain<NonNullable<ExprOf<X>["value"]>>] ? unknown : never);


function positive(n: number, what: string): number {
  if (!Number.isSafeInteger(n) || n < 1) throw new PbQueryError(`${what} takes a positive integer, got ${n}`);
  return n;
}

/** lag()/lead(): value [, offset [, default]]; a default without an offset reads the adjacent row. */
const shifted = (name: "lag" | "lead") => (value: unknown, offset?: number, fallback?: unknown) => {
  const args: unknown[] = [value];
  if (offset !== undefined || fallback !== undefined) {
    const n = offset ?? 1;
    if (!Number.isSafeInteger(n) || n < 0) throw new PbQueryError(`fn.${name === "lag" ? "lag" : "lead"}() offset takes a non-negative integer, got ${n}`);
    args.push(n);
  }
  if (fallback !== undefined) {
    const candidate = operandNode(fallback);
    const kind = scanKind(operandNode(value));
    if (!((candidate.kind === "literal" || candidate.kind === "value") && candidate.value === null) && scanKind(candidate) !== kind) {
      throw new PbQueryError(`fn.${name}() default must scan as ${kind}`);
    }
    args.push(fallback);
  }
  return windowFn(name, args);
};
const lag = shifted("lag");
const lead = shifted("lead");

export const call = (name: FnName, args: readonly unknown[]) => expr(fnNode(name, args.map(operandNode)));

type CoalesceValue<A extends readonly unknown[]> = NonNullable<ExprOf<A[number]>["value"]>;
type CoalesceNullable<A extends readonly unknown[]> = false extends ExprOf<A[number]>["nullable"] ? false : true;
type CoalesceLeft<A extends readonly unknown[]> = CoalesceNullable<A> extends true ? ArgsLeft<A> : never;

export const fn = Object.freeze({
  lower: <X extends TextArg>(value: X) => call("lower", [value]) as SqlExpr<Derived<string, [X]>>,
  upper: <X extends TextArg>(value: X) => call("upper", [value]) as SqlExpr<Derived<string, [X]>>,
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
  strftime: <X extends TextArg>(format: string, value: X, ...modifiers: string[]) =>
    call("strftime", [format, value, ...modifiers]) as SqlExpr<Derived<string, [X], true>>,
  rowNumber: () => windowFn("row_number", []) as Counted,
  rank: () => windowFn("rank", []) as Counted,
  denseRank: () => windowFn("dense_rank", []) as Counted,
  percentRank: () => windowFn("percent_rank", []) as Counted,
  cumeDist: () => windowFn("cume_dist", []) as Counted,
  ntile: (buckets: number) => windowFn("ntile", [positive(buckets, "fn.ntile()")]) as Counted,
  lag: <X extends AnyExpr, const D extends ExprArg = never>(value: X, offset?: number, fallback?: ShiftDefault<X, D>) => lag(value, offset, fallback) as ShiftValue<X, D>,
  lead: <X extends AnyExpr, const D extends ExprArg = never>(value: X, offset?: number, fallback?: ShiftDefault<X, D>) => lead(value, offset, fallback) as ShiftValue<X, D>,
  firstValue: <X extends AnyExpr>(value: X) => windowFn("first_value", [value]) as FrameValue<X>,
  lastValue: <X extends AnyExpr>(value: X) => windowFn("last_value", [value]) as FrameValue<X>,
  nthValue: <X extends AnyExpr>(value: X, n: number) => windowFn("nth_value", [value, positive(n, "fn.nthValue()")]) as FrameValue<X>,
  ...scalarFunctions,
  ...dataFunctions,
});

/** A compiled-later subquery: anything carrying an SQL query node, its row type and the tables it references from the enclosing query. */
export interface Subquery<R = unknown, F extends string = string> {
  readonly node: SqlQueryNode;
  readonly row?: R;
  readonly outer?: { readonly tables: F };
}

export function scalar<R, F extends string = never>(query: Subquery<R, F>): SqlExpr<ExprInfo<R[keyof R], true, F, never>> {
  const columns = querySlots(query.node).length;
  if (columns !== 1) throw new PbQueryError(`scalar() needs a subquery with exactly one column, got ${columns}`);
  return expr(scalarNode(query.node));
}

declare const STAR: unique symbol;

/** star() (A = true: every source in scope) or starOf(source) (A = its alias) as a select item: * or alias.*. */
export interface StarItem<A extends string | true = string | true> {
  readonly node: StarNode;
  readonly [STAR]?: A;
}

/** * in a select list: the declared columns of every FROM and JOIN source, typed from their declarations. */
export function star(): StarItem<true> {
  return Object.freeze({ node: starNode(undefined, []) });
}

/** alias.* in a select list: the declared columns of one table or derived table. */
export function starOf<T extends AnyTable | AnyDerivedTable>(source: T): StarItem<SourceAlias<T>> {
  const columns = typeof source === "object" && source !== null ? Object.values(source).filter(isField) : [];
  const first = columns[0];
  if (first === undefined) throw new PbQueryError("starOf() takes a table() or collection() declaration or a derived table with columns");
  return Object.freeze({ node: starNode(first.node.alias, columns.map((field) => field.node)) });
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

/** a % b: the remainder; NULL when b is zero. */
export function mod<A extends NumberArg, B extends NumberArg>(a: A, b: B): SqlExpr<Derived<number, [A, B], true>> {
  return arith("%", a, b) as never;
}

export function bitAnd<A extends NumberArg, B extends NumberArg>(a: A, b: B): SqlExpr<Derived<number, [A, B]>> {
  return arith("&", a, b) as never;
}

export function bitOr<A extends NumberArg, B extends NumberArg>(a: A, b: B): SqlExpr<Derived<number, [A, B]>> {
  return arith("|", a, b) as never;
}

export function bitNot<A extends NumberArg>(a: A): SqlExpr<Derived<number, [A]>> {
  return expr(bitNotNode(operandNode(a))) as never;
}

export function shiftLeft<A extends NumberArg, B extends NumberArg>(a: A, b: B): SqlExpr<Derived<number, [A, B]>> {
  return arith("<<", a, b) as never;
}

export function shiftRight<A extends NumberArg, B extends NumberArg>(a: A, b: B): SqlExpr<Derived<number, [A, B]>> {
  return arith(">>", a, b) as never;
}

type ConcatArg = TextArg | NumberArg;

/** a || b || ...: text concatenation, NULL when any operand is NULL. */
export function concat<const A extends readonly [ConcatArg, ConcatArg, ...ConcatArg[]]>(...values: A): SqlExpr<Derived<string, A>> {
  if (values.length < 2) throw new PbQueryError(`concat() needs at least two operands, got ${values.length}`);
  return expr(concatNode(values.map(operandNode))) as never;
}

/** The node of an IS-family operand: NULL for null, otherwise what operandNode() accepts. */
const isOperand = (value: unknown): ExprNode => (value === null ? literalNode(null) : operandNode(value));

/** An operand of left IS right: a value or expression of left's type, or null. */
type IsOperand<V> = NonNullable<V> | ExprLike<NonNullable<V>> | null;
type IsCondition<X, Y> = SqlCondition<WindowTag<ExprOf<X>> | WindowTag<ExprOf<Y>> | ExprOf<X>["tables"] | ExprOf<Y>["tables"]>;

const isCondition = (op: IsOp, left: unknown, right: unknown) => sqlCondition(exprIsNode(op, exprNodeOf(left, op), isOperand(right)));

/** left IS right: = where NULL IS NULL is true and NULL IS x is false. */
export function is<X extends AnyExpr, const Y extends IsOperand<ExprOf<X>["value"]>>(left: X, right: Y): IsCondition<X, Y> {
  return isCondition("is", left, right);
}

export function isNot<X extends AnyExpr, const Y extends IsOperand<ExprOf<X>["value"]>>(left: X, right: Y): IsCondition<X, Y> {
  return isCondition("isNot", left, right);
}

/** left IS DISTINCT FROM right: the same as isNot(). */
export function isDistinctFrom<X extends AnyExpr, const Y extends IsOperand<ExprOf<X>["value"]>>(left: X, right: Y): IsCondition<X, Y> {
  return isCondition("isDistinctFrom", left, right);
}

/** left IS NOT DISTINCT FROM right: the same as is(). */
export function isNotDistinctFrom<X extends AnyExpr, const Y extends IsOperand<ExprOf<X>["value"]>>(left: X, right: Y): IsCondition<X, Y> {
  return isCondition("isNotDistinctFrom", left, right);
}

export interface LikeOptions {
  /** One character that makes the next % or _ of the pattern match itself. */
  readonly escape?: string;
}

type LikeCondition<X, P> = SqlCondition<WindowTag<ExprOf<X>> | ExprOf<X>["tables"] | ExprOf<P>["tables"]>;

function likeCondition(negated: boolean, value: unknown, pattern: unknown, options: LikeOptions | undefined): SqlCondition {
  const what = negated ? "notLike" : "like";
  const operand = exprNodeOf(value, what);
  const node = operandNode(pattern);
  const escape = options?.escape;
  if (escape === undefined) return sqlCondition(exprLikeNode(negated, operand, node));
  if (typeof escape !== "string" || [...escape].length !== 1) throw new PbQueryError(`${what}() escape must be one character, got ${JSON.stringify(escape)}`);
  return sqlCondition(exprLikeNode(negated, operand, node, valueNode(escape)));
}

/** value LIKE pattern [ESCAPE c], the pattern bound unchanged: % and _ are wildcards, ASCII letters match case-insensitively. */
export function like<X extends ExprLike<string>, P extends string | ExprLike<string>>(value: X, pattern: P, options?: LikeOptions): LikeCondition<X, P> {
  return likeCondition(false, value, pattern, options);
}

export function notLike<X extends ExprLike<string>, P extends string | ExprLike<string>>(value: X, pattern: P, options?: LikeOptions): LikeCondition<X, P> {
  return likeCondition(true, value, pattern, options);
}

type JsonExpr<X> = SqlExpr<ExprInfo<string, true, ExprOf<X>["tables"], ExprOf<X>["left"]>>;

function jsonExtract(op: "->" | "->>", value: unknown, path: unknown): unknown {
  const what = op === "->" ? "jsonPart" : "jsonValue";
  if (typeof path !== "string" && !Number.isSafeInteger(path)) throw new PbQueryError(`${what}() path must be a JSON path string or an array index, got ${String(path)}`);
  return expr(jsonExtractNode(op, operandNode(value), valueNode(path)));
}

/** value -> path: the selected element as JSON text, NULL when the path selects nothing. */
export function jsonPart<X extends TextArg>(value: X, path: string | number): JsonExpr<X> {
  return jsonExtract("->", value, path) as never;
}

/**
 * value ->> path: the selected element as an SQL value, NULL when the path selects nothing. It is read as text; cast() it
 * to INTEGER or REAL to read or compare a number.
 */
export function jsonValue<X extends TextArg>(value: X, path: string | number): JsonExpr<X> {
  return jsonExtract("->>", value, path) as never;
}

declare const ROW: unique symbol;

/** A row-value operand: a value or expression of each position's type. */
type RowShape<V extends readonly unknown[]> = { readonly [K in keyof V]: NonNullable<V[K]> | null };
type RowTablesOf<R> = R extends RowValue<readonly unknown[], infer T> ? T : never;
/** A subquery whose column count, when its type knows it, equals the row's. */
type RowColumns<Q, V extends readonly unknown[]> = Q extends { readonly columns?: { readonly types: infer C extends readonly unknown[] } }
  ? C["length"] extends V["length"]
    ? unknown
    : never
  : unknown;

/** (a, b, ...): compared position by position with another row(), or tested against a subquery or a list of rows. */
export interface RowValue<V extends readonly unknown[] = readonly unknown[], T extends string = string> {
  readonly node: RowNode;
  readonly [ROW]?: { readonly values: V; readonly tables: T };
  eq<const R extends RowValue<RowShape<V>, string>>(other: R): SqlCondition<T | RowTablesOf<R>>;
  ne<const R extends RowValue<RowShape<V>, string>>(other: R): SqlCondition<T | RowTablesOf<R>>;
  lt<const R extends RowValue<RowShape<V>, string>>(other: R): SqlCondition<T | RowTablesOf<R>>;
  lte<const R extends RowValue<RowShape<V>, string>>(other: R): SqlCondition<T | RowTablesOf<R>>;
  gt<const R extends RowValue<RowShape<V>, string>>(other: R): SqlCondition<T | RowTablesOf<R>>;
  gte<const R extends RowValue<RowShape<V>, string>>(other: R): SqlCondition<T | RowTablesOf<R>>;
  in<const Q extends Subquery>(query: Q & RowColumns<Q, V>): SqlCondition<T | OuterOf<Q>>;
  in<const L extends readonly RowValue<RowShape<V>, string>[]>(rows: L): SqlCondition<T | RowTablesOf<L[number]>>;
  notIn<const Q extends Subquery>(query: Q & RowColumns<Q, V>): SqlCondition<T | OuterOf<Q>>;
  notIn<const L extends readonly RowValue<RowShape<V>, string>[]>(rows: L): SqlCondition<T | RowTablesOf<L[number]>>;
}

function rowOf(value: unknown, arity: number, what: string): RowNode {
  const node = typeof value === "object" && value !== null ? (value as { readonly node?: { readonly kind?: unknown } }).node : undefined;
  if (node?.kind !== "row") throw new PbQueryError(`${what} takes a row() value`);
  const { length } = (node as RowNode).values;
  if (length !== arity) throw new PbQueryError(`${what}: a row of ${arity} values cannot be compared with a row of ${length}`);
  return node as RowNode;
}

const rowCompare = (op: CompareOp) =>
  function (this: { readonly node: RowNode }, other: unknown) {
    return sqlCondition(rowCompareNode(op, this.node, rowOf(other, this.node.values.length, `row().${op}()`)));
  };

const rowIn = (negated: boolean) =>
  function (this: { readonly node: RowNode }, source: unknown) {
    const what = `row().${negated ? "notIn" : "in"}()`;
    const arity = this.node.values.length;
    if (!Array.isArray(source)) {
      const query = (source as { readonly node: SqlQueryNode }).node;
      const columns = querySlots(query).length;
      if (columns !== arity) throw new PbQueryError(`${what}: a row of ${arity} values needs a subquery with ${arity} columns, got ${columns}`);
      return sqlCondition(rowInQueryNode(negated, this.node, query));
    }
    const count = listLength(source);
    // As expr notIn([]): the empty list drops the row, so a slot below it stays in an empty rowIn instead.
    if (negated && count === 0 && findParam(this.node) === undefined) return EMPTY_CONDITION;
    const rows: RowNode[] = [];
    for (let i = 0; i < count; i++) rows.push(rowOf(source[i], arity, what));
    return sqlCondition(rowInNode(negated, this.node, rows));
  };

const ROW_PROTO = boundMethods(Object.prototype, {
  eq: rowCompare("eq"),
  ne: rowCompare("ne"),
  lt: rowCompare("lt"),
  lte: rowCompare("lte"),
  gt: rowCompare("gt"),
  gte: rowCompare("gte"),
  in: rowIn(false),
  notIn: rowIn(true),
});

/** A plain value's position takes its whole domain, as a value compared with it would; an expression's keeps its type. */
type RowValues<A extends readonly unknown[]> = {
  -readonly [K in keyof A]: A[K] extends string ? string : A[K] extends number ? number : A[K] extends boolean ? boolean : ExprOf<A[K]>["value"];
};
type RowTables<A extends readonly unknown[]> = ArgsTables<A> | WindowTag<ExprOf<A[number]>>;

/** A row value of two or more values or expressions; plain values are bound. */
export function row<const A extends readonly [ExprArg, ExprArg, ...ExprArg[]]>(...values: A): RowValue<RowValues<A>, RowTables<A>> {
  if (values.length < 2) throw new PbQueryError(`row() needs at least two values, got ${values.length}`);
  return withNode(ROW_PROTO, rowNode(values.map(operandNode))) as never;
}

/** A value bound as a parameter on its own (a select item, an operand), or NULL for null. */
export function value<const V extends string | number | boolean | Date | Uint8Array | null>(
  x: V,
): SqlExpr<ExprInfo<V extends Date ? string : LiteralValue<V>, null extends V ? true : false, never, never>> {
  return expr(x === null ? literalNode(null) : valueNode(x)) as never;
}

type TimeText = SqlExpr<ExprInfo<string, false, never, never>>;

/** CURRENT_DATE: the UTC date as YYYY-MM-DD, the same throughout one statement. */
export function currentDate(): TimeText {
  return expr(currentTimeNode("CURRENT_DATE"));
}

/** CURRENT_TIME: the UTC time as HH:MM:SS. */
export function currentTime(): TimeText {
  return expr(currentTimeNode("CURRENT_TIME"));
}

/** CURRENT_TIMESTAMP: the UTC date and time as YYYY-MM-DD HH:MM:SS. */
export function currentTimestamp(): TimeText {
  return expr(currentTimeNode("CURRENT_TIMESTAMP"));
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

/** The value a CAST to T returns: BLOB as Uint8Array, TEXT as string (the exact decimal form of an integer), the rest as number. */
export type CastValue<T extends CastType> = T extends "BLOB" ? Uint8Array : T extends "TEXT" ? string : number;

const CAST_TYPES: ReadonlySet<string> = new Set<CastType>(["TEXT", "INTEGER", "REAL", "NUMERIC", "BLOB"]);

/**
 * CAST(value AS type). A plain value is bound, so cast("9007199254740993", "INTEGER") stores an integer no JS number holds,
 * and cast(x, "TEXT") reads one back as its exact decimal string. A BLOB result column returns a Uint8Array.
 */
export function cast<X extends ExprArg, T extends CastType>(
  value: X,
  type: T,
): SqlExpr<ExprInfo<CastValue<T>, ExprOf<X>["nullable"], ExprOf<X>["tables"], ExprOf<X>["left"]>> {
  if (!CAST_TYPES.has(type)) throw new InvalidIdentifierError(`Invalid cast type ${JSON.stringify(type)}: must be one of TEXT, INTEGER, REAL, NUMERIC, BLOB`);
  return expr(castNode(operandNode(value), type));
}

export type LiteralInput = string | number | boolean | Uint8Array | null;

type LiteralValue<V> = V extends string ? string : V extends number ? number : V extends boolean ? boolean : V extends Uint8Array ? Uint8Array : null;

/** A constant written into the SQL text: a value SQLite takes where it refuses parameters. */
export interface SqlLiteral<V extends LiteralInput = LiteralInput> extends SqlExpr<ExprInfo<LiteralValue<V>, null extends V ? true : false, never, never>> {
  readonly node: LiteralNode;
}

/**
 * A literal, checked here and serialized by the compiler: finite numbers (integers only within +/-(2^53-1)), booleans as
 * 1/0, strings with doubled quotes, Uint8Array as X'hex' (copied), NULL. Anything else throws PbQueryError.
 */
/** The placeholder and quoting tokens dbx rewrites anywhere in the SQL text, its own patterns. */
const DBX_TOKEN = /\{:\w+\}|\{\{[\w\-. ]+\}\}|\[\[[\w\-. ]+\]\]/;

export function literal<const V extends LiteralInput>(value: V): SqlLiteral<V> {
  if (value instanceof Uint8Array) return expr(literalNode(new Uint8Array(value))) as SqlLiteral<V>;
  if (typeof value === "number" && !hasExactJsonForm(value)) {
    throw new PbQueryError(`literal() needs a finite number within the safe integer range, got ${String(value)}; use cast("<digits>", "INTEGER")`);
  }
  if (value !== null && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    throw new PbQueryError(`literal() takes a string, number, boolean, Uint8Array or null, got ${Object.prototype.toString.call(value)}`);
  }
  if (typeof value === "string" && DBX_TOKEN.test(value)) {
    throw new PbQueryError(`literal() cannot hold ${JSON.stringify(value)}: dbx rewrites {:name}, {{...}} and [[...]] even inside quoted SQL text`);
  }
  return expr(literalNode(value)) as SqlLiteral<V>;
}

/** A CASE branch value: a plain value (bound) or an expression. */
export type CaseArg = string | number | boolean | AnyExpr;

export type CaseKind<W> = DomainOf<NonNullable<ExprOf<W>["value"]>>;
type SameKind<W, K extends string> = [CaseKind<W>] extends [K] ? unknown : never;
type Or<A extends boolean, B extends boolean> = true extends A | B ? true : false;
export type CaseValue<W> = NonNullable<ExprOf<W>["value"]>;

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

function branchValue(branches: readonly (CaseBranch | SimpleCaseBranch)[], value: unknown, what = "caseWhen"): ExprNode | ValueNode {
  const kind = scanKind((branches[0] as CaseBranch | SimpleCaseBranch).then);
  const node = operandNode(value);
  if (scanKind(node) !== kind) throw new PbQueryError(`${what}() branches must all be ${kind} values, got ${scanKind(node)}`);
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

/** A WHEN value of caseOf(): a value or expression of the operand's type. */
type CaseMatch<O> = NonNullable<O> | ExprLike<NonNullable<O>>;

/** caseOf(operand) before its first when(): no expression yet, since CASE needs a WHEN. */
export interface CaseOfStart<O, T extends string, L extends string> {
  when<const M extends CaseMatch<O>, const W extends CaseArg>(
    value: M,
    result: W,
  ): CaseOfExpr<O, CaseValue<W>, ExprOf<W>["nullable"], T | ExprOf<M>["tables"] | ExprOf<W>["tables"], L | ExprOf<W>["left"], CaseKind<W>, ScanOf<W>>;
}

/** CASE operand WHEN value THEN result ... END, nullable until else(); the results share one kind K like caseWhen()'s. */
export interface CaseOfExpr<O, V, N extends boolean, T extends string, L extends string, K extends string, S = unknown> extends SqlExpr<ExprInfo<V, true, T, L> & S> {
  when<const M extends CaseMatch<O>, const W extends CaseArg>(
    value: M,
    result: W & SameKind<W, K>,
  ): CaseOfExpr<O, V | CaseValue<W>, Or<N, ExprOf<W>["nullable"]>, T | ExprOf<M>["tables"] | ExprOf<W>["tables"], L | ExprOf<W>["left"], K, S>;
  else<const W extends CaseArg>(
    result: W & SameKind<W, K>,
  ): SqlExpr<ExprInfo<V | CaseValue<W>, Or<N, ExprOf<W>["nullable"]>, T | ExprOf<W>["tables"], L | ExprOf<W>["left"]> & S>;
}

const CASE_OF_PROTO = boundMethods(EXPR_PROTO, {
  when(this: { readonly node: SimpleCaseNode }, value: unknown, result: unknown) {
    const { operand, branches } = this.node;
    const branch = Object.freeze({ when: operandNode(value), then: branchValue(branches, result, "caseOf") });
    return withNode(CASE_OF_PROTO, simpleCaseNode(operand, [...branches, branch]));
  },
  else(this: { readonly node: SimpleCaseNode }, result: unknown) {
    const { operand, branches } = this.node;
    return expr(simpleCaseNode(operand, branches, branchValue(branches, result, "caseOf")));
  },
});

const CASE_OF_START = boundMethods(Object.prototype, {
  when(this: { readonly operand: ExprNode }, value: unknown, result: unknown) {
    const branch = Object.freeze({ when: operandNode(value), then: operandNode(result) });
    return withNode(CASE_OF_PROTO, simpleCaseNode(this.operand, [branch]));
  },
});

/** CASE operand WHEN ... END: compares operand with each when() value in turn (NULL matches no value). */
export function caseOf<X extends AnyExpr>(operand: X): CaseOfStart<ExprOf<X>["value"], ExprOf<X>["tables"], ExprOf<X>["left"]> {
  const self = Object.create(CASE_OF_START) as { operand: ExprNode };
  self.operand = exprNodeOf(operand, "caseOf");
  return Object.freeze(self) as never;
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

