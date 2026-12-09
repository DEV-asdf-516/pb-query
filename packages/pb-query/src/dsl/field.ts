import { PbQueryError } from "../ast/errors.js";
import type { AliasNode, CompareOp, ConditionNode, FieldNode, LikeMode, Scalar, SortNode, ValueNode } from "../ast/nodes.js";
import { inQueryNode, type SqlQueryNode } from "../ast/sql.js";
import type { DefInfo, FieldDef, FieldSpec } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { EMPTY_CONDITION, condition, type RecordCondition, type SharedCondition, type SqlCondition } from "./conditions.js";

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
}

/** A compiled SQL subquery whose single column can feed in()/notIn(). F: tables it references from the enclosing query. */
export interface SubqueryOperand<V, F extends string = string> {
  readonly node: { readonly kind: "sqlSelect" | "sqlCompound" };
  readonly row?: Readonly<Record<string, V | null>>;
  readonly outer?: F;
}

type InputOf<D extends DefInfo> = D["kind"] extends "date" | "autodate" ? string | Date : D["value"];
type Operand<D extends DefInfo> = InputOf<D> | FieldOperand<DomainOf<D["value"]>>;

interface EqOps<I extends FieldInfo, D extends DefInfo> {
  eq<const V extends Operand<D>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
  ne<const V extends Operand<D>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
}
interface InOps<I extends FieldInfo, D extends DefInfo> {
  in<F extends string = never>(query: SubqueryOperand<D["value"], F>): SqlCondition<I["table"] | F>;
  in(values: readonly InputOf<D>[]): SharedCondition<I["table"]>;
  notIn<F extends string = never>(query: SubqueryOperand<D["value"], F>): SqlCondition<I["table"] | F>;
  notIn(values: readonly InputOf<D>[]): SharedCondition<I["table"]>;
}
interface OrderOps<I extends FieldInfo, D extends DefInfo> {
  lt<const V extends Operand<D>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
  lte<const V extends Operand<D>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
  gt<const V extends Operand<D>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
  gte<const V extends Operand<D>>(value: V): SharedCondition<I["table"] | OperandTable<V>>;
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
    ? EqOps<I, D> & InOps<I, D> & OrderOps<I, D> & TextOps<I> & EmptyOps<I> & NullOps<I> & SortOps<I, D> & AsOps<I>
    : D["kind"] extends "number"
      ? EqOps<I, D> & InOps<I, D> & OrderOps<I, D> & NullOps<I> & SortOps<I, D> & AsOps<I>
      : D["kind"] extends "bool"
        ? EqOps<I, D> & NullOps<I> & SortOps<I, D> & AsOps<I>
        : D["kind"] extends "date" | "autodate"
          ? EqOps<I, D> & InOps<I, D> & OrderOps<I, D> & EmptyOps<I> & NullOps<I> & SortOps<I, D> & AsOps<I>
          : D["kind"] extends "relation" | "file"
            ? EqOps<I, D> & InOps<I, D> & EmptyOps<I> & NullOps<I> & SortOps<I, D> & AsOps<I>
            : D["kind"] extends "json" | "geoPoint"
              ? AsOps<I>
              : unknown;

export type Field<T extends string = string, N extends string = string, D extends DefInfo = DefInfo> = FieldBase<FieldInfo<T, N, D>> &
  OpsOf<FieldInfo<T, N, D>>;

export type BoundField<T extends string, N extends string, F> = F extends FieldDef<infer D> ? Field<T, N, D> : never;

export function valueNode(value: unknown): ValueNode {
  if (value === undefined || value === null) {
    throw new PbQueryError(`Comparison value must not be ${String(value)}; omit the condition or use isNull/isEmpty`);
  }
  const scalar = value instanceof Date ? value.toISOString().replace("T", " ") : (value as Scalar);
  return Object.freeze({ kind: "value", value: scalar });
}

function isField(value: unknown): value is FieldBase {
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

export function bindField(table: string, alias: string, name: string, spec: FieldSpec): object {
  const node: FieldNode = Object.freeze({ kind: "field", table, alias, name, spec });
  const build = (n: ConditionNode) => condition(n);
  const compare = (op: CompareOp) => (value: unknown) =>
    build({ kind: "compare", op, left: node, right: isField(value) ? value.node : valueNode(value) });
  const inList = (negated: boolean) => (values: readonly unknown[] | { readonly node: SqlQueryNode }) => {
    if (!Array.isArray(values)) {
      return build(inQueryNode(negated, node, (values as { readonly node: SqlQueryNode }).node) as unknown as ConditionNode);
    }
    const nodes = Object.freeze(values.map(valueNode));
    return negated && nodes.length === 0 ? EMPTY_CONDITION : build({ kind: "in", negated, field: node, values: nodes });
  };
  const like = (mode: LikeMode) => (value: string) => build({ kind: "like", mode, field: node, value: valueNode(value) });
  const element = (quantifier: "any" | "all") => () =>
    Object.freeze({
      eq: (value: unknown) => build({ kind: "element", quantifier, op: "eq", field: node, value: valueNode(value) }),
      ne: (value: unknown) => build({ kind: "element", quantifier, op: "ne", field: node, value: valueNode(value) }),
      contains: (value: string) => build({ kind: "element", quantifier, op: "contains", field: node, value: valueNode(value) }),
    });

  const eqOps = { eq: compare("eq"), ne: compare("ne") };
  const inOps = { in: inList(false), notIn: inList(true) };
  const orderOps = { lt: compare("lt"), lte: compare("lte"), gt: compare("gt"), gte: compare("gte") };
  const textOps = { contains: like("contains"), startsWith: like("startsWith"), endsWith: like("endsWith") };
  const emptyOps = {
    isEmpty: () => build({ kind: "isEmpty", negated: false, field: node }),
    isNotEmpty: () => build({ kind: "isEmpty", negated: true, field: node }),
  };
  const nullOps = {
    isNull: () => build({ kind: "isNull", negated: false, field: node }),
    isNotNull: () => build({ kind: "isNull", negated: true, field: node }),
  };
  const sortOps = {
    asc: () => Object.freeze({ node: Object.freeze<SortNode>({ kind: "sort", expr: node, direction: "asc" }) }),
    desc: () => Object.freeze({ node: Object.freeze<SortNode>({ kind: "sort", expr: node, direction: "desc" }) }),
  };
  const asOps = {
    as: (outputKey: string) => {
      assertIdentifier(outputKey, "alias");
      return Object.freeze({ node: Object.freeze<AliasNode>({ kind: "alias", expr: node, alias: outputKey }) });
    },
  };

  const opsByCategory: Record<Category, object> = {
    text: { ...eqOps, ...inOps, ...orderOps, ...textOps, ...emptyOps, ...nullOps, ...sortOps, ...asOps },
    number: { ...eqOps, ...inOps, ...orderOps, ...nullOps, ...sortOps, ...asOps },
    bool: { ...eqOps, ...nullOps, ...sortOps, ...asOps },
    date: { ...eqOps, ...inOps, ...orderOps, ...emptyOps, ...nullOps, ...sortOps, ...asOps },
    id: { ...eqOps, ...inOps, ...emptyOps, ...nullOps, ...sortOps, ...asOps },
    multi: { any: element("any"), all: element("all"), ...emptyOps, ...nullOps, ...asOps },
    opaque: { ...asOps },
    none: {},
  };
  return Object.freeze({ node, ...opsByCategory[categoryOf(spec)] });
}
