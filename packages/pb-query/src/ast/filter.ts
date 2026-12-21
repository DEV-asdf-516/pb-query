import type { CompareOp, ConditionNode, FieldNode, ValueNode } from "./nodes.js";

/** The eight comparison signs of the PocketBase filter language; each also has an any-of form. */
export type FilterSign = CompareOp | "like" | "notLike";

/** Written into the filter as the identifier, never bound. */
export interface FilterLiteralNode {
  readonly kind: "filterLiteral";
  readonly value: boolean | null;
}

/** A date macro such as @now, which PocketBase replaces by a UTC value. */
export interface FilterMacroNode {
  readonly kind: "filterMacro";
  readonly name: string;
}

/** A field with :lower, :length or :each. */
export interface FilterModifierNode {
  readonly kind: "filterModifier";
  readonly modifier: "lower" | "length" | "each";
  readonly field: FieldNode;
}

/** A value inside a JSON or geoPoint field: object keys as text, array indexes as numbers. */
export interface FilterPathNode {
  readonly kind: "filterPath";
  readonly field: FieldNode;
  readonly keys: readonly (string | number)[];
}

export interface FilterFunctionNode {
  readonly kind: "filterFunction";
  readonly name: "geoDistance" | "strftime";
  readonly args: readonly FilterOperandNode[];
}

/** An @request operand with :isset or :changed, which is true or false. */
export interface FilterStateNode {
  readonly kind: "filterState";
  readonly modifier: "isset" | "changed";
  readonly operand: FieldNode | FilterPathNode;
}

/** The operands only filters have. */
export type FilterExprNode = FilterMacroNode | FilterModifierNode | FilterPathNode | FilterFunctionNode | FilterStateNode;

export type FilterOperandNode = FieldNode | ValueNode | FilterLiteralNode | FilterExprNode;

/** A comparison that only the Record API has: any operand on either side, any sign. */
export interface FilterCompareNode {
  readonly kind: "filterCompare";
  readonly sign: FilterSign;
  /** One matching value is enough (?=, ?~, ...); otherwise every value must match. */
  readonly any: boolean;
  readonly left: FilterOperandNode;
  readonly right: FilterOperandNode;
}

/** A condition with a comment, which changes neither its parameters nor its rows. */
export interface FilterCommentNode {
  readonly kind: "filterComment";
  readonly text: string;
  readonly condition: ConditionNode;
}

/** superuserFilter(): an SDK query sends the condition although only superusers may use its operands. */
export interface FilterSuperuserNode {
  readonly kind: "filterSuperuser";
  readonly condition: ConditionNode;
}

export type FilterConditionNode = FilterCompareNode | FilterCommentNode | FilterSuperuserNode;

/** A field of an @collection or @request reference. Its table is the reference, which no collection name can equal. */
export const isReference = (field: FieldNode): boolean => field.table.startsWith("@");

export function filterLiteralNode(value: boolean | null): FilterLiteralNode {
  return Object.freeze({ kind: "filterLiteral", value });
}

/**
 * Whether the operand can have several values, so that a plain sign needs all of them and an any-of sign one. The length of a
 * multiple field is one number; only a relation or an @collection reference in front of it gives several.
 */
export function hasManyValues(node: FilterOperandNode): boolean {
  switch (node.kind) {
    case "field":
      return node.spec.multi;
    case "filterModifier":
      return node.field.spec.multi && (node.modifier !== "length" || node.field.name.includes(".") || node.field.table.startsWith("@collection."));
    case "filterPath":
      return node.field.spec.multi;
    case "filterFunction":
      return node.args.some(hasManyValues);
    default:
      return false;
  }
}

/** geoDistance() over several values: PocketBase compares it as any-of under every sign. */
export const isAnyOfOnly = (node: FilterOperandNode): boolean => node.kind === "filterFunction" && node.name === "geoDistance" && hasManyValues(node);

export function filterCompareNode(sign: FilterSign, any: boolean, left: FilterOperandNode, right: FilterOperandNode): FilterCompareNode {
  return Object.freeze({ kind: "filterCompare", sign, any, left, right });
}

export function filterCommentNode(text: string, condition: ConditionNode): FilterCommentNode {
  return Object.freeze({ kind: "filterComment", text, condition });
}

export function filterSuperuserNode(condition: ConditionNode): FilterSuperuserNode {
  return Object.freeze({ kind: "filterSuperuser", condition });
}
