import { META, type AnyTable } from "../schema/tables.js";
import type { FieldNode } from "../ast/nodes.js";
import type { FieldInfoOf } from "./field.js";
import type { BACK_RELATION } from "./record.js";
import type { DERIVED_FIELD } from "./sql.js";

/**
 * Only a stored column: path() and two-argument via() fields name a dotted path, a one-argument via() handle names an
 * expand key and a derived-table field names a query output key.
 */
export type StoredColumn<F> = FieldInfoOf<F>["name"] extends `${string}.${string}`
  ? never
  : typeof BACK_RELATION extends keyof F
    ? never
    : typeof DERIVED_FIELD extends keyof F
      ? never
      : unknown;

/**
 * The stored name: a table's (never its alias) or a field's column name, typed as its exact literal.
 */
export function nameOf<T extends AnyTable>(table: T): T[typeof META]["name"];
export function nameOf<F extends { readonly node: FieldNode }>(field: F & StoredColumn<F>): FieldInfoOf<F>["name"];
export function nameOf(source: AnyTable | { readonly node: FieldNode }): string {
  return META in source ? source[META].name : source.node.name;
}
