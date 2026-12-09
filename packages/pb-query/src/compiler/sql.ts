import { PbQueryError, UnsafeWriteError } from "../ast/errors.js";
import type { CompareOp, FieldNode, Scalar, ValueNode } from "../ast/nodes.js";
import {
  itemExpr,
  outputKey,
  type AggFn,
  type ExprNode,
  type ExprSortNode,
  type FnName,
  type RawNode,
  type SqlCompoundNode,
  type SqlConditionNode,
  type SqlQueryNode,
  type SqlSelectNode,
  type SqlWriteNode,
  type TableRef,
  type WriteTableRef,
} from "../ast/sql.js";
import { createSelectStart, type CompiledSql, type SqlParams } from "../dsl/sql.js";
import { likePattern } from "./record.js";

export interface CompiledJoin {
  kind: "inner" | "left";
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

const OPERATORS: Record<CompareOp, string> = { eq: "=", ne: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" };
const AGGREGATES: Record<AggFn, string> = { count: "COUNT", countDistinct: "COUNT", sum: "SUM", min: "MIN", max: "MAX", avg: "AVG" };
const ALWAYS_TRUE = "1 = 1";
const ALWAYS_FALSE = "1 = 0";

function column(field: FieldNode): string {
  return `[[${field.alias}.${field.name}]]`;
}

function tableSql(table: TableRef): string {
  return table.alias === table.name ? `{{${table.name}}}` : `{{${table.name}}} [[${table.alias}]]`;
}

function limitClause(limit: number | undefined, offset: number | undefined): string[] {
  const clauses: string[] = [];
  if (limit !== undefined || offset !== undefined) clauses.push(`LIMIT ${limit ?? -1}`);
  if (offset !== undefined) clauses.push(`OFFSET ${offset}`);
  return clauses;
}

export function selectSql(parts: CompiledSelectParts): string {
  const clauses = [`SELECT ${parts.distinct ? "DISTINCT " : ""}${parts.select.join(", ")}`, `FROM ${parts.from}`];
  for (const join of parts.joins) clauses.push(`${join.kind === "left" ? "LEFT JOIN" : "INNER JOIN"} ${join.table} ON ${join.on}`);
  if (parts.where !== "") clauses.push(`WHERE ${parts.where}`);
  if (parts.groupBy.length > 0) clauses.push(`GROUP BY ${parts.groupBy.join(", ")}`);
  if (parts.having !== "") clauses.push(`HAVING ${parts.having}`);
  if (parts.orderBy.length > 0) clauses.push(`ORDER BY ${parts.orderBy.join(", ")}`);
  clauses.push(...limitClause(parts.limit, parts.offset));
  return clauses.join(" ");
}

/** One compile call: a single parameter namespace shared by the query and all of its subqueries. */
function renderer() {
  const params: SqlParams = {};
  let next = 0;
  let raw = false;
  const bind = (value: Scalar): string => {
    const name = `p${next++}`;
    params[name] = value;
    return `{:${name}}`;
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
            return text + (value.alias === value.name ? `{{${value.name}}}` : `[[${value.alias}]]`);
          case "field":
          case "agg":
          case "fn":
          case "scalar":
          case "raw":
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
        if (condition.values.length === 0) return condition.negated ? ALWAYS_TRUE : ALWAYS_FALSE;
        return `${column(condition.field)} ${condition.negated ? "NOT IN" : "IN"} (${condition.values.map((v) => bind(v.value)).join(", ")})`;
      case "inQuery":
        return `${column(condition.field)} ${condition.negated ? "NOT IN" : "IN"} (${query(condition.query)})`;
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

  function parts(node: SqlSelectNode): CompiledSelectParts {
    const select = node.items.map((item) => `${expression(itemExpr(item))} AS [[${outputKey(item)}]]`);
    const joins = node.joins.map((join) => ({ kind: join.kind, table: tableSql(join.table), on: render(join.on) }));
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
      from: tableSql(node.from),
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
  const member = (node: SqlSelectNode): string => {
    const text = selectSql(parts(node));
    return node.orderBy.length > 0 || node.limit !== undefined || node.offset !== undefined ? `SELECT * FROM (${text})` : text;
  };

  const compound = (node: SqlCompoundNode): string =>
    [member(node.first), ...node.rest.map((m) => `${m.all ? "UNION ALL" : "UNION"} ${member(m.query)}`), ...limitClause(node.limit, node.offset)].join(" ");

  function query(node: SqlQueryNode): string {
    return node.kind === "sqlSelect" ? selectSql(parts(node)) : compound(node);
  }

  return { parts, query, render, bind, state: () => ({ params, raw }) };
}

export function compileSelectParts(node: SqlSelectNode): CompiledSelectParts {
  return renderer().parts(node);
}

export function compileQuery(node: SqlQueryNode): CompiledSql & { raw: boolean } {
  const r = renderer();
  const sql = r.query(node);
  return { sql, ...r.state() };
}

export const { select, selectDistinct } = createSelectStart((node) => {
  const { sql, params } = compileQuery(node);
  return { sql, params };
});

function writeTable(table: WriteTableRef): string {
  return table.alias === table.name ? `{{${table.name}}}` : `{{${table.name}}} AS [[${table.alias}]]`;
}

/** Renders INSERT/UPDATE/DELETE; the protected-table and missing-condition guards run before any SQL text exists. */
export function compileWrite(node: SqlWriteNode): CompiledSql {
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
      const columns = (node.rows[0] ?? []).map(([column]) => `[[${column}]]`).join(", ");
      const rows = node.rows.map((row) => `(${row.map(([, value]) => r.bind(value.value)).join(", ")})`).join(", ");
      sql = `INSERT INTO {{${node.table.name}}} (${columns}) VALUES ${rows}`;
      break;
    }
    case "update": {
      const assignments = node.set.map(([column, value]) => `[[${column}]] = ${r.bind(value.value)}`).join(", ");
      sql = `UPDATE ${writeTable(node.table)} SET ${assignments}${where()}`;
      break;
    }
    case "delete":
      sql = `DELETE FROM ${writeTable(node.table)}${where()}`;
      break;
  }
  return { sql, params: r.state().params };
}
