import { PbQueryError } from "../ast/errors.js";
import type { CompareOp, ConditionNode, FieldNode, LikeMode, Scalar, ValueNode } from "../ast/nodes.js";
import { inScalars } from "../ast/nodes.js";
import type { RecordCondition } from "../dsl/conditions.js";
import type { RecordQuery } from "../dsl/record.js";
import type { RawFilterNode } from "../ast/record.js";
import type { AnyRecordCollection } from "../schema/tables.js";

export type FilterParams = Record<string, Scalar>;

export interface CompiledFilter {
  expression: string;
  params: FilterParams;
}

export interface CompiledRecordQuery {
  collection: string;
  filter: string;
  params: FilterParams;
  sort: string;
  fields: string;
  expand: string;
}

const OPERATORS: Record<CompareOp, string> = { eq: "=", ne: "!=", lt: "<", lte: "<=", gt: ">", gte: ">=" };
const NEGATED: Record<CompareOp, CompareOp> = { eq: "ne", ne: "eq", lt: "gte", gte: "lt", gt: "lte", lte: "gt" };
const ALWAYS_TRUE = "1 = 1";
const ALWAYS_FALSE = "1 = 0";

export function likePattern(value: Scalar, mode: LikeMode): string {
  const escaped = String(value).replace(/[\\%_]/g, (c) => `\\${c}`);
  return mode === "contains" ? `%${escaped}%` : mode === "startsWith" ? `${escaped}%` : `%${escaped}`;
}

function compileCondition(root: ConditionNode): CompiledFilter {
  const params: FilterParams = {};
  let next = 0;
  const bind = (value: Scalar): string => {
    const name = `p${next++}`;
    params[name] = value;
    return `{:${name}}`;
  };
  const operand = (node: FieldNode | ValueNode): string => (node.kind === "field" ? node.name : bind(node.value));
  const group = (node: ConditionNode | RawFilterNode, negated: boolean): string => {
    const text = render(node, negated);
    return node.kind === "and" || node.kind === "or" || node.kind === "not" || node.kind === "in" || node.kind === "rawFilter" ? `(${text})` : text;
  };

  function render(node: ConditionNode | RawFilterNode, negated: boolean): string {
    switch (node.kind) {
      case "rawFilter":
        if (negated) throw new PbQueryError("not() cannot negate a raw filter`...`; write the negation inside the template");
        return node.strings
          .map((text, i) => {
            const value = node.values[i];
            if (value === undefined) return text;
            if (value.kind === "field") return text + value.name;
            if (value.kind === "value") return text + bind(value.value);
            return `${text}(${render(value, false)})`;
          })
          .join("");
      case "empty":
        return negated ? ALWAYS_FALSE : ALWAYS_TRUE;
      case "compare":
        return `${node.left.name} ${OPERATORS[negated ? NEGATED[node.op] : node.op]} ${operand(node.right)}`;
      case "in": {
        const excluded = node.negated !== negated;
        if (inScalars(node).length === 0) return excluded ? ALWAYS_TRUE : ALWAYS_FALSE;
        return inScalars(node).map((value) => `${node.field.name} ${excluded ? "!=" : "="} ${bind(value)}`).join(excluded ? " && " : " || ");
      }
      case "like":
        return `${node.field.name} ${negated ? "!~" : "~"} ${bind(likePattern(node.value.value, node.mode))}`;
      case "isEmpty": {
        const empty = node.negated === negated;
        return node.field.spec.multi
          ? `${node.field.name}:length ${empty ? "=" : ">"} 0`
          : `${node.field.name} ${empty ? "=" : "!="} ""`;
      }
      case "element": {
        const any = (node.quantifier === "any") !== negated;
        const op = node.op === "contains" ? (negated ? "!~" : "~") : negated ? (node.op === "eq" ? "!=" : "=") : OPERATORS[node.op];
        const value = node.op === "contains" ? likePattern(node.value.value, "contains") : node.value.value;
        const target = node.field.name.includes(".") ? node.field.name : `${node.field.name}:each`;
        return `${target} ${any ? "?" : ""}${op} ${bind(value)}`;
      }
      case "and":
      case "or": {
        const joiner = (node.kind === "and") !== negated ? " && " : " || ";
        return node.conditions.map((c) => group(c, negated)).join(joiner);
      }
      case "not":
        return render(node.condition, !negated);
      case "isNull":
        throw new PbQueryError("isNull/isNotNull are SQL conditions; use isEmpty/isNotEmpty in Record API filters");
      default:
        // SQL-only nodes (expression comparisons, exists, subqueries) only reach here through a cast.
        throw new PbQueryError(`${(node as { kind: string }).kind} conditions are SQL-only and cannot be used in Record API filters`);
    }
  }

  return { expression: root.kind === "empty" ? "" : render(root, false), params };
}

export function compileFilter(condition: RecordCondition): CompiledFilter {
  return compileCondition(condition.node);
}

export function compileRecordQuery(query: RecordQuery<AnyRecordCollection, readonly unknown[] | undefined, unknown>): CompiledRecordQuery {
  const { node } = query;
  for (const sort of node.sort) {
    const kind = (sort.expr as { readonly kind: string }).kind;
    if (kind !== "field") throw new PbQueryError(`Record API sorts take fields; ${kind} sorts are SQL-only`);
  }
  const { expression, params } = compileCondition(node.where);
  const expandFields = node.expand.flatMap((e) => {
    const prefix = `expand.${e.path.join(".expand.")}`;
    return e.select.length === 0 ? [`expand.${e.path[0]}`] : e.select.map((f) => `${prefix}.${f.name}`);
  });
  const ownFields = node.select.length > 0 ? node.select.map((f) => f.name) : ["*"];
  const narrowed = node.select.length > 0 || node.expand.some((e) => e.select.length > 0);
  const fields = narrowed ? [...ownFields, ...expandFields] : [];
  return {
    collection: node.collection,
    filter: expression,
    params,
    sort: node.sort.map((s) => `${s.direction === "desc" ? "-" : ""}${s.expr.name}`).join(","),
    fields: [...new Set(fields)].join(","),
    expand: [...new Set(node.expand.map((e) => e.path.join(".")))].join(","),
  };
}
