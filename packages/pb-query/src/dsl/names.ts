import { PbQueryError } from "../ast/errors.js";
import { META, type AnyRecordCollection, type AnyTable, type CollectionKind, type FieldDefs, type TableMeta } from "../schema/tables.js";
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

/**
 * The collection ID of the schema snapshot a generated collection was declared from, also through alias(). A declaration
 * without an ID is refused: its name is not an ID.
 */
export function collectionIdOf(collection: { readonly [META]: TableMeta<string, string, CollectionKind, FieldDefs, string> }): string;
export function collectionIdOf(collection: AnyRecordCollection): string {
  const { id, name } = collection[META];
  if (id === undefined) {
    throw new PbQueryError(`collectionIdOf(): ${name} is declared without a collection ID; regenerate its module with pb-query generate or read the live ID with createCollections(app).get()`);
  }
  return id;
}
