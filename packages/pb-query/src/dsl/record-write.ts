import type { DefInfo } from "../schema/fields.js";
import type { META, TableMeta } from "../schema/tables.js";
import type { FieldInfoOf } from "./field.js";
import type { RecordItem, ValueOf } from "./record.js";

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** Collections that accept Record API writes: views are read-only and SQL tables have no Record API. */
export interface WritableCollection {
  readonly [META]: TableMeta<string, string, "base" | "auth">;
}

type Fields<C> = { [K in Exclude<keyof C, typeof META> & string]: FieldInfoOf<C[K]>["def"] };

export type WriteValue<D extends DefInfo, Upload> = D["kind"] extends "file"
  ? D["multi"] extends true
    ? (string | Upload)[]
    : string | Exclude<Upload, undefined>
  : D["kind"] extends "password"
    ? string
    : ValueOf<D>;
type Writable<D extends DefInfo, Skip extends string> = D["kind"] extends "autodate" | Skip ? false : true;
type RequiredOnCreate<K, D extends DefInfo> = K extends "id" ? false : D["autogenerate"] extends true ? false : D["required"];

type ListKind = "select" | "relation" | "file";
type ItemOf<D extends DefInfo, Upload> = D["kind"] extends "file" ? string | Upload : D["value"];
/** A multiple field takes one value or several, a single field one. */
type Items<D extends DefInfo, T> = D["multi"] extends true ? Exclude<T, undefined> | T[] : Exclude<T, undefined>;

/** What PocketBase's field modifiers take on a field of D, under the name of their key; never where native has no such modifier. */
export interface ModifierOperands<D extends DefInfo, Upload> {
  "field+": D["kind"] extends "number" ? number : D["kind"] extends ListKind ? Items<D, ItemOf<D, Upload>> : never;
  "+field": D["kind"] extends ListKind ? Items<D, ItemOf<D, Upload>> : never;
  /** Files are removed by their stored names. */
  "field-": D["kind"] extends "number" ? number : D["kind"] extends ListKind ? Items<D, ItemOf<D, never>> : never;
  /** The text in front of the generated part. */
  "field:autogenerate": D["kind"] extends "text" ? (D["autogenerate"] extends true ? string : never) : never;
}
interface ModifierKeys<K extends string> {
  "field+": `${K}+`;
  "+field": `+${K}`;
  "field-": `${K}-`;
  "field:autogenerate": `${K}:autogenerate`;
}

type ModifiersOf<C, M extends keyof ModifierKeys<string>, Skip extends string, Upload> = {
  [K in Exclude<keyof Fields<C>, "id"> as Fields<C>[K]["kind"] extends Skip ? never : [ModifierOperands<Fields<C>[K], Upload>[M]] extends [never] ? never : ModifierKeys<K>[M]]?: ModifierOperands<
    Fields<C>[K],
    Upload
  >[M];
};
/**
 * The modifier keys of a payload. A payload may hold a field and its modifiers: the field is set first, then shorter keys
 * before longer ones. PocketBase does not fix the order of two modifiers of the same length.
 */
type Modifiers<C, Skip extends string, Upload> = ModifiersOf<C, "field+", Skip, Upload> &
  ModifiersOf<C, "+field", Skip, Upload> &
  ModifiersOf<C, "field-", Skip, Upload> &
  ModifiersOf<C, "field:autogenerate", Skip, Upload>;

/** The record as the Record API returns it: collectionId, collectionName and all readable fields, hidden ones optional. */
export type ReadOf<C> = RecordItem<C, undefined, unknown>;

/** Create payload: autodate fields are server-set, required fields except id and server-generated ones must be present, modifiers are optional. Skip drops further kinds; Upload widens file fields only. */
export type CreateOf<C, Skip extends string = never, Upload = never> = Simplify<
  {
    [K in keyof Fields<C> as Writable<Fields<C>[K], Skip> extends true ? (RequiredOnCreate<K, Fields<C>[K]> extends true ? K : never) : never]: WriteValue<
      Fields<C>[K],
      Upload
    >;
  } & {
    [K in keyof Fields<C> as Writable<Fields<C>[K], Skip> extends true ? (RequiredOnCreate<K, Fields<C>[K]> extends true ? never : K) : never]?: WriteValue<
      Fields<C>[K],
      Upload
    >;
  } & Modifiers<C, Skip, Upload>
>;

/** A value for every writable field except id, all optional. */
export type FieldValues<C, Skip extends string = never, Upload = never> = {
  [K in keyof Fields<C> as K extends "id" ? never : Writable<Fields<C>[K], Skip> extends true ? K : never]?: WriteValue<Fields<C>[K], Upload>;
};

/** Update payload: every writable field except id and the modifiers of each, all optional; Upload widens file fields only. */
export type UpdateOf<C, Skip extends string = never, Upload = never> = Simplify<FieldValues<C, Skip, Upload> & Modifiers<C, Skip, Upload>>;
