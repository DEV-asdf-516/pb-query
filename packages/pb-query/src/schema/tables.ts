import type { FieldDef, FieldSpec } from "./fields.js";
import { assertIdentifier } from "./identifiers.js";

export type CollectionKind = "base" | "auth" | "view";
export type TableKind = CollectionKind | "table";
export type FieldDefs = Readonly<Record<string, FieldDef>>;

export const META: unique symbol = Symbol("pb-query.table");

/** What collection() takes from a schema snapshot beyond the name, kind and fields. */
export interface CollectionOptions {
  /** The collection's ID in the schema snapshot; another environment can have another one. */
  readonly id?: string | undefined;
  readonly system?: boolean | undefined;
}

/** I: string when the declaration carries a collection ID; the default means no known ID, which collectionIdOf() refuses. */
export interface TableMeta<
  A extends string = string,
  N extends string = string,
  K extends TableKind = TableKind,
  F extends FieldDefs = FieldDefs,
  I extends string | undefined = string | undefined,
> {
  readonly name: N;
  readonly alias: A;
  readonly kind: K;
  readonly recordApi: K extends "table" ? false : true;
  readonly fields: F;
  readonly id: I;
  readonly system: boolean;
}

export interface AnyTable {
  readonly [META]: TableMeta;
}
export interface AnyRecordCollection {
  readonly [META]: TableMeta<string, string, CollectionKind>;
}

/** Builds the field objects of a declared table; injected by the DSL so the schema layer never imports it. */
export type BindField = (table: string, alias: string, name: string, spec: FieldSpec) => object;

/** Validates and freezes a table declaration: identifier checks, bound field objects and metadata under META. */
export function declareTable(name: string, alias: string, kind: TableKind, fields: FieldDefs, bind: BindField, options?: CollectionOptions): AnyTable {
  assertIdentifier(name, "table name");
  assertIdentifier(alias, "alias");
  const bound: Record<string, object> = {};
  for (const [key, def] of Object.entries(fields) as [string, FieldDef][]) {
    assertIdentifier(key, "field name");
    bound[key] = bind(name, alias, key, def.spec);
  }
  const meta: TableMeta = Object.freeze({
    name,
    alias,
    kind,
    recordApi: kind !== "table",
    fields: Object.freeze({ ...fields }),
    id: options?.id,
    system: options?.system === true,
  });
  return Object.freeze(Object.assign(bound, { [META]: meta }));
}
