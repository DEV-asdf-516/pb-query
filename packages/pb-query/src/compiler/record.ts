import { PbQueryError } from "../ast/errors.js";
import { hasManyValues, isAnyOfOnly, isReference, type FilterConditionNode, type FilterModifierNode, type FilterOperandNode, type FilterPathNode, type FilterSign } from "../ast/filter.js";
import type { CompareOp, ConditionNode, FieldNode, LikeMode, Scalar, ValueNode } from "../ast/nodes.js";
import { inScalars } from "../ast/nodes.js";
import type { CollectionTarget, Condition } from "../dsl/conditions.js";
import type { RecordQuery } from "../dsl/record.js";
import type { RawFilterNode, RecordQueryNode, SelectNode } from "../ast/record.js";
import type { AnyRecordCollection } from "../schema/tables.js";

export type FilterParams = Record<string, string | number | boolean>;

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
const SIGNS: Record<FilterSign, string> = { ...OPERATORS, like: "~", notLike: "!~" };
const NEGATED_SIGNS: Record<FilterSign, FilterSign> = { ...NEGATED, like: "notLike", notLike: "like" };
const ALWAYS_TRUE = "1 = 1";
const ALWAYS_FALSE = "1 = 0";

export function likePattern(value: Scalar, mode: LikeMode): string {
  const escaped = String(value).replace(/[\\%_]/g, (c) => `\\${c}`);
  return mode === "contains" ? `%${escaped}%` : mode === "startsWith" ? `${escaped}%` : `%${escaped}`;
}

function filterScalar(value: Scalar): FilterParams[string] {
  if (value instanceof Uint8Array) throw new PbQueryError("A Uint8Array is an SQL BLOB value and cannot be used in Record API filters");
  return value;
}

/** The field with its modifier, or the path into it; name is how the field is written. */
const partOf = (node: FilterModifierNode | FilterPathNode, name: string): string => (node.kind === "filterModifier" ? `${name}:${node.modifier}` : [name, ...node.keys].join("."));

type RecordNode = ConditionNode | RawFilterNode | FilterConditionNode;

/** The queries a filter is compiled for. They differ in the references they take. */
export type FilterRuntime = "jsvm" | "sdk";

/** The alias PocketBase joins a referenced collection under. SQLite compares aliases without case. */
const joinAlias = (collection: string, alias: string | undefined): string => (alias === undefined ? `__collection_${collection}` : `__collection_alias_${alias}`).toLowerCase();

/** A collection rule: it has no parameters, so its values are written as literals, and its fields belong to one collection. */
export interface RuleTarget {
  readonly collection: string;
  readonly literal: (value: FilterParams[string]) => string;
}

export function compileCondition(root: ConditionNode, target: FilterRuntime | RuleTarget): CompiledFilter {
  const rule = typeof target === "string" ? undefined : target;
  const params: FilterParams = {};
  const comments: string[] = [];
  /** The @collection reference behind each join alias. */
  const joins = new Map<string, string>();
  /** Inside superuserFilter(). */
  let superuser = false;
  let next = 0;
  const bind = (value: Scalar): string => {
    const scalar = filterScalar(value);
    if (rule !== undefined) return rule.literal(scalar);
    const name = `p${next++}`;
    params[name] = scalar;
    return `{:${name}}`;
  };
  const checkCollection = (field: FieldNode, collection: string): void => {
    if (rule !== undefined && collection !== rule.collection) throw new PbQueryError(`${collection}.${field.name} is no field of ${rule.collection}, the collection of the rule`);
  };
  const fieldName = (field: FieldNode): string => {
    const { table, name } = field;
    if (!isReference(field)) {
      checkCollection(field, table);
      return name;
    }
    if (!table.startsWith("@collection.")) {
      // @request.body:<collection> names the collection its field is declared in.
      const [reference = "", owner] = table.split(":");
      if (rule === undefined && (target !== "sdk" || !superuser)) {
        throw new PbQueryError(`${reference}.${name} belongs in collection rules; queries take no @request operands${target === "sdk" ? " outside superuserFilter()" : ""}`);
      }
      if (owner !== undefined) checkCollection(field, owner);
      return `${reference}.${name}`;
    }
    if (target === "sdk" && !superuser) {
      throw new PbQueryError(`${table}.${name}: PocketBase takes @collection references from superusers only; mark the condition with superuserFilter() for a superuser client`);
    }
    const [collection = "", alias] = table.slice("@collection.".length).split(":");
    const join = joinAlias(collection, alias);
    const joined = joins.get(join);
    if (joined !== undefined && joined !== table) throw new PbQueryError(`${joined} and ${table} share one alias, which PocketBase joins only once; use two aliases`);
    joins.set(join, table);
    return `${table}.${name}`;
  };
  /** The name under which a multiple field of the collection itself compares value by value; a path joins its values already. */
  const eachName = (field: FieldNode): string => (field.name.includes(".") || field.spec.valueType !== "string[]" ? fieldName(field) : `${fieldName(field)}:each`);
  const operand = (node: FieldNode | ValueNode): string => (node.kind === "field" ? fieldName(node) : bind(node.value));
  const filterOperand = (node: FilterOperandNode): string => {
    switch (node.kind) {
      case "filterLiteral":
        return String(node.value);
      case "filterMacro":
        return `@${node.name}`;
      case "filterModifier":
      case "filterPath":
        return partOf(node, fieldName(node.field));
      case "filterState":
        return `${node.operand.kind === "field" ? fieldName(node.operand) : filterOperand(node.operand)}:${node.modifier}`;
      case "filterFunction":
        return `${node.name}(${node.args.map(filterOperand).join(", ")})`;
      case "field":
        return node.spec.multi ? eachName(node) : fieldName(node);
      case "value":
        return bind(node.value);
    }
  };
  const asSuperuser = (write: () => string): string => {
    const outer = superuser;
    superuser = true;
    const text = write();
    superuser = outer;
    return text;
  };
  const group = (node: RecordNode, negated: boolean): string => {
    if (node.kind === "filterComment") {
      comments.push(node.text);
      return group(node.condition, negated);
    }
    if (node.kind === "filterSuperuser") return asSuperuser(() => group(node.condition, negated));
    const text = render(node, negated);
    return node.kind === "and" || node.kind === "or" || node.kind === "not" || node.kind === "in" || node.kind === "rawFilter" ? `(${text})` : text;
  };

  function render(node: RecordNode, negated: boolean): string {
    switch (node.kind) {
      case "rawFilter":
        if (negated) throw new PbQueryError("not() cannot negate a raw filter`...`; write the negation inside the template");
        return node.strings
          .map((text, i) => {
            const value = node.values[i];
            if (value === undefined) return text;
            if (value.kind === "field") return text + fieldName(value);
            if (value.kind === "value") return text + bind(value.value);
            return `${text}(${render(value, false)})`;
          })
          .join("");
      case "empty":
        return negated ? ALWAYS_FALSE : ALWAYS_TRUE;
      case "compare":
        return `${fieldName(node.left)} ${OPERATORS[negated ? NEGATED[node.op] : node.op]} ${operand(node.right)}`;
      case "in": {
        const excluded = node.negated !== negated;
        if (inScalars(node).length === 0) return excluded ? ALWAYS_TRUE : ALWAYS_FALSE;
        const name = fieldName(node.field);
        return inScalars(node).map((value) => `${name} ${excluded ? "!=" : "="} ${bind(value)}`).join(excluded ? " && " : " || ");
      }
      case "like":
        return `${fieldName(node.field)} ${negated ? "!~" : "~"} ${bind(likePattern(filterScalar(node.value.value), node.mode))}`;
      case "isEmpty": {
        const empty = node.negated === negated;
        return node.field.spec.multi
          ? `${fieldName(node.field)}:length ${empty ? "=" : ">"} 0`
          : `${fieldName(node.field)} ${empty ? "=" : "!="} ""`;
      }
      case "element": {
        const any = (node.quantifier === "any") !== negated;
        const op = node.op === "contains" ? (negated ? "!~" : "~") : negated ? (node.op === "eq" ? "!=" : "=") : OPERATORS[node.op];
        const value = node.op === "contains" ? likePattern(filterScalar(node.value.value), "contains") : node.value.value;
        return `${eachName(node.field)} ${any ? "?" : ""}${op} ${bind(value)}`;
      }
      case "and":
      case "or": {
        const joiner = (node.kind === "and") !== negated ? " && " : " || ";
        return node.conditions.map((c) => group(c, negated)).join(joiner);
      }
      case "not":
        return render(node.condition, !negated);
      case "filterCompare": {
        // Not every value matches is some value does not, and the reverse.
        const any = negated && (hasManyValues(node.left) || hasManyValues(node.right)) ? !node.any : node.any;
        if (!any && (isAnyOfOnly(node.left) || isAnyOfOnly(node.right))) {
          throw new PbQueryError("not() cannot negate an any-of comparison of geoDistance() over several values: PocketBase has no all-of form of it");
        }
        return `${filterOperand(node.left)} ${any ? "?" : ""}${SIGNS[negated ? NEGATED_SIGNS[node.sign] : node.sign]} ${filterOperand(node.right)}`;
      }
      case "filterComment":
        comments.push(node.text);
        return render(node.condition, negated);
      case "filterSuperuser":
        return asSuperuser(() => render(node.condition, negated));
      case "isNull":
        throw new PbQueryError("isNull/isNotNull are SQL conditions; use isEmpty/isNotEmpty in Record API filters");
      default:
        // SQL-only nodes (expression comparisons, exists, subqueries) only reach here through a cast.
        throw new PbQueryError(`${(node as { kind: string }).kind} conditions are SQL-only and cannot be used in Record API filters`);
    }
  }

  if (root.kind === "empty") return { expression: "", params };
  const expression = render(root, false);
  return { expression: [...comments.map((text) => `// ${text}`), expression].join("\n"), params };
}

/** The filter text and parameters, with the references a JSVM query takes. */
export function compileFilter(condition: Condition<CollectionTarget>): CompiledFilter {
  return compileCondition(condition.node, "jsvm");
}

function sortText(node: RecordQueryNode["sort"][number]): string {
  const { expr, direction } = node;
  if ("nulls" in node && node.nulls !== undefined) throw new PbQueryError(`Record API sorts have no NULLS ${node.nulls.toUpperCase()}; it is SQL-only`);
  const sign = direction === "desc" ? "-" : "";
  switch (expr.kind) {
    case "field":
    case "specialSort":
      return sign + expr.name;
    case "filterModifier":
    case "filterPath":
      return sign + partOf(expr, expr.field.name);
    default:
      throw new PbQueryError(`Record API sorts take fields; ${(expr as { readonly kind: string }).kind} sorts are SQL-only`);
  }
}

function selectText(node: SelectNode): string {
  switch (node.kind) {
    case "field":
      return node.name;
    case "allFields":
      return "*";
    case "projection": {
      const name = [node.field.name, ...node.keys].join(".");
      return node.excerpt === undefined ? name : `${name}:excerpt(${node.excerpt.max}${node.excerpt.ellipsis ? ",true" : ""})`;
    }
    default:
      throw new PbQueryError(`select() takes fields, allFields(), pick() and excerpt(), not ${(node as { readonly kind: string }).kind}`);
  }
}

/** The fields option of the SDK; empty where the query selects nothing, which asks for everything. */
function responseFields({ select, expand }: RecordQueryNode): readonly string[] {
  if (select.length === 0 && expand.every((e) => e.select.length === 0)) return [];
  const expandFields = expand.flatMap((e) => {
    const prefix = `expand.${e.path.join(".expand.")}`;
    return e.select.length === 0 ? [`expand.${e.path[0]}`] : e.select.map((f) => `${prefix}.${selectText(f)}`);
  });
  return [...(select.length > 0 ? select.map(selectText) : ["*"]), ...expandFields];
}

const joinUnique = (names: readonly string[]): string => (names.length < 2 ? names.join(",") : [...new Set(names)].join(","));

/** runtime: where the query will be sent, which decides the references its condition may have. */
export function compileRecordQuery(
  query: RecordQuery<AnyRecordCollection, readonly unknown[] | undefined, unknown>,
  runtime: FilterRuntime = "jsvm",
): CompiledRecordQuery {
  const { node } = query;
  const sort = node.sort.map(sortText).join(",");
  const { expression, params } = compileCondition(node.where, runtime);
  return {
    collection: node.collection,
    filter: expression,
    params,
    sort,
    fields: joinUnique(responseFields(node)),
    expand: joinUnique(node.expand.map((e) => e.path.join("."))),
  };
}
