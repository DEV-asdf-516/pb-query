import type { TableKind } from "../schema/tables.js";
import { PbQueryError } from "./errors.js";
import type { AliasNode, CompareOp, ConditionNode, FieldNode, Scalar, SortNode, ValueNode } from "./nodes.js";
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

export type ArithOp = "+" | "-" | "*" | "/";

export interface ArithNode {
  readonly kind: "arith";
  readonly op: ArithOp;
  readonly left: ExprNode | ValueNode;
  readonly right: ExprNode | ValueNode;
}

export interface NegNode {
  readonly kind: "neg";
  readonly operand: ExprNode | ValueNode;
}

export type Collation = "BINARY" | "NOCASE" | "RTRIM";

export interface CollateNode {
  readonly kind: "collate";
  readonly expr: ExprNode;
  readonly collation: Collation;
}

export interface UnaryPlusNode {
  readonly kind: "unaryPlus";
  readonly operand: ExprNode;
}

export interface CaseBranch {
  readonly when: SqlConditionNode;
  readonly then: ExprNode | ValueNode;
}

export interface CaseNode {
  readonly kind: "case";
  readonly branches: readonly CaseBranch[];
  readonly else?: ExprNode | ValueNode;
}

export type ParamSlot = "text" | "int" | "number" | "bool" | "date" | "oneOf";

/** A named slot of a prepared condition: a value position that bind() fills, never a plain value. */
export interface ParamNode {
  readonly kind: "param";
  readonly name: string;
  readonly slot: ParamSlot;
  readonly values?: readonly Scalar[];
}

export type ExprNode = FieldNode | AggNode | FnNode | ScalarNode | RawNode | ArithNode | NegNode | CaseNode | CollateNode | UnaryPlusNode;

export interface ExprAliasNode {
  readonly kind: "exprAlias";
  readonly expr: ExprNode;
  readonly alias: string;
}

export interface ExprCompareNode {
  readonly kind: "exprCompare";
  readonly op: CompareOp;
  readonly left: ExprNode;
  readonly right: ExprNode | ValueNode | ParamNode;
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

/** inJson()/notInJson(): the list as one bound JSON array, rendered as IN (SELECT value FROM json_each({:pN})). */
export interface InJsonNode {
  readonly kind: "inJson";
  readonly negated: boolean;
  readonly field: FieldNode;
  readonly json: string;
}

export interface ExprInNode {
  readonly kind: "exprIn";
  readonly negated: boolean;
  readonly expr: ExprNode;
  readonly values: readonly (Scalar | ParamNode)[];
}

export interface ExprInQueryNode {
  readonly kind: "exprInQuery";
  readonly negated: boolean;
  readonly expr: ExprNode;
  readonly query: SqlQueryNode;
}

export interface BetweenNode {
  readonly kind: "between";
  readonly negated: boolean;
  readonly expr: ExprNode;
  readonly low: ExprNode | ValueNode | ParamNode;
  readonly high: ExprNode | ValueNode | ParamNode;
}

export interface GlobNode {
  readonly kind: "glob";
  readonly negated: boolean;
  readonly expr: ExprNode;
  readonly pattern: ExprNode | ValueNode | ParamNode;
}

/** FTS5 MATCH on a column, or on the whole table through its hidden column named after the table (column = name). */
export interface MatchNode {
  readonly kind: "match";
  readonly name: string;
  readonly alias: string;
  readonly column: string;
  readonly query: ValueNode | ParamNode;
}

/** SQL-only condition nodes travel inside Condition<'sql'> wrappers; only the SQL compiler reads them. */
export type SqlConditionNode =
  | ConditionNode
  | ExprCompareNode
  | ExprIsNullNode
  | ExistsNode
  | InQueryNode
  | InJsonNode
  | ExprInNode
  | ExprInQueryNode
  | BetweenNode
  | GlobNode
  | MatchNode
  | RawNode;

export interface ExprSortNode {
  readonly kind: "sort";
  readonly expr: ExprNode;
  readonly direction: "asc" | "desc";
}

export interface TableRef {
  readonly name: string;
  readonly alias: string;
  /** A derived table: the subquery rendered as (SELECT ...) [[alias]]. */
  readonly query?: SqlQueryNode;
}

/** jsonRows(): a FROM source over one bound JSON array, rendered as json_each({:pN}) [[alias]]. */
export interface JsonRowsRef extends TableRef {
  readonly name: "json_each";
  readonly json: string;
}

export interface JoinNode {
  readonly kind: "inner" | "left" | "cross";
  readonly table: TableRef;
  readonly on: ConditionNode;
}

export type SelectItemNode = FieldNode | AliasNode | ExprAliasNode;

export interface SqlSelectNode {
  readonly kind: "sqlSelect";
  readonly distinct: boolean;
  readonly items: readonly SelectItemNode[];
  readonly from: TableRef | JsonRowsRef;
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

/** insert().values(): the cells of every row in one flat list, columns.length per row and in column order. */
export interface InsertValuesNode {
  readonly columns: readonly string[];
  readonly cells: readonly Scalar[];
}

/** update().set() assignment: a bound value or an expression over the update target. */
export type SetValue = readonly [column: string, value: ExprNode | ValueNode];

export interface WriteNode {
  readonly kind: "insert" | "update" | "delete";
  readonly table: WriteTableRef;
  /** insert ... values: the inserted rows. */
  readonly values?: InsertValuesNode;
  /** insert ... select: the query whose output keys name the inserted columns, instead of values. */
  readonly select?: SqlSelectNode;
  /** update: SET assignments. */
  readonly set: readonly SetValue[];
  readonly where: ConditionNode;
  readonly allRows: boolean;
  readonly allowProtectedTable: boolean;
}

/** @deprecated The 0.1.0 shape, kept for type compatibility. pb-query neither returns nor accepts such a node. */
export interface SqlWriteNode {
  readonly kind: "insert" | "update" | "delete";
  readonly table: WriteTableRef;
  readonly rows: readonly (readonly (readonly [column: string, value: ValueNode])[])[];
  readonly set: readonly (readonly [column: string, value: ValueNode])[];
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
  return Object.freeze<AggNode>(arg === undefined ? { kind: "agg", fn } : { kind: "agg", fn, arg });
}

export function arithNode(op: ArithOp, left: ExprNode | ValueNode, right: ExprNode | ValueNode): ArithNode {
  return Object.freeze({ kind: "arith", op, left, right });
}

export function negNode(operand: ExprNode | ValueNode): NegNode {
  return Object.freeze({ kind: "neg", operand });
}

export function collateNode(expr: ExprNode, collation: Collation): CollateNode {
  return Object.freeze({ kind: "collate", expr, collation });
}

export function unaryPlusNode(operand: ExprNode): UnaryPlusNode {
  return Object.freeze({ kind: "unaryPlus", operand });
}

export function caseNode(branches: readonly CaseBranch[], otherwise?: ExprNode | ValueNode): CaseNode {
  const frozen = Object.freeze([...branches]);
  return Object.freeze<CaseNode>(otherwise === undefined ? { kind: "case", branches: frozen } : { kind: "case", branches: frozen, else: otherwise });
}

/** Value kind an expression scans as (INTEGER counts as NUMERIC); every CASE branch must share one. */
export function scanKind(node: ExprNode | ValueNode): "TEXT" | "NUMERIC" | "BOOLEAN" {
  switch (node.kind) {
    case "value":
      return typeof node.value === "number" ? "NUMERIC" : typeof node.value === "boolean" ? "BOOLEAN" : "TEXT";
    case "field":
      return node.spec.sqlType === "NUMERIC" || node.spec.sqlType === "BOOLEAN" ? node.spec.sqlType : "TEXT";
    case "agg":
      return node.fn === "min" || node.fn === "max" ? scanKind(node.arg as ExprNode) : "NUMERIC";
    case "fn":
      if (node.name === "length" || node.name === "abs" || node.name === "round") return "NUMERIC";
      return node.name === "coalesce" || node.name === "nullif" ? scanKind(node.args[0] as ExprNode | ValueNode) : "TEXT";
    case "scalar": {
      const first = node.query.kind === "sqlSelect" ? node.query : node.query.first;
      return scanKind(itemExpr(first.items[0] as SelectItemNode));
    }
    case "raw":
      return node.scan === "INTEGER" ? "NUMERIC" : node.scan;
    case "arith":
    case "neg":
      return "NUMERIC";
    case "case":
      return scanKind((node.branches[0] as CaseBranch).then);
    case "collate":
      return scanKind(node.expr);
    case "unaryPlus":
      return scanKind(node.operand);
  }
}

/** Scan slot of a selected expression: SQLite result type and whether it can be NULL. */
export interface Slot {
  type: "TEXT" | "NUMERIC" | "INTEGER" | "BOOLEAN";
  nullable: boolean;
}

/** undefined without a join: most selects have none and need no Set. */
function leftAliases(node: SqlSelectNode): Set<string> | undefined {
  if (node.joins.length === 0) return undefined;
  return new Set(node.joins.filter((j) => j.kind === "left").map((j) => j.table.alias));
}

export function firstSelect(node: SqlQueryNode): SqlSelectNode {
  return node.kind === "sqlSelect" ? node : node.first;
}

/** SQLite result type and NULL-ability of an expression, following the storage table and aggregate/function NULL rules. */
function slotOf(node: ExprNode | ValueNode, left: Set<string> | undefined): Slot {
  switch (node.kind) {
    case "value":
      return { type: typeof node.value === "number" ? "NUMERIC" : typeof node.value === "boolean" ? "BOOLEAN" : "TEXT", nullable: false };
    case "field": {
      const type = node.spec.sqlType === "NUMERIC" || node.spec.sqlType === "BOOLEAN" ? node.spec.sqlType : "TEXT";
      return { type, nullable: !node.spec.notNull || left?.has(node.alias) === true };
    }
    case "agg":
      if (node.fn === "count" || node.fn === "countDistinct") return { type: "INTEGER", nullable: false };
      if (node.fn === "sum" || node.fn === "avg") return { type: "NUMERIC", nullable: true };
      return { type: slotOf(node.arg as ExprNode, left).type, nullable: true };
    case "fn": {
      const slots = slotsOf(node.args, left);
      const anyNullable = slots.some((slot) => slot.nullable);
      switch (node.name) {
        case "length":
          return { type: "INTEGER", nullable: anyNullable };
        case "abs":
        case "round":
          return { type: "NUMERIC", nullable: anyNullable };
        case "coalesce":
          return { type: (slots[0] as Slot).type, nullable: slots.every((slot) => slot.nullable) };
        case "nullif":
          return { type: (slots[0] as Slot).type, nullable: true };
        case "date":
        case "datetime":
        case "strftime":
          return { type: "TEXT", nullable: true };
        default:
          return { type: "TEXT", nullable: anyNullable };
      }
    }
    case "scalar": {
      const inner = firstSelect(node.query);
      return { type: slotOf(itemExpr(inner.items[0] as SelectItemNode), leftAliases(inner)).type, nullable: true };
    }
    case "raw":
      return { type: node.scan, nullable: true };
    case "arith":
      return { type: "NUMERIC", nullable: node.op === "/" || slotOf(node.left, left).nullable || slotOf(node.right, left).nullable };
    case "neg":
      return { type: "NUMERIC", nullable: slotOf(node.operand, left).nullable };
    case "case": {
      const slots = slotsOf([...node.branches.map((branch) => branch.then), ...(node.else === undefined ? [] : [node.else])], left);
      // Branches share one kind (caseWhen enforces it); integer-only branches keep the integer slot.
      const type = slots.find((slot) => slot.type !== "INTEGER")?.type ?? "INTEGER";
      return { type, nullable: node.else === undefined || slots.some((slot) => slot.nullable) };
    }
    case "collate":
      return slotOf(node.expr, left);
    case "unaryPlus":
      return slotOf(node.operand, left);
  }
}

function slotsOf(list: readonly (ExprNode | ValueNode)[], left: Set<string> | undefined): Slot[] {
  return list.map((arg) => slotOf(arg, left));
}

function selectSlots(node: SqlSelectNode): Slot[] {
  const left = leftAliases(node);
  return node.items.map((item) => slotOf(itemExpr(item), left));
}

/** Output key and scan slot of each column of a query; a compound column is nullable when any member's is. */
export function querySlots(node: SqlQueryNode): (readonly [key: string, slot: Slot])[] {
  if (node.kind === "sqlSelect") {
    const left = leftAliases(node);
    return node.items.map((item) => [outputKey(item), slotOf(itemExpr(item), left)] as const);
  }
  const members = node.rest.map((m) => selectSlots(m.query));
  return selectSlots(node.first).map((slot, i) => {
    const nullable = slot.nullable || members.some((slots) => slots[i]?.nullable === true);
    return [outputKey(node.first.items[i] as SelectItemNode), { type: slot.type, nullable }] as const;
  });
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

export function exprCompareNode(op: CompareOp, left: ExprNode, right: ExprNode | ValueNode | ParamNode): ExprCompareNode {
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

export function inJsonNode(negated: boolean, field: FieldNode, json: string): InJsonNode {
  return Object.freeze({ kind: "inJson", negated, field, json });
}

export function exprInNode(negated: boolean, expr: ExprNode, values: readonly (Scalar | ParamNode)[]): ExprInNode {
  return Object.freeze({ kind: "exprIn", negated, expr, values });
}

export function exprInQueryNode(negated: boolean, expr: ExprNode, query: SqlQueryNode): ExprInQueryNode {
  return Object.freeze({ kind: "exprInQuery", negated, expr, query });
}

export function betweenNode(negated: boolean, expr: ExprNode, low: ExprNode | ValueNode | ParamNode, high: ExprNode | ValueNode | ParamNode): BetweenNode {
  return Object.freeze({ kind: "between", negated, expr, low, high });
}

export function globNode(negated: boolean, expr: ExprNode, pattern: ExprNode | ValueNode | ParamNode): GlobNode {
  return Object.freeze({ kind: "glob", negated, expr, pattern });
}

export function matchNode(name: string, alias: string, column: string, query: ValueNode | ParamNode): MatchNode {
  return Object.freeze({ kind: "match", name, alias, column, query });
}

/** The prototype of every ParamNode: plain data of the same shape is no slot, and a copied condition keeps its slot nodes. */
const PARAM_PROTO: object = Object.freeze({});

export function paramNode(name: string, slot: ParamSlot, values?: readonly Scalar[]): ParamNode {
  const fields: ParamNode = values === undefined ? { kind: "param", name, slot } : { kind: "param", name, slot, values };
  return Object.freeze(Object.assign(Object.create(PARAM_PROTO) as object, fields)) as ParamNode;
}

export function isParamNode(value: unknown): value is ParamNode {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === PARAM_PROTO;
}

/**
 * The slot a value to write carries: a slot, a DSL object whose node holds one, or one anywhere inside its arrays and plain
 * objects. Other objects (dates, files, JSVM host objects) are not walked; only the node of a DSL object can hold a slot.
 */
function slotIn(value: unknown, seen: Set<object>): ParamNode | undefined {
  if (typeof value !== "object" || value === null || seen.has(value)) return undefined;
  seen.add(value);
  if (isParamNode(value)) return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return findParam((value as { readonly node?: unknown }).node);
  for (const entry of Object.values(value)) {
    const found = slotIn(entry, seen);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Record writes check every field before anything is set or sent: a slot has no value outside prepareDbxExp(). */
export function rejectSlotWrite(data: Readonly<Record<string, unknown>>): void {
  const seen = new Set<object>();
  for (const key of Object.keys(data)) {
    const slot = slotIn(data[key], seen);
    if (slot !== undefined) throw new PbQueryError(`param() slot ${slot.name} cannot be written to ${key}: slots are prepareDbxExp() condition operands only`);
  }
}

/** The first slot anywhere below node (subqueries, CASE, raw values and lists included), for the paths that would drop or render it. */
export function findParam(node: unknown): ParamNode | undefined {
  const seen = new Set<object>();
  const visit = (value: unknown): ParamNode | undefined => {
    if (typeof value !== "object" || value === null || seen.has(value)) return undefined;
    if (isParamNode(value)) return value;
    seen.add(value);
    for (const entry of Object.values(value)) {
      const found = visit(entry);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return visit(node);
}

export function exprSortNode(expr: ExprNode, direction: "asc" | "desc"): ExprSortNode {
  return Object.freeze({ kind: "sort", expr, direction });
}

export function tableRef(name: string, alias: string): TableRef {
  return Object.freeze({ name, alias });
}

export function derivedRef(alias: string, query: SqlQueryNode): TableRef {
  return Object.freeze({ name: alias, alias, query });
}

export function jsonRowsRef(alias: string, json: string): JsonRowsRef {
  return Object.freeze({ name: "json_each", alias, json });
}

export function joinNode(kind: JoinNode["kind"], table: TableRef, on: ConditionNode): JoinNode {
  return Object.freeze({ kind, table, on });
}

export function compoundMember(all: boolean, query: SqlSelectNode): CompoundMember {
  return Object.freeze({ all, query });
}

const EMPTY_LIST: readonly never[] = Object.freeze([]);

/** Freezes and keeps the given item list. */
export function sqlSelectNode(distinct: boolean, items: readonly SelectItemNode[], from: TableRef | JsonRowsRef): SqlSelectNode {
  return Object.freeze({
    kind: "sqlSelect",
    distinct,
    items: Object.freeze(items),
    from,
    joins: EMPTY_LIST,
    where: EMPTY_NODE,
    groupBy: EMPTY_LIST,
    having: EMPTY_NODE,
    orderBy: EMPTY_LIST,
  });
}

/**
 * An unfrozen copy of a select for one transition, which sets the changed member and freezes the copy. Every member is named, because
 * Object.assign allocates more in the JSVM: a new member of SqlSelectNode belongs here too.
 */
export function copySelectNode(node: SqlSelectNode): { -readonly [K in keyof SqlSelectNode]: SqlSelectNode[K] } {
  const copy: ReturnType<typeof copySelectNode> = {
    kind: "sqlSelect",
    distinct: node.distinct,
    items: node.items,
    from: node.from,
    joins: node.joins,
    where: node.where,
    groupBy: node.groupBy,
    having: node.having,
    orderBy: node.orderBy,
  };
  if (node.limit !== undefined) copy.limit = node.limit;
  if (node.offset !== undefined) copy.offset = node.offset;
  return copy;
}

export function sqlCompoundNode(first: SqlSelectNode, rest: readonly CompoundMember[]): SqlCompoundNode {
  return Object.freeze({ kind: "sqlCompound", first, rest: Object.freeze([...rest]) });
}

export function writeTableRef(name: string, alias: string, kind: TableKind): WriteTableRef {
  return Object.freeze({ name, alias, kind });
}

export function setValue(column: string, value: ExprNode | ValueNode): SetValue {
  return Object.freeze([column, value] as const);
}

export function insertValuesNode(columns: readonly string[], cells: readonly Scalar[]): InsertValuesNode {
  return Object.freeze({ columns: Object.freeze(columns), cells: Object.freeze(cells) });
}

export function sqlWriteNode(kind: WriteNode["kind"], table: WriteTableRef): WriteNode {
  return Object.freeze({
    kind,
    table,
    set: Object.freeze([]),
    where: EMPTY_NODE,
    allRows: false,
    allowProtectedTable: false,
  });
}
