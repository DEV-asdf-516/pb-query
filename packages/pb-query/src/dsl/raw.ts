import { PbQueryError } from "../ast/errors.js";
import type { ConditionNode, FieldNode } from "../ast/nodes.js";
import { rawFilterNode, type RawFilterNode } from "../ast/record.js";
import { rawNode, tableValueNode, type RawNode, type RawScanType, type SqlConditionNode } from "../ast/sql.js";
import { META, type AnyTable } from "../schema/tables.js";
import { CONDITION_METHODS, boundMethods, condition, type Condition, type RecordCondition } from "./conditions.js";
import { valueNode, type FieldBase } from "./field.js";
import type { AliasOf, AnyField } from "./record.js";
import { EXPR_METHODS, isExprNode, withNode, type RawSql, type SqlExpr } from "./sql-expr.js";

function isConditionObject(value: object): value is { readonly node: ConditionNode } {
  return typeof (value as { and?: unknown }).and === "function" && "node" in value;
}

function rejectObject(value: object, tag: string): never {
  throw new PbQueryError(`${tag}\`...\` cannot interpolate ${"node" in value ? "this pb-query object" : "an object"}; pass a field, expression, condition or a scalar value`);
}

function sqlPart(value: unknown): RawNode["values"][number] {
  if (isExprNode(value)) return value.node;
  if (typeof value !== "object" || value === null || value instanceof Date) return valueNode(value);
  if (META in value) {
    const meta = (value as AnyTable)[META];
    return tableValueNode(meta.name, meta.alias);
  }
  if (isConditionObject(value)) return value.node as SqlConditionNode;
  return rejectObject(value, "sql");
}

/** Tables referenced by raw interpolations: tables by alias, fields by their table, expressions and conditions by theirs. */
export type RawTables<V extends readonly unknown[]> = V[number] extends infer X
  ? X extends { readonly [META]: unknown }
    ? AliasOf<X>
    : X extends FieldBase<infer I>
      ? I["table"]
      : X extends Condition<never, infer S>
        ? S
        : X extends SqlExpr<infer E>
          ? E["tables"]
          : never
  : never;

/** sql`...` is an SQL expression and an SQL condition over the same raw node. */
const RAW_PROTO = boundMethods(Object.prototype, { ...EXPR_METHODS, ...CONDITION_METHODS });

function rawSql(scan: RawScanType, strings: TemplateStringsArray, values: readonly unknown[]): unknown {
  const node: RawNode = rawNode(scan, strings, values.map(sqlPart));
  return withNode(RAW_PROTO, node);
}

/** The only interpolations a call with an explicit type argument accepts: its tables cannot be inferred (DEC-021). */
export type RawScalar = string | number | boolean | Date;

/** What sql`...` can interpolate: scalars bound as parameters, fields, tables, expressions, and SQL or shared conditions. */
export type SqlInterpolation = RawScalar | AnyField | AnyTable | SqlExpr | Condition<"sql">;

/** What filter`...` can interpolate: scalars bound as parameters, fields, and Record or shared conditions. */
export type FilterInterpolation = RawScalar | AnyField | Condition<"record">;

/**
 * Each tag has two call forms. Without a type argument the values tuple is inferred and its tables reach the scope
 * check; the leading never-constrained parameter makes an explicit type argument skip that form. With a type argument
 * only scalar values may be interpolated, so no table reference can escape the check.
 */
interface TypedTag<B> {
  <NoTypeArgument extends never = never, const V extends readonly SqlInterpolation[] = readonly SqlInterpolation[]>(
    strings: TemplateStringsArray,
    ...values: V
  ): RawSql<B, RawTables<V> | NoTypeArgument, true>;
  <T extends B>(strings: TemplateStringsArray, ...values: RawScalar[]): RawSql<T, never, true>;
}

export interface SqlTag {
  <NoTypeArgument extends never = never, const V extends readonly SqlInterpolation[] = readonly SqlInterpolation[]>(
    strings: TemplateStringsArray,
    ...values: V
  ): RawSql<unknown, RawTables<V> | NoTypeArgument>;
  <T>(strings: TemplateStringsArray, ...values: RawScalar[]): RawSql<T>;
  /** Selected as a nullable INTEGER: number | null. */
  readonly int: TypedTag<number>;
  /** Selected as a nullable NUMERIC (float): number | null. */
  readonly real: TypedTag<number>;
  /** Selected as a nullable BOOLEAN: boolean | null. */
  readonly bool: TypedTag<boolean>;
  /** Selected as a nullable TEXT: string | null. */
  readonly text: TypedTag<string>;
}

const typedTag = (scan: RawScanType) => (strings: TemplateStringsArray, ...values: unknown[]) => rawSql(scan, strings, values);

/**
 * Parameterized raw SQL for what the builder does not cover. Plain values are bound as {:pN}; pb-query fields, tables,
 * expressions and conditions render as quoted identifiers or compiled fragments. Strings are never promoted to SQL.
 * sql`...` is scanned as text when selected; sql.int, sql.real, sql.bool and sql.text pick the scan type explicitly.
 */
export const sql: SqlTag = Object.freeze(
  Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => rawSql("TEXT", strings, values), {
    int: typedTag("INTEGER"),
    real: typedTag("NUMERIC"),
    bool: typedTag("BOOLEAN"),
    text: typedTag("TEXT"),
  }),
) as unknown as SqlTag;

function filterPart(value: unknown): RawFilterNode["values"][number] {
  if (typeof value !== "object" || value === null || value instanceof Date) return valueNode(value);
  const node = (value as { node?: { kind?: string } }).node;
  if (node?.kind === "field") return node as FieldNode;
  if (isConditionObject(value)) return value.node;
  return rejectObject(value, "filter");
}

/** Parameterized raw Record API filter: values are bound as {:pN}, fields render as their filter names, conditions as compiled groups. */
export function filter<const V extends readonly FilterInterpolation[]>(strings: TemplateStringsArray, ...values: V): RecordCondition<RawTables<V>> {
  const node: RawFilterNode = rawFilterNode(strings, values.map(filterPart));
  return condition<"record", RawTables<V>>(node as unknown as ConditionNode);
}
