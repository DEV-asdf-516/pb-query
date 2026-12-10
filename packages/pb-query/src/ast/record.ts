import type { ConditionNode, FieldNode, SortNode, ValueNode } from "./nodes.js";
import { EMPTY_NODE } from "./nodes.js";

export interface ExpandNode {
  readonly path: readonly string[];
  readonly select: readonly FieldNode[];
  /** Set for a via(relation) back-relation: whether it expands to an array (false for a unique relation). */
  readonly backRelationMulti?: boolean;
}

export interface RecordQueryNode {
  readonly kind: "recordQuery";
  readonly collection: string;
  readonly select: readonly FieldNode[];
  readonly where: ConditionNode;
  readonly expand: readonly ExpandNode[];
  readonly sort: readonly SortNode[];
}

export interface RawFilterNode {
  readonly kind: "rawFilter";
  readonly strings: readonly string[];
  readonly values: readonly (FieldNode | ValueNode | ConditionNode)[];
}

export function expandNode(path: readonly string[], select: readonly FieldNode[], backRelationMulti?: boolean): ExpandNode {
  return Object.freeze({
    path: Object.freeze([...path]),
    select: Object.freeze([...select]),
    ...(backRelationMulti === undefined ? {} : { backRelationMulti }),
  });
}

export function recordQueryNode(collection: string, select: readonly FieldNode[]): RecordQueryNode {
  return Object.freeze({
    kind: "recordQuery",
    collection,
    select: Object.freeze([...select]),
    where: EMPTY_NODE,
    expand: Object.freeze([]),
    sort: Object.freeze([]),
  });
}

export function rawFilterNode(strings: readonly string[], values: RawFilterNode["values"]): RawFilterNode {
  return Object.freeze({ kind: "rawFilter", strings: Object.freeze([...strings]), values: Object.freeze([...values]) });
}
