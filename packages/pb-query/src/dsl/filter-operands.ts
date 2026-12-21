import { PbQueryError } from "../ast/errors.js";
import type { FilterExprNode, FilterModifierNode, FilterOperandNode } from "../ast/filter.js";
import type { FieldNode } from "../ast/nodes.js";
import type { DefInfo, FieldKind } from "../schema/fields.js";
import { isField, valueNode, type DomainOf, type FieldBase, type FieldInfoOf } from "./field.js";
import { BACK_RELATION, type AnyField } from "./record.js";

/** An own symbol, so no parsed JSON can pass as a filter expression. */
const FILTER_EXPR = Symbol("pb-query.filterExpr");
declare const EXPR_INFO: unique symbol;

type ExprDomain = "string" | "number" | "json";
/** What a function argument and a pattern can be: PocketBase takes identifiers there, but no nested function. */
type ExprForm = "identifier" | "function";

interface ExprInfo {
  readonly tables: string;
  readonly domain: ExprDomain;
  readonly values: unknown;
  readonly form: ExprForm;
  /** Whether it can have several values, through a multiple field or relation. */
  readonly many: boolean;
}

/** An operand only filters have: a macro, a field with a modifier, a value inside a JSON or geoPoint field, or a function. */
export interface FilterExpr<I extends ExprInfo = ExprInfo> {
  readonly node: FilterExprNode;
  readonly [FILTER_EXPR]: true;
  readonly [EXPR_INFO]?: I;
}

/** T: its tables, D: how it compares, V: the plain values it compares with, M: several values. */
type Identifier<T extends string, D extends ExprDomain, V, M extends boolean> = FilterExpr<{ tables: T; domain: D; values: V; form: "identifier"; many: M }>;
type FunctionResult<T extends string, D extends ExprDomain, M extends boolean> = FilterExpr<{
  tables: T; domain: D; values: D extends "number" ? number : string; form: "function"; many: M;
}>;

type InfoOf<X> = X extends FilterExpr<infer I> ? I : never;
export type FunctionExpr = FilterExpr<ExprInfo & { readonly form: "function" }>;
/** geoDistance() over several values, which PocketBase compares as any-of under every sign. */
export type AnyOfOnly<X> = X extends FunctionExpr ? (InfoOf<X>["domain"] extends "number" ? InfoOf<X>["many"] : false) : false;

type NameOf<F> = FieldInfoOf<F>["name"];
type KindOf<F> = FieldInfoOf<F>["def"]["kind"];
type MultiOf<F> = FieldInfoOf<F>["def"]["multi"];

/** The pinned resolver follows six relations: a name with seven dots has too many. */
const MAX_RELATIONS = 6;
type TooDeep<N extends string> = N extends `${string}.${string}.${string}.${string}.${string}.${string}.${string}.${string}` ? true : false;

/** How a field compares. A password or geoPoint field holds nothing a filter can compare. */
type DomainOfDef<D extends DefInfo> = D["kind"] extends "password" | "geoPoint" ? never : D["kind"] extends "json" ? "json" : DomainOf<D["value"]>;

export type DomainOfOperand<X> = X extends null
  ? "null"
  : X extends Date
    ? "string"
    : X extends FieldBase<infer I>
      ? TooDeep<I["name"]> extends true
        ? never
        : DomainOfDef<I["def"]>
      : X extends FilterExpr<infer E>
        ? E["domain"]
        : DomainOf<X>;

/** The plain values a field compares with: a select keeps its literals, only date fields take a Date, JSON takes any scalar. */
type ValuesOf<D extends DefInfo> = D["kind"] extends "date" | "autodate"
  ? string | Date
  : D["kind"] extends "json"
    ? string | number | boolean
    : D["kind"] extends "select"
      ? D["multi"] extends true
        ? D["value"]
        : D["required"] extends true
          ? D["value"]
          : D["value"] | ""
      : D["value"];
export type ValuesOfOperand<X> = X extends FieldBase<infer I> ? ValuesOf<I["def"]> : InfoOf<X>["values"];

export type TableOfOperand<X> = X extends FieldBase<infer I> ? I["table"] : InfoOf<X>["tables"];

type Allowed<T> = [T] extends [true] ? unknown : never;
type PlainField = AnyField & { readonly [BACK_RELATION]?: never };

type ArrayKind = "select" | "relation" | "file";
type TextKind = "text" | "editor" | "email" | "url" | "json";
type IsKind<F, K extends FieldKind> = TooDeep<NameOf<F>> extends true ? false : [KindOf<F>] extends [K] ? true : false;
/** A path over a multiple relation looks like a path to a multiple field; which one it is shows when the operand is built. */
type IsOneText<F> = FieldInfoOf<F>["def"]["multi"] extends true ? ([KindOf<F>] extends [TextKind] ? true : NameOf<F> extends `${string}.${string}` ? true : false) : true;
type HasLower<F> = IsKind<F, TextKind | ArrayKind> extends true ? IsOneText<F> : false;

function expr(node: FilterExprNode): FilterExpr {
  return Object.freeze({ node: Object.freeze(node), [FILTER_EXPR]: true as const });
}

export function isFilterExpr(value: unknown): value is FilterExpr {
  return typeof value === "object" && value !== null && FILTER_EXPR in value;
}

/** The node of a field that a filter can name; a back-relation itself and more than six relations cannot be resolved. */
function namedField(field: FieldBase): FieldNode {
  const { name } = field.node;
  if (BACK_RELATION in field) throw new PbQueryError(`${name} is a back-relation, not a value; compare one of its fields with via(relation, field)`);
  if (name.split(".").length - 1 > MAX_RELATIONS) throw new PbQueryError(`${name} follows more than ${MAX_RELATIONS} relations, the limit of PocketBase filters`);
  return field.node;
}

/** The node of a field that is compared as it is. */
export function fieldOperand(field: FieldBase): FieldNode {
  const node = namedField(field);
  const { kind } = node.spec;
  if (kind === "password" || kind === "geoPoint") throw new PbQueryError(`${node.name} is a ${kind} field, which filters cannot compare`);
  return node;
}

function fieldOfKind(name: string, field: unknown, kinds: readonly FieldKind[]): FieldNode {
  if (!isField(field)) throw new PbQueryError(`${name}() takes a field`);
  const node = namedField(field);
  if (!kinds.includes(node.spec.kind)) throw new PbQueryError(`${name}() takes ${kinds.join(", ")} fields; ${node.name} is a ${node.spec.kind} field`);
  return node;
}

const DATE_MACROS = ["now", "yesterday", "tomorrow", "todayStart", "todayEnd", "monthStart", "monthEnd", "yearStart", "yearEnd"] as const;
const NUMBER_MACROS = ["second", "minute", "hour", "day", "month", "weekday", "year"] as const;

type Macros = { readonly [K in (typeof DATE_MACROS)[number]]: Identifier<never, "string", string | Date, false> } & {
  readonly [K in (typeof NUMBER_MACROS)[number]]: Identifier<never, "number", number, false>;
};

/**
 * PocketBase's date macros, all in UTC and read when the filter runs. The date macros compare like a date field; second, minute,
 * hour, day, month (1-12), weekday (0 is Sunday) and year are numbers.
 */
export const macro = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ Object.fromEntries(/* @__PURE__ */ [...DATE_MACROS, ...NUMBER_MACROS].map((name) => [name, expr({ kind: "filterMacro", name })])),
) as unknown as Macros;

const modified = (modifier: FilterModifierNode["modifier"], field: FieldNode) => expr({ kind: "filterModifier", modifier, field });
const ARRAY_KINDS = ["select", "relation", "file"] as const;

/** field:lower, the text in lower case (ASCII letters only). A multiple field has no text of its own: use each(). */
export function lower<F extends PlainField>(field: F & Allowed<HasLower<F>>): Identifier<FieldInfoOf<F>["table"], "string", string, MultiOf<F>> {
  const node = fieldOfKind("lower", field, ["text", "editor", "email", "url", "json", ...ARRAY_KINDS]);
  // path() over a multiple relation sets multi too, but keeps the value type of the field itself.
  if (node.spec.valueType === "string[]") throw new PbQueryError(`lower() takes one text; ${node.name} is a multiple field`);
  return modified("lower", node) as never;
}

/** field:length, the number of values of a select, relation or file field: 0 or 1 for a single one. */
export function length<F extends PlainField>(field: F & Allowed<IsKind<F, ArrayKind>>): Identifier<FieldInfoOf<F>["table"], "number", number, NameOf<F> extends `${string}.${string}` ? MultiOf<F> : false> {
  return modified("length", fieldOfKind("length", field, ARRAY_KINDS)) as never;
}

/**
 * field:each, the single values of a select, relation or file field. The comparisons add it to a multiple field by themselves; a
 * path() or via() field that ends in a multiple field needs it, because without it its stored JSON text is compared.
 */
export function each<F extends PlainField>(field: F & Allowed<IsKind<F, ArrayKind>>): Identifier<FieldInfoOf<F>["table"], "string", FieldInfoOf<F>["def"]["value"], MultiOf<F>> {
  return modified("each", fieldOfKind("each", field, ARRAY_KINDS)) as never;
}

type JsonKey = string | number;
/** Whether the declared JSON type has the path; a field declared without a type has every path. */
type HasPath<T, K extends readonly unknown[]> = unknown extends T
  ? true
  : K extends readonly [infer H, ...infer Rest]
    ? T extends readonly (infer E)[]
      ? H extends number
        ? HasPath<E, Rest>
        : false
      : H extends keyof T & string
        ? HasPath<T[H], Rest>
        : false
    : true;
type HasJsonPath<F, K extends readonly unknown[]> = IsKind<F, "json"> extends true ? (true extends HasPath<FieldInfoOf<F>["def"]["value"], K> ? true : false) : false;

/**
 * A value inside a JSON field: object keys as strings, array indexes as numbers, jsonPath(ITEMS.meta, "list", 0). A missing value
 * is NULL, and only null equals it, not "". PocketBase drops other characters than letters, digits and _ from a key and reads a
 * key of digits as an index, so such keys are refused.
 */
export function jsonPath<F extends PlainField, const K extends readonly [JsonKey, ...JsonKey[]]>(
  field: F & Allowed<HasJsonPath<F, K>>,
  ...keys: K
): Identifier<FieldInfoOf<F>["table"], "json", string | number | boolean, MultiOf<F>> {
  const node = fieldOfKind("jsonPath", field, ["json"]);
  if (keys.length === 0) throw new PbQueryError("jsonPath() needs a key or an index");
  for (const key of keys as readonly unknown[]) {
    const valid = typeof key === "number" ? Number.isSafeInteger(key) && key >= 0 : typeof key === "string" && /^\w+$/.test(key) && !/^\d+$/.test(key);
    if (!valid) throw new PbQueryError(`${JSON.stringify(key)} is no key PocketBase can filter by: use letters, digits and _ for a key and a number for an index`);
  }
  return expr({ kind: "filterPath", field: node, keys: Object.freeze([...keys]) }) as never;
}

const coordinate = (key: "lon" | "lat", field: unknown) => expr({ kind: "filterPath", field: fieldOfKind(key, field, ["geoPoint"]), keys: Object.freeze([key]) });

/** The longitude of a geoPoint field. */
export function lon<F extends PlainField>(field: F & Allowed<IsKind<F, "geoPoint">>): Identifier<FieldInfoOf<F>["table"], "number", number, MultiOf<F>> {
  return coordinate("lon", field) as never;
}

/** The latitude of a geoPoint field. */
export function lat<F extends PlainField>(field: F & Allowed<IsKind<F, "geoPoint">>): Identifier<FieldInfoOf<F>["table"], "number", number, MultiOf<F>> {
  return coordinate("lat", field) as never;
}

type Argument = PlainField | FilterExpr;
/** Functions take identifiers of the domains D and no other function. */
type IsArgument<X, D extends string> = X extends FunctionExpr ? false : [DomainOfOperand<X>] extends [never] ? false : [DomainOfOperand<X>] extends [D] ? true : false;
type Coordinate = number | Argument;
type CoordinateOf<X> = Allowed<IsArgument<X, "number" | "json">>;
type TimeOf<X> = Allowed<X extends Date ? true : IsArgument<X, "string" | "number" | "json">>;

type ManyOf<X> = X extends AnyField ? MultiOf<X> : InfoOf<X>["many"];
/** Whether one of the arguments has several values. */
type AnyMany<X> = true extends ManyOf<X> ? true : false;

function domainOf(node: FilterOperandNode): string {
  switch (node.kind) {
    case "field":
      return node.spec.kind === "json" ? "json" : node.spec.kind === "number" ? "number" : node.spec.kind === "bool" ? "boolean" : "string";
    case "filterMacro":
      return (NUMBER_MACROS as readonly string[]).includes(node.name) ? "number" : "string";
    case "filterModifier":
      return node.modifier === "length" ? "number" : "string";
    case "filterPath":
      return node.field.spec.kind === "json" ? "json" : "number";
    default:
      return "other";
  }
}

function argument(name: string, value: unknown, domains: readonly string[]): FilterOperandNode {
  const node = isField(value) ? fieldOperand(value) : isFilterExpr(value) ? value.node : undefined;
  if (node === undefined || !domains.includes(domainOf(node))) {
    throw new PbQueryError(`${name}() takes a ${domains.join(" or ")} field, macro or path here; functions cannot be nested`);
  }
  return node;
}

/**
 * The distance in kilometres between two points. PocketBase compares a distance over several values, such as the places behind a
 * multiple relation, as any-of under every sign, so such a distance takes the any-of functions only and not() refuses it. A
 * coordinate that is no number, or missing, gives NULL.
 */
export function geoDistance<const A extends Coordinate, const B extends Coordinate, const C extends Coordinate, const D extends Coordinate>(
  lonA: A & CoordinateOf<A>,
  latA: B & CoordinateOf<B>,
  lonB: C & CoordinateOf<C>,
  latB: D & CoordinateOf<D>,
): FunctionResult<TableOfOperand<A | B | C | D>, "number", AnyMany<A | B | C | D>>;
export function geoDistance(...args: readonly unknown[]): FilterExpr {
  if (args.length !== 4) throw new PbQueryError(`geoDistance() takes 4 arguments, got ${args.length}`);
  const nodes = args.map((value) => {
    if (typeof value !== "number") return argument("geoDistance", value, ["number", "json"]);
    if (!Number.isFinite(value)) throw new PbQueryError(`geoDistance() takes finite numbers, got ${value}`);
    return valueNode(value);
  });
  return expr({ kind: "filterFunction", name: "geoDistance", args: Object.freeze(nodes) });
}

const MAX_STRFTIME_ARGS = 10;
type Modifiers = readonly [string?, string?, string?, string?, string?, string?, string?, string?];

/**
 * SQLite's strftime(format, time, ...modifiers) as text, of the current time without a time. The time is a date text, a Julian day
 * or Unix time number, or a field, macro or path; at most eight modifiers such as "+1 day" follow. A time SQLite cannot read gives
 * the empty text.
 */
export function strftime(format: string): FunctionResult<never, "string", false>;
export function strftime<const X extends string | number | Date | Argument>(
  format: string,
  time: X & TimeOf<X>,
  ...modifiers: Modifiers
): FunctionResult<TableOfOperand<X>, "string", AnyMany<X>>;
export function strftime(...args: readonly unknown[]): FilterExpr {
  if (args.length === 0 || args.length > MAX_STRFTIME_ARGS) throw new PbQueryError(`strftime() takes 1 to ${MAX_STRFTIME_ARGS} arguments, got ${args.length}`);
  const nodes = args.map((value, i) => {
    if (i === 1 && typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) return argument("strftime", value, ["string", "number", "json"]);
    if (i !== 1 && typeof value !== "string") throw new PbQueryError(`strftime() takes ${i === 0 ? "a format text first" : "texts as modifiers"}`);
    return valueNode(value);
  });
  return expr({ kind: "filterFunction", name: "strftime", args: Object.freeze(nodes) });
}
