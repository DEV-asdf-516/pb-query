import { PbQueryError } from "../ast/errors.js";
import { inNode, type AliasNode, type CompareOp, type ConditionNode, type FieldNode, type LikeMode, type Scalar, type SortNode, type ValueNode } from "../ast/nodes.js";
import { betweenNode, exprCompareNode, exprInNode, inJsonNode, inQueryNode, type ParamNode, type SqlQueryNode } from "../ast/sql.js";
import type { DefInfo, FieldDef, FieldSpec } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { EMPTY_CONDITION, condition, type RecordCondition, type SharedCondition, type SqlCondition } from "./conditions.js";
import { fitSlot, isExprNode, isParam, slotOperand, type ExprLike, type ExprOf, type Param } from "./sql-expr.js";

export interface FieldInfo<T extends string = string, N extends string = string, D extends DefInfo = DefInfo> {
  table: T;
  name: N;
  def: D;
}

declare const FIELD_INFO: unique symbol;
declare const DOMAIN: unique symbol;

export type DomainOf<V> = V extends string ? "string" : V extends number ? "number" : V extends boolean ? "boolean" : "other";

export interface FieldBase<I extends FieldInfo = FieldInfo> {
  readonly node: FieldNode;
  readonly [FIELD_INFO]?: I;
  readonly [DOMAIN]?: DomainOf<I["def"]["value"]>;
}

export type FieldInfoOf<F> = F extends FieldBase<infer I> ? I : never;

/** The table a field operand belongs to; plain values reference no table. */
type OperandTable<V> = V extends FieldBase<infer I> ? I["table"] : never;

export interface FieldOperand<D extends string> {
  readonly node: FieldNode;
  readonly [DOMAIN]?: D;
}

declare const RECORD_PATH: unique symbol;

/** Brand of path() and via() fields. */
export interface RecordPath {
  readonly [RECORD_PATH]: true;
}

/** Rejects path() and via() fields where an SQL operand is expected. */
export interface NotRecordPath {
  readonly [RECORD_PATH]?: never;
}

export type SqlFieldOperand<D extends string> = FieldOperand<D> & NotRecordPath;

export interface AliasedField<I extends FieldInfo = FieldInfo, A extends string = string> {
  readonly node: AliasNode;
  readonly [FIELD_INFO]?: I;
  readonly outputKey?: A;
}

export interface Sort<T extends string = string, N extends string = string, V = unknown> {
  readonly node: SortNode;
  readonly table?: T;
  readonly key?: N;
  readonly value?: V;
  /** NULLS FIRST: an SQL-only sort, which Record API orderBy() and keyset() do not take. */
  nullsFirst(): Sort<T, never, never>;
  /** NULLS LAST: an SQL-only sort, which Record API orderBy() and keyset() do not take. */
  nullsLast(): Sort<T, never, never>;
}

/** A field sort names its field (key); an expression sort has no key and is rejected. */
export type FieldSorts<S extends readonly Sort[]> = {
  [K in keyof S]: S[K] extends Sort<string, infer N, unknown> ? ([N] extends [never] ? never : unknown) : never;
};

/** A compiled SQL subquery whose single column can feed in()/notIn(). F: tables it references from the enclosing query. */
export interface SubqueryOperand<V, F extends string = string> {
  readonly node: { readonly kind: "sqlSelect" | "sqlCompound" };
  readonly row?: Readonly<Record<string, V | null>>;
  readonly outer?: { readonly tables: F };
}

type InputOf<D extends DefInfo> = D["kind"] extends "date" | "autodate" ? string | Date : D["value"];
type DomainValue<V> = DomainOf<V> extends "string" ? string : DomainOf<V> extends "number" ? number : DomainOf<V> extends "boolean" ? boolean : never;
/** SQL expression operands (fn.*, add/neg/caseWhen, scalar(), sql`...`) of the field's value domain; the comparison is SQL-only. */
type ExprOperand<D extends DefInfo> = Exclude<ExprLike<DomainValue<D["value"]>>, FieldOperand<string>>;
// The plain-value overload stays last: Record-only path fields map the last overload, so they keep value comparisons only.
/** A slot of the field's input type; a select field keeps its literal values. */
type SlotOperand<D extends DefInfo> = Param<string, InputOf<D>, string>;
type HasSlot<L extends readonly unknown[]> = [Extract<L[number], Param>] extends [never] ? never : unknown;

interface EqOps<I extends FieldInfo, D extends DefInfo> {
  eq<P extends SlotOperand<D>>(value: P): SqlCondition<I["table"] | ExprOf<P>["tables"]>;
  eq<V extends ExprOperand<D>>(value: V): SqlCondition<I["table"] | ExprOf<V>["tables"]>;
  eq<V extends FieldOperand<DomainOf<D["value"]>>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
  eq(value: InputOf<D>): SharedCondition<I["table"]>;
  ne<P extends SlotOperand<D>>(value: P): SqlCondition<I["table"] | ExprOf<P>["tables"]>;
  ne<V extends ExprOperand<D>>(value: V): SqlCondition<I["table"] | ExprOf<V>["tables"]>;
  ne<V extends FieldOperand<DomainOf<D["value"]>>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
  ne(value: InputOf<D>): SharedCondition<I["table"]>;
}
interface InOps<I extends FieldInfo, D extends DefInfo> {
  in<F extends string = never>(query: SubqueryOperand<D["value"], F>): SqlCondition<I["table"] | F>;
  in<const L extends readonly (InputOf<D> | SlotOperand<D>)[]>(values: L & HasSlot<L>): SqlCondition<I["table"] | ExprOf<L[number]>["tables"]>;
  in(values: readonly InputOf<D>[]): SharedCondition<I["table"]>;
  notIn<F extends string = never>(query: SubqueryOperand<D["value"], F>): SqlCondition<I["table"] | F>;
  notIn<const L extends readonly (InputOf<D> | SlotOperand<D>)[]>(values: L & HasSlot<L>): SqlCondition<I["table"] | ExprOf<L[number]>["tables"]>;
  notIn(values: readonly InputOf<D>[]): SharedCondition<I["table"]>;
  /** in() with the list bound as one JSON array parameter: constant SQL text for long lists (SQL only). */
  inJson(values: readonly InputOf<D>[]): SqlCondition<I["table"]>;
  /** notIn() with the list bound as one JSON array parameter (SQL only). */
  notInJson(values: readonly InputOf<D>[]): SqlCondition<I["table"]>;
}
interface OrderOps<I extends FieldInfo, D extends DefInfo> {
  lt<P extends SlotOperand<D>>(value: P): SqlCondition<I["table"] | ExprOf<P>["tables"]>;
  lt<V extends ExprOperand<D>>(value: V): SqlCondition<I["table"] | ExprOf<V>["tables"]>;
  lt<V extends FieldOperand<DomainOf<D["value"]>>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
  lt(value: InputOf<D>): SharedCondition<I["table"]>;
  lte<P extends SlotOperand<D>>(value: P): SqlCondition<I["table"] | ExprOf<P>["tables"]>;
  lte<V extends ExprOperand<D>>(value: V): SqlCondition<I["table"] | ExprOf<V>["tables"]>;
  lte<V extends FieldOperand<DomainOf<D["value"]>>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
  lte(value: InputOf<D>): SharedCondition<I["table"]>;
  gt<P extends SlotOperand<D>>(value: P): SqlCondition<I["table"] | ExprOf<P>["tables"]>;
  gt<V extends ExprOperand<D>>(value: V): SqlCondition<I["table"] | ExprOf<V>["tables"]>;
  gt<V extends FieldOperand<DomainOf<D["value"]>>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
  gt(value: InputOf<D>): SharedCondition<I["table"]>;
  gte<P extends SlotOperand<D>>(value: P): SqlCondition<I["table"] | ExprOf<P>["tables"]>;
  gte<V extends ExprOperand<D>>(value: V): SqlCondition<I["table"] | ExprOf<V>["tables"]>;
  gte<V extends FieldOperand<DomainOf<D["value"]>>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
  gte(value: InputOf<D>): SharedCondition<I["table"]>;
}
type RangeBound<D extends DefInfo> = InputOf<D> | FieldOperand<DomainOf<D["value"]>> | ExprOperand<D> | SlotOperand<D>;
interface RangeOps<I extends FieldInfo, D extends DefInfo> {
  between<const L extends RangeBound<D>, const H extends RangeBound<D>>(low: L, high: H): SqlCondition<I["table"] | ExprOf<L>["tables"] | ExprOf<H>["tables"]>;
  notBetween<const L extends RangeBound<D>, const H extends RangeBound<D>>(
    low: L,
    high: H,
  ): SqlCondition<I["table"] | ExprOf<L>["tables"] | ExprOf<H>["tables"]>;
}
interface TextOps<I extends FieldInfo> {
  contains(value: string): SharedCondition<I["table"]>;
  startsWith(value: string): SharedCondition<I["table"]>;
  endsWith(value: string): SharedCondition<I["table"]>;
}
interface EmptyOps<I extends FieldInfo> {
  isEmpty(): RecordCondition<I["table"]>;
  isNotEmpty(): RecordCondition<I["table"]>;
}
interface NullOps<I extends FieldInfo> {
  isNull(): SqlCondition<I["table"]>;
  isNotNull(): SqlCondition<I["table"]>;
}
interface SortOps<I extends FieldInfo, D extends DefInfo> {
  asc(): Sort<I["table"], I["name"], InputOf<D>>;
  desc(): Sort<I["table"], I["name"], InputOf<D>>;
}
interface AsOps<I extends FieldInfo> {
  as<const A extends string>(alias: A): AliasedField<I, A>;
}
export interface ElementOps<V, T extends string = string> {
  eq(value: V): RecordCondition<T>;
  ne(value: V): RecordCondition<T>;
  contains(value: string): RecordCondition<T>;
}
interface MultiOps<V, T extends string> {
  any(): ElementOps<V, T>;
  all(): ElementOps<V, T>;
}

type TextLikeKind = "text" | "editor" | "email" | "url" | "select";

type OpsOf<I extends FieldInfo, D extends DefInfo = I["def"]> = D["multi"] extends true
  ? MultiOps<D["value"], I["table"]> & EmptyOps<I> & NullOps<I> & AsOps<I>
  : D["kind"] extends TextLikeKind
    ? EqOps<I, D> & InOps<I, D> & OrderOps<I, D> & RangeOps<I, D> & TextOps<I> & EmptyOps<I> & NullOps<I> & SortOps<I, D> & AsOps<I>
    : D["kind"] extends "number"
      ? EqOps<I, D> & InOps<I, D> & OrderOps<I, D> & RangeOps<I, D> & NullOps<I> & SortOps<I, D> & AsOps<I>
      : D["kind"] extends "bool"
        ? EqOps<I, D> & NullOps<I> & SortOps<I, D> & AsOps<I>
        : D["kind"] extends "date" | "autodate"
          ? EqOps<I, D> & InOps<I, D> & OrderOps<I, D> & RangeOps<I, D> & EmptyOps<I> & NullOps<I> & SortOps<I, D> & AsOps<I>
          : D["kind"] extends "relation" | "file"
            ? EqOps<I, D> & InOps<I, D> & EmptyOps<I> & NullOps<I> & SortOps<I, D> & AsOps<I>
            : D["kind"] extends "json" | "geoPoint"
              ? AsOps<I>
              : unknown;

export type Field<T extends string = string, N extends string = string, D extends DefInfo = DefInfo> = FieldBase<FieldInfo<T, N, D>> &
  OpsOf<FieldInfo<T, N, D>>;

export type BoundField<T extends string, N extends string, F> = F extends FieldDef<infer D> ? Field<T, N, D> : never;

export function scalarOf(value: unknown): Scalar {
  if (value === undefined || value === null) {
    throw new PbQueryError(`Comparison value must not be ${String(value)}; omit the condition or use isNull/isEmpty`);
  }
  if (isParam(value)) {
    throw new PbQueryError(`param() slot ${value.node.name} is not a plain value: slots are comparison, BETWEEN, IN, GLOB or MATCH operands only`);
  }
  if (value instanceof ArrayBuffer || Array.isArray(value)) {
    throw new PbQueryError(`${Array.isArray(value) ? "An array" : "An ArrayBuffer"} is not a bindable value; pass a Uint8Array for a BLOB`);
  }
  if (value instanceof Uint8Array) {
    if (value.length === 0) throw new PbQueryError("A zero-length Uint8Array binds as NULL in PocketBase; use literal(new Uint8Array(0)) for an empty BLOB");
    return new Uint8Array(value);
  }
  return value instanceof Date ? value.toISOString().replace("T", " ") : (value as Scalar);
}

/** JSON writes integers past 2^53 with other digits than the stored double, so SQLite reads another integer from them. */
export function hasExactJsonForm(value: number): boolean {
  return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
}

/** Read once by every caller: a length of -1 or NaN would read as an empty list, and an empty NOT IN matches every row. */
export function listLength(list: readonly unknown[]): number {
  const length: unknown = list.length;
  if (typeof length !== "number" || !Number.isInteger(length) || length < 0 || length > 0xffffffff) {
    throw new PbQueryError(`${String(length)} is not an array length`);
  }
  return length;
}

export function valueNode(value: unknown): ValueNode {
  return Object.freeze({ kind: "value", value: scalarOf(value) });
}

export function isField(value: unknown): value is FieldBase {
  return typeof value === "object" && value !== null && (value as Partial<FieldBase>).node?.kind === "field";
}

type Category = "text" | "number" | "bool" | "date" | "id" | "multi" | "opaque" | "none";

function categoryOf(spec: FieldSpec): Category {
  if (spec.multi) return "multi";
  switch (spec.kind) {
    case "text":
    case "editor":
    case "email":
    case "url":
    case "select":
      return "text";
    case "number":
      return "number";
    case "bool":
      return "bool";
    case "date":
    case "autodate":
      return "date";
    case "relation":
    case "file":
      return "id";
    case "json":
    case "geoPoint":
      return "opaque";
    case "password":
      return "none";
  }
}

interface Bound {
  readonly node: FieldNode;
}

const build = (n: ConditionNode) => condition(n);
const compare = (op: CompareOp) =>
  function (this: Bound, value: unknown) {
    if (isParam(value)) return build(exprCompareNode(op, this.node, fitSlot(this.node, value.node)) as unknown as ConditionNode);
    if (isField(value)) return build({ kind: "compare", op, left: this.node, right: value.node });
    if (isExprNode(value)) return build(exprCompareNode(op, this.node, value.node) as unknown as ConditionNode);
    return build({ kind: "compare", op, left: this.node, right: valueNode(value) });
  };
const inList = (negated: boolean) =>
  function (this: Bound, values: readonly unknown[] | { readonly node: SqlQueryNode }) {
    if (!Array.isArray(values)) {
      return build(inQueryNode(negated, this.node, (values as { readonly node: SqlQueryNode }).node) as unknown as ConditionNode);
    }
    const count = listLength(values);
    if (negated && count === 0) return EMPTY_CONDITION;
    // Copied by index, not by values.slice(): an overridden slice() could empty a checked notIn() list, which matches every row.
    const scalars: (Scalar | ParamNode)[] = [];
    let slots = false;
    for (let i = 0; i < count; i++) {
      const value: unknown = values[i];
      if (typeof value === "string") scalars.push(value);
      else if (isParam(value)) {
        slots = true;
        scalars.push(fitSlot(this.node, value.node));
      } else scalars.push(scalarOf(value));
    }
    const list = Object.freeze(scalars);
    if (slots) return build(exprInNode(negated, this.node, list) as unknown as ConditionNode);
    return build(inNode(negated, this.node, list as readonly Scalar[]));
  };
/**
 * A bound value takes the column's affinity and a json_each value does not, so a value of another type would silently match
 * nothing, as would a number without an exact JSON form: both are rejected.
 */
const inJsonList = (negated: boolean) =>
  function (this: Bound, values: readonly unknown[]) {
    const count = listLength(values);
    if (count === 0) return negated ? EMPTY_CONDITION : build(inNode(false, this.node, Object.freeze([])));
    const type = this.node.spec.sqlType === "NUMERIC" ? "number" : "string";
    // Built here, not by values.slice(): an Array subclass would return its own kind, with its own toJSON().
    const scalars: Scalar[] = [];
    for (let i = 0; i < count; i++) {
      const value = values[i];
      const scalar = typeof value === "string" ? value : scalarOf(value);
      if (typeof scalar !== type) throw new PbQueryError(`${this.node.name} JSON list value ${i} must be a ${type}, got ${typeof scalar}`);
      if (type === "number" && !hasExactJsonForm(scalar as number)) {
        throw new PbQueryError(`${this.node.name} JSON list value ${i} (${String(scalar)}) has no exact JSON form; use in()/notIn()`);
      }
      scalars.push(scalar);
    }
    return build(inJsonNode(negated, this.node, JSON.stringify(scalars)) as unknown as ConditionNode);
  };
const between = (negated: boolean) =>
  function (this: Bound, low: unknown, high: unknown) {
    return build(betweenNode(negated, this.node, slotOperand(low, this.node), slotOperand(high, this.node)) as unknown as ConditionNode);
  };
const like = (mode: LikeMode) =>
  function (this: Bound, value: string) {
    return build({ kind: "like", mode, field: this.node, value: valueNode(value) });
  };
const element = (quantifier: "any" | "all") =>
  function (this: Bound) {
    const node = this.node;
    return Object.freeze({
      eq: (value: unknown) => build({ kind: "element", quantifier, op: "eq", field: node, value: valueNode(value) }),
      ne: (value: unknown) => build({ kind: "element", quantifier, op: "ne", field: node, value: valueNode(value) }),
      contains: (value: string) => build({ kind: "element", quantifier, op: "contains", field: node, value: valueNode(value) }),
    });
  };
const placed = (nulls: "first" | "last") =>
  function (this: { readonly node: SortNode }) {
    return sortOf(Object.freeze(Object.assign({}, this.node, { nulls })));
  };
const SORT_PROTO = Object.freeze({ nullsFirst: placed("first"), nullsLast: placed("last") });

/** A frozen sort over node; field and expression sorts share nullsFirst()/nullsLast(), which return a new sort. */
export function sortOf(node: SortNode): Sort {
  return Object.freeze({ __proto__: SORT_PROTO, node }) as unknown as Sort;
}

const sort = (direction: "asc" | "desc") =>
  function (this: Bound) {
    return sortOf(Object.freeze<SortNode>({ kind: "sort", expr: this.node, direction }));
  };

const eqOps = { eq: compare("eq"), ne: compare("ne") };
const inOps = { in: inList(false), notIn: inList(true), inJson: inJsonList(false), notInJson: inJsonList(true) };
const orderOps = { lt: compare("lt"), lte: compare("lte"), gt: compare("gt"), gte: compare("gte") };
const rangeOps = { between: between(false), notBetween: between(true) };
const textOps = { contains: like("contains"), startsWith: like("startsWith"), endsWith: like("endsWith") };
const emptyOps = {
  isEmpty(this: Bound) {
    return build({ kind: "isEmpty", negated: false, field: this.node });
  },
  isNotEmpty(this: Bound) {
    return build({ kind: "isEmpty", negated: true, field: this.node });
  },
};
const nullOps = {
  isNull(this: Bound) {
    return build({ kind: "isNull", negated: false, field: this.node });
  },
  isNotNull(this: Bound) {
    return build({ kind: "isNull", negated: true, field: this.node });
  },
};
const sortOps = { asc: sort("asc"), desc: sort("desc") };
const asOps = {
  as(this: Bound, outputKey: string) {
    assertIdentifier(outputKey, "alias");
    return Object.freeze({ node: Object.freeze<AliasNode>({ kind: "alias", expr: this.node, alias: outputKey }) });
  },
};

// Built once: every field of a category shares these methods, which read the field's own frozen node through this.
const OPS_BY_CATEGORY: Record<Category, object> = {
  text: { ...eqOps, ...inOps, ...orderOps, ...rangeOps, ...textOps, ...emptyOps, ...nullOps, ...sortOps, ...asOps },
  number: { ...eqOps, ...inOps, ...orderOps, ...rangeOps, ...nullOps, ...sortOps, ...asOps },
  bool: { ...eqOps, ...nullOps, ...sortOps, ...asOps },
  date: { ...eqOps, ...inOps, ...orderOps, ...rangeOps, ...emptyOps, ...nullOps, ...sortOps, ...asOps },
  id: { ...eqOps, ...inOps, ...emptyOps, ...nullOps, ...sortOps, ...asOps },
  multi: { any: element("any"), all: element("all"), ...emptyOps, ...nullOps, ...asOps },
  opaque: { ...asOps },
  none: {},
};

export function bindField(table: string, alias: string, name: string, spec: FieldSpec, recordPath = false): object {
  const node: FieldNode = Object.freeze(recordPath ? { kind: "field", table, alias, name, spec, recordPath } : { kind: "field", table, alias, name, spec });
  return Object.freeze(Object.assign({ node }, OPS_BY_CATEGORY[categoryOf(spec)]));
}
