import { declareTable, META, type AnyTable, type CollectionKind, type FieldDefs, type TableKind, type TableMeta } from "../schema/tables.js";
import type { DefInfo, FieldDef } from "../schema/fields.js";
import { bindField, type BoundField, type Field } from "./field.js";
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

export type Table<A extends string, N extends string, K extends TableKind, F extends FieldDefs> = {
  readonly [P in keyof F & string]: OwnedMember<Table<A, N, K, F>, A, K, P, F[P]>;
} & { readonly [META]: TableMeta<A, N, K, F> };

export type RecordCollection<N extends string, K extends CollectionKind, F extends FieldDefs> = Table<N, N, K, F>;
export type SqlTable<N extends string, F extends FieldDefs> = Table<N, N, "table", F>;

export type Aliased<T extends AnyTable, A extends string> =
  T[typeof META] extends TableMeta<string, infer N, infer K, infer F> ? Table<A, N, K, F> : never;

export function collection<const N extends string, const K extends CollectionKind, const F extends FieldDefs>(
  name: N,
  kind: K,
  fields: F,
): RecordCollection<N, K, F> {
  return declareTable(name, name, kind, fields, bindField) as RecordCollection<N, K, F>;
}

export function table<const N extends string, const F extends FieldDefs>(name: N, fields: F): SqlTable<N, F> {
  return declareTable(name, name, "table", fields, bindField) as SqlTable<N, F>;
}

export function alias<T extends AnyTable, const A extends string>(source: T, name: A): Aliased<T, A> {
  const meta = source[META];
  return declareTable(meta.name, name, meta.kind, meta.fields, bindField) as Aliased<T, A>;
}
