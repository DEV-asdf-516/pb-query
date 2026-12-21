import { PbQueryError } from "../ast/errors.js";
import { filterCompareNode, filterLiteralNode, isReference, type FilterConditionNode, type FilterPathNode, type FilterStateNode } from "../ast/filter.js";
import type { ConditionNode, FieldNode } from "../ast/nodes.js";
import { f, type DefInfo, type FieldKind, type FieldSpec } from "../schema/fields.js";
import { META, type TableMeta } from "../schema/tables.js";
import { condition, type Condition, type RequestTarget } from "./conditions.js";
import { isField, type FieldBase, type FieldInfo, type FieldInfoOf, type RecordPath } from "./field.js";
import { isFilterExpr, type DomainOfOperand, type FilterExpr, type TableOfOperand } from "./filter-operands.js";
import { BACK_RELATION, type AliasOf, type AnyField, type Within } from "./record.js";

/** Where a rule is evaluated: RequestInfo.context of PocketBase 0.40.6. */
export type RequestContext = "default" | "expand" | "realtime" | "protectedFile" | "batch" | "oauth2" | "otp" | "password";
/** The HTTP methods PocketBase 0.40.6 routes. */
export type RequestMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "SEARCH";

/** A value of the request in a rule: an operand of the comparison functions and, where PocketBase has them, of the modifiers. */
export type RequestField<T extends string, N extends string, D extends DefInfo> = FieldBase<FieldInfo<T, N, D>> & RecordPath;

type PlainDef<K extends FieldKind, V> = DefInfo<K, V, false, false, false, false, never, never, false>;
/** A value no modifier applies to: the modifier functions take single kinds, so they refuse the union of all. */
type Unmodified<T extends string, N extends string, V extends string> = RequestField<T, N, PlainDef<FieldKind, V>>;

type Allowed<T> = [T] extends [true] ? unknown : never;
type PlainField = AnyField & { readonly [BACK_RELATION]?: never };
type NameOf<F> = FieldInfoOf<F>["name"];
type DefOf<F> = FieldInfoOf<F>["def"];
type TableOf<F> = FieldInfoOf<F>["table"];
type Dotted = `${string}.${string}`;

type QueryName<N extends string> = N extends "" | `${string}${"." | ":" | "-" | " "}${string}` ? never : unknown;
type HeaderName<N extends string> = string extends N ? unknown : N extends Lowercase<N> ? QueryName<N> : never;

type AuthCollection = { readonly [META]: TableMeta<string, string, "auth"> };

export interface RequestAuth {
  /** The fields of the signed-in record, and path() and via() fields that start there. */
  <C extends AuthCollection>(collection: C): <const F extends PlainField>(field: F & Within<F, AliasOf<C>>) => RequestField<"@request.auth", NameOf<F>, DefOf<F>>;
  readonly id: RequestField<"@request.auth", "id", PlainDef<"text", string>>;
  readonly email: RequestField<"@request.auth", "email", PlainDef<"email", string>>;
  readonly emailVisibility: RequestField<"@request.auth", "emailVisibility", PlainDef<"bool", boolean>>;
  readonly verified: RequestField<"@request.auth", "verified", PlainDef<"bool", boolean>>;
  readonly collectionId: Unmodified<"@request.auth", "collectionId", string>;
  readonly collectionName: Unmodified<"@request.auth", "collectionName", string>;
}

/** The body has no back-relations of its own, only those of the records its relations name. */
type IsBodyField<F> = [Extract<TableOf<F>, `@${string}`>] extends [never]
  ? NameOf<F> extends `${infer First}.${string}`
    ? First extends `${string}_via_${string}`
      ? false
      : true
    : true
  : false;
/** The relation table marks what can lead to other records, where PocketBase ignores :isset and :changed. */
type BodyTable<F> = NameOf<F> extends Dotted ? "@request.body.relation" : DefOf<F>["kind"] extends "relation" ? "@request.body.relation" : "@request.body";

/** A body operand also keeps the table of its field, so it belongs in rules of that collection only. */
export type BodyField<F> = RequestField<BodyTable<F> | TableOf<F>, NameOf<F>, DefOf<F>>;

export interface RequestOperands {
  /** @request.context, where the rule is evaluated. */
  readonly context: Unmodified<"@request", "context", RequestContext>;
  /** @request.method, in upper case. */
  readonly method: Unmodified<"@request", "method", RequestMethod>;
  /**
   * @request.query.<name>, the first value of a query parameter as text. PocketBase turns a numeric text into a number when the
   * rule's collection has a number field of the same name; the text "5" does not equal it then.
   */
  query<const N extends string>(name: N & QueryName<N>): RequestField<"@request.query", N, PlainDef<"text", string>>;
  /** @request.headers.<name>, the first value of a header as text. X-Token is "x_token". A name like a number field's acts as in query(). */
  headers<const N extends string>(name: N & HeaderName<N>): RequestField<"@request.headers", N, PlainDef<"text", string>>;
  /**
   * @request.auth: request.auth.id and the other values every auth record has, and request.auth(USERS)(USERS.team) for the fields
   * of a collection. A field that the signed-in record's collection lacks is null, so compare collectionName too when several auth
   * collections have a field of one name. For a guest everything is null, which equals the empty text: OWNER = request.auth.id
   * holds for a guest on a record without an owner.
   */
  readonly auth: RequestAuth;
  /** @request.body.<field>, the submitted value of a field of the rule's collection, or a path() through a submitted relation. */
  body<const F extends PlainField>(field: F & Allowed<IsBodyField<F>>): BodyField<F>;
}

function requestField(table: string, name: string, spec: FieldSpec): FieldBase {
  const node: FieldNode = Object.freeze({ kind: "field", table, alias: table, name, spec, recordPath: true });
  return Object.freeze({ node });
}

/** A read-only text: no modifier function takes the autodate kind. */
const unmodified = (table: string, name: string) => requestField(table, name, f.autodate().spec);

function query(name: string): FieldBase {
  if (!/^\w+$/.test(name)) throw new PbQueryError(`${JSON.stringify(name)} is no query parameter a rule can name: use letters, digits and _`);
  return requestField("@request.query", name, f.text().spec);
}

function headers(name: string): FieldBase {
  if (!/^[a-z0-9_]+$/.test(name)) throw new PbQueryError(`${JSON.stringify(name)} is no header name in a rule: PocketBase stores X-Token as x_token`);
  return requestField("@request.headers", name, f.text().spec);
}

function auth(collection: AuthCollection): (field: unknown) => FieldBase {
  const { name, kind } = collection[META] as TableMeta;
  if (kind !== "auth") throw new PbQueryError(`${name} is no auth collection; @request.auth is a record of one`);
  return (field) => {
    if (!isField(field) || BACK_RELATION in field || field.node.table !== name) {
      throw new PbQueryError(`@request.auth takes a field of ${name}, or a path() or via() field that starts there`);
    }
    return requestField("@request.auth", field.node.name, field.node.spec);
  };
}

function body(field: unknown): FieldBase {
  if (!isField(field) || BACK_RELATION in field || isReference(field.node)) {
    throw new PbQueryError("@request.body takes a field of the rule's collection, or a path() field that starts there");
  }
  const { table, name, spec } = field.node;
  if (/^\w+_via_\w+\./.test(name)) throw new PbQueryError(`${name}: a request body has no back-relations, and PocketBase reads this as null`);
  // compileRule() reads the collection after the colon; it is not part of the text.
  return requestField(`@request.body:${table}`, name, spec);
}

/**
 * The request a rule is evaluated for, as operands of the comparison functions: eq(POSTS.author, request.auth.id),
 * ne(request.body(POSTS.status), "live"). compileRule() takes them; SDK queries only inside superuserFilter().
 */
export const request = /* @__PURE__ */ Object.freeze({
  context: /* @__PURE__ */ unmodified("@request", "context"),
  method: /* @__PURE__ */ unmodified("@request", "method"),
  query,
  headers,
  auth: /* @__PURE__ */ Object.freeze(
    /* @__PURE__ */ Object.assign((collection: AuthCollection) => auth(collection), {
      id: /* @__PURE__ */ requestField("@request.auth", "id", /* @__PURE__ */ f.text().spec),
      email: /* @__PURE__ */ requestField("@request.auth", "email", /* @__PURE__ */ f.email().spec),
      emailVisibility: /* @__PURE__ */ requestField("@request.auth", "emailVisibility", /* @__PURE__ */ f.bool().spec),
      verified: /* @__PURE__ */ requestField("@request.auth", "verified", /* @__PURE__ */ f.bool().spec),
      collectionId: /* @__PURE__ */ unmodified("@request.auth", "collectionId"),
      collectionName: /* @__PURE__ */ unmodified("@request.auth", "collectionName"),
    }),
  ),
  body,
}) as unknown as RequestOperands;

const isBody = (node: FieldNode): boolean => node.table.startsWith("@request.body:");
const isOwn = (node: FieldNode): boolean => !node.name.includes(".");

const stateCondition = (modifier: FilterStateNode["modifier"], operand: FieldNode | FilterPathNode) => {
  const node: FilterConditionNode = filterCompareNode("eq", false, Object.freeze({ kind: "filterState", modifier, operand }), filterLiteralNode(true));
  return condition<RequestTarget, never>(node as unknown as ConditionNode);
};

type InTables<T extends string> = Condition<RequestTarget, Exclude<T, `@${string}`>>;

type HasIsset<X> = X extends FilterExpr
  ? [DomainOfOperand<X>] extends ["json"]
    ? "@request.body" extends TableOfOperand<X>
      ? true
      : false
    : false
  : NameOf<X> extends Dotted
    ? false
    : [Extract<TableOf<X>, "@request.query" | "@request.headers" | `@request.body${string}`>] extends [never]
      ? false
      : true;

/**
 * operand:isset, whether the request has the query parameter, header, body field or JSON path in the body, also with an empty or null
 * value; not(isset(...)) is the opposite. PocketBase ignores :isset without an error on everything else, such as @request.auth.
 */
export function isset<X extends PlainField | FilterExpr>(operand: X & Allowed<HasIsset<X>>): InTables<TableOfOperand<X>> {
  const node: FieldNode | FilterPathNode | undefined = isField(operand) ? operand.node : isFilterExpr(operand) && operand.node.kind === "filterPath" ? operand.node : undefined;
  const field = node?.kind === "filterPath" ? (node.field.spec.kind === "json" ? node.field : undefined) : node;
  const settable = field !== undefined && isOwn(field) && (isBody(field) || (field === node && /^@request\.(query|headers)$/.test(field.table)));
  if (node === undefined || !settable) throw new PbQueryError("isset() takes request.query(), request.headers(), a field of request.body() or a jsonPath() into one");
  return stateCondition("isset", node);
}

type HasChanged<F> = NameOf<F> extends Dotted ? false : [Extract<TableOf<F>, `@request.body${string}`>] extends [never] ? false : DefOf<F>["kind"] extends "password" | "geoPoint" ? false : true;

/**
 * field:changed, whether the body has the field with another value than the stored record. A password or geoPoint would always count
 * as changed, because PocketBase compares the stored text of it, so they are refused.
 */
export function changed<F extends PlainField>(field: F & Allowed<HasChanged<F>>): InTables<TableOf<F>> {
  if (!isField(field) || !isBody(field.node) || !isOwn(field.node)) throw new PbQueryError("changed() takes a field of request.body()");
  const { name, spec } = field.node;
  if (spec.kind === "password" || spec.kind === "geoPoint") throw new PbQueryError(`changed() takes no ${spec.kind} field: PocketBase reports ${name} as changed whenever it is submitted`);
  return stateCondition("changed", field.node);
}
