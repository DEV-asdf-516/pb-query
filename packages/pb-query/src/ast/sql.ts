import type { TableKind } from "../schema/tables.js";
import type { AliasNode, CompareOp, ConditionNode, FieldNode, SortNode, ValueNode } from "./nodes.js";
import { EMPTY_NODE } from "./nodes.js";

export type AggFn = "count" | "countDistinct" | "sum" | "min" | "max" | "avg";
export type FnName =
  | "lower"
  | "upper"
  | "trim"
  | "length"
  | "substr"
  | "replace"
  | "abs"
  | "round"
  | "coalesce"
  | "nullif"
  | "date"
  | "datetime"
  | "strftime";

export interface AggNode {
  readonly kind: "agg";
  readonly fn: AggFn;
  readonly arg?: ExprNode;
}

export interface FnNode {
  readonly kind: "fn";
  readonly name: FnName;
  readonly args: readonly (ExprNode | ValueNode)[];
}

export interface ScalarNode {
  readonly kind: "scalar";
  readonly query: SqlQueryNode;
}

export interface TableValueNode {
  readonly kind: "table";
  readonly name: string;
  readonly alias: string;
}

/** Runtime SQL type a selected raw expression is scanned as; the caller picks it (sql`...` is TEXT, sql.int/real/bool/text`...`). */
export type RawScanType = "TEXT" | "INTEGER" | "NUMERIC" | "BOOLEAN";

export interface RawNode {
  readonly kind: "raw";
  readonly scan: RawScanType;
  readonly strings: readonly string[];
  readonly values: readonly (ExprNode | ValueNode | TableValueNode | SqlConditionNode)[];
}

export type ExprNode = FieldNode | AggNode | FnNode | ScalarNode | RawNode;

export interface ExprAliasNode {
  readonly kind: "exprAlias";
  readonly expr: ExprNode;
  readonly alias: string;
}

export interface ExprCompareNode {
  readonly kind: "exprCompare";
  readonly op: CompareOp;
  readonly left: ExprNode;
  readonly right: ExprNode | ValueNode;
}

export interface ExprIsNullNode {
  readonly kind: "exprIsNull";
  readonly negated: boolean;
  readonly expr: ExprNode;
}

export interface ExistsNode {
  readonly kind: "exists";
  readonly negated: boolean;
  readonly query: SqlQueryNode;
}

export interface InQueryNode {
  readonly kind: "inQuery";
  readonly negated: boolean;
  readonly field: FieldNode;
  readonly query: SqlQueryNode;
}

/** SQL-only condition nodes travel inside Condition<'sql'> wrappers; only the SQL compiler reads them. */
export type SqlConditionNode = ConditionNode | ExprCompareNode | ExprIsNullNode | ExistsNode | InQueryNode | RawNode;

export interface ExprSortNode {
  readonly kind: "sort";
  readonly expr: ExprNode;
  readonly direction: "asc" | "desc";
}

export interface TableRef {
  readonly name: string;
  readonly alias: string;
}

export interface JoinNode {
  readonly kind: "inner" | "left";
  readonly table: TableRef;
  readonly on: ConditionNode;
}

export type SelectItemNode = FieldNode | AliasNode | ExprAliasNode;

export interface SqlSelectNode {
  readonly kind: "sqlSelect";
  readonly distinct: boolean;
  readonly items: readonly SelectItemNode[];
  readonly from: TableRef;
  readonly joins: readonly JoinNode[];
  readonly where: ConditionNode;
  readonly groupBy: readonly ExprNode[];
  readonly having: ConditionNode;
  readonly orderBy: readonly SortNode[];
  readonly limit?: number;
  readonly offset?: number;
}

export interface CompoundMember {
  readonly all: boolean;
  readonly query: SqlSelectNode;
}

export interface SqlCompoundNode {
  readonly kind: "sqlCompound";
  readonly first: SqlSelectNode;
  readonly rest: readonly CompoundMember[];
  readonly limit?: number;
  readonly offset?: number;
}

export type SqlQueryNode = SqlSelectNode | SqlCompoundNode;

export interface WriteTableRef {
  readonly name: string;
  readonly alias: string;
  readonly kind: TableKind;
}

export type ColumnValue = readonly [column: string, value: ValueNode];

export interface SqlWriteNode {
  readonly kind: "insert" | "update" | "delete";
  readonly table: WriteTableRef;
  /** insert: one entry per row, every row with the same columns in the same order. */
  readonly rows: readonly (readonly ColumnValue[])[];
  /** update: SET assignments. */
  readonly set: readonly ColumnValue[];
  readonly where: ConditionNode;
  readonly allRows: boolean;
  readonly allowProtectedTable: boolean;
}

export function outputKey(item: SelectItemNode): string {
  return item.kind === "field" ? item.name : item.alias;
}

export function itemExpr(item: SelectItemNode): ExprNode {
  return item.kind === "field" ? item : item.expr;
}

export function aggNode(fn: AggFn, arg?: ExprNode): AggNode {
  return Object.freeze({ kind: "agg", fn, ...(arg === undefined ? {} : { arg }) });
}

export function fnNode(name: FnName, args: readonly (ExprNode | ValueNode)[]): FnNode {
  return Object.freeze({ kind: "fn", name, args: Object.freeze([...args]) });
}

export function scalarNode(query: SqlQueryNode): ScalarNode {
  return Object.freeze({ kind: "scalar", query });
}

export function tableValueNode(name: string, alias: string): TableValueNode {
  return Object.freeze({ kind: "table", name, alias });
}

export function rawNode(scan: RawScanType, strings: readonly string[], values: RawNode["values"]): RawNode {
  return Object.freeze({ kind: "raw", scan, strings: Object.freeze([...strings]), values: Object.freeze([...values]) });
}

export function exprAliasNode(expr: ExprNode, alias: string): ExprAliasNode {
  return Object.freeze({ kind: "exprAlias", expr, alias });
}

export function exprCompareNode(op: CompareOp, left: ExprNode, right: ExprNode | ValueNode): ExprCompareNode {
  return Object.freeze({ kind: "exprCompare", op, left, right });
}

export function exprIsNullNode(negated: boolean, expr: ExprNode): ExprIsNullNode {
  return Object.freeze({ kind: "exprIsNull", negated, expr });
}

export function existsNode(negated: boolean, query: SqlQueryNode): ExistsNode {
  return Object.freeze({ kind: "exists", negated, query });
}

export function inQueryNode(negated: boolean, field: FieldNode, query: SqlQueryNode): InQueryNode {
  return Object.freeze({ kind: "inQuery", negated, field, query });
}

export function exprSortNode(expr: ExprNode, direction: "asc" | "desc"): ExprSortNode {
  return Object.freeze({ kind: "sort", expr, direction });
}

export function tableRef(name: string, alias: string): TableRef {
  return Object.freeze({ name, alias });
}

export function joinNode(kind: JoinNode["kind"], table: TableRef, on: ConditionNode): JoinNode {
  return Object.freeze({ kind, table, on });
}

export function compoundMember(all: boolean, query: SqlSelectNode): CompoundMember {
  return Object.freeze({ all, query });
}

export function sqlSelectNode(distinct: boolean, items: readonly SelectItemNode[], from: TableRef): SqlSelectNode {
  return Object.freeze({
    kind: "sqlSelect",
    distinct,
    items: Object.freeze([...items]),
    from,
    joins: Object.freeze([]),
    where: EMPTY_NODE,
    groupBy: Object.freeze([]),
    having: EMPTY_NODE,
    orderBy: Object.freeze([]),
  });
}

export function sqlCompoundNode(first: SqlSelectNode, rest: readonly CompoundMember[]): SqlCompoundNode {
  return Object.freeze({ kind: "sqlCompound", first, rest: Object.freeze([...rest]) });
}

export function writeTableRef(name: string, alias: string, kind: TableKind): WriteTableRef {
  return Object.freeze({ name, alias, kind });
}

export function columnValue(column: string, value: ValueNode): ColumnValue {
  return Object.freeze([column, value] as const);
}

export function sqlWriteNode(kind: SqlWriteNode["kind"], table: WriteTableRef): SqlWriteNode {
  return Object.freeze({
    kind,
    table,
    rows: Object.freeze([]),
    set: Object.freeze([]),
    where: EMPTY_NODE,
    allRows: false,
    allowProtectedTable: false,
  });
}
