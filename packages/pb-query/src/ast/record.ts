import type { FilterModifierNode, FilterPathNode } from "./filter.js";
import type { ConditionNode, FieldNode, SortNode, ValueNode } from "./nodes.js";
import { EMPTY_NODE } from "./nodes.js";

/** A part of a field in an SDK response: a path of keys into a JSON or geoPoint field, or an excerpt of a text. */
export interface ProjectionNode {
  readonly kind: "projection";
  readonly field: FieldNode;
  readonly keys: readonly string[];
  readonly excerpt?: { readonly max: number; readonly ellipsis: boolean };
}

/** The * of an SDK fields option. */
export interface AllFieldsNode {
  readonly kind: "allFields";
}

export type SelectNode = FieldNode | ProjectionNode | AllFieldsNode;

/** A sort only the Record API has. */
export interface RecordSortNode {
  readonly kind: "recordSort";
  readonly expr: FilterModifierNode | FilterPathNode | { readonly kind: "specialSort"; readonly name: "@random" | "@rowid" };
  readonly direction: "asc" | "desc";
}

export interface ExpandNode {
  readonly path: readonly string[];
  readonly select: readonly SelectNode[];
  /** Set when the path starts with a via(relation) back-relation: whether it expands to an array (false for a unique relation). */
  readonly backRelationMulti?: boolean;
  /** The same for the back-relations further down, by their index in the path. */
  readonly nestedBackRelations?: Readonly<Record<number, boolean>>;
}

export interface RecordQueryNode {
  readonly kind: "recordQuery";
  readonly collection: string;
  readonly select: readonly SelectNode[];
  readonly where: ConditionNode;
  readonly expand: readonly ExpandNode[];
  readonly sort: readonly (SortNode | RecordSortNode)[];
}

export interface RawFilterNode {
  readonly kind: "rawFilter";
  readonly strings: readonly string[];
  readonly values: readonly (FieldNode | ValueNode | ConditionNode)[];
}

/** backRelations: whether the back-relations of the path expand to an array, by their index in it. */
export function expandNode(path: readonly string[], select: readonly SelectNode[], backRelations: Readonly<Record<number, boolean>> = {}): ExpandNode {
  const { 0: backRelationMulti, ...nested } = backRelations;
  return Object.freeze({
    path: Object.freeze([...path]),
    select: Object.freeze([...select]),
    ...(backRelationMulti === undefined ? {} : { backRelationMulti }),
    ...(Object.keys(nested).length === 0 ? {} : { nestedBackRelations: Object.freeze(nested) }),
  });
}

export function recordQueryNode(collection: string, select: readonly SelectNode[]): RecordQueryNode {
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
