import { PbQueryError, UnsafeWriteError } from "../ast/errors.js";
import { EMPTY_NODE, inScalars, type AndNode, type CompareOp, type ConditionNode, type FieldNode, type NotNode, type OrNode, type Scalar, type ValueNode } from "../ast/nodes.js";
import {
  copySelectNode,
  findParam,
  isParamNode,
  itemExpr,
  outputKey,
  querySlots,
  resultColumns,
  type AggFn,
  type CompoundMember,
  type ExprNode,
  type ExprSortNode,
  type InsertValuesNode,
  type FnName,
  type FnNode,
  isConditionArg,
  type JoinNode,
  type LiteralNode,
  type ParamNode,
  type RawNode,
  type IsOp,
  type RowNode,
  returningQuery,
  type SelectItemNode,
  type SetRowValue,
  type SetValue,
  type UpsertNode,
  type SqlCompoundNode,
  type SqlConditionNode,
  type SqlQueryNode,
  fromSources,
  sourceAliases,
  type ColumnItemNode,
  type Slot,
  type SqlValuesNode,
  type TableSource,
  type SqlSelectNode,
  type StatementKind,
  type WriteNode,
  type TableRef,
  type WriteTableRef,
  type WithClause,
  type AggNode,
  type FrameBound,
  type FrameExclude,
  type FrameNode,
  type WindowFnNode,
  type WindowNode,
} from "../ast/sql.js";
import type { SortNode } from "../ast/nodes.js";
import { hasExactJsonForm } from "../dsl/field.js";
import { createSelectStart, type CompiledSql, type SqlParams } from "../dsl/sql.js";
import { createWithCtes } from "../dsl/sql-with.js";
import { isAlwaysTrue } from "../dsl/conditions.js";
import { likePattern } from "./record.js";

const JOINS: Record<JoinNode["kind"], string> = { inner: "INNER JOIN", left: "LEFT JOIN", cross: "CROSS JOIN", right: "RIGHT JOIN", full: "FULL JOIN" };
const NATURAL_JOINS: Record<JoinNode["kind"], string> = {
  inner: "NATURAL JOIN",
  left: "NATURAL LEFT JOIN",
  cross: "NATURAL CROSS JOIN",
  right: "NATURAL RIGHT JOIN",
  full: "NATURAL FULL JOIN",
};

export interface CompiledJoin {
  kind: JoinNode["kind"];
  table: string;
  /** The rendered ON condition; "" for a NATURAL, USING or ON-less join. */
  on: string;
  natural?: true;
  using?: readonly string[];
}

function joinSql(join: CompiledJoin): string {
  const operator = `${join.natural === true ? NATURAL_JOINS[join.kind] : JOINS[join.kind]} ${join.table}`;
  if (join.using !== undefined) return `${operator} USING (${join.using.map((column) => `[[${column}]]`).join(", ")})`;
  return join.on === "" ? operator : `${operator} ON ${join.on}`;
}

/** Clause fragments of one select, shared by compileQuery and the dbx builder path. */
export interface CompiledSelectParts {
  distinct: boolean;
  select: string[];
  from: string;
  joins: CompiledJoin[];
  where: string;
  groupBy: string[];
  having: string;
  /** The WINDOW clause definitions, name AS (...). */
  window?: string[];
  orderBy: string[];
  /** A literal count, or the rendered SQL of a limit(expr)/offset(expr) expression. */
  limit?: number | string;
  offset?: number | string;
  params: SqlParams;
  /** The query contains sql`...` fragments, which run only through newQuery. */
  raw: boolean;
  /** The rendered WITH clause the select starts with. */
  with?: string;
}

/** Columns qualified with alias render as name (the stored table name). */
export interface OuterAlias {
  readonly alias: string;
  readonly name: string;
}

const OPERATORS: Record<CompareOp, string> = { eq: "=", ne: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" };
const AGGREGATES: Record<AggFn, string> = {
  count: "COUNT",
  countDistinct: "COUNT",
  sum: "SUM",
  min: "MIN",
  max: "MAX",
  avg: "AVG",
  groupConcat: "GROUP_CONCAT",
  stringAgg: "STRING_AGG",
  total: "TOTAL",
  jsonGroupArray: "JSON_GROUP_ARRAY",
  jsonGroupObject: "JSON_GROUP_OBJECT",
  jsonbGroupArray: "JSONB_GROUP_ARRAY",
  jsonbGroupObject: "JSONB_GROUP_OBJECT",
  geopolyGroupBbox: "GEOPOLY_GROUP_BBOX",
};
const IS_OPERATORS: Record<IsOp, string> = { is: "IS", isNot: "IS NOT", isDistinctFrom: "IS DISTINCT FROM", isNotDistinctFrom: "IS NOT DISTINCT FROM" };
const ALWAYS_TRUE = "1 = 1";
const ALWAYS_FALSE = "1 = 0";

/** schema.name for an inSchema() table, else the name. */
function qualifiedName(table: { readonly name: string; readonly schema?: string }): string {
  return table.schema === undefined ? table.name : `${table.schema}.${table.name}`;
}

/**
 * The inSchema() aliases of a scope: outer's, with the sources' own aliases set (a schema table named by its name) or
 * cleared (any other source of that alias shadows the outer one). outer itself when nothing changes.
 */
function scopeSchemas(
  outer: ReadonlyMap<string, string> | undefined,
  sources: readonly (TableSource | WriteTableRef)[],
): ReadonlyMap<string, string> | undefined {
  let map: Map<string, string> | undefined;
  const visit = (source: TableSource | WriteTableRef): void => {
    if ("joins" in source) {
      visit(source.from);
      for (const join of source.joins) visit(join.table);
      return;
    }
    const schema = "schema" in source && source.alias === source.name ? source.schema : undefined;
    if (schema === undefined && (map ?? outer)?.has(source.alias) !== true) return;
    map ??= new Map(outer);
    if (schema === undefined) map.delete(source.alias);
    else map.set(source.alias, schema);
  };
  for (const source of sources) visit(source);
  return map ?? outer;
}

function tableSql(table: TableRef, alias: string): string {
  const named = alias === table.name ? `{{${qualifiedName(table)}}}` : `{{${qualifiedName(table)}}} [[${alias}]]`;
  if (table.indexedBy === undefined) return named;
  return table.indexedBy === null ? `${named} NOT INDEXED` : `${named} INDEXED BY [[${table.indexedBy}]]`;
}

function limitClause(limit: number | string | undefined, offset: number | string | undefined): string[] {
  const clauses: string[] = [];
  if (limit !== undefined || offset !== undefined) clauses.push(`LIMIT ${limit ?? -1}`);
  if (offset !== undefined) clauses.push(`OFFSET ${offset}`);
  return clauses;
}

const EXCLUDES: Record<FrameExclude, string> = { noOthers: "NO OTHERS", currentRow: "CURRENT ROW", group: "GROUP", ties: "TIES" };

function boundSql(bound: FrameBound): string {
  switch (bound.kind) {
    case "unboundedPreceding":
      return "UNBOUNDED PRECEDING";
    case "currentRow":
      return "CURRENT ROW";
    case "unboundedFollowing":
      return "UNBOUNDED FOLLOWING";
    case "preceding":
      return `${bound.offset} PRECEDING`;
    case "following":
      return `${bound.offset} FOLLOWING`;
  }
}

function frameSql(frame: FrameNode): string {
  const extent = frame.end === undefined ? boundSql(frame.start) : `BETWEEN ${boundSql(frame.start)} AND ${boundSql(frame.end)}`;
  return `${frame.unit.toUpperCase()} ${extent}${frame.exclude === undefined ? "" : ` EXCLUDE ${EXCLUDES[frame.exclude]}`}`;
}

const COMPOUND_OPERATORS: Record<NonNullable<CompoundMember["op"]>, string> = { intersect: "INTERSECT", except: "EXCEPT" };

function sortSql(expression: string, direction: "asc" | "desc", nulls: "first" | "last" | undefined): string {
  const sorted = `${expression} ${direction === "desc" ? "DESC" : "ASC"}`;
  return nulls === undefined ? sorted : `${sorted} NULLS ${nulls === "first" ? "FIRST" : "LAST"}`;
}

export function selectSql(parts: CompiledSelectParts): string {
  const clauses = [`SELECT ${parts.distinct ? "DISTINCT " : ""}${parts.select.join(", ")}`];
  if (parts.with !== undefined) clauses.unshift(parts.with);
  if (parts.from !== "") clauses.push(`FROM ${parts.from}`);
  for (const join of parts.joins) clauses.push(joinSql(join));
  if (parts.where !== "") clauses.push(`WHERE ${parts.where}`);
  if (parts.groupBy.length > 0) clauses.push(`GROUP BY ${parts.groupBy.join(", ")}`);
  if (parts.having !== "") clauses.push(`HAVING ${parts.having}`);
  if (parts.window !== undefined) clauses.push(`WINDOW ${parts.window.join(", ")}`);
  if (parts.orderBy.length > 0) clauses.push(`ORDER BY ${parts.orderBy.join(", ")}`);
  clauses.push(...limitClause(parts.limit, parts.offset));
  return clauses.join(" ");
}

/** A slot as a prepared plan keeps it: copied, so the plan holds no node of the condition. */
export interface SlotSpec {
  readonly name: string;
  readonly slot: ParamNode["slot"];
  readonly values?: readonly Scalar[];
}

/** The slots one prepare-mode render met: their specs by first use and the placeholder each occurrence took. */
interface SlotState {
  readonly specs: SlotSpec[];
  readonly params: (readonly [name: string, slot: number])[];
}

/** One render of a condition with slots: the SQL text, the fixed parameters and where each slot value goes. */
export interface PreparedCondition {
  readonly sql: string;
  readonly fixed: readonly (readonly [name: string, value: Scalar])[];
  readonly slotParams: readonly (readonly [name: string, slot: number])[];
  readonly slots: readonly SlotSpec[];
}

function sameValues(a: readonly Scalar[] | undefined, b: readonly Scalar[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function unboundSlot(node: ParamNode): PbQueryError {
  return new PbQueryError(`param() slot ${node.name} has no value: slot conditions compile only through prepareDbxExp()`);
}

/**
 * The condition the literal builders make from the same calls: an or() with an always-true branch and a notIn([]) are the
 * empty condition, which and() drops and not() keeps. undefined stands for the empty condition; node itself when nothing folds.
 */
function literalShape(node: SqlConditionNode): SqlConditionNode | undefined {
  switch (node.kind) {
    case "empty":
      return undefined;
    case "exprIn":
      return node.negated && node.values.length === 0 ? undefined : node;
    case "rowIn":
      return node.negated && node.rows.length === 0 ? undefined : node;
    case "or": {
      const branches: ConditionNode[] = [];
      for (const branch of node.conditions) {
        const kept = literalShape(branch);
        if (kept === undefined) return undefined;
        branches.push(kept as ConditionNode);
      }
      if (branches.every((branch, i) => branch === node.conditions[i])) return node;
      const or: OrNode = { kind: "or", conditions: Object.freeze(branches) };
      return Object.freeze(or);
    }
    case "and": {
      const branches: ConditionNode[] = [];
      for (const branch of node.conditions) {
        const kept = literalShape(branch);
        if (kept !== undefined) branches.push(kept as ConditionNode);
      }
      if (branches.length === node.conditions.length && branches.every((branch, i) => branch === node.conditions[i])) return node;
      if (branches.length <= 1) return branches[0];
      const and: AndNode = { kind: "and", conditions: Object.freeze(branches) };
      return Object.freeze(and);
    }
    case "not": {
      const kept = literalShape(node.condition);
      if (kept === node.condition) return node;
      const not: NotNode = { kind: "not", condition: (kept ?? EMPTY_NODE) as ConditionNode };
      return Object.freeze(not);
    }
    default:
      return node;
  }
}

/** Every alias and table name a condition declares or references, subqueries included. */
function namesIn(scope: unknown): ReadonlySet<string> {
  const names = new Set<string>();
  const seen = new Set<object>();
  const collect = (value: unknown): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    for (const [key, entry] of Object.entries(value)) {
      if ((key === "alias" || key === "name") && typeof entry === "string") names.add(entry);
      else collect(entry);
    }
  };
  collect(scope);
  return names;
}

function hexOf(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += ((bytes[i] as number) < 16 ? "0" : "") + (bytes[i] as number).toString(16).toUpperCase();
  return hex;
}

/**
 * The SQL text of a literal node, for the places SQLite refuses parameters: numbers only finite and exact, booleans as
 * 1/0, strings single-quoted with doubled quotes, bytes as X'hex'. Nothing a literal holds becomes a parameter.
 */
export function serializeLiteral(node: LiteralNode): string {
  const { value } = node;
  if (value === null) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  if (value instanceof Uint8Array) return `X'${hexOf(value)}'`;
  if (typeof value === "number" && hasExactJsonForm(value)) return String(value);
  throw new PbQueryError(`literal value ${String(value)} has no exact SQL form`);
}

/** A BLOB result column as the hex text the adapter decodes; a nullable one keeps SQL NULL apart from a zero-length BLOB. */
function hexColumn(expression: string, nullable: boolean): string {
  return nullable ? `CASE WHEN ${expression} IS NULL THEN NULL ELSE hex(${expression}) END` : `hex(${expression})`;
}

/** Names and placeholders of the first unprefixed parameters: constant text, so compiling does not rebuild it per value. */
const PARAM_NAMES = Array.from({ length: 256 }, (_, i) => `p${i}`);
const PLACEHOLDERS = PARAM_NAMES.map((name) => `{:${name}}`);

/**
 * One compile call: a single parameter namespace shared by the query and all of its subqueries. A prefix names the
 * parameters <prefix>_pN, for expressions that share one native query with other bound expressions.
 * A class, because closures over the state would be allocated again for every query. The fields are only declared: the
 * es2015 bundles lower a class field to a defineProperty call.
 */
class Renderer {
  declare readonly params: SqlParams;
  declare raw: boolean;
  declare private next: number;
  declare private readonly prefix: string | undefined;
  /** The outer alias is not visible inside a subquery that declares the same alias itself. */
  declare private rename: OuterAlias | undefined;
  /**
   * A subquery table that declares the stored name of the renamed outer alias would capture the outer columns, so it
   * gets a fresh alias for the duration of its scope.
   */
  declare private shadowed: ReadonlyMap<string, string> | undefined;
  declare private fresh: number;
  /** Generated aliases must not equal any alias or table name the condition itself declares or references. */
  declare private readonly taken: ReadonlySet<string> | undefined;
  /** Prepare mode only: slots take placeholders instead of failing. */
  declare private readonly slots: SlotState | undefined;
  /** The CTE names the enclosing WITH clauses declare for the part being rendered. */
  declare private ctes: readonly string[] | undefined;
  /** The window names the select being rendered defines with window(); a subquery sees only its own. */
  declare private windows: readonly string[] | undefined;
  /** compileDdlExpression(): columns render without their table and binding a value throws. */
  declare ddl: boolean;
  /** The inSchema() sources in scope by alias, whose columns render schema.name.column. */
  declare schemas: ReadonlyMap<string, string> | undefined;

  constructor(prefix?: string, outer?: OuterAlias, scope?: SqlConditionNode, prepare = false) {
    this.params = {};
    this.raw = false;
    this.next = 0;
    this.prefix = prefix;
    this.rename = outer;
    this.shadowed = undefined;
    this.fresh = 0;
    this.taken = outer === undefined ? undefined : namesIn(scope);
    this.slots = prepare ? { specs: [], params: [] } : undefined;
    this.ctes = undefined;
    this.windows = undefined;
    this.ddl = false;
    this.schemas = undefined;
  }

  /**
   * WITH [RECURSIVE] name[(columns)] AS [[NOT] MATERIALIZED] (query), ...: each CTE body sees the CTEs before it, a
   * recursive one also itself. Afterwards every CTE of the clause is visible; the caller restores the outer names.
   */
  private withSql(clause: WithClause): string {
    const visible = [...(this.ctes ?? [])];
    const ctes = clause.ctes.map((cte) => {
      this.ctes = cte.recursive === true ? [...visible, cte.name] : [...visible];
      const body = this.query(cte.query);
      visible.push(cte.name);
      const columns = cte.columns === undefined ? "" : ` (${cte.columns.map((column) => `[[${column}]]`).join(", ")})`;
      const materialized = cte.materialized === undefined ? "" : cte.materialized ? "MATERIALIZED " : "NOT MATERIALIZED ";
      return `[[${cte.name}]]${columns} AS ${materialized}(${body})`;
    });
    this.ctes = visible;
    return `WITH ${clause.recursive ? "RECURSIVE " : ""}${ctes.join(", ")}`;
  }

  /** The text render gives, prefixed by the WITH clause whose CTEs it sees. */
  withCtes(clause: WithClause | undefined, render: () => string): string {
    if (clause === undefined) return render();
    const outer = this.ctes;
    const prefix = this.withSql(clause);
    const text = render();
    this.ctes = outer;
    return `${prefix} ${text}`;
  }

  private freshAlias(name: string): string {
    let candidate = `${name}__scope${this.fresh++}`;
    while (this.taken?.has(candidate)) candidate = `${name}__scope${this.fresh++}`;
    return candidate;
  }

  private aliasName(alias: string): string {
    const own = this.shadowed?.get(alias);
    if (own !== undefined) return own;
    return this.rename !== undefined && alias === this.rename.alias ? this.rename.name : alias;
  }

  private column(field: FieldNode): string {
    if (field.recordPath === true) throw new PbQueryError(`${field.name} is a path() or via() field: a Record API filter name, not an SQL column`);
    if (this.ddl) return `[[${field.name}]]`;
    const alias = this.aliasName(field.alias);
    const schema = alias === field.alias ? this.schemas?.get(alias) : undefined;
    return schema === undefined ? `[[${alias}.${field.name}]]` : `[[${schema}.${alias}.${field.name}]]`;
  }

  private paramName(index: number): string {
    return this.prefix === undefined ? `p${index}` : `${this.prefix}_p${index}`;
  }

  private bind(value: Scalar): string {
    if (this.ddl) throw new PbQueryError("A DDL expression cannot bind values: SQLite stores it as text, so write values with literal()");
    const index = this.next++;
    if (this.prefix === undefined && index < PARAM_NAMES.length) {
      this.params[PARAM_NAMES[index] as string] = value;
      return PLACEHOLDERS[index] as string;
    }
    const name = this.paramName(index);
    this.params[name] = value;
    return `{:${name}}`;
  }

  /** The index of the slot's spec; one name must keep one kind and one list of allowed values. */
  private declareSlot(state: SlotState, node: SlotSpec): number {
    const index = state.specs.findIndex((spec) => spec.name === node.name);
    if (index === -1) {
      const values = node.values === undefined ? undefined : Object.freeze([...node.values]);
      state.specs.push(Object.freeze(values === undefined ? { name: node.name, slot: node.slot } : { name: node.name, slot: node.slot, values }));
      return state.specs.length - 1;
    }
    const spec = state.specs[index] as SlotSpec;
    if (spec.slot !== node.slot || !sameValues(spec.values, node.values)) {
      throw new PbQueryError(`param() slot ${node.name} is used with different kinds or allowed values`);
    }
    return index;
  }

  /** Placeholder of one slot occurrence: the next parameter name, filled by bind() and never written to params here. */
  private slot(node: ParamNode): string {
    if (this.slots === undefined) throw unboundSlot(node);
    const slot = this.declareSlot(this.slots, node);
    const name = this.paramName(this.next++);
    this.slots.params.push(Object.freeze([name, slot] as const));
    return `{:${name}}`;
  }

  /**
   * Slots below an operand that an empty list drops from the SQL: declared, so bind() still requires and checks them, but
   * given no placeholder, so the text and parameters equal the literal compile. They are found by rendering the operand
   * on a scratch renderer whose text and parameters are discarded.
   */
  private declareDropped(first: ParamNode, operand: ExprNode): void {
    if (this.slots === undefined) throw unboundSlot(first);
    this.declareFrom((scratch) => scratch.expression(operand));
  }

  private declareFrom(render: (scratch: Renderer) => unknown): void {
    const scratch = new Renderer(this.prefix, undefined, undefined, true);
    render(scratch);
    for (const spec of (scratch.slots as SlotState).specs) this.declareSlot(this.slots as SlotState, spec);
  }

  /**
   * A condition where rendering enters one. In prepare mode it takes the shape the literal builders give it, so the text,
   * parameters and placeholder numbers equal the literal compile; every slot of the original is declared first, in order.
   */
  enter(condition: SqlConditionNode): SqlConditionNode {
    if (this.slots === undefined) return condition;
    const shaped = literalShape(condition);
    if (shaped === condition) return condition;
    this.declareFrom((scratch) => scratch.render(condition));
    return shaped ?? EMPTY_NODE;
  }

  /** The text, fixed parameters and slot placements of a prepare-mode render. */
  prepared(sql: string): PreparedCondition {
    const slots = this.slots as SlotState;
    return Object.freeze({
      sql,
      fixed: Object.freeze(Object.entries(this.params).map((entry) => Object.freeze(entry))),
      slotParams: Object.freeze([...slots.params]),
      slots: Object.freeze([...slots.specs]),
    });
  }

  bindList(values: readonly (Scalar | ParamNode)[]): string {
    const { params, next: from } = this;
    if (this.prefix !== undefined || from + values.length > PARAM_NAMES.length) {
      return values.map((value) => (isParamNode(value) ? this.expression(value) : this.bind(value))).join(", ");
    }
    for (let i = 0; i < values.length; i++) {
      const value = values[i] as Scalar | ParamNode;
      if (isParamNode(value)) throw unboundSlot(value);
      params[PARAM_NAMES[from + i] as string] = value;
    }
    this.next += values.length;
    return PLACEHOLDERS.slice(from, this.next).join(", ");
  }

  private renderRaw(node: RawNode): string {
    this.raw = true;
    const rendered = node.strings
      .map((text, i) => {
        if (i === node.strings.length - 1) return text;
        const value = node.values[i] as RawNode["values"][number];
        switch (value.kind) {
          case "value":
            return text + this.bind(value.value);
          case "table":
            return text + (this.aliasName(value.alias) === value.name ? `{{${value.name}}}` : `[[${this.aliasName(value.alias)}]]`);
          case "field":
          case "agg":
          case "fn":
          case "scalar":
          case "raw":
          case "arith":
          case "neg":
          case "case":
          case "collate":
          case "unaryPlus":
          case "literal":
          case "cast":
          case "windowFn":
          case "over":
          case "bitNot":
          case "concat":
          case "jsonExtract":
          case "simpleCase":
          case "currentTime":
            return text + this.expression(value);
          default:
            return `${text}(${this.render(this.enter(value))})`;
        }
      })
      .join("");
    return `(${rendered})`;
  }

  private fnCall(name: FnName, args: FnNode["args"]): string {
    const rendered = args.map((arg, i) => {
      if (isConditionArg(name, i, args.length)) return this.render(this.enter(arg as SqlConditionNode));
      const text = this.expression(arg as ExprNode | ValueNode);
      // SQLite takes only a floating-point literal as the probability of likelihood().
      return name === "likelihood" && i === 1 && !/[.eE]/.test(text) ? `${text}.0` : text;
    });
    // CURRENT_DATE, CURRENT_TIME and CURRENT_TIMESTAMP are keywords; quoted, they name the functions.
    const callee = name.startsWith("current_") ? `"${name}"` : name.toUpperCase();
    return `${callee}(${rendered.join(", ")})`;
  }

  expression(node: ExprNode | ValueNode | ParamNode): string {
    switch (node.kind) {
      case "value":
        return this.bind(node.value);
      case "param":
        return this.slot(node);
      case "field":
        return this.column(node);
      case "agg":
        return this.aggregate(node);
      case "fn":
        return this.fnCall(node.name, node.args);
      case "scalar":
        return `(${this.query(node.query)})`;
      case "raw":
        return this.renderRaw(node);
      case "arith":
        return `(${this.expression(node.left)} ${node.op} ${this.expression(node.right)})`;
      case "neg":
        return `(-${this.expression(node.operand)})`;
      case "case": {
        const branches = node.branches.map((branch) => `WHEN ${this.render(this.enter(branch.when))} THEN ${this.expression(branch.then)}`);
        return `(CASE ${branches.join(" ")}${node.else === undefined ? "" : ` ELSE ${this.expression(node.else)}`} END)`;
      }
      case "collate":
        return `(${this.expression(node.expr)} COLLATE ${node.collation})`;
      case "unaryPlus":
        return `(+${this.expression(node.operand)})`;
      case "literal":
        return serializeLiteral(node);
      case "cast":
        return `CAST(${this.expression(node.expr)} AS ${node.type})`;
      case "windowFn":
        throw new PbQueryError(`${node.name}() is a window function: call over() on it`);
      case "over":
        return `${node.expr.kind === "agg" ? this.aggregate(node.expr) : this.windowCall(node.expr)} OVER ${this.over(node.window)}`;
      case "bitNot":
        return `(~${this.expression(node.operand)})`;
      case "concat":
        return `(${node.operands.map((operand) => this.expression(operand)).join(" || ")})`;
      case "jsonExtract":
        return `(${this.expression(node.expr)} ${node.op} ${this.expression(node.path)})`;
      case "simpleCase": {
        const branches = node.branches.map((branch) => `WHEN ${this.expression(branch.when)} THEN ${this.expression(branch.then)}`);
        return `(CASE ${this.expression(node.operand)} ${branches.join(" ")}${node.else === undefined ? "" : ` ELSE ${this.expression(node.else)}`} END)`;
      }
      case "currentTime":
        return node.keyword;
    }
  }

  row(node: RowNode): string {
    return `(${node.values.map((value) => this.expression(value)).join(", ")})`;
  }

  /** fn([DISTINCT] arg [ORDER BY ...]) [FILTER (WHERE ...)]; count() without an argument is COUNT(*). */
  private aggregate(node: AggNode): string {
    const distinct = node.fn === "countDistinct" || node.distinct === true ? "DISTINCT " : "";
    const orderBy = node.orderBy === undefined ? "" : ` ORDER BY ${this.sorts(node.orderBy).join(", ")}`;
    const extra = node.extra === undefined ? "" : node.extra.map((arg) => `, ${this.expression(arg)}`).join("");
    const call = node.arg === undefined ? "COUNT(*)" : `${AGGREGATES[node.fn]}(${distinct}${this.expression(node.arg)}${extra}${orderBy})`;
    return node.filter === undefined ? call : `${call} FILTER (WHERE ${this.render(this.enter(node.filter))})`;
  }

  private windowCall(node: WindowFnNode): string {
    return `${node.name.toUpperCase()}(${node.args.map((arg) => this.expression(arg)).join(", ")})`;
  }

  private over(window: WindowNode | string): string {
    if (typeof window !== "string") return `(${this.windowSql(window)})`;
    if (this.windows?.includes(window) !== true) throw new PbQueryError(`over("${window}"): the select defines no window ${window}; add it with window()`);
    return `[[${window}]]`;
  }

  private windowSql(window: WindowNode): string {
    const parts: string[] = [];
    if (window.base !== undefined) {
      if (this.windows?.includes(window.base) !== true) {
        throw new PbQueryError(`windowSpec("${window.base}"): the select defines no window ${window.base}; add it with window()`);
      }
      parts.push(`[[${window.base}]]`);
    }
    if (window.partitionBy.length > 0) parts.push(`PARTITION BY ${window.partitionBy.map((expr) => this.expression(expr)).join(", ")}`);
    if (window.orderBy.length > 0) parts.push(`ORDER BY ${this.sorts(window.orderBy).join(", ")}`);
    if (window.frame !== undefined) parts.push(frameSql(window.frame));
    return parts.join(" ");
  }

  private sorts(sorts: readonly SortNode[]): string[] {
    return sorts.map((sort) => {
      const sortNode = sort as unknown as ExprSortNode;
      return sortSql(this.expression(sortNode.expr), sortNode.direction, sortNode.nulls);
    });
  }

  render(condition: SqlConditionNode): string {
    switch (condition.kind) {
      case "empty":
        return ALWAYS_TRUE;
      case "compare":
      case "exprCompare":
        return `${this.expression(condition.left)} ${OPERATORS[condition.op]} ${this.expression(condition.right)}`;
      case "in":
        if (inScalars(condition).length === 0) return condition.negated ? ALWAYS_TRUE : ALWAYS_FALSE;
        return `${this.column(condition.field)} ${condition.negated ? "NOT IN" : "IN"} (${this.bindList(inScalars(condition))})`;
      case "inQuery":
        return `${this.column(condition.field)} ${condition.negated ? "NOT IN" : "IN"} (${this.query(condition.query)})`;
      case "inJson":
        return `${this.column(condition.field)} ${condition.negated ? "NOT IN" : "IN"} (SELECT value FROM json_each(${this.bind(condition.json)}))`;
      case "exprIn":
        if (condition.values.length === 0) {
          const slot = findParam(condition.expr);
          if (slot !== undefined) this.declareDropped(slot, condition.expr);
          return condition.negated ? ALWAYS_TRUE : ALWAYS_FALSE;
        }
        return `${this.expression(condition.expr)} ${condition.negated ? "NOT IN" : "IN"} (${this.bindList(condition.values)})`;
      case "exprInQuery":
        return `${this.expression(condition.expr)} ${condition.negated ? "NOT IN" : "IN"} (${this.query(condition.query)})`;
      case "exprInTable": {
        const table = condition.table;
        const operand = "args" in table ? `${table.name}(${table.args.map((arg) => this.expression(arg)).join(", ")})` : `{{${qualifiedName(table)}}}`;
        return `${this.expression(condition.expr)} ${condition.negated ? "NOT IN" : "IN"} ${operand}`;
      }
      case "between":
        return `${this.expression(condition.expr)} ${condition.negated ? "NOT BETWEEN" : "BETWEEN"} ${this.expression(condition.low)} AND ${this.expression(condition.high)}`;
      case "glob":
        return `${this.expression(condition.expr)} ${condition.negated ? "NOT GLOB" : "GLOB"} ${this.expression(condition.pattern)}`;
      case "match":
        return `[[${this.aliasName(condition.alias)}.${condition.column}]] MATCH ${this.expression(condition.query)}`;
      case "exists":
        return `${condition.negated ? "NOT EXISTS" : "EXISTS"} (${this.query(condition.query)})`;
      case "exprIs":
        return `${this.expression(condition.left)} ${IS_OPERATORS[condition.op]} ${this.expression(condition.right)}`;
      case "exprLike": {
        const like = `${this.expression(condition.expr)} ${condition.negated ? "NOT LIKE" : "LIKE"} ${this.expression(condition.pattern)}`;
        return condition.escape === undefined ? like : `${like} ESCAPE ${this.expression(condition.escape)}`;
      }
      case "rowCompare":
        return `${this.row(condition.left)} ${OPERATORS[condition.op]} ${this.row(condition.right)}`;
      case "rowIn": {
        const operator = condition.negated ? "NOT IN" : "IN";
        if (condition.rows.length > 0) return `${this.row(condition.row)} ${operator} (VALUES ${condition.rows.map((row) => this.row(row)).join(", ")})`;
        const slot = findParam(condition.row);
        if (slot !== undefined) {
          if (this.slots === undefined) throw unboundSlot(slot);
          this.declareFrom((scratch) => scratch.row(condition.row));
        }
        return condition.negated ? ALWAYS_TRUE : ALWAYS_FALSE;
      }
      case "rowInQuery":
        return `${this.row(condition.row)} ${condition.negated ? "NOT IN" : "IN"} (${this.query(condition.query)})`;
      case "like":
        return `${this.column(condition.field)} LIKE ${this.bind(likePattern(condition.value.value, condition.mode))} ESCAPE '\\'`;
      case "isNull":
        return `${this.column(condition.field)} ${condition.negated ? "IS NOT NULL" : "IS NULL"}`;
      case "exprIsNull":
        return `${this.expression(condition.expr)} ${condition.negated ? "IS NOT NULL" : "IS NULL"}`;
      case "raw":
        return this.renderRaw(condition);
      case "and":
      case "or":
        return condition.conditions
          .map((c) => (c.kind === "and" || c.kind === "or" ? `(${this.render(c)})` : this.render(c)))
          .join(condition.kind === "and" ? " AND " : " OR ");
      case "not":
        return `NOT (${this.render(condition.condition)})`;
      case "isEmpty":
      case "element":
        throw new PbQueryError(`${condition.kind} conditions are Record API filters; SQL queries use isNull/isNotNull and IN`);
      default:
        // Record-only nodes only reach here through a cast.
        throw new PbQueryError(`${(condition as { kind: string }).kind} conditions are Record API filters and cannot be used in SQL`);
    }
  }

  source(table: TableSource): string {
    if ("joins" in table) {
      const joins = table.joins.map((join) => joinSql(this.join(join)));
      return `(${this.source(table.from)} ${joins.join(" ")})`;
    }
    const alias = this.aliasName(table.alias);
    if ("args" in table) return `${table.name}(${table.args.map((arg) => this.expression(arg)).join(", ")}) [[${alias}]]`;
    if ("json" in table) return `json_each(${this.bind(table.json)}) [[${alias}]]`;
    if ("cte" in table) {
      if (this.ctes?.includes(table.name) !== true) {
        throw new PbQueryError(`CTE ${table.name} is not declared here: start the query from withCtes(...) with it, after the CTEs it reads`);
      }
      return alias === table.name ? `[[${table.name}]]` : `[[${table.name}]] [[${alias}]]`;
    }
    return table.query === undefined ? tableSql(table, alias) : `(${this.query(table.query)}) [[${alias}]]`;
  }

  /** RETURNING items: a select list over the target, BLOB columns wrapped in hex(); * stays * unless a column needs either. */
  returning(items: readonly SelectItemNode[], slots: readonly Slot[], positional: boolean, table: WriteTableRef): string {
    // SQLite resolves RETURNING columns by the table name, not by the target's AS alias or schema.
    const outer = this.rename;
    const outerSchemas = this.schemas;
    if (table.alias !== table.name) this.rename = { alias: table.alias, name: table.name };
    this.schemas = undefined;
    try {
      return this.returningItems(items, slots, positional);
    } finally {
      this.rename = outer;
      this.schemas = outerSchemas;
    }
  }

  private returningItems(items: readonly SelectItemNode[], slots: readonly Slot[], positional: boolean): string {
    const out: string[] = [];
    let index = 0;
    for (const item of items) {
      const columns = item.kind === "star" ? item.columns : [item];
      if (item.kind === "star" && item.alias === undefined && !positional && !slots.slice(index, index + columns.length).some((slot) => slot.blob === true)) {
        out.push("*");
        index += columns.length;
        continue;
      }
      for (const column of columns) {
        const expression = this.expression(itemExpr(column));
        const slot = slots[index];
        out.push(`${slot?.blob === true ? hexColumn(expression, slot.nullable) : expression} AS [[${positional ? `c${index}` : outputKey(column)}]]`);
        index++;
      }
    }
    return out.join(", ");
  }

  /** The joined source binds before its ON condition. */
  private join(join: JoinNode): CompiledJoin {
    const table = this.source(join.table);
    if (join.using !== undefined) return { kind: join.kind, table, on: "", using: join.using };
    if (join.natural === true) return { kind: join.kind, table, on: "", natural: true };
    return { kind: join.kind, table, on: join.withoutOn === true ? "" : this.render(this.enter(join.on)) };
  }

  /**
   * positional names the output columns c0, c1, ... instead of their keys; only the outermost executed select uses it.
   * slots, given for the result columns of the executed statement only, wrap its BLOB columns in hex().
   */
  parts(node: SqlSelectNode, positional = false, slots?: readonly Slot[]): CompiledSelectParts {
    if (node.with === undefined) return this.renamedParts(node, positional, slots);
    const outer = this.ctes;
    const prefix = this.withSql(node.with);
    const parts = this.renamedParts(node, positional, slots);
    this.ctes = outer;
    parts.with = prefix;
    return parts;
  }

  private renamedParts(node: SqlSelectNode, positional: boolean, slots: readonly Slot[] | undefined): CompiledSelectParts {
    if (this.rename === undefined) return this.scopedParts(node, positional, slots);
    const outerRename = this.rename;
    const outerShadowed = this.shadowed;
    const declared = [...fromSources(node), ...node.joins.map((join) => join.table)].flatMap(sourceAliases);
    if (declared.includes(outerRename.alias)) this.rename = undefined;
    if (this.rename !== undefined && declared.includes(outerRename.name)) {
      this.shadowed = new Map([...(outerShadowed ?? []), [outerRename.name, this.freshAlias(outerRename.name)]]);
    }
    try {
      return this.scopedParts(node, positional, slots);
    } finally {
      this.rename = outerRename;
      this.shadowed = outerShadowed;
    }
  }

  private scopedParts(node: SqlSelectNode, positional: boolean, slots: readonly Slot[] | undefined): CompiledSelectParts {
    const outerWindows = this.windows;
    this.windows = node.windows?.map(([name]) => name);
    const outerSchemas = this.schemas;
    this.schemas = scopeSchemas(outerSchemas, [...fromSources(node), ...node.joins.map((join) => join.table)]);
    const column = (item: ColumnItemNode, i: number) => {
      const expression = this.expression(itemExpr(item));
      const slot = slots?.[i];
      const value = slot?.blob === true ? hexColumn(expression, slot.nullable) : expression;
      return `${value} AS [[${positional ? `c${i}` : outputKey(item)}]]`;
    };
    // A star renders as * or alias.* unless one of its columns needs a positional name or hex(): then as its columns.
    const select: string[] = [];
    let index = 0;
    for (const item of node.items) {
      if (item.kind !== "star") {
        select.push(column(item, index++));
        continue;
      }
      const covered = slots?.slice(index, index + item.columns.length) ?? [];
      if (positional || covered.some((slot) => slot.blob === true)) {
        for (const field of item.columns) select.push(column(field, index++));
        continue;
      }
      select.push(item.alias === undefined ? "*" : `[[${this.aliasName(item.alias)}]].*`);
      index += item.columns.length;
    }
    const joins = node.joins.map((join) => this.join(join));
    const whereNode = this.enter(node.where);
    const where = whereNode.kind === "empty" ? "" : this.render(whereNode);
    const groupBy = node.groupBy.map((expr) => this.expression(expr));
    const havingNode = this.enter(node.having);
    const having = havingNode.kind === "empty" ? "" : this.render(havingNode);
    const window = node.windows?.map(([name, spec]) => `[[${name}]] AS (${this.windowSql(spec)})`);
    const orderBy = this.sorts(node.orderBy);
    // The FROM sources bind after every other clause, and raw is read after them. No object spread: see patchNode().
    const from = fromSources(node)
      .map((source) => this.source(source))
      .join(", ");
    const compiled: CompiledSelectParts = { distinct: node.distinct, select, from, joins, where, groupBy, having, orderBy, params: this.params, raw: this.raw };
    const limit = this.paging(node.limit, node.limitExpr);
    const offset = this.paging(node.offset, node.offsetExpr);
    if (limit !== undefined) compiled.limit = limit;
    if (offset !== undefined) compiled.offset = offset;
    if (window !== undefined) compiled.window = window;
    this.windows = outerWindows;
    this.schemas = outerSchemas;
    return compiled;
  }

  private paging(count: number | undefined, expression: ExprNode | undefined): number | string | undefined {
    return expression === undefined ? count : this.expression(expression);
  }

  // SQLite rejects ORDER BY/LIMIT on compound members, so such members are wrapped as derived tables.
  /** trailing: the last member of a compound with ORDER BY or LIMIT, which SQLite does not accept after a bare VALUES. */
  private member(node: SqlSelectNode | SqlValuesNode, positional = false, slots?: readonly Slot[], trailing = false): string {
    // A later member's own WITH clause cannot follow a compound operator, so the member reads it inside a subquery.
    if (node.with !== undefined) return `SELECT * FROM (${this.query(node, positional, slots)})`;
    if (node.kind === "sqlValues") {
      const values = this.values(node, slots);
      return trailing && values.startsWith("VALUES") ? `SELECT * FROM (${values})` : values;
    }
    const text = selectSql(this.parts(node, positional, slots));
    const paged = node.limit !== undefined || node.offset !== undefined || node.limitExpr !== undefined || node.offsetExpr !== undefined;
    return node.orderBy.length > 0 || paged ? `SELECT * FROM (${text})` : text;
  }

  /** The first member's WITH clause starts the compound, so every member and the final ORDER BY see its CTEs. */
  private compound(node: SqlCompoundNode, positional: boolean, slots: readonly Slot[] | undefined): string {
    const clause = node.first.with;
    if (clause === undefined) return this.compoundBody(node, node.first, positional, slots);
    const first = copySelectNode(node.first);
    delete first.with;
    return this.withCtes(clause, () => this.compoundBody(node, Object.freeze(first), positional, slots));
  }

  /** The compound's ORDER BY names output columns: by key, or c0, c1, ... when the columns are named positionally. */
  private compoundBody(node: SqlCompoundNode, first: SqlSelectNode, positional: boolean, slots: readonly Slot[] | undefined): string {
    const tail = (node.orderBy !== undefined && node.orderBy.length > 0) || [node.limit, node.offset, node.limitExpr, node.offsetExpr].some((part) => part !== undefined);
    const clauses = [
      this.member(declaredProjection(first), positional, slots),
      ...node.rest.map(
        (m, i) => `${m.op === undefined ? (m.all ? "UNION ALL" : "UNION") : COMPOUND_OPERATORS[m.op]} ${this.member(m.query.kind === "sqlSelect" ? declaredProjection(m.query) : m.query, false, slots, tail && i === node.rest.length - 1)}`,
      ),
    ];
    if (node.orderBy !== undefined && node.orderBy.length > 0) {
      const keys = resultColumns(node.first.items).map(outputKey);
      const terms = node.orderBy.map((term) => sortSql(`[[${positional ? `c${keys.indexOf(term.key)}` : term.key}]]`, term.direction, term.nulls));
      clauses.push(`ORDER BY ${terms.join(", ")}`);
    }
    clauses.push(...limitClause(this.paging(node.limit, node.limitExpr), this.paging(node.offset, node.offsetExpr)));
    return clauses.join(" ");
  }

  /** A VALUES query; executed with BLOB columns, it is read through SELECT hex(columnN) ... FROM (VALUES ...). */
  private values(node: SqlValuesNode, slots: readonly Slot[] | undefined): string {
    const text = `VALUES ${node.rows.map((row) => `(${row.map((cell) => this.expression(cell)).join(", ")})`).join(", ")}`;
    if (slots === undefined || !slots.some((slot) => slot.blob === true)) return text;
    const columns = slots.map((slot, i) => {
      const name = `[[column${i + 1}]]`;
      return `${slot.blob === true ? hexColumn(name, slot.nullable) : name} AS ${name}`;
    });
    return `SELECT ${columns.join(", ")} FROM (${text})`;
  }

  /** slots: see parts(); subqueries never pass them, so only the executed statement's BLOB columns are wrapped. */
  query(node: SqlQueryNode, positional = false, slots?: readonly Slot[]): string {
    if (node.kind === "sqlValues") return this.withCtes(node.with, () => this.values(node, slots));
    return node.kind === "sqlSelect" ? selectSql(this.parts(node, positional, slots)) : this.compound(node, positional, slots);
  }
}

/** Positional consumers use the declared projection, never the storage order of a wildcard. */
function declaredProjection(node: SqlSelectNode): SqlSelectNode {
  return node.items.some((item) => item.kind === "star")
    ? { ...node, items: resultColumns(node.items) }
    : node;
}

const STATEMENT_KINDS: Record<SqlQueryNode["kind"], StatementKind> = { sqlSelect: "select", sqlCompound: "compound", sqlValues: "values" };

/** The scan slots of the executed statement's result columns, which decide its hex() wrapping. */
function resultSlots(node: SqlQueryNode): Slot[] {
  return querySlots(node).map(([, slot]) => slot);
}

export function compileSelectParts(node: SqlSelectNode, positional = false): CompiledSelectParts {
  return new Renderer().parts(node, positional, resultSlots(node));
}

export function compileQuery(node: SqlQueryNode, positional = false): CompiledSql & { raw: boolean; kind: StatementKind } {
  const r = new Renderer();
  const sql = r.query(node, positional, resultSlots(node));
  return { sql, params: r.params, raw: r.raw, kind: STATEMENT_KINDS[node.kind] };
}

/**
 * A condition on its own, for native queries (dbx.exp); see Renderer for prefix. outer renders columns of the alias
 * under the stored table name, for a native query that exposes the table without its alias.
 */
/** A condition rendered once for prepareDbxExp(): every slot occurrence takes the next <prefix>_pN placeholder. */
export function prepareCondition(node: SqlConditionNode, prefix: string): PreparedCondition {
  const r = new Renderer(prefix, undefined, undefined, true);
  return r.prepared(r.render(r.enter(node)));
}

/**
 * One expression as SQLite stores it in a generated column, DEFAULT (expr) or an expression index: columns without their
 * table name (SQLite refuses the . operator there) and no parameters; a value that would bind throws PbQueryError.
 */
export function compileDdlExpression(node: ExprNode): string {
  const r = new Renderer();
  r.ddl = true;
  return r.expression(node);
}

/** One expression with its table qualifiers, for stored text that keeps them, such as a trigger body's RAISE message. */
export function compileExpression(node: ExprNode): CompiledSql {
  const r = new Renderer();
  const sql = r.expression(node);
  return { sql, params: r.params };
}

export function compileCondition(node: SqlConditionNode, prefix?: string, outer?: OuterAlias): CompiledSql {
  const r = new Renderer(prefix, outer, node);
  const sql = r.render(node);
  return { sql, params: r.params };
}

export const { select, selectDistinct, values, startWith } = createSelectStart((node) => {
  const { sql, params } = compileQuery(node);
  return { sql, params };
});

export const withCtes = createWithCtes(startWith);

function writeTable(table: WriteTableRef): string {
  const named = table.alias === table.name ? `{{${qualifiedName(table)}}}` : `{{${qualifiedName(table)}}} AS [[${table.alias}]]`;
  if (table.indexedBy === undefined) return named;
  return table.indexedBy === null ? `${named} NOT INDEXED` : `${named} INDEXED BY [[${table.indexedBy}]]`;
}

const isCellNode = (cell: Scalar | ExprNode): cell is ExprNode => typeof cell === "object" && cell !== null && !(cell instanceof Uint8Array);

/** The INSERT source: DEFAULT VALUES, (columns) SELECT ... or (columns) VALUES rows, plain cells bound and expression cells rendered. */
function insertSource(r: Renderer, node: WriteNode): string {
  if (node.defaultValues === true) return "DEFAULT VALUES";
  if (node.select !== undefined) {
    const projection = declaredProjection(node.select);
    const keys = projection.items.map((item) => `[[${outputKey(item)}]]`).join(", ");
    if (node.upserts === undefined) return `(${keys}) ${r.query(projection)}`;
    // SQLite reads ON CONFLICT after a SELECT without WHERE as a join constraint, so the select gets an always-true WHERE.
    const parts = r.parts(projection);
    if (parts.where === "") parts.where = ALWAYS_TRUE;
    return `(${keys}) ${selectSql(parts)}`;
  }
  const { columns, cells } = node.values as InsertValuesNode;
  const rows: string[] = [];
  for (let from = 0; from < cells.length; from += columns.length) {
    const row = cells.slice(from, from + columns.length);
    const rendered = row.some(isCellNode) ? row.map((cell) => (isCellNode(cell) ? r.expression(cell) : r.bindList([cell]))).join(", ") : r.bindList(row as Scalar[]);
    rows.push(`(${rendered})`);
  }
  return `(${columns.map((column) => `[[${column}]]`).join(", ")}) VALUES ${rows.join(", ")}`;
}

function assignments(r: Renderer, set: readonly SetValue[]): string[] {
  return set.map(([column, value]) => `[[${column}]] = ${r.expression(value)}`);
}

/** Row-value assignments (a, b, ...) = row or (subquery), after the column ones. */
function rowAssignments(r: Renderer, setRows: readonly SetRowValue[] | undefined): string[] {
  return (setRows ?? []).map(([columns, value]) => `(${columns.map((column) => `[[${column}]]`).join(", ")}) = ${value.kind === "row" ? r.row(value) : `(${r.query(value)})`}`);
}

function upsertSql(r: Renderer, upsert: UpsertNode): string {
  let clause = " ON CONFLICT";
  if (upsert.target !== undefined) {
    clause += ` (${upsert.target.map((column) => `[[${column}]]`).join(", ")})`;
    if (upsert.targetWhere !== undefined) clause += ` WHERE ${r.render(upsert.targetWhere)}`;
  }
  if (upsert.set === undefined) return `${clause} DO NOTHING`;
  const where = upsert.where === undefined ? "" : ` WHERE ${r.render(upsert.where)}`;
  return `${clause} DO UPDATE SET ${[...assignments(r, upsert.set), ...rowAssignments(r, upsert.setRows)].join(", ")}${where}`;
}

function writeSql(r: Renderer, node: WriteNode, positional: boolean): string {
  r.schemas = scopeSchemas(undefined, [node.table, ...(node.from ?? [])]);
  const where = () => (node.where.kind === "empty" ? "" : ` WHERE ${r.render(node.where)}`);
  const returning = () => {
    if (node.returning === undefined) return "";
    const slots = querySlots(returningQuery(node)).map(([, slot]) => slot);
    return ` RETURNING ${r.returning(node.returning, slots, positional, node.table)}`;
  };
  switch (node.kind) {
    case "insert": {
      const verb = node.replaceInto === true ? "REPLACE" : node.mode === undefined ? "INSERT" : `INSERT OR ${node.mode.toUpperCase()}`;
      // The alias names the target only where the statement can reference it by the alias: in upsert clauses.
      const aliased = node.table.alias !== node.table.name && node.upserts !== undefined;
      const source = insertSource(r, node);
      const upserts = (node.upserts ?? []).map((upsert) => upsertSql(r, upsert)).join("");
      return `${verb} INTO {{${qualifiedName(node.table)}}}${aliased ? ` AS [[${node.table.alias}]]` : ""} ${source}${upserts}${returning()}`;
    }
    case "update": {
      const set = [...assignments(r, node.set), ...rowAssignments(r, node.setRows)];
      const from = node.from === undefined ? "" : ` FROM ${node.from.map((source) => r.source(source)).join(", ")}`;
      const verb = node.mode === undefined ? "UPDATE" : `UPDATE OR ${node.mode.toUpperCase()}`;
      return `${verb} ${writeTable(node.table)} SET ${set.join(", ")}${from}${where()}${returning()}`;
    }
    case "delete":
      return `DELETE FROM ${writeTable(node.table)}${where()}${returning()}`;
  }
}

/**
 * Renders INSERT/UPDATE/DELETE; the protected-table and full-table guards run before any SQL text exists. A WHERE that is
 * empty or folds to always true counts as no condition. positional names the RETURNING columns c0, c1, ...
 */
export function compileWrite(node: WriteNode, positional = false): CompiledSql & { kind: StatementKind } {
  if ((node.table.kind === "auth" || node.table.name.startsWith("_")) && !node.allowProtectedTable) {
    throw new UnsafeWriteError(
      `SQL writes to ${node.table.name} are blocked: auth collections and system tables need .allowProtectedTable()`,
    );
  }
  if (node.kind !== "insert" && !node.allRows) {
    if (node.where.kind === "empty") throw new UnsafeWriteError(`${node.kind} on ${node.table.name} has no condition; add where() or call .allRows()`);
    if (isAlwaysTrue(node.where)) throw new UnsafeWriteError(`${node.kind} on ${node.table.name} has a condition that is always true; add where() or call .allRows()`);
  }
  const r = new Renderer();
  const sql = r.withCtes(node.with, () => writeSql(r, node, positional));
  return { sql, params: r.params, kind: node.kind };
}
