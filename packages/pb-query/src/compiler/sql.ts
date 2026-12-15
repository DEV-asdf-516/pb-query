import { PbQueryError, UnsafeWriteError } from "../ast/errors.js";
import { EMPTY_NODE, inScalars, type AndNode, type CompareOp, type ConditionNode, type FieldNode, type NotNode, type OrNode, type Scalar, type ValueNode } from "../ast/nodes.js";
import {
  findParam,
  isParamNode,
  itemExpr,
  outputKey,
  type AggFn,
  type ExprNode,
  type ExprSortNode,
  type InsertValuesNode,
  type JsonRowsRef,
  type FnName,
  type JoinNode,
  type ParamNode,
  type RawNode,
  type SqlCompoundNode,
  type SqlConditionNode,
  type SqlQueryNode,
  type SqlSelectNode,
  type WriteNode,
  type TableRef,
  type WriteTableRef,
} from "../ast/sql.js";
import { createSelectStart, type CompiledSql, type SqlParams } from "../dsl/sql.js";
import { likePattern } from "./record.js";

const JOINS: Record<JoinNode["kind"], string> = { inner: "INNER JOIN", left: "LEFT JOIN", cross: "CROSS JOIN" };

export interface CompiledJoin {
  kind: JoinNode["kind"];
  table: string;
  on: string;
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
  orderBy: string[];
  limit?: number;
  offset?: number;
  params: SqlParams;
  /** The query contains sql`...` fragments, which run only through newQuery. */
  raw: boolean;
}

/** Columns qualified with alias render as name (the stored table name). */
export interface OuterAlias {
  readonly alias: string;
  readonly name: string;
}

const OPERATORS: Record<CompareOp, string> = { eq: "=", ne: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" };
const AGGREGATES: Record<AggFn, string> = { count: "COUNT", countDistinct: "COUNT", sum: "SUM", min: "MIN", max: "MAX", avg: "AVG" };
const ALWAYS_TRUE = "1 = 1";
const ALWAYS_FALSE = "1 = 0";

function tableSql(table: TableRef, alias: string): string {
  return alias === table.name ? `{{${table.name}}}` : `{{${table.name}}} [[${alias}]]`;
}

function limitClause(limit: number | undefined, offset: number | undefined): string[] {
  const clauses: string[] = [];
  if (limit !== undefined || offset !== undefined) clauses.push(`LIMIT ${limit ?? -1}`);
  if (offset !== undefined) clauses.push(`OFFSET ${offset}`);
  return clauses;
}

export function selectSql(parts: CompiledSelectParts): string {
  const clauses = [`SELECT ${parts.distinct ? "DISTINCT " : ""}${parts.select.join(", ")}`, `FROM ${parts.from}`];
  for (const join of parts.joins) clauses.push(`${JOINS[join.kind]} ${join.table} ON ${join.on}`);
  if (parts.where !== "") clauses.push(`WHERE ${parts.where}`);
  if (parts.groupBy.length > 0) clauses.push(`GROUP BY ${parts.groupBy.join(", ")}`);
  if (parts.having !== "") clauses.push(`HAVING ${parts.having}`);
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
    return `[[${this.aliasName(field.alias)}.${field.name}]]`;
  }

  private paramName(index: number): string {
    return this.prefix === undefined ? `p${index}` : `${this.prefix}_p${index}`;
  }

  private bind(value: Scalar): string {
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
            return text + this.expression(value);
          default:
            return `${text}(${this.render(this.enter(value))})`;
        }
      })
      .join("");
    return `(${rendered})`;
  }

  private fnCall(name: FnName, args: readonly (ExprNode | ValueNode)[]): string {
    return `${name.toUpperCase()}(${args.map((arg) => this.expression(arg)).join(", ")})`;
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
        if (node.arg === undefined) return "COUNT(*)";
        return `${AGGREGATES[node.fn]}(${node.fn === "countDistinct" ? "DISTINCT " : ""}${this.expression(node.arg)})`;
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
    }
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
      case "between":
        return `${this.expression(condition.expr)} ${condition.negated ? "NOT BETWEEN" : "BETWEEN"} ${this.expression(condition.low)} AND ${this.expression(condition.high)}`;
      case "glob":
        return `${this.expression(condition.expr)} ${condition.negated ? "NOT GLOB" : "GLOB"} ${this.expression(condition.pattern)}`;
      case "match":
        return `[[${this.aliasName(condition.alias)}.${condition.column}]] MATCH ${this.expression(condition.query)}`;
      case "exists":
        return `${condition.negated ? "NOT EXISTS" : "EXISTS"} (${this.query(condition.query)})`;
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
    }
  }

  private source(table: TableRef | JsonRowsRef): string {
    const alias = this.aliasName(table.alias);
    if ("json" in table) return `json_each(${this.bind(table.json)}) [[${alias}]]`;
    return table.query === undefined ? tableSql(table, alias) : `(${this.query(table.query)}) [[${alias}]]`;
  }

  /** positional names the output columns c0, c1, ... instead of their keys; only the outermost executed select uses it. */
  parts(node: SqlSelectNode, positional = false): CompiledSelectParts {
    if (this.rename === undefined) return this.scopedParts(node, positional);
    const outerRename = this.rename;
    const outerShadowed = this.shadowed;
    const declared = [node.from, ...node.joins.map((join) => join.table)];
    if (declared.some((table) => table.alias === outerRename.alias)) this.rename = undefined;
    if (this.rename !== undefined && declared.some((table) => table.alias === outerRename.name)) {
      this.shadowed = new Map([...(outerShadowed ?? []), [outerRename.name, this.freshAlias(outerRename.name)]]);
    }
    try {
      return this.scopedParts(node, positional);
    } finally {
      this.rename = outerRename;
      this.shadowed = outerShadowed;
    }
  }

  private scopedParts(node: SqlSelectNode, positional: boolean): CompiledSelectParts {
    const select = positional
      ? node.items.map((item, i) => `${this.expression(itemExpr(item))} AS [[c${i}]]`)
      : node.items.map((item) => `${this.expression(itemExpr(item))} AS [[${outputKey(item)}]]`);
    const joins = node.joins.map((join) => ({ kind: join.kind, table: this.source(join.table), on: this.render(this.enter(join.on)) }));
    const whereNode = this.enter(node.where);
    const where = whereNode.kind === "empty" ? "" : this.render(whereNode);
    const groupBy = node.groupBy.map((expr) => this.expression(expr));
    const havingNode = this.enter(node.having);
    const having = havingNode.kind === "empty" ? "" : this.render(havingNode);
    const orderBy = node.orderBy.map((sort) => {
      const sortNode = sort as unknown as ExprSortNode;
      return `${this.expression(sortNode.expr)} ${sortNode.direction === "desc" ? "DESC" : "ASC"}`;
    });
    // The FROM source binds after every other clause, and raw is read after it. No object spread: see patchNode().
    const from = this.source(node.from);
    const compiled: CompiledSelectParts = { distinct: node.distinct, select, from, joins, where, groupBy, having, orderBy, params: this.params, raw: this.raw };
    if (node.limit !== undefined) compiled.limit = node.limit;
    if (node.offset !== undefined) compiled.offset = node.offset;
    return compiled;
  }

  // SQLite rejects ORDER BY/LIMIT on compound members, so such members are wrapped as derived tables.
  private member(node: SqlSelectNode, positional = false): string {
    const text = selectSql(this.parts(node, positional));
    return node.orderBy.length > 0 || node.limit !== undefined || node.offset !== undefined ? `SELECT * FROM (${text})` : text;
  }

  private compound(node: SqlCompoundNode, positional: boolean): string {
    return [this.member(node.first, positional), ...node.rest.map((m) => `${m.all ? "UNION ALL" : "UNION"} ${this.member(m.query)}`), ...limitClause(node.limit, node.offset)].join(" ");
  }

  query(node: SqlQueryNode, positional = false): string {
    return node.kind === "sqlSelect" ? selectSql(this.parts(node, positional)) : this.compound(node, positional);
  }
}

export function compileSelectParts(node: SqlSelectNode, positional = false): CompiledSelectParts {
  return new Renderer().parts(node, positional);
}

export function compileQuery(node: SqlQueryNode, positional = false): CompiledSql & { raw: boolean } {
  const r = new Renderer();
  const sql = r.query(node, positional);
  return { sql, params: r.params, raw: r.raw };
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

export function compileCondition(node: SqlConditionNode, prefix?: string, outer?: OuterAlias): CompiledSql {
  const r = new Renderer(prefix, outer, node);
  const sql = r.render(node);
  return { sql, params: r.params };
}

export const { select, selectDistinct } = createSelectStart((node) => {
  const { sql, params } = compileQuery(node);
  return { sql, params };
});

function writeTable(table: WriteTableRef): string {
  return table.alias === table.name ? `{{${table.name}}}` : `{{${table.name}}} AS [[${table.alias}]]`;
}

/** Renders INSERT/UPDATE/DELETE; the protected-table and missing-condition guards run before any SQL text exists. */
export function compileWrite(node: WriteNode): CompiledSql {
  if ((node.table.kind === "auth" || node.table.name.startsWith("_")) && !node.allowProtectedTable) {
    throw new UnsafeWriteError(
      `SQL writes to ${node.table.name} are blocked: auth collections and system tables need .allowProtectedTable()`,
    );
  }
  if (node.kind !== "insert" && node.where.kind === "empty" && !node.allRows) {
    throw new UnsafeWriteError(`${node.kind} on ${node.table.name} has no condition; add where() or call .allRows()`);
  }
  const r = new Renderer();
  const where = () => (node.where.kind === "empty" ? "" : ` WHERE ${r.render(node.where)}`);
  let sql: string;
  switch (node.kind) {
    case "insert": {
      if (node.select !== undefined) {
        const keys = node.select.items.map((item) => `[[${outputKey(item)}]]`).join(", ");
        sql = `INSERT INTO {{${node.table.name}}} (${keys}) ${r.query(node.select)}`;
        break;
      }
      const { columns, cells } = node.values as InsertValuesNode;
      const rows: string[] = [];
      for (let from = 0; from < cells.length; from += columns.length) rows.push(`(${r.bindList(cells.slice(from, from + columns.length))})`);
      sql = `INSERT INTO {{${node.table.name}}} (${columns.map((column) => `[[${column}]]`).join(", ")}) VALUES ${rows.join(", ")}`;
      break;
    }
    case "update": {
      const assignments = node.set.map(([column, value]) => `[[${column}]] = ${r.expression(value)}`).join(", ");
      sql = `UPDATE ${writeTable(node.table)} SET ${assignments}${where()}`;
      break;
    }
    case "delete":
      sql = `DELETE FROM ${writeTable(node.table)}${where()}`;
      break;
  }
  return { sql, params: r.params };
}
