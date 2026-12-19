import type { FieldSpec } from "../schema/fields.js";

export type Scalar = string | number | boolean | Uint8Array;

export interface FieldNode {
  readonly kind: "field";
  readonly table: string;
  readonly alias: string;
  readonly name: string;
  readonly spec: FieldSpec;
  /** Set on path() and via() fields: Record API filter names, not stored columns. */
  readonly recordPath?: true;
}

export interface ValueNode {
  readonly kind: "value";
  readonly value: Scalar;
}

export type CompareOp = "eq" | "ne" | "lt" | "lte" | "gt" | "gte";
export type LikeMode = "contains" | "startsWith" | "endsWith";

export interface CompareNode {
  readonly kind: "compare";
  readonly op: CompareOp;
  readonly left: FieldNode;
  readonly right: FieldNode | ValueNode;
}

export interface InNode {
  readonly kind: "in";
  readonly negated: boolean;
  readonly field: FieldNode;
  readonly values: readonly ValueNode[];
}

/** The bound scalars of an in() node; its public `values` nodes are built from them on first access. */
export const IN_SCALARS: unique symbol = Symbol("pb-query.inScalars");

export function inNode(negated: boolean, field: FieldNode, scalars: readonly Scalar[]): InNode {
  let values: readonly ValueNode[] | undefined;
  const node = {
    kind: "in" as const,
    negated,
    field,
    get values() {
      return (values ??= Object.freeze(scalars.map((value) => Object.freeze<ValueNode>({ kind: "value", value }))));
    },
  };
  Object.defineProperty(node, IN_SCALARS, { value: scalars });
  return Object.freeze(node);
}

export function inScalars(node: InNode): readonly Scalar[] {
  return (node as InNode & { readonly [IN_SCALARS]?: readonly Scalar[] })[IN_SCALARS] ?? node.values.map((value) => value.value);
}

export interface LikeNode {
  readonly kind: "like";
  readonly mode: LikeMode;
  readonly field: FieldNode;
  readonly value: ValueNode;
}

export interface IsNullNode {
  readonly kind: "isNull";
  readonly negated: boolean;
  readonly field: FieldNode;
}

export interface IsEmptyNode {
  readonly kind: "isEmpty";
  readonly negated: boolean;
  readonly field: FieldNode;
}

export interface ElementNode {
  readonly kind: "element";
  readonly quantifier: "any" | "all";
  readonly op: "eq" | "ne" | "contains";
  readonly field: FieldNode;
  readonly value: ValueNode;
}

export interface AndNode {
  readonly kind: "and";
  readonly conditions: readonly ConditionNode[];
}

export interface OrNode {
  readonly kind: "or";
  readonly conditions: readonly ConditionNode[];
}

export interface NotNode {
  readonly kind: "not";
  readonly condition: ConditionNode;
}

export interface EmptyConditionNode {
  readonly kind: "empty";
}

export type ConditionNode =
  | CompareNode
  | InNode
  | LikeNode
  | IsNullNode
  | IsEmptyNode
  | ElementNode
  | AndNode
  | OrNode
  | NotNode
  | EmptyConditionNode;

export interface AliasNode {
  readonly kind: "alias";
  readonly expr: FieldNode;
  readonly alias: string;
}

export interface SortNode {
  readonly kind: "sort";
  readonly expr: FieldNode;
  readonly direction: "asc" | "desc";
  /** nullsFirst()/nullsLast(): NULLS FIRST or NULLS LAST; absent for SQLite's default placement. */
  readonly nulls?: "first" | "last";
}

export const EMPTY_NODE: EmptyConditionNode = Object.freeze({ kind: "empty" });

/**
 * Returns a frozen copy of a node with the patched members; nodes are never mutated. Object.assign instead of spread:
 * the es2015 bundles lower object spread to a key-by-key helper.
 */
export function patchNode<N extends object>(node: N, patch: Partial<N>): N {
  return Object.freeze(Object.assign({}, node, patch));
}
