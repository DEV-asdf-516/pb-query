import type { TableKind } from "../schema/tables.js";
import { PbQueryError } from "./errors.js";
import type { AliasNode, CompareOp, ConditionNode, FieldNode, Scalar, SortNode, ValueNode } from "./nodes.js";
import { EMPTY_NODE } from "./nodes.js";

export type AggFn =
  | "count"
  | "countDistinct"
  | "sum"
  | "min"
  | "max"
  | "avg"
  | "groupConcat"
  | "stringAgg"
  | "total"
  | "jsonGroupArray"
  | "jsonGroupObject"
  | "jsonbGroupArray"
  | "jsonbGroupObject"
  | "geopolyGroupBbox";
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
  | "strftime"
  | ScalarFnName;

/** The scalar, math and miscellaneous functions of the runtime list beyond the 0.5.0 ones (fn in dsl/sql-functions.ts). */
export type ScalarFnName =
  | "acos"
  | "acosh"
  | "asin"
  | "asinh"
  | "atan"
  | "atan2"
  | "atanh"
  | "ceil"
  | "ceiling"
  | "changes"
  | "char"
  | "concat"
  | "concat_ws"
  | "cos"
  | "cosh"
  | "degrees"
  | "exp"
  | "floor"
  | "format"
  | "glob"
  | "hex"
  | "if"
  | "ifnull"
  | "iif"
  | "instr"
  | "last_insert_rowid"
  | "like"
  | "likelihood"
  | "likely"
  | "ln"
  | "log"
  | "log10"
  | "log2"
  | "ltrim"
  | "max"
  | "min"
  | "mod"
  | "octet_length"
  | "pi"
  | "pow"
  | "power"
  | "printf"
  | "quote"
  | "radians"
  | "random"
  | "randomblob"
  | "rtrim"
  | "sign"
  | "sin"
  | "sinh"
  | "soundex"
  | "sqlite_compileoption_get"
  | "sqlite_compileoption_used"
  | "sqlite_log"
  | "sqlite_offset"
  | "sqlite_source_id"
  | "sqlite_version"
  | "sqrt"
  | "substring"
  | "subtype"
  | "tan"
  | "tanh"
  | "total_changes"
  | "trunc"
  | "typeof"
  | "unhex"
  | "unicode"
  | "unistr"
  | "unistr_quote"
  | "unlikely"
  | "zeroblob"
  | DataFnName;

/** The date-time and JSON functions of the runtime list (fn in dsl/sql-functions.ts). */
export type DataFnName =
  | "time"
  | "julianday"
  | "unixepoch"
  | "timediff"
  | "current_date"
  | "current_time"
  | "current_timestamp"
  | "json"
  | "json_array"
  | "json_array_insert"
  | "json_array_length"
  | "json_error_position"
  | "json_extract"
  | "json_insert"
  | "json_object"
  | "json_patch"
  | "json_pretty"
  | "json_quote"
  | "json_remove"
  | "json_replace"
  | "json_set"
  | "json_type"
  | "json_valid"
  | "jsonb"
  | "jsonb_array"
  | "jsonb_array_insert"
  | "jsonb_extract"
  | "jsonb_insert"
  | "jsonb_object"
  | "jsonb_patch"
  | "jsonb_remove"
  | "jsonb_replace"
  | "jsonb_set"
  | ModuleFnName;

/** The SQL functions of the FTS5, R*Tree and Geopoly modules (dsl/sql-modules.ts). */
export type ModuleFnName =
  | "bm25"
  | "highlight"
  | "snippet"
  | "fts5"
  | "fts5_source_id"
  | "fts5_locale"
  | "fts5_insttoken"
  | "fts5_get_locale"
  | "geopoly_area"
  | "geopoly_bbox"
  | "geopoly_blob"
  | "geopoly_ccw"
  | "geopoly_contains_point"
  | "geopoly_debug"
  | "geopoly_json"
  | "geopoly_overlap"
  | "geopoly_regular"
  | "geopoly_svg"
  | "geopoly_within"
  | "geopoly_xform"
  | "rtreecheck"
  | "rtreedepth"
  | "rtreenode";

export interface AggNode {
  readonly kind: "agg";
  readonly fn: AggFn;
  readonly arg?: ExprNode;
  /** The arguments after arg: the separator of group_concat()/string_agg(), the value of json_group_object(). */
  readonly extra?: readonly (ExprNode | ValueNode)[];
  /** The aggregate options { distinct: true }: fn(DISTINCT arg). */
  readonly distinct?: true;
  /** The aggregate options { orderBy }: fn(arg ORDER BY ...). */
  readonly orderBy?: readonly SortNode[];
  /** filter(condition): fn(...) FILTER (WHERE condition). */
  readonly filter?: SqlConditionNode;
}

export type WindowFnName =
  | "row_number"
  | "rank"
  | "dense_rank"
  | "percent_rank"
  | "cume_dist"
  | "ntile"
  | "lag"
  | "lead"
  | "first_value"
  | "last_value"
  | "nth_value";

/** A window function call, which renders only as the function of an over() node. */
export interface WindowFnNode {
  readonly kind: "windowFn";
  readonly name: WindowFnName;
  readonly args: readonly (ExprNode | ValueNode)[];
}

/** A frame bound; an offset is a non-negative integer written into the SQL text. */
export type FrameBound =
  | { readonly kind: "unboundedPreceding" | "currentRow" | "unboundedFollowing" }
  | { readonly kind: "preceding" | "following"; readonly offset: number };

export type FrameExclude = "noOthers" | "currentRow" | "group" | "ties";

export interface FrameNode {
  readonly unit: "rows" | "range" | "groups";
  readonly start: FrameBound;
  /** Absent: the frame is start alone, which SQLite ends at the current row. */
  readonly end?: FrameBound;
  readonly exclude?: FrameExclude;
}

/** windowSpec(base?): ([base] PARTITION BY ... ORDER BY ... frame). */
export interface WindowNode {
  readonly kind: "window";
  /** windowSpec(base): the name of a window the select defines, which this one extends; absent otherwise. */
  readonly base?: string;
  readonly partitionBy: readonly ExprNode[];
  readonly orderBy: readonly SortNode[];
  readonly frame?: FrameNode;
}

/** over(): an aggregate or window function OVER an inline window or a window the select names with window(). */
export interface OverNode {
  readonly kind: "over";
  readonly expr: AggNode | WindowFnNode;
  readonly window: WindowNode | string;
}

export interface FnNode {
  readonly kind: "fn";
  readonly name: FnName;
  /** if()/iif() take conditions at their even positions before the last; see isConditionArg(). */
  readonly args: readonly (ExprNode | ValueNode | SqlConditionNode)[];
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

export type ArithOp = "+" | "-" | "*" | "/" | "%" | "&" | "|" | "<<" | ">>";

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

/** ~operand: bitwise NOT. */
export interface BitNotNode {
  readonly kind: "bitNot";
  readonly operand: ExprNode;
}

/** a || b || ...: string concatenation. */
export interface ConcatNode {
  readonly kind: "concat";
  readonly operands: readonly ExprNode[];
}

/** value -> path (the JSON text of the element) or value ->> path (its SQL value). */
export interface JsonExtractNode {
  readonly kind: "jsonExtract";
  readonly op: "->" | "->>";
  readonly expr: ExprNode;
  readonly path: ExprNode;
}

export interface SimpleCaseBranch {
  readonly when: ExprNode;
  readonly then: ExprNode;
}

/** CASE operand WHEN value THEN result ... [ELSE result] END. */
export interface SimpleCaseNode {
  readonly kind: "simpleCase";
  readonly operand: ExprNode;
  readonly branches: readonly SimpleCaseBranch[];
  readonly else?: ExprNode;
}

export type CurrentTimeKeyword = "CURRENT_DATE" | "CURRENT_TIME" | "CURRENT_TIMESTAMP";

export interface CurrentTimeNode {
  readonly kind: "currentTime";
  readonly keyword: CurrentTimeKeyword;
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

/** A constant written into the SQL text instead of bound; the bytes of a BLOB literal are the node's own copy. */
export interface LiteralNode {
  readonly kind: "literal";
  readonly value: string | number | boolean | Uint8Array | null;
}

export type CastType = "TEXT" | "INTEGER" | "REAL" | "NUMERIC" | "BLOB";

export interface CastNode {
  readonly kind: "cast";
  readonly expr: ExprNode | ValueNode;
  readonly type: CastType;
}

export type ExprNode =
  | FieldNode
  | AggNode
  | FnNode
  | ScalarNode
  | RawNode
  | ArithNode
  | NegNode
  | CaseNode
  | CollateNode
  | UnaryPlusNode
  | LiteralNode
  | CastNode
  | WindowFnNode
  | OverNode
  | ValueNode
  | BitNotNode
  | ConcatNode
  | JsonExtractNode
  | SimpleCaseNode
  | CurrentTimeNode;

/** The statement a compiler entry rendered; adapters read it, compile() never returns it. */
export type StatementKind = "select" | "compound" | "values" | "insert" | "update" | "delete" | "ddl" | "admin" | "transactionControl";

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

/** inTable()/inTableFunction(): expr [NOT] IN table or IN name(args); SQLite checks the right side's column count. */
export interface ExprInTableNode {
  readonly kind: "exprInTable";
  readonly negated: boolean;
  readonly expr: ExprNode;
  readonly table: TableRef | TableFunctionRef;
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

export type IsOp = "is" | "isNot" | "isDistinctFrom" | "isNotDistinctFrom";

/** left IS [NOT] right, left IS [NOT] DISTINCT FROM right: comparisons where NULL equals NULL. */
export interface ExprIsNode {
  readonly kind: "exprIs";
  readonly op: IsOp;
  readonly left: ExprNode;
  readonly right: ExprNode;
}

/** expr [NOT] LIKE pattern [ESCAPE escape], the pattern bound unchanged. */
export interface ExprLikeNode {
  readonly kind: "exprLike";
  readonly negated: boolean;
  readonly expr: ExprNode;
  readonly pattern: ExprNode;
  readonly escape?: ExprNode;
}

/** (a, b, ...): a row value, only an operand of row comparisons and row IN. */
export interface RowNode {
  readonly kind: "row";
  readonly values: readonly ExprNode[];
}

export interface RowCompareNode {
  readonly kind: "rowCompare";
  readonly op: CompareOp;
  readonly left: RowNode;
  readonly right: RowNode;
}

/** row [NOT] IN (VALUES row, ...): SQLite takes a row value list only as a subquery. */
export interface RowInNode {
  readonly kind: "rowIn";
  readonly negated: boolean;
  readonly row: RowNode;
  readonly rows: readonly RowNode[];
}

export interface RowInQueryNode {
  readonly kind: "rowInQuery";
  readonly negated: boolean;
  readonly row: RowNode;
  readonly query: SqlQueryNode;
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
  | ExprInTableNode
  | BetweenNode
  | GlobNode
  | MatchNode
  | ExprIsNode
  | ExprLikeNode
  | RowCompareNode
  | RowInNode
  | RowInQueryNode
  | RawNode;

export interface ExprSortNode {
  readonly kind: "sort";
  readonly expr: ExprNode;
  readonly direction: "asc" | "desc";
  readonly nulls?: "first" | "last";
}

export interface TableRef {
  readonly name: string;
  readonly alias: string;
  /** inSchema(schema, table): rendered schema.name; absent for an unqualified table. */
  readonly schema?: string;
  /** A derived table: the subquery rendered as (SELECT ...) [[alias]]. */
  readonly query?: SqlQueryNode;
  /** indexedBy(): INDEXED BY the named index; null for notIndexed(): NOT INDEXED. */
  readonly indexedBy?: string | null;
}

/** A reference to a common table expression of an enclosing WITH clause, rendered as its validated name. */
export interface CteRef extends TableRef {
  readonly cte: true;
}

/** jsonRows(): a FROM source over one bound JSON array, rendered as json_each({:pN}) [[alias]]. */
export interface JsonRowsRef extends TableRef {
  readonly name: "json_each";
  readonly json: string;
}

/** A table-valued function a source can call: json_each, json_tree or a pragma_<name> function. */
export type TableFunctionName = "json_each" | "json_tree" | `pragma_${string}`;

/** jsonEach()/jsonTree()/pragmaTable: a table-valued function as a source, rendered as name(args) [[alias]]. */
export interface TableFunctionRef extends TableRef {
  readonly name: TableFunctionName;
  readonly args: readonly (ExprNode | ValueNode)[];
}

/** joinGroup(): a parenthesized join used as one table source, (a JOIN b ON ...). */
export interface JoinGroupRef {
  readonly from: TableSource;
  readonly joins: readonly JoinNode[];
}

export type TableSource = TableRef | JsonRowsRef | JoinGroupRef | CteRef | TableFunctionRef;

export interface JoinNode {
  readonly kind: "inner" | "left" | "cross" | "right" | "full";
  readonly table: TableSource;
  /** The ON condition; the empty condition when natural, using or withoutOn is set, which render no ON. */
  readonly on: ConditionNode;
  /** naturalJoin() and its LEFT/RIGHT/FULL variants: NATURAL ... JOIN. */
  readonly natural?: true;
  /** using(): USING (columns). */
  readonly using?: readonly string[];
  /** withoutOn(): no join constraint. */
  readonly withoutOn?: true;
}

/** The join constraint other than ON, absent on an ON join. */
export type JoinConstraint = Pick<JoinNode, "natural" | "using" | "withoutOn">;

/**
 * star() (alias absent: every source in scope) or starOf(source): * or alias.*, with the declared columns it stands for,
 * which give its output keys and scan slots.
 */
export interface StarNode {
  readonly kind: "star";
  readonly alias?: string;
  /** A RIGHT or FULL USING/NATURAL join merges a column of star() into COALESCE(left, right) under its name. */
  readonly columns: readonly ColumnItemNode[];
}

/** A select item that is one output column. */
export type ColumnItemNode = FieldNode | AliasNode | ExprAliasNode;

export type SelectItemNode = ColumnItemNode | StarNode;

/** One common table expression: name[(columns)] AS [[NOT] MATERIALIZED] (query). */
export interface CteNode {
  readonly name: string;
  readonly query: SqlQueryNode;
  readonly columns?: readonly string[];
  readonly materialized?: boolean;
  /**
   * recursiveCte(): the query is a compound of the anchor and one or more members (its rest), each referencing the CTE
   * itself, with the recursive query's ORDER BY and LIMIT/OFFSET as the compound's.
   */
  readonly recursive?: true;
}

/** WITH [RECURSIVE] cte, ...: each CTE sees the ones before it, a recursive one also itself. */
export interface WithClause {
  readonly recursive: boolean;
  readonly ctes: readonly CteNode[];
}

export interface SqlSelectNode {
  readonly kind: "sqlSelect";
  /** withCtes(...).select(...): the WITH clause the statement starts with; on a compound, its first member's. */
  readonly with?: WithClause;
  readonly distinct: boolean;
  readonly items: readonly SelectItemNode[];
  /** Absent for a select without FROM. */
  readonly from?: TableSource;
  /** The FROM sources after the first: FROM a, b, c. */
  readonly sources?: readonly TableSource[];
  readonly joins: readonly JoinNode[];
  readonly where: ConditionNode;
  readonly groupBy: readonly ExprNode[];
  readonly having: ConditionNode;
  readonly orderBy: readonly SortNode[];
  readonly limit?: number;
  readonly offset?: number;
  /** limit(expr)/offset(expr): an integer expression instead of the literal count; set only when limit/offset is not. */
  readonly limitExpr?: ExprNode;
  readonly offsetExpr?: ExprNode;
  /** window(name, spec): WINDOW name AS (...), in definition order. */
  readonly windows?: readonly (readonly [name: string, window: WindowNode])[];
}

export interface CompoundMember {
  readonly all: boolean;
  /** A select, or a VALUES query whose columns match the first member's by position. */
  readonly query: SqlSelectNode | SqlValuesNode;
  /** intersect()/except(); absent for UNION [ALL]. */
  readonly op?: "intersect" | "except";
}

/** A compound's ORDER BY term: one of its output columns, by key. */
export interface CompoundSortNode {
  readonly key: string;
  readonly direction: "asc" | "desc";
  readonly nulls?: "first" | "last";
}

export interface SqlCompoundNode {
  readonly kind: "sqlCompound";
  readonly first: SqlSelectNode;
  readonly rest: readonly CompoundMember[];
  readonly limit?: number;
  readonly offset?: number;
  readonly limitExpr?: ExprNode;
  readonly offsetExpr?: ExprNode;
  /** The ORDER BY of the whole result, after the last member. */
  readonly orderBy?: readonly CompoundSortNode[];
}

/** values(): VALUES (...), (...) with the output columns column1..N. */
export interface SqlValuesNode {
  readonly kind: "sqlValues";
  readonly with?: WithClause;
  readonly rows: readonly (readonly (ExprNode | ValueNode)[])[];
}

export type SqlQueryNode = SqlSelectNode | SqlCompoundNode | SqlValuesNode;

export interface WriteTableRef {
  readonly name: string;
  readonly alias: string;
  readonly kind: TableKind;
  /** inSchema(schema, table): the target renders schema.name; the write guards still judge name. */
  readonly schema?: string;
  /** indexedBy(index): INDEXED BY index; null: NOT INDEXED. Absent without a hint. */
  readonly indexedBy?: string | null;
}

/**
 * insert().values(): the cells of every row in one flat list, columns.length per row and in column order. A plain value is
 * a Scalar and is bound; an expression cell is its node.
 */
export interface InsertValuesNode {
  readonly columns: readonly string[];
  readonly cells: readonly (Scalar | ExprNode)[];
}

/** update().set() assignment: a bound value or an expression over the update target. */
export type SetValue = readonly [column: string, value: ExprNode | ValueNode];

/** update().setRow(): (a, b, ...) = a row value or a subquery with as many columns. */
export type SetRowValue = readonly [columns: readonly string[], value: RowNode | SqlQueryNode];

/** INSERT OR <mode> and UPDATE OR <mode>. */
export type InsertMode = "abort" | "fail" | "ignore" | "replace" | "rollback";

/** ON CONFLICT [(target) [WHERE ...]] DO NOTHING | DO UPDATE SET ... [WHERE ...]. */
export interface UpsertNode {
  /** The conflict target's columns; absent on a last clause without a target. */
  readonly target?: readonly string[];
  readonly targetWhere?: ConditionNode;
  /** DO UPDATE assignments; absent for DO NOTHING. */
  readonly set?: readonly SetValue[];
  /** DO UPDATE row-value assignments (doUpdateRow(), setRow()), after the set ones; absent when there are none. */
  readonly setRows?: readonly SetRowValue[];
  readonly where?: ConditionNode;
}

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
  /** withCtes(...): the WITH clause the statement starts with. */
  readonly with?: WithClause;
  /** insertOr(mode) / updateOr(mode): INSERT OR <MODE> / UPDATE OR <MODE>. */
  readonly mode?: InsertMode;
  /** replaceInto(): REPLACE INTO. */
  readonly replaceInto?: true;
  /** defaultValues(): DEFAULT VALUES. */
  readonly defaultValues?: true;
  /** onConflict(...): the upsert clauses, in order. */
  readonly upserts?: readonly UpsertNode[];
  /** update().from(...): UPDATE ... FROM sources. */
  readonly from?: readonly TableSource[];
  /** update().setRow(): row-value assignments, after the set() ones. */
  readonly setRows?: readonly SetRowValue[];
  /** returning(...): RETURNING items over the target table. */
  readonly returning?: readonly SelectItemNode[];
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

/** A star item has no single key; use resultColumns() before matching output keys by column. */
export function outputKey(item: SelectItemNode): string {
  if (item.kind === "star") return "*";
  return item.kind === "field" ? item.name : item.alias;
}

export function itemExpr(item: ColumnItemNode): ExprNode {
  return item.kind === "field" ? item : item.expr;
}

/** The output columns of a select list: a star item stands for its declared columns. */
export function resultColumns(items: readonly SelectItemNode[]): ColumnItemNode[] {
  const columns: ColumnItemNode[] = [];
  for (const item of items) {
    if (item.kind === "star") columns.push(...item.columns);
    else columns.push(item);
  }
  return columns;
}

/** Every alias a table source declares; a join group declares those of its members. */
export function sourceAliases(source: TableSource): string[] {
  if (!("joins" in source)) return [source.alias];
  return [...sourceAliases(source.from), ...source.joins.flatMap((join) => sourceAliases(join.table))];
}

/** The FROM sources of a select, none without FROM. */
export function fromSources(node: SqlSelectNode): readonly TableSource[] {
  if (node.from === undefined) return EMPTY_LIST;
  return node.sources === undefined ? [node.from] : [node.from, ...node.sources];
}

export function aggNode(fn: AggFn, arg?: ExprNode, modifiers?: Pick<AggNode, "extra" | "distinct" | "orderBy" | "filter">): AggNode {
  const node: AggNode = arg === undefined ? { kind: "agg", fn } : { kind: "agg", fn, arg };
  return Object.freeze(modifiers === undefined ? node : Object.assign(node, modifiers));
}

export function windowFnNode(name: WindowFnName, args: readonly (ExprNode | ValueNode)[]): WindowFnNode {
  return Object.freeze({ kind: "windowFn", name, args: Object.freeze([...args]) });
}

export function overNode(expr: AggNode | WindowFnNode, window: WindowNode | string): OverNode {
  return Object.freeze({ kind: "over", expr, window });
}

export function windowNode(partitionBy: readonly ExprNode[], orderBy: readonly SortNode[], frame?: FrameNode, base?: string): WindowNode {
  const node: WindowNode = { kind: "window", partitionBy: Object.freeze([...partitionBy]), orderBy: Object.freeze([...orderBy]) };
  if (base !== undefined) Object.assign(node, { base });
  return Object.freeze(frame === undefined ? node : Object.assign(node, { frame }));
}

/** Whether a window function or OVER appears in node outside its subqueries, where WHERE, GROUP BY and HAVING forbid it. */
export function hasWindow(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  const kind = (node as { readonly kind?: unknown }).kind;
  if (kind === "over" || kind === "windowFn") return true;
  if (kind === "sqlSelect" || kind === "sqlCompound" || kind === "sqlValues") return false;
  return Object.values(node).some(hasWindow);
}

export function arithNode(op: ArithOp, left: ExprNode | ValueNode, right: ExprNode | ValueNode): ArithNode {
  return Object.freeze({ kind: "arith", op, left, right });
}

export function negNode(operand: ExprNode | ValueNode): NegNode {
  return Object.freeze({ kind: "neg", operand });
}

export function bitNotNode(operand: ExprNode): BitNotNode {
  return Object.freeze({ kind: "bitNot", operand });
}

export function concatNode(operands: readonly ExprNode[]): ConcatNode {
  return Object.freeze({ kind: "concat", operands: Object.freeze([...operands]) });
}

export function jsonExtractNode(op: JsonExtractNode["op"], expr: ExprNode, path: ExprNode): JsonExtractNode {
  return Object.freeze({ kind: "jsonExtract", op, expr, path });
}

export function simpleCaseNode(operand: ExprNode, branches: readonly SimpleCaseBranch[], otherwise?: ExprNode): SimpleCaseNode {
  const frozen = Object.freeze([...branches]);
  return Object.freeze<SimpleCaseNode>(otherwise === undefined ? { kind: "simpleCase", operand, branches: frozen } : { kind: "simpleCase", operand, branches: frozen, else: otherwise });
}

export function currentTimeNode(keyword: CurrentTimeKeyword): CurrentTimeNode {
  return Object.freeze({ kind: "currentTime", keyword });
}

export function exprIsNode(op: IsOp, left: ExprNode, right: ExprNode): ExprIsNode {
  return Object.freeze({ kind: "exprIs", op, left, right });
}

export function exprLikeNode(negated: boolean, expr: ExprNode, pattern: ExprNode, escape?: ExprNode): ExprLikeNode {
  return Object.freeze<ExprLikeNode>(escape === undefined ? { kind: "exprLike", negated, expr, pattern } : { kind: "exprLike", negated, expr, pattern, escape });
}

export function rowNode(values: readonly ExprNode[]): RowNode {
  return Object.freeze({ kind: "row", values: Object.freeze([...values]) });
}

export function rowCompareNode(op: CompareOp, left: RowNode, right: RowNode): RowCompareNode {
  return Object.freeze({ kind: "rowCompare", op, left, right });
}

export function rowInNode(negated: boolean, row: RowNode, rows: readonly RowNode[]): RowInNode {
  return Object.freeze({ kind: "rowIn", negated, row, rows: Object.freeze([...rows]) });
}

export function rowInQueryNode(negated: boolean, row: RowNode, query: SqlQueryNode): RowInQueryNode {
  return Object.freeze({ kind: "rowInQuery", negated, row, query });
}

export function collateNode(expr: ExprNode, collation: Collation): CollateNode {
  return Object.freeze({ kind: "collate", expr, collation });
}

export function unaryPlusNode(operand: ExprNode): UnaryPlusNode {
  return Object.freeze({ kind: "unaryPlus", operand });
}

export function literalNode(value: LiteralNode["value"]): LiteralNode {
  return Object.freeze({ kind: "literal", value });
}

export function castNode(expr: ExprNode | ValueNode, type: CastType): CastNode {
  return Object.freeze({ kind: "cast", expr, type });
}

/** Scan kind of a constant: a Uint8Array is a BLOB, NULL scans as nullable text. */
function constantKind(value: LiteralNode["value"]): "TEXT" | "NUMERIC" | "BOOLEAN" | "BLOB" {
  if (typeof value === "number") return "NUMERIC";
  if (typeof value === "boolean") return "BOOLEAN";
  return value instanceof Uint8Array ? "BLOB" : "TEXT";
}

export function caseNode(branches: readonly CaseBranch[], otherwise?: ExprNode | ValueNode): CaseNode {
  const frozen = Object.freeze([...branches]);
  return Object.freeze<CaseNode>(otherwise === undefined ? { kind: "case", branches: frozen } : { kind: "case", branches: frozen, else: otherwise });
}

/** Value kind an expression scans as (INTEGER counts as NUMERIC); every CASE branch must share one. */
export function scanKind(node: ExprNode | ValueNode): "TEXT" | "NUMERIC" | "BOOLEAN" | "BLOB" {
  switch (node.kind) {
    case "value":
    case "literal":
      return constantKind(node.value);
    case "field":
      if (node.spec.blob === true) return "BLOB";
      return node.spec.sqlType === "NUMERIC" || node.spec.sqlType === "BOOLEAN" ? node.spec.sqlType : "TEXT";
    case "agg": {
      if (node.fn === "min" || node.fn === "max") return scanKind(node.arg as ExprNode);
      const slot = AGG_RESULTS[node.fn];
      return slot.blob === true ? "BLOB" : slot.type === "INTEGER" ? "NUMERIC" : slot.type;
    }
    case "fn": {
      const scan = (FN_RESULTS[node.name] as FnResult)[0];
      if (scan === "value") return scanKind(fnValues(node)[0] as ExprNode | ValueNode);
      return scan === "INTEGER" ? "NUMERIC" : scan;
    }
    case "scalar": {
      const first = node.query.kind === "sqlValues" ? node.query.rows[0]?.[0] : itemExpr(resultColumns(firstSelect(node.query).items)[0] as ColumnItemNode);
      return scanKind(first as ExprNode | ValueNode);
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
    case "cast":
      return node.type === "TEXT" || node.type === "BLOB" ? node.type : "NUMERIC";
    case "windowFn":
      return WINDOW_VALUE_FNS.has(node.name) ? scanKind(node.args[0] as ExprNode | ValueNode) : "NUMERIC";
    case "over":
      return scanKind(node.expr);
    case "bitNot":
      return "NUMERIC";
    case "concat":
    case "jsonExtract":
    case "currentTime":
      return "TEXT";
    case "simpleCase":
      return scanKind((node.branches[0] as SimpleCaseBranch).then);
  }
}

/** if(c1, v1, c2, v2, ..., else?) and iif(): the conditions sit at the even positions before the last argument. */
export function isConditionArg(name: FnName, index: number, count: number): boolean {
  return (name === "if" || name === "iif") && index % 2 === 0 && index < count - 1;
}

/** The value arguments of a call: all of them, or the branch values of if()/iif(). */
function fnValues(node: FnNode): (ExprNode | ValueNode)[] {
  return node.args.filter((_, i) => !isConditionArg(node.name, i, node.args.length)) as (ExprNode | ValueNode)[];
}

/** value: the scan of the first value argument. */
type FnScan = "TEXT" | "NUMERIC" | "INTEGER" | "BOOLEAN" | "BLOB" | "value";
/**
 * When a call gives NULL: args when any value argument is NULL, all when every one is, first when the first is, branch
 * without an else or with a nullable branch, always when the function also gives NULL by itself (domain errors, no row).
 */
type FnNulls = "args" | "all" | "first" | "branch" | "always" | "never";
type FnResult = readonly [FnScan, FnNulls];

/** Result scan and NULL rule of every function; dsl/sql-functions.ts gives the matching TypeScript result types. */
const FN_RESULTS: { readonly [K in FnName]: FnResult } = {
  lower: ["TEXT", "args"],
  upper: ["TEXT", "args"],
  trim: ["TEXT", "args"],
  length: ["INTEGER", "args"],
  substr: ["TEXT", "args"],
  replace: ["TEXT", "args"],
  abs: ["NUMERIC", "args"],
  round: ["NUMERIC", "args"],
  coalesce: ["value", "all"],
  nullif: ["value", "always"],
  date: ["TEXT", "always"],
  datetime: ["TEXT", "always"],
  strftime: ["TEXT", "always"],
  acos: ["NUMERIC", "always"],
  acosh: ["NUMERIC", "always"],
  asin: ["NUMERIC", "always"],
  asinh: ["NUMERIC", "args"],
  atan: ["NUMERIC", "args"],
  atan2: ["NUMERIC", "args"],
  atanh: ["NUMERIC", "always"],
  ceil: ["NUMERIC", "args"],
  ceiling: ["NUMERIC", "args"],
  changes: ["INTEGER", "never"],
  char: ["TEXT", "never"],
  concat: ["TEXT", "never"],
  concat_ws: ["TEXT", "first"],
  cos: ["NUMERIC", "args"],
  cosh: ["NUMERIC", "args"],
  degrees: ["NUMERIC", "args"],
  exp: ["NUMERIC", "args"],
  floor: ["NUMERIC", "args"],
  format: ["TEXT", "always"],
  glob: ["BOOLEAN", "args"],
  hex: ["TEXT", "never"],
  if: ["value", "branch"],
  ifnull: ["value", "all"],
  iif: ["value", "branch"],
  instr: ["INTEGER", "args"],
  last_insert_rowid: ["INTEGER", "never"],
  like: ["BOOLEAN", "args"],
  likelihood: ["value", "args"],
  likely: ["value", "args"],
  ln: ["NUMERIC", "always"],
  log: ["NUMERIC", "always"],
  log10: ["NUMERIC", "always"],
  log2: ["NUMERIC", "always"],
  ltrim: ["TEXT", "args"],
  max: ["value", "args"],
  min: ["value", "args"],
  mod: ["NUMERIC", "always"],
  octet_length: ["INTEGER", "args"],
  pi: ["NUMERIC", "never"],
  pow: ["NUMERIC", "always"],
  power: ["NUMERIC", "always"],
  printf: ["TEXT", "always"],
  quote: ["TEXT", "never"],
  radians: ["NUMERIC", "args"],
  random: ["INTEGER", "never"],
  randomblob: ["BLOB", "never"],
  rtrim: ["TEXT", "args"],
  sign: ["INTEGER", "args"],
  sin: ["NUMERIC", "args"],
  sinh: ["NUMERIC", "args"],
  soundex: ["TEXT", "never"],
  sqlite_compileoption_get: ["TEXT", "always"],
  sqlite_compileoption_used: ["BOOLEAN", "args"],
  sqlite_log: ["TEXT", "always"],
  sqlite_offset: ["INTEGER", "always"],
  sqlite_source_id: ["TEXT", "never"],
  sqlite_version: ["TEXT", "never"],
  sqrt: ["NUMERIC", "always"],
  substring: ["TEXT", "args"],
  subtype: ["INTEGER", "never"],
  tan: ["NUMERIC", "args"],
  tanh: ["NUMERIC", "args"],
  total_changes: ["INTEGER", "never"],
  trunc: ["NUMERIC", "args"],
  typeof: ["TEXT", "never"],
  unhex: ["BLOB", "always"],
  unicode: ["INTEGER", "always"],
  unistr: ["TEXT", "args"],
  unistr_quote: ["TEXT", "never"],
  unlikely: ["value", "args"],
  zeroblob: ["BLOB", "never"],
  time: ["TEXT", "always"],
  julianday: ["NUMERIC", "always"],
  // NUMERIC: the subsec modifier makes unixepoch() a real.
  unixepoch: ["NUMERIC", "always"],
  timediff: ["TEXT", "always"],
  current_date: ["TEXT", "never"],
  current_time: ["TEXT", "never"],
  current_timestamp: ["TEXT", "never"],
  json: ["TEXT", "args"],
  json_array: ["TEXT", "never"],
  json_array_insert: ["TEXT", "first"],
  json_array_length: ["INTEGER", "always"],
  json_error_position: ["INTEGER", "args"],
  json_extract: ["TEXT", "always"],
  json_insert: ["TEXT", "first"],
  json_object: ["TEXT", "never"],
  json_patch: ["TEXT", "args"],
  json_pretty: ["TEXT", "first"],
  json_quote: ["TEXT", "never"],
  json_remove: ["TEXT", "first"],
  json_replace: ["TEXT", "first"],
  json_set: ["TEXT", "first"],
  json_type: ["TEXT", "always"],
  json_valid: ["BOOLEAN", "args"],
  jsonb: ["BLOB", "args"],
  jsonb_array: ["BLOB", "never"],
  jsonb_array_insert: ["BLOB", "first"],
  jsonb_extract: ["BLOB", "always"],
  jsonb_insert: ["BLOB", "first"],
  jsonb_object: ["BLOB", "never"],
  jsonb_patch: ["BLOB", "args"],
  jsonb_remove: ["BLOB", "first"],
  jsonb_replace: ["BLOB", "first"],
  jsonb_set: ["BLOB", "first"],
  bm25: ["NUMERIC", "never"],
  // NULL for a NULL column value.
  highlight: ["TEXT", "always"],
  snippet: ["TEXT", "always"],
  // The fts5_api pointer, which SQL reads as NULL.
  fts5: ["TEXT", "always"],
  fts5_source_id: ["TEXT", "never"],
  // A BLOB tagged with its locale, which an FTS5 table with locale=1 reads.
  fts5_locale: ["BLOB", "always"],
  fts5_insttoken: ["TEXT", "args"],
  fts5_get_locale: ["TEXT", "always"],
  // Every geopoly function gives NULL for an argument that is not a polygon.
  geopoly_area: ["NUMERIC", "always"],
  geopoly_bbox: ["BLOB", "always"],
  geopoly_blob: ["BLOB", "always"],
  geopoly_ccw: ["BLOB", "always"],
  geopoly_contains_point: ["INTEGER", "always"],
  geopoly_debug: ["TEXT", "always"],
  geopoly_json: ["TEXT", "always"],
  geopoly_overlap: ["INTEGER", "always"],
  geopoly_regular: ["BLOB", "always"],
  geopoly_svg: ["TEXT", "always"],
  geopoly_within: ["INTEGER", "always"],
  geopoly_xform: ["BLOB", "always"],
  rtreecheck: ["TEXT", "never"],
  rtreedepth: ["INTEGER", "always"],
  rtreenode: ["TEXT", "always"],
};

/** Scan kind and NULL-ability of each aggregate apart from min/max, which take their argument's. */
const AGG_RESULTS: { readonly [K in Exclude<AggFn, "min" | "max">]: Slot } = {
  count: { type: "INTEGER", nullable: false },
  countDistinct: { type: "INTEGER", nullable: false },
  sum: { type: "NUMERIC", nullable: true },
  avg: { type: "NUMERIC", nullable: true },
  // NULL over an empty group.
  groupConcat: { type: "TEXT", nullable: true },
  stringAgg: { type: "TEXT", nullable: true },
  total: { type: "NUMERIC", nullable: false },
  jsonGroupArray: { type: "TEXT", nullable: false },
  jsonGroupObject: { type: "TEXT", nullable: false },
  jsonbGroupArray: { type: "TEXT", nullable: false, blob: true },
  jsonbGroupObject: { type: "TEXT", nullable: false, blob: true },
  // NULL over an empty group or one without a polygon.
  geopolyGroupBbox: { type: "TEXT", nullable: true, blob: true },
};

/** Functions that return one of several value arguments; the others return their first one (or NULL). */
const MERGED_VALUE_FNS: ReadonlySet<FnName> = new Set<FnName>(["if", "iif", "ifnull", "max", "min"]);

function fnSlot(node: FnNode, left: Set<string> | undefined): Slot {
  const [scan, nulls] = FN_RESULTS[node.name] as FnResult;
  const slots = slotsOf(fnValues(node), left);
  const anyNullable = slots.some((slot) => slot.nullable);
  const nullable =
    nulls === "always" ||
    (nulls === "args" && anyNullable) ||
    (nulls === "all" && slots.every((slot) => slot.nullable)) ||
    (nulls === "first" && slots[0]?.nullable === true) ||
    (nulls === "branch" && (node.args.length % 2 === 0 || anyNullable));
  if (scan === "BLOB") return { type: "TEXT", nullable, blob: true };
  if (scan !== "value") return { type: scan, nullable };
  const first = slots[0] as Slot;
  if (first.blob === true || !MERGED_VALUE_FNS.has(node.name)) return withNullable(first, nullable);
  // Values of one kind; integer-only values keep the integer slot, as CASE branches do.
  return { type: slots.find((slot) => slot.type !== "INTEGER")?.type ?? "INTEGER", nullable };
}

/** Window functions that return a value of their first argument; the others return counts or fractions. */
const WINDOW_VALUE_FNS: ReadonlySet<WindowFnName> = new Set<WindowFnName>(["lag", "lead", "first_value", "last_value", "nth_value"]);

/**
 * Scan slot of a selected expression: SQLite result type and whether it can be NULL. A BLOB column scans as the TEXT of its
 * hex() wrapping and is marked blob.
 */
export interface Slot {
  type: "TEXT" | "NUMERIC" | "INTEGER" | "BOOLEAN";
  nullable: boolean;
  blob?: true;
}

/** The slot with another NULL-ability; a BLOB slot stays one. */
function withNullable(slot: Slot, nullable: boolean): Slot {
  return slot.blob === true ? { type: slot.type, nullable, blob: true } : { type: slot.type, nullable };
}

function constantSlot(value: LiteralNode["value"]): Slot {
  const kind = constantKind(value);
  return kind === "BLOB" ? { type: "TEXT", nullable: false, blob: true } : { type: kind, nullable: value === null };
}

/**
 * The aliases outer joins null-extend: a LEFT or FULL JOIN its joined source, a RIGHT or FULL JOIN every alias declared before
 * it (scope, which grows with each join), also inside join groups.
 */
function addLeft(joins: readonly JoinNode[], scope: string[], left: Set<string>): void {
  for (const join of joins) {
    const joined = sourceAliases(join.table);
    if (join.kind === "right" || join.kind === "full") for (const alias of scope) left.add(alias);
    if (join.kind === "left" || join.kind === "full") for (const alias of joined) left.add(alias);
    addGroupLeft(join.table, left);
    scope.push(...joined);
  }
}

function addGroupLeft(source: TableSource, left: Set<string>): void {
  if (!("joins" in source)) return;
  addGroupLeft(source.from, left);
  addLeft(source.joins, sourceAliases(source.from), left);
}

/** undefined without a join: most selects have none and need no Set. */
function leftAliases(node: SqlSelectNode): Set<string> | undefined {
  const sources = fromSources(node);
  if (node.joins.length === 0 && !sources.some((source) => "joins" in source)) return undefined;
  const left = new Set<string>();
  for (const source of sources) addGroupLeft(source, left);
  addLeft(node.joins, sources.flatMap(sourceAliases), left);
  return left;
}

export function firstSelect(node: SqlSelectNode | SqlCompoundNode): SqlSelectNode {
  return node.kind === "sqlSelect" ? node : node.first;
}

/** SQLite result type and NULL-ability of an expression, following the storage table and aggregate/function NULL rules. */
function slotOf(node: ExprNode | ValueNode, left: Set<string> | undefined): Slot {
  switch (node.kind) {
    case "value":
    case "literal":
      return constantSlot(node.value);
    case "field": {
      const type = node.spec.sqlType === "NUMERIC" || node.spec.sqlType === "BOOLEAN" ? node.spec.sqlType : "TEXT";
      const nullable = !node.spec.notNull || left?.has(node.alias) === true;
      return node.spec.blob === true ? { type: "TEXT", nullable, blob: true } : { type, nullable };
    }
    case "agg":
      if (node.fn === "min" || node.fn === "max") return withNullable(slotOf(node.arg as ExprNode, left), true);
      return AGG_RESULTS[node.fn];
    case "fn":
      return fnSlot(node, left);
    case "scalar":
      return withNullable((querySlots(node.query)[0] as readonly [string, Slot])[1], true);
    case "raw":
      return { type: node.scan, nullable: true };
    case "arith":
      // Division and modulo by zero give NULL.
      return { type: "NUMERIC", nullable: node.op === "/" || node.op === "%" || slotOf(node.left, left).nullable || slotOf(node.right, left).nullable };
    case "neg":
      return { type: "NUMERIC", nullable: slotOf(node.operand, left).nullable };
    case "case":
    case "simpleCase": {
      const slots = slotsOf([...node.branches.map((branch) => branch.then), ...(node.else === undefined ? [] : [node.else])], left);
      // Branches share one kind (caseWhen enforces it); integer-only branches keep the integer slot.
      const type = slots.find((slot) => slot.type !== "INTEGER")?.type ?? "INTEGER";
      const nullable = node.else === undefined || slots.some((slot) => slot.nullable);
      const first = slots[0] as Slot;
      return first.blob === true ? withNullable(first, nullable) : { type, nullable };
    }
    case "collate":
      return slotOf(node.expr, left);
    case "unaryPlus":
      return slotOf(node.operand, left);
    case "cast": {
      const { nullable } = slotOf(node.expr, left);
      if (node.type === "BLOB") return { type: "TEXT", nullable, blob: true };
      return { type: node.type === "TEXT" ? "TEXT" : node.type === "INTEGER" ? "INTEGER" : "NUMERIC", nullable };
    }
    case "windowFn":
      // A value function reads another row of the frame, which may not exist. A numeric
      // lag/lead default can widen an integer scan (for example CAST(x AS INTEGER), default 0.5).
      if (WINDOW_VALUE_FNS.has(node.name)) {
        const value = slotOf(node.args[0] as ExprNode | ValueNode, left);
        const fallback = node.args[2];
        if ((node.name === "lag" || node.name === "lead") && value.type === "INTEGER" && fallback !== undefined && slotOf(fallback, left).type === "NUMERIC") {
          return { type: "NUMERIC", nullable: true };
        }
        return withNullable(value, true);
      }
      return node.name === "percent_rank" || node.name === "cume_dist" ? { type: "NUMERIC", nullable: false } : { type: "INTEGER", nullable: false };
    case "over":
      return slotOf(node.expr, left);
    case "bitNot":
      return { type: "NUMERIC", nullable: slotOf(node.operand, left).nullable };
    case "concat":
      return { type: "TEXT", nullable: slotsOf(node.operands, left).some((slot) => slot.nullable) };
    case "jsonExtract":
      // A path that selects nothing gives NULL.
      return { type: "TEXT", nullable: true };
    case "currentTime":
      return { type: "TEXT", nullable: false };
  }
}

function slotsOf(list: readonly (ExprNode | ValueNode)[], left: Set<string> | undefined): Slot[] {
  return list.map((arg) => slotOf(arg, left));
}

function selectSlots(node: SqlSelectNode): Slot[] {
  const left = leftAliases(node);
  return resultColumns(node.items).map((item) => slotOf(itemExpr(item), left));
}

const isNullLiteral = (cell: ExprNode | ValueNode) => cell.kind === "literal" && cell.value === null;

/** A VALUES column scans as its first non-NULL cell and is nullable when any cell is. */
function valuesSlots(node: SqlValuesNode): (readonly [key: string, slot: Slot])[] {
  return (node.rows[0] as readonly (ExprNode | ValueNode)[]).map((_, i) => {
    const cells = node.rows.map((row) => row[i] as ExprNode | ValueNode);
    const slots = slotsOf(cells, undefined);
    const typed = slots[cells.findIndex((cell) => !isNullLiteral(cell))] ?? (slots[0] as Slot);
    return [`column${i + 1}`, withNullable(typed, slots.some((slot) => slot.nullable))] as const;
  });
}

/** Output key and scan slot of each column of a query; a compound column is nullable when any member's is. */
export function querySlots(node: SqlQueryNode): (readonly [key: string, slot: Slot])[] {
  if (node.kind === "sqlValues") return valuesSlots(node);
  if (node.kind === "sqlSelect") {
    const left = leftAliases(node);
    return resultColumns(node.items).map((item) => [outputKey(item), slotOf(itemExpr(item), left)] as const);
  }
  const members = node.rest.map((m) => (m.query.kind === "sqlValues" ? valuesSlots(m.query).map(([, slot]) => slot) : selectSlots(m.query)));
  const keys = resultColumns(node.first.items).map(outputKey);
  return selectSlots(node.first).map((slot, i) => {
    const nullable = slot.nullable || members.some((slots) => slots[i]?.nullable === true);
    return [keys[i] as string, withNullable(slot, nullable)] as const;
  });
}

export function fnNode(name: FnName, args: FnNode["args"]): FnNode {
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

export function exprInTableNode(negated: boolean, expr: ExprNode, table: TableRef | TableFunctionRef): ExprInTableNode {
  return Object.freeze({ kind: "exprInTable", negated, expr, table });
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

export function compoundSortNode(key: string, direction: "asc" | "desc", nulls?: "first" | "last"): CompoundSortNode {
  return Object.freeze<CompoundSortNode>(nulls === undefined ? { key, direction } : { key, direction, nulls });
}

/** schema: set only for inSchema() tables, so other refs keep their shape. */
export function tableRef(name: string, alias: string, schema?: string): TableRef {
  return Object.freeze(schema === undefined ? { name, alias } : { name, alias, schema });
}

export function indexedRef(name: string, alias: string, indexedBy: string | null, schema?: string): TableRef {
  return Object.freeze(schema === undefined ? { name, alias, indexedBy } : { name, alias, schema, indexedBy });
}

export function joinGroupRef(from: TableSource, joins: readonly JoinNode[]): JoinGroupRef {
  return Object.freeze({ from, joins: Object.freeze([...joins]) });
}

export function starNode(alias: string | undefined, columns: readonly ColumnItemNode[]): StarNode {
  const frozen = Object.freeze([...columns]);
  return Object.freeze<StarNode>(alias === undefined ? { kind: "star", columns: frozen } : { kind: "star", alias, columns: frozen });
}

export function sqlValuesNode(rows: readonly (readonly (ExprNode | ValueNode)[])[]): SqlValuesNode {
  return Object.freeze({ kind: "sqlValues", rows: Object.freeze(rows.map((row) => Object.freeze([...row]))) });
}

export function derivedRef(alias: string, query: SqlQueryNode): TableRef {
  return Object.freeze({ name: alias, alias, query });
}

export function cteRef(name: string): CteRef {
  return Object.freeze({ name, alias: name, cte: true });
}

export function cteNode(
  name: string,
  query: SqlQueryNode,
  options: { readonly columns?: readonly string[] | undefined; readonly materialized?: boolean | undefined; readonly recursive?: true },
): CteNode {
  const node: { -readonly [K in keyof CteNode]: CteNode[K] } = { name, query };
  if (options.columns !== undefined) node.columns = Object.freeze([...options.columns]);
  if (options.materialized !== undefined) node.materialized = options.materialized;
  if (options.recursive === true) node.recursive = true;
  return Object.freeze(node);
}

export function withClause(ctes: readonly CteNode[]): WithClause {
  return Object.freeze({ recursive: ctes.some((cte) => cte.recursive === true), ctes: Object.freeze([...ctes]) });
}

export function jsonRowsRef(alias: string, json: string): JsonRowsRef {
  return Object.freeze({ name: "json_each", alias, json });
}

export function tableFunctionRef(name: TableFunctionName, alias: string, args: readonly (ExprNode | ValueNode)[]): TableFunctionRef {
  return Object.freeze({ name, alias, args: Object.freeze([...args]) });
}

export function joinNode(kind: JoinNode["kind"], table: TableSource, on: ConditionNode): JoinNode {
  return Object.freeze({ kind, table, on });
}

/** A NATURAL, USING or ON-less join: its on is the empty condition. */
export function constrainedJoinNode(kind: JoinNode["kind"], table: TableSource, constraint: JoinConstraint): JoinNode {
  const using = constraint.using === undefined ? {} : { using: Object.freeze([...constraint.using]) };
  return Object.freeze(Object.assign({ kind, table, on: EMPTY_NODE }, constraint, using));
}

export function compoundMember(all: boolean, query: CompoundMember["query"], op?: CompoundMember["op"]): CompoundMember {
  return Object.freeze<CompoundMember>(op === undefined ? { all, query } : { all, query, op });
}

const EMPTY_LIST: readonly never[] = Object.freeze([]);

/** Freezes and keeps the given item list; without from it is a select without FROM, sources are the FROM sources after from. */
export function sqlSelectNode(distinct: boolean, items: readonly SelectItemNode[], from?: TableSource, sources?: readonly TableSource[]): SqlSelectNode {
  if (from === undefined) {
    return Object.freeze({ kind: "sqlSelect", distinct, items: Object.freeze(items), joins: EMPTY_LIST, where: EMPTY_NODE, groupBy: EMPTY_LIST, having: EMPTY_NODE, orderBy: EMPTY_LIST });
  }
  const node: SqlSelectNode = {
    kind: "sqlSelect",
    distinct,
    items: Object.freeze(items),
    from,
    joins: EMPTY_LIST,
    where: EMPTY_NODE,
    groupBy: EMPTY_LIST,
    having: EMPTY_NODE,
    orderBy: EMPTY_LIST,
  };
  return Object.freeze(sources === undefined || sources.length === 0 ? node : Object.assign(node, { sources: Object.freeze([...sources]) }));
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
    joins: node.joins,
    where: node.where,
    groupBy: node.groupBy,
    having: node.having,
    orderBy: node.orderBy,
  };
  if (node.with !== undefined) copy.with = node.with;
  if (node.from !== undefined) copy.from = node.from;
  if (node.sources !== undefined) copy.sources = node.sources;
  if (node.limit !== undefined) copy.limit = node.limit;
  if (node.offset !== undefined) copy.offset = node.offset;
  if (node.limitExpr !== undefined) copy.limitExpr = node.limitExpr;
  if (node.offsetExpr !== undefined) copy.offsetExpr = node.offsetExpr;
  if (node.windows !== undefined) copy.windows = node.windows;
  return copy;
}

export function sqlCompoundNode(first: SqlSelectNode, rest: readonly CompoundMember[]): SqlCompoundNode {
  return Object.freeze({ kind: "sqlCompound", first, rest: Object.freeze([...rest]) });
}

export function writeTableRef(name: string, alias: string, kind: TableKind, schema?: string): WriteTableRef {
  return Object.freeze(schema === undefined ? { name, alias, kind } : { name, alias, kind, schema });
}

/** The RETURNING items as a select over the target table, whose result columns give their keys and scan slots. */
export function returningQuery(node: WriteNode): SqlSelectNode {
  return sqlSelectNode(false, node.returning ?? [], tableRef(node.table.name, node.table.alias));
}

/**
 * The first part of RETURNING items SQLite refuses: an aggregate or window call, or a column of a table other than the
 * target alias, outside subqueries. undefined when there is none.
 */
export function returningViolation(items: readonly SelectItemNode[], target: string): string | undefined {
  const visit = (value: unknown): string | undefined => {
    if (typeof value !== "object" || value === null) return undefined;
    const kind = (value as { readonly kind?: unknown }).kind;
    if (kind === "sqlSelect" || kind === "sqlCompound" || kind === "sqlValues") return undefined;
    if (kind === "agg") return "an aggregate";
    if (kind === "over" || kind === "windowFn") return "a window function";
    if (kind === "field" && (value as FieldNode).alias !== target) return `the column ${(value as FieldNode).alias}.${(value as FieldNode).name}`;
    for (const entry of Object.values(value)) {
      const found = visit(entry);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  for (const item of resultColumns(items)) {
    const found = visit(itemExpr(item));
    if (found !== undefined) return found;
  }
  return undefined;
}

export function setValue(column: string, value: ExprNode | ValueNode): SetValue {
  return Object.freeze([column, value] as const);
}

export function insertValuesNode(columns: readonly string[], cells: readonly (Scalar | ExprNode)[]): InsertValuesNode {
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
