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

type WriteValue<D extends DefInfo, Upload> = D["kind"] extends "file"
  ? D["multi"] extends true
    ? (string | Upload)[]
    : string | Upload
  : D["kind"] extends "password"
    ? string
    : ValueOf<D>;
type Writable<D extends DefInfo, Skip extends string> = D["kind"] extends "autodate" | Skip ? false : true;
type RequiredOnCreate<K, D extends DefInfo> = K extends "id" ? false : D["autogenerate"] extends true ? false : D["required"];

/** The record as the Record API returns it (all readable fields, hidden ones optional). */
export type ReadOf<C> = RecordItem<C, undefined, unknown>;

/** Create payload: autodate fields are server-set, required fields except id and server-generated ones must be present. Skip drops further kinds; Upload widens file fields only. */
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
  }
>;

/** Update payload: every writable field except id, all optional; Upload widens file fields only. */
export type UpdateOf<C, Skip extends string = never, Upload = never> = Simplify<{
  [K in keyof Fields<C> as K extends "id" ? never : Writable<Fields<C>[K], Skip> extends true ? K : never]?: WriteValue<Fields<C>[K], Upload>;
}>;
