import { PbQueryError } from "../ast/errors.js";
import { filterCommentNode, filterCompareNode, filterLiteralNode, filterSuperuserNode, isAnyOfOnly, type FilterConditionNode, type FilterOperandNode, type FilterSign } from "../ast/filter.js";
import type { ConditionNode } from "../ast/nodes.js";
import { condition, type CollectionTarget, type Condition, type RequestTarget, type SuperuserTarget } from "./conditions.js";
import { isField, valueNode } from "./field.js";
import { fieldOperand, isFilterExpr, type AnyOfOnly, type DomainOfOperand, type FilterExpr, type FunctionExpr, type TableOfOperand, type ValuesOfOperand } from "./filter-operands.js";
import type { BACK_RELATION, AnyField } from "./record.js";

/** A value bound as a parameter. true, false and null are written as the filter literals. */
export type FilterValue = string | number | boolean | Date | null;

/** What a filter comparison takes on either side: a field, a path() or via() field, a macro, modifier, path or function, or a value. */
export type FilterOperand = FilterValue | FilterExpr | (AnyField & { readonly [BACK_RELATION]?: never });

/** A JSON value compares with every domain. */
type SameDomain<L, R> = [L] extends [never] ? false : [R] extends [never] ? false : "json" extends L | R ? true : [L] extends [R] ? true : [R] extends [L] ? true : false;

type Reference = AnyField | FilterExpr;

type Matches<L, R> = L extends Reference
  ? R extends Reference
    ? SameDomain<DomainOfOperand<L>, DomainOfOperand<R>>
    : [DomainOfOperand<L>] extends [never]
      ? false
      : R extends ValuesOfOperand<L>
        ? true
        : false
  : R extends Reference
    ? Matches<R, L>
    : SameDomain<DomainOfOperand<L>, DomainOfOperand<R>>;

type Allowed<T> = [T] extends [true] ? unknown : never;
type Known<X> = [DomainOfOperand<X>] extends [never] ? false : true;

/** = and != also compare with null. */
type Equatable<L, R> = Allowed<
  null extends L | R ? (Known<L> extends true ? (Known<R> extends true ? NonNullMatches<L, R> : false) : false) : Matches<L, R>
>;
/** null compares with any operand, so only the other members of a nullable side must match. */
type NonNullMatches<L, R> = unknown extends L | R ? true : L extends null ? true : R extends null ? true : Matches<L, R>;
/** Ordering compares numbers, text and dates. */
type Orderable<L, R> = Allowed<Extract<DomainOfOperand<L> | DomainOfOperand<R>, "boolean" | "null"> extends never ? Matches<L, R> : false>;
/** LIKE reads both sides as text. */
type Text<X> = [DomainOfOperand<X>] extends ["string" | "json"] ? ([DomainOfOperand<X>] extends [never] ? false : true) : false;
/** PocketBase rewrites the arguments of a function on the right as patterns, so none goes there. */
type Likeable<L, R> = Allowed<L extends Date ? false : R extends Date | FunctionExpr ? false : Text<L> extends true ? Text<R> : false>;

/** Only an any-of sign compares geoDistance() over several values. */
type AllOf<L, R> = Allowed<true extends AnyOfOnly<L> | AnyOfOnly<R> ? false : true>;

type Referenced<T extends string, P extends string> = [Extract<T, P>] extends [never] ? false : true;
type ContextOf<T extends string> = Referenced<T, `@request${string}`> extends true ? RequestTarget : Referenced<T, `@collection.${string}`> extends true ? CollectionTarget : "record";
/** A reference is no table of the query; it limits where the condition may run instead. */
type InContext<T extends string> = Condition<ContextOf<T>, Exclude<T, `@${string}`>>;
type Compared<L, R> = InContext<TableOfOperand<L> | TableOfOperand<R>>;

type EqualitySign = <const L extends FilterOperand, const R extends FilterOperand>(left: L, right: R & Equatable<L, R> & AllOf<L, R>) => Compared<L, R>;
type AnyEqualitySign = <const L extends FilterOperand, const R extends FilterOperand>(left: L, right: R & Equatable<L, R>) => Compared<L, R>;
type OrderSign = <const L extends FilterOperand, const R extends FilterOperand>(left: L, right: R & Orderable<L, R> & AllOf<L, R>) => Compared<L, R>;
type AnyOrderSign = <const L extends FilterOperand, const R extends FilterOperand>(left: L, right: R & Orderable<L, R>) => Compared<L, R>;
type LikeSign = <const L extends FilterOperand, const R extends FilterOperand>(left: L, right: R & Likeable<L, R> & AllOf<L, R>) => Compared<L, R>;
type AnyLikeSign = <const L extends FilterOperand, const R extends FilterOperand>(left: L, right: R & Likeable<L, R>) => Compared<L, R>;

const recordCondition = (node: FilterConditionNode) => condition<"record", never>(node as unknown as ConditionNode);

function operandNode(value: unknown): FilterOperandNode {
  if (value === null || typeof value === "boolean") return filterLiteralNode(value);
  if (isField(value)) return fieldOperand(value);
  if (isFilterExpr(value)) return value.node;
  if (value instanceof Uint8Array) throw new PbQueryError("A Uint8Array is an SQL BLOB value and cannot be used in Record API filters");
  if (value !== undefined && typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) {
    throw new PbQueryError("A filter operand is a field, a filter expression such as macro.now, a string, number, boolean or Date value, or null; SQL expressions and param() slots are SQL-only");
  }
  return valueNode(value);
}

const compare = (sign: FilterSign, any: boolean) => (left: unknown, right: unknown) => {
  const l = operandNode(left);
  const r = operandNode(right);
  if ((sign === "like" || sign === "notLike") && r.kind === "filterFunction") {
    throw new PbQueryError(`${r.name}() cannot be a pattern: PocketBase reads its arguments as patterns there; put it on the left`);
  }
  if (!any && (isAnyOfOnly(l) || isAnyOfOnly(r))) {
    throw new PbQueryError("PocketBase compares geoDistance() over several values as any-of only; use anyLt(), anyGt() or another any-of function");
  }
  return recordCondition(filterCompareNode(sign, any, l, r));
};

/** left = right. Empty text and null are equal. */
export const eq = compare("eq", false) as EqualitySign;
/** left != right. */
export const ne = compare("ne", false) as EqualitySign;
/** left < right. */
export const lt = compare("lt", false) as OrderSign;
/** left <= right. */
export const lte = compare("lte", false) as OrderSign;
/** left > right. */
export const gt = compare("gt", false) as OrderSign;
/** left >= right. */
export const gte = compare("gte", false) as OrderSign;
/**
 * left ~ pattern with PocketBase's own wildcards: a value with a % of its own is the LIKE pattern, in which _ is any one
 * character; a value without one is searched for as it is, and a field on the right is searched for with its own wildcards.
 * contains(), startsWith() and endsWith() take wildcards as plain characters instead.
 */
export const like = compare("like", false) as LikeSign;
/** left !~ pattern; see like(). */
export const notLike = compare("notLike", false) as LikeSign;

// The any-of forms differ only for operands with several values, such as a multiple field or a path over a multiple relation.
/** left ?= right: at least one of the values is equal, where eq() needs all of them. */
export const anyEq = compare("eq", true) as AnyEqualitySign;
/** left ?!= right: at least one of the values differs. */
export const anyNe = compare("ne", true) as AnyEqualitySign;
/** left ?< right: at least one of the values is less. */
export const anyLt = compare("lt", true) as AnyOrderSign;
/** left ?<= right: at least one of the values is less or equal. */
export const anyLte = compare("lte", true) as AnyOrderSign;
/** left ?> right: at least one of the values is greater. */
export const anyGt = compare("gt", true) as AnyOrderSign;
/** left ?>= right: at least one of the values is greater or equal. */
export const anyGte = compare("gte", true) as AnyOrderSign;
/** left ?~ pattern: at least one of the values matches; see like(). */
export const anyLike = compare("like", true) as AnyLikeSign;
/** left ?!~ pattern: at least one of the values does not match; see like(). */
export const anyNotLike = compare("notLike", true) as AnyLikeSign;

// The pinned scanner ends a comment at \n, and at NUL, after which it would read the rest of the text as filter.
const COMMENT_END = /[\n\r\u2028\u2029\0]/;

/**
 * The condition with a // comment. Every comment of a filter is written on its own line before the expression, because the
 * parser reads brackets and quotes of a comment inside a group as syntax. A condition without a filter gets no comment.
 */
export function comment<T extends "record", S extends string>(target: Condition<T, S>, text: string): Condition<T, S> {
  if (typeof text !== "string" || COMMENT_END.test(text)) throw new PbQueryError("comment() takes one line of text without line breaks or NUL");
  if (target.node.kind === "empty") return target;
  return recordCondition(filterCommentNode(text, target.node)) as unknown as Condition<T, S>;
}

/**
 * Lets an SDK query send a condition with @collection or @request operands, which PocketBase answers with 403 unless the client is
 * a superuser. Nothing is checked or granted here: the server decides. JSVM queries treat the condition as if it were unmarked.
 */
export function superuserFilter<T extends "record", S extends string>(target: Condition<T, S>): Condition<T | SuperuserTarget, S> {
  if (target.node.kind === "empty") return target as unknown as Condition<T | SuperuserTarget, S>;
  return recordCondition(filterSuperuserNode(target.node)) as unknown as Condition<T | SuperuserTarget, S>;
}
