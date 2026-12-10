import { PbQueryError, UnsafeWriteError } from "../ast/errors.js";
import { inScalars, type CompareOp, type FieldNode, type Scalar, type ValueNode } from "../ast/nodes.js";
import {
  itemExpr,
  outputKey,
  type AggFn,
  type ExprNode,
  type ExprSortNode,
  type InsertValuesNode,
  type JsonRowsRef,
  type FnName,
  type JoinNode,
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
 */
function renderer(prefix?: string, outer?: OuterAlias, scope?: SqlConditionNode) {
  const params: SqlParams = {};
  let next = 0;
  let raw = false;
  // The outer alias is not visible inside a subquery that declares the same alias itself.
  let rename = outer;
  // A subquery table that declares the stored name of the renamed outer alias would capture the outer columns, so it
  // gets a fresh alias for the duration of its scope.
  let shadowed: ReadonlyMap<string, string> | undefined;
  let fresh = 0;
  // Generated aliases must not equal any alias or table name the condition itself declares or references.
  const taken = outer === undefined ? undefined : namesIn(scope);
  const freshAlias = (name: string): string => {
    let candidate = `${name}__scope${fresh++}`;
    while (taken?.has(candidate)) candidate = `${name}__scope${fresh++}`;
    return candidate;
  };
  const aliasName = (alias: string): string => {
    const own = shadowed?.get(alias);
    if (own !== undefined) return own;
    return rename !== undefined && alias === rename.alias ? rename.name : alias;
  };
  const column = (field: FieldNode): string => `[[${aliasName(field.alias)}.${field.name}]]`;
  const bind = (value: Scalar): string => {
    const index = next++;
    if (prefix === undefined && index < PARAM_NAMES.length) {
      params[PARAM_NAMES[index] as string] = value;
      return PLACEHOLDERS[index] as string;
    }
    const name = prefix === undefined ? `p${index}` : `${prefix}_p${index}`;
    params[name] = value;
    return `{:${name}}`;
  };
  const bindList = (values: readonly Scalar[]): string => {
    const from = next;
    if (prefix !== undefined || from + values.length > PARAM_NAMES.length) return values.map(bind).join(", ");
    for (let i = 0; i < values.length; i++) params[PARAM_NAMES[from + i] as string] = values[i] as Scalar;
    next += values.length;
    return PLACEHOLDERS.slice(from, next).join(", ");
  };

  const renderRaw = (node: RawNode): string => {
    raw = true;
    const rendered = node.strings
      .map((text, i) => {
        if (i === node.strings.length - 1) return text;
        const value = node.values[i] as RawNode["values"][number];
        switch (value.kind) {
          case "value":
            return text + bind(value.value);
          case "table":
            return text + (aliasName(value.alias) === value.name ? `{{${value.name}}}` : `[[${aliasName(value.alias)}]]`);
          case "field":
          case "agg":
          case "fn":
          case "scalar":
          case "raw":
          case "arith":
          case "neg":
          case "case":
            return text + expression(value);
          default:
            return `${text}(${render(value)})`;
        }
      })
      .join("");
    return `(${rendered})`;
  };

  const fnCall = (name: FnName, args: readonly (ExprNode | ValueNode)[]): string => `${name.toUpperCase()}(${args.map(expression).join(", ")})`;

  function expression(node: ExprNode | ValueNode): string {
    switch (node.kind) {
      case "value":
        return bind(node.value);
      case "field":
        return column(node);
      case "agg":
        if (node.arg === undefined) return "COUNT(*)";
        return `${AGGREGATES[node.fn]}(${node.fn === "countDistinct" ? "DISTINCT " : ""}${expression(node.arg)})`;
      case "fn":
        return fnCall(node.name, node.args);
      case "scalar":
        return `(${query(node.query)})`;
      case "raw":
        return renderRaw(node);
      case "arith":
        return `(${expression(node.left)} ${node.op} ${expression(node.right)})`;
      case "neg":
        return `(-${expression(node.operand)})`;
      case "case": {
        const branches = node.branches.map((branch) => `WHEN ${render(branch.when)} THEN ${expression(branch.then)}`);
        return `(CASE ${branches.join(" ")}${node.else === undefined ? "" : ` ELSE ${expression(node.else)}`} END)`;
      }
    }
  }

  function render(condition: SqlConditionNode): string {
    switch (condition.kind) {
      case "empty":
        return ALWAYS_TRUE;
      case "compare":
      case "exprCompare":
        return `${expression(condition.left)} ${OPERATORS[condition.op]} ${expression(condition.right)}`;
      case "in":
        if (inScalars(condition).length === 0) return condition.negated ? ALWAYS_TRUE : ALWAYS_FALSE;
        return `${column(condition.field)} ${condition.negated ? "NOT IN" : "IN"} (${bindList(inScalars(condition))})`;
      case "inQuery":
        return `${column(condition.field)} ${condition.negated ? "NOT IN" : "IN"} (${query(condition.query)})`;
      case "inJson":
        return `${column(condition.field)} ${condition.negated ? "NOT IN" : "IN"} (SELECT value FROM json_each(${bind(condition.json)}))`;
      case "exists":
        return `${condition.negated ? "NOT EXISTS" : "EXISTS"} (${query(condition.query)})`;
      case "like":
        return `${column(condition.field)} LIKE ${bind(likePattern(condition.value.value, condition.mode))} ESCAPE '\\'`;
      case "isNull":
        return `${column(condition.field)} ${condition.negated ? "IS NOT NULL" : "IS NULL"}`;
      case "exprIsNull":
        return `${expression(condition.expr)} ${condition.negated ? "IS NOT NULL" : "IS NULL"}`;
      case "raw":
        return renderRaw(condition);
      case "and":
      case "or":
        return condition.conditions
          .map((c) => (c.kind === "and" || c.kind === "or" ? `(${render(c)})` : render(c)))
          .join(condition.kind === "and" ? " AND " : " OR ");
      case "not":
        return `NOT (${render(condition.condition)})`;
      case "isEmpty":
      case "element":
        throw new PbQueryError(`${condition.kind} conditions are Record API filters; SQL queries use isNull/isNotNull and IN`);
    }
  }

  const source = (table: TableRef | JsonRowsRef): string => {
    const alias = aliasName(table.alias);
    if ("json" in table) return `json_each(${bind(table.json)}) [[${alias}]]`;
    return table.query === undefined ? tableSql(table, alias) : `(${query(table.query)}) [[${alias}]]`;
  };

  /** positional names the output columns c0, c1, ... instead of their keys; only the outermost executed select uses it. */
  function parts(node: SqlSelectNode, positional = false): CompiledSelectParts {
    if (rename === undefined) return scopedParts(node, positional);
    const outerRename = rename;
    const outerShadowed = shadowed;
    const declared = [node.from, ...node.joins.map((join) => join.table)];
    if (declared.some((table) => table.alias === rename?.alias)) rename = undefined;
    if (rename !== undefined && declared.some((table) => table.alias === rename?.name)) {
      shadowed = new Map([...(shadowed ?? []), [rename.name, freshAlias(rename.name)]]);
    }
    try {
      return scopedParts(node, positional);
    } finally {
      rename = outerRename;
      shadowed = outerShadowed;
    }
  }

  function scopedParts(node: SqlSelectNode, positional: boolean): CompiledSelectParts {
    const select = positional
      ? node.items.map((item, i) => `${expression(itemExpr(item))} AS [[c${i}]]`)
      : node.items.map((item) => `${expression(itemExpr(item))} AS [[${outputKey(item)}]]`);
    const joins = node.joins.map((join) => ({ kind: join.kind, table: source(join.table), on: render(join.on) }));
    const where = node.where.kind === "empty" ? "" : render(node.where);
    const groupBy = node.groupBy.map(expression);
    const having = node.having.kind === "empty" ? "" : render(node.having);
    const orderBy = node.orderBy.map((sort) => {
      const sortNode = sort as unknown as ExprSortNode;
      return `${expression(sortNode.expr)} ${sortNode.direction === "desc" ? "DESC" : "ASC"}`;
    });
    return {
      distinct: node.distinct,
      select,
      from: source(node.from),
      joins,
      where,
      groupBy,
      having,
      orderBy,
      ...(node.limit === undefined ? {} : { limit: node.limit }),
      ...(node.offset === undefined ? {} : { offset: node.offset }),
      params,
      raw,
    };
  }

  // SQLite rejects ORDER BY/LIMIT on compound members, so such members are wrapped as derived tables.
  const member = (node: SqlSelectNode, positional = false): string => {
    const text = selectSql(parts(node, positional));
    return node.orderBy.length > 0 || node.limit !== undefined || node.offset !== undefined ? `SELECT * FROM (${text})` : text;
  };

  const compound = (node: SqlCompoundNode, positional: boolean): string =>
    [member(node.first, positional), ...node.rest.map((m) => `${m.all ? "UNION ALL" : "UNION"} ${member(m.query)}`), ...limitClause(node.limit, node.offset)].join(" ");

  function query(node: SqlQueryNode, positional = false): string {
    return node.kind === "sqlSelect" ? selectSql(parts(node, positional)) : compound(node, positional);
  }

  return { parts, query, render, expression, bindList, state: () => ({ params, raw }) };
}

export function compileSelectParts(node: SqlSelectNode, positional = false): CompiledSelectParts {
  return renderer().parts(node, positional);
}

export function compileQuery(node: SqlQueryNode, positional = false): CompiledSql & { raw: boolean } {
  const r = renderer();
  const sql = r.query(node, positional);
  return { sql, ...r.state() };
}

/**
 * A condition on its own, for native queries (dbx.exp); see renderer() for prefix. outer renders columns of the alias
 * under the stored table name, for a native query that exposes the table without its alias.
 */
export function compileCondition(node: SqlConditionNode, prefix?: string, outer?: OuterAlias): CompiledSql {
  const r = renderer(prefix, outer, node);
  const sql = r.render(node);
  return { sql, params: r.state().params };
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
  const r = renderer();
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
  return { sql, params: r.state().params };
}
