import { declareTable, META, type AnyTable, type CollectionKind, type CollectionOptions, type FieldDefs, type TableKind, type TableMeta } from "../schema/tables.js";
import { f, RUNTIME_KIND, type DefInfo, type FieldDef } from "../schema/fields.js";
import { PbQueryError } from "../ast/errors.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { bindField, sortOf, type BoundField, type Field, type Sort } from "./field.js";
import type { FullRecord } from "./record.js";

declare const OWNER: unique symbol;

/** The full record type of the collection a relation field is declared on; read by via(). */
export type OwnerOf<F> = F extends { readonly [OWNER]?: infer O } ? O : never;

export type { AnyRecordCollection, AnyTable } from "../schema/tables.js";

/** PocketBase can omit an auth collection's email and tokenKey from a response, so reads type them as optional (hidden). */
type AuthOptionalField = "email" | "tokenKey";

type AsHidden<D extends DefInfo> = DefInfo<D["kind"], D["value"], D["multi"], D["nullable"], D["required"], true, D["target"], D["targetRecord"], D["autogenerate"]>;

type BoundMember<A extends string, K extends TableKind, P extends string, Def> = K extends "auth"
  ? P extends AuthOptionalField
    ? Def extends FieldDef<infer D>
      ? Field<A, P, AsHidden<D>>
      : never
    : BoundField<A, P, Def>
  : BoundField<A, P, Def>;

type OwnedMember<Self, A extends string, K extends TableKind, P extends string, Def> = Def extends FieldDef<infer D>
  ? D["kind"] extends "relation"
    ? BoundMember<A, K, P, Def> & { readonly [OWNER]?: FullRecord<Self> }
    : BoundMember<A, K, P, Def>
  : BoundMember<A, K, P, Def>;

export type Table<A extends string, N extends string, K extends TableKind, F extends FieldDefs, I extends string | undefined = string | undefined> = {
  readonly [P in keyof F & string]: OwnedMember<Table<A, N, K, F>, A, K, P, F[P]>;
} & { readonly [META]: TableMeta<A, N, K, F, I> };

/** I: string for a collection declared with its schema snapshot's ID; modules generated without IDs leave it out. */
export type RecordCollection<N extends string, K extends CollectionKind, F extends FieldDefs, I extends string | undefined = string | undefined> = Table<N, N, K, F, I>;
export type SqlTable<N extends string, F extends FieldDefs> = Table<N, N, "table", F>;

export type Aliased<T extends AnyTable, A extends string> =
  T[typeof META] extends TableMeta<string, infer N, infer K, infer F, infer I> ? Table<A, N, K, F, I> : never;

/** options: the ID and system flag of the schema snapshot, which generated modules pass. */
export function collection<const N extends string, const K extends CollectionKind, const F extends FieldDefs>(
  name: N,
  kind: K,
  fields: F,
  options: CollectionOptions & { readonly id: string },
): RecordCollection<N, K, F, string>;
export function collection<const N extends string, const K extends CollectionKind, const F extends FieldDefs>(
  name: N,
  kind: K,
  fields: F,
  options?: CollectionOptions,
): RecordCollection<N, K, F>;
export function collection(name: string, kind: CollectionKind, fields: FieldDefs, options?: CollectionOptions): AnyTable {
  return declareTable(name, name, kind, fields, bindField, options);
}

type IdDef = DefInfo<"text", string, false, false, true, false, never, never, false, false, never, false>;
type DynamicDef = DefInfo<"json", unknown, false, true, false, false, never, never, false, false, never, false>;

/** A field whose kind is known at run time only: its values are unknown and it compares through the functions of pb-query/filter. */
export type DynamicField<T extends string = string, N extends string = string> = Field<T, N, DynamicDef> & {
  asc(): Sort<T, N, unknown>;
  desc(): Sort<T, N, unknown>;
};

/** F: the field names, where they are literals; otherwise any name gives a field, and one that was not declared is undefined. */
export type DynamicCollection<N extends string = string, K extends CollectionKind = CollectionKind, F extends string = string> = {
  readonly [P in F | "id"]: P extends "id" ? Field<N, P, IdDef> : DynamicField<N, P>;
} & { readonly [META]: TableMeta<N, N, K> };

function bindDynamic(table: string, alias: string, name: string, spec: FieldDef["spec"]): object {
  const field = bindField(table, alias, name, spec) as Pick<DynamicField, "node">;
  if (name === "id") return field;
  const sort = (direction: "asc" | "desc") => () => sortOf(Object.freeze({ kind: "sort" as const, expr: field.node, direction }));
  return Object.freeze({ ...field, asc: sort("asc"), desc: sort("desc") });
}

/**
 * A collection that is known at run time only. The name and the field names must be identifiers, and the values of every field
 * but id are unknown; where the field kinds are known, use collection(). In hooks the live collection says how a field is read,
 * and reading a hidden, password or missing field by name throws PbQueryError.
 */
export function dynamicCollection<const N extends string, const K extends CollectionKind, const F extends string>(
  name: N,
  kind: K,
  fieldNames: readonly F[],
): DynamicCollection<N, K, F> {
  const unknownKind: FieldDef = Object.freeze({ spec: Object.freeze({ ...f.json().spec, [RUNTIME_KIND]: true }) });
  const fields: FieldDefs = { ...Object.fromEntries(fieldNames.map((field) => [field, unknownKind])), id: f.text({ required: true }) };
  return declareTable(name, name, kind, fields, bindDynamic) as DynamicCollection<N, K, F>;
}

export function table<const N extends string, const F extends FieldDefs>(name: N, fields: F): SqlTable<N, F> {
  return declareTable(name, name, "table", fields, bindField) as SqlTable<N, F>;
}

/** The schema an inSchema() table is qualified with. */
export const SCHEMA: unique symbol = Symbol("pb-query.schema");

/** The schema of an inSchema() table; undefined for any other table. */
export function schemaOf(table: AnyTable): string | undefined {
  return (table as { readonly [SCHEMA]?: string })[SCHEMA];
}

/**
 * The same table qualified by schema: as a FROM/JOIN source or a write target it renders schema.name, and its columns,
 * where the table is named by its name, schema.name.column. schema is a plain identifier, written into the SQL, never bound.
 */
export function inSchema<T extends AnyTable>(schema: string, table: T): T {
  if (typeof table !== "object" || table === null || !(META in table)) throw new PbQueryError("inSchema() takes a table() or collection() declaration");
  assertIdentifier(schema, "schema name");
  return Object.freeze({ ...table, [SCHEMA]: schema });
}

export function alias<T extends AnyTable, const A extends string>(source: T, name: A): Aliased<T, A> {
  const meta = source[META];
  return declareTable(meta.name, name, meta.kind, meta.fields, bindField, meta) as Aliased<T, A>;
}
