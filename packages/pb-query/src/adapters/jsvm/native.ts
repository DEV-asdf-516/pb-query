import { PbQueryError } from "../../ast/errors.js";
import type { FieldNode } from "../../ast/nodes.js";
import { rejectSlotWrite } from "../../ast/sql.js";
import { isField, type FieldInfoOf, type RecordPath } from "../../dsl/field.js";
import type { AliasOf, AnyField, RecordOrigin, ValueOf } from "../../dsl/record.js";
import type { FieldValues, ModifierOperands, WritableCollection, WriteValue } from "../../dsl/record-write.js";
import { RUNTIME_KIND, type DefInfo, type FieldKind, type GeoPoint } from "../../schema/fields.js";
import { META, type AnyTable } from "../../schema/tables.js";
import type { JsvmField, JsvmRecordInput, JsvmUpdateOf, JsvmWritableRecord, JsvmWritableRecordInput } from "./records.js";

declare const TABLE: unique symbol;

/** A native file of the JSVM: what $filesystem.fileFromPath(), fileFromBytes() and e.findUploadedFiles() give. */
export interface JsvmFile {
  /** The name it is stored under. */
  readonly name: string;
  readonly originalName: string;
  readonly size: number;
}

type FieldName<C> = Exclude<keyof C, typeof META> & string;
type DefOf<C, K extends FieldName<C>> = FieldInfoOf<C[K]>["def"];
type IsAuth<C> = C extends { readonly [META]: { readonly kind: infer K } } ? ([K] extends ["auth"] ? true : false) : false;

/** Password hashes and the token key are no readable members of a native Record. */
type SecretName<C> = { [K in FieldName<C>]: DefOf<C, K>["kind"] extends "password" ? K : never }[FieldName<C>] | (IsAuth<C> extends true ? "tokenKey" : never);
type NameOfKind<C, Kind extends FieldKind> = { [K in FieldName<C>]: DefOf<C, K>["kind"] extends Kind ? K : never }[FieldName<C>];
type ReadableName<C> = "id" | Exclude<FieldName<C>, SecretName<C>>;

/** A literal name must be one of Names; a name known only at run time is passed on as native does. */
type NameIn<N extends string, Names extends string> = string extends N ? unknown : N extends Names ? unknown : never;

/** Whether a name could be a password or a token key; so it could where the collection is not known to be no auth collection. */
type MayHaveSecrets<C> = [SecretName<C>] extends [never] ? (C extends { readonly [META]: { readonly kind: infer K } } ? ("auth" extends K ? true : false) : true) : true;
/** The name of a getter. One known only at run time is refused where it could name a secret, and passed on as native does elsewhere. */
type ReadName<C, N extends string, Names extends string> = string extends N ? (MayHaveSecrets<C> extends true ? never : unknown) : [N] extends [Names] ? unknown : never;

/** Dates and JSON come back as Go values; their string() is the stored text. */
type GoText = { string(): string };

/** PocketBase's DateTime; string() of an empty one is "". */
export interface NativeDateTime extends GoText {
  isZero(): boolean;
  /** Seconds since 1970. */
  unix(): number;
  addDate(years: number, months: number, days: number): NativeDateTime;
  after(other: NativeDateTime): boolean;
  before(other: NativeDateTime): boolean;
  compare(other: NativeDateTime): number;
  equal(other: NativeDateTime): boolean;
}

type NativeValue<D extends DefInfo> = D["kind"] extends "date" | "autodate"
  ? NativeDateTime
  : D["kind"] extends "json"
    ? GoText
    : D["kind"] extends "file"
      ? unknown
      : D["multi"] extends true
        ? ArrayLike<D["value"]>
        : ValueOf<D>;
/** The files of a field that are set but not saved yet. */
type UnsavedName<C> = `${NameOfKind<C, "file">}:${"unsaved" | "uploaded"}`;
type GetValue<C, N extends string> = string extends N
  ? unknown
  : N extends FieldName<C>
    ? NativeValue<DefOf<C, N>>
    : N extends "id"
      ? string
      : N extends UnsavedName<C>
        ? ArrayLike<JsvmFile>
        : never;

type AssignedValue<D extends DefInfo> = D["kind"] extends "autodate"
  ? never
  : D["kind"] extends "date"
    ? string | GoText
    : WriteValue<D, JsvmFile | undefined>;
type ModifierValue<C, K extends string, M extends keyof ModifierOperands<DefInfo, never>> = K extends FieldName<C> ? (K extends "id" ? never : ModifierOperands<DefOf<C, K>, JsvmFile | undefined>[M]) : never;
type SetValue<C, N extends string> = string extends N
  ? unknown
  : N extends FieldName<C>
    ? AssignedValue<DefOf<C, N>>
    : N extends "id"
      ? string
      : N extends `+${infer K}`
        ? ModifierValue<C, K, "+field">
        : N extends `${infer K}+`
          ? ModifierValue<C, K, "field+">
          : N extends `${infer K}-`
            ? ModifierValue<C, K, "field-">
            : N extends `${infer K}:autogenerate`
              ? ModifierValue<C, K, "field:autogenerate">
              : never;

type HiddenName<C> = { [K in FieldName<C>]: DefOf<C, K>["hidden"] extends true ? K : never }[FieldName<C>];
type ExportedValues<C> = { readonly [K in Exclude<ReadableName<C>, HiddenName<C>>]: GetValue<C, K> } & {
  readonly [K in Extract<ReadableName<C>, HiddenName<C>>]?: GetValue<C, K>;
};
/** What native fieldsData() gives. A password is in the object too, but its value there is empty. */
export type FieldsData<C> = { readonly [K in ReadableName<C>]: GetValue<C, K> } & (IsAuth<C> extends true ? { readonly tokenKey: string } : unknown);
type Values = { readonly [name: string]: unknown };

/** T: the name of the table whose fields the Record has; a Record of an application's own type has none. */
interface OfTable<T extends string> {
  readonly [TABLE]?: T;
}
/** A Record that may be of collection C: one typed by another collection is not. */
export type OfCollection<C> = OfTable<AliasOf<C>>;
type ExpandName<C> = NameOfKind<C, "relation"> | `${string}_via_${string}`;
type ExpandTarget<C, N extends string> = N extends FieldName<C> ? DefOf<C, N>["target"] : N extends `${infer Source}_via_${string}` ? Source : string;
/** A Record below expand. Only the name of its collection is known, so its values are read with getField(). */
type ExpandedRecord<T extends string> = JsvmWritableRecord & { readonly id: string } & OfTable<T>;

interface NativeFields<C> extends JsvmWritableRecord, OfTable<AliasOf<C>> {
  readonly id: string;
  pk(): unknown;
  /** The ID the Record was last saved under, "" before its first save. */
  lastSavedPK(): unknown;
  isNew(): boolean;
  markAsNew(): void;
  markAsNotNew(): void;
  tableName(): string;
  hookTags(): string[];
  baseFilesPath(): string;
  /** The Record as it was read or last saved, without its expand and custom data. */
  original(): NativeRecord<C>;
  /** A copy with the current values, without expand and custom data. */
  fresh(): NativeRecord<C>;
  clone(): NativeRecord<C>;
  ignoreUnchangedFields(state: boolean): NativeRecord<C>;
  get<N extends string>(name: N & ReadName<C, N, ReadableName<C> | UnsavedName<C>>): GetValue<C, N>;
  getString<N extends string>(name: N & ReadName<C, N, ReadableName<C>>): string;
  getFloat<N extends string>(name: N & ReadName<C, N, NameOfKind<C, "number">>): number;
  getInt<N extends string>(name: N & ReadName<C, N, NameOfKind<C, "number">>): number;
  getInt64<N extends string>(name: N & ReadName<C, N, NameOfKind<C, "number">>): number;
  getBool<N extends string>(name: N & ReadName<C, N, NameOfKind<C, "bool">>): boolean;
  getStringSlice<N extends string>(name: N & ReadName<C, N, NameOfKind<C, "select" | "relation" | "file">>): string[];
  getDateTime<N extends string>(name: N & ReadName<C, N, NameOfKind<C, "date" | "autodate">>): NativeDateTime;
  getGeoPoint<N extends string>(name: N & ReadName<C, N, NameOfKind<C, "geoPoint">>): GeoPoint;
  getUnsavedFiles<N extends string>(name: N & ReadName<C, N, NameOfKind<C, "file">>): JsvmFile[];
  /** @deprecated Use getUnsavedFiles(). */
  getUploadedFiles<N extends string>(name: N & ReadName<C, N, NameOfKind<C, "file">>): JsvmFile[];
  /** Decodes a JSON field into result, such as a new DynamicModel(). */
  unmarshalJSONField<N extends string>(name: N & ReadName<C, N, NameOfKind<C, "json">>, result: object): void;
  /** The file field that holds the stored file name, or null. */
  findFileFieldByFile(filename: string): JsvmField | null;
  set<N extends string>(name: N, value: SetValue<C, N>): void;
  /** set() for a field of the collection, which it returns; null for any other name, which set() keeps as custom data. */
  setIfFieldExists<N extends string>(name: N, value: SetValue<C, N>): JsvmField | null;
  /** set() for every key. It takes no modifiers, because native load() sets the keys in no fixed order. */
  load(data: FieldValues<C, never, JsvmFile | undefined> & { id?: string }): void;
  /** The data with each modifier replaced by the value its field would get; the Record stays as it is. */
  replaceModifiers(data: JsvmUpdateOf<C>): Values;
  expand(): Values;
  setExpand(expand: Values): void;
  mergeExpand(expand: Values): void;
  expandedOne<N extends string>(relation: N & NameIn<N, ExpandName<C>>): ExpandedRecord<ExpandTarget<C, N>> | null;
  expandedAll<N extends string>(relation: N & NameIn<N, ExpandName<C>>): ExpandedRecord<ExpandTarget<C, N>>[];
  /** The values set under names that are no field. */
  customData(): Values;
  /** The values a response has. */
  publicExport(): Readonly<RecordOrigin> & ExportedValues<C> & { readonly expand?: unknown };
  /** The bytes of publicExport() as JSON. */
  marshalJSON(): string | ArrayLike<number>;
  unmarshalJSON(data: string | number[]): void;
}

interface NativeAuthMembers {
  email(): string;
  setEmail(email: string): void;
  emailVisibility(): boolean;
  setEmailVisibility(visible: boolean): void;
  verified(): boolean;
  setVerified(verified: boolean): void;
  setPassword(password: string): void;
  validatePassword(password: string): boolean;
  isSuperuser(): boolean;
}

/**
 * The native Record of collection C, typed by C alone: its ID, getters and setters that know C's fields, the other members
 * of PocketBase's Record and, for auth collections only, the auth members. At run time it is PocketBase's own object. The
 * members that skip validation or visibility or give secrets are left out.
 */
export type NativeRecord<C> = NativeFields<C> & (IsAuth<C> extends true ? NativeAuthMembers : unknown);

export function toArray<T>(list: ArrayLike<T>): T[] {
  const out: T[] = [];
  for (let i = 0; i < list.length; i++) out.push(list[i] as T);
  return out;
}

/** The plain value of a field, read with one native getter. */
export function readValue(record: JsvmRecordInput, name: string, kind: string, multi: boolean): unknown {
  if (multi) return toArray(record.getStringSlice(name));
  switch (kind) {
    case "number":
      return record.getFloat(name);
    case "bool":
      return record.getBool(name);
    case "json": {
      const raw = record.getString(name);
      return raw === "" ? null : JSON.parse(raw);
    }
    case "geoPoint": {
      const point = record.get(name) as GeoPoint;
      return { lon: point.lon, lat: point.lat };
    }
    default:
      return record.getString(name);
  }
}

/** How readValue() reads a field. */
export interface FieldRead {
  readonly name: string;
  readonly kind: string;
  readonly multi: boolean;
}

/**
 * How to read a field the caller names from the Records of one collection; no value is read here. Passwords and the token key of auth
 * collections are refused. A field whose kind is known at run time only is read as the live collection of the Record declares it, and
 * like whole reads it gives no hidden one.
 */
export function namedRead(operation: string, record: JsvmRecordInput, { name, spec }: FieldNode): FieldRead {
  let { kind, multi }: { kind: string; multi: boolean } = spec;
  let hiddenIn: string | undefined;
  if (RUNTIME_KIND in spec) {
    const collection = record.collection();
    const live = collection.fields.getByName(name);
    if (live === null || live === undefined) throw new PbQueryError(`${operation}(): ${collection.name} has no field ${name}`);
    kind = live.type();
    multi = live.isMultiple?.() === true;
    if (live.getHidden()) hiddenIn = collection.name;
  }
  if (kind === "password") throw new PbQueryError(`${operation}(): ${name} is a password and cannot be read`);
  if (name === "tokenKey" && (spec.hidden || (record.collection() as { readonly type?: string }).type === "auth")) {
    throw new PbQueryError(`${operation}(): ${name} signs the tokens of the record; only createUnsafeRecords() reads it`);
  }
  if (hiddenIn !== undefined) throw new PbQueryError(`${operation}(): ${name} is a hidden field of ${hiddenIn}; declare it with collection() to read it`);
  return { name, kind, multi };
}

/** Refuses a param() slot in a value. Native files are left out: they look like plain objects that hold every byte. */
export function rejectSlot(kind: FieldKind | undefined, key: string, value: unknown): void {
  const isFile = (item: unknown) => typeof (item as Partial<JsvmFile> | null | undefined)?.originalName === "string";
  const checked = kind === "file" ? (Array.isArray(value) ? value : [value]).filter((item) => !isFile(item)) : value;
  rejectSlotWrite({ [key]: checked });
}

type DefOfField<F> = FieldInfoOf<F>["def"];
/** Refuses fields of relation paths and of another collection than the Record's, where its type says which one it has. */
type OwnField<R, F> = F extends RecordPath ? never : R extends OfTable<infer T> ? ([FieldInfoOf<F>["table"]] extends [T] ? unknown : never) : unknown;
/** tokenKey is hidden in auth collections only. */
type Readable<F> = DefOfField<F>["kind"] extends "password" ? never : FieldInfoOf<F>["name"] extends "tokenKey" ? (DefOfField<F>["hidden"] extends true ? never : unknown) : unknown;
export type ReadableFields<S> = { [K in keyof S]: Readable<S[K]> };
type Settable<F> = DefOfField<F>["kind"] extends "autodate" ? never : unknown;
type OfKind<F, K extends FieldKind> = DefOfField<F>["kind"] extends K ? unknown : never;

const LISTS: readonly FieldKind[] = ["select", "relation", "file"];
const MODIFIERS = {
  append: { key: "field+", kinds: LISTS },
  prepend: { key: "+field", kinds: LISTS },
  remove: { key: "field-", kinds: LISTS },
  add: { key: "field+", kinds: ["number"] },
  subtract: { key: "field-", kinds: ["number"] },
  autogenerate: { key: "field:autogenerate", kinds: ["text"] },
} as const satisfies Record<string, { readonly key: keyof ModifierOperands<DefInfo, never>; readonly kinds: readonly FieldKind[] }>;
type ModifiersByName = typeof MODIFIERS;

/** The native modifiers setField() takes: append, prepend and remove for select, relation and file fields, add and subtract for numbers, autogenerate for text with a pattern. */
export type FieldModifier = keyof ModifiersByName;
type ModifierOf<F> = DefOfField<F>["kind"] extends "number" ? "add" | "subtract" : DefOfField<F>["kind"] extends "text" ? "autogenerate" : "append" | "prepend" | "remove";
type OperandOf<F, M extends FieldModifier> = ModifierOperands<DefOfField<F>, JsvmFile | undefined>[ModifiersByName[M]["key"]];

function ownField(operation: string, field: AnyField): AnyField["node"] {
  if (!isField(field) || field.node.recordPath === true) throw new PbQueryError(`${operation}() takes a field of the Record's own collection`);
  return field.node;
}

/**
 * The value of a field of a native Record, as plain results have it: JSON decoded, dates as text, files as stored names. It is
 * one native getter call. "unsaved" gives the native files that are set but not saved yet.
 */
export function getField<R extends JsvmRecordInput, F extends AnyField>(record: R, field: F & OwnField<R, F> & Readable<F>): ValueOf<DefOfField<F>>;
export function getField<R extends JsvmRecordInput, F extends AnyField>(record: R, field: F & OwnField<R, F> & OfKind<F, "file">, modifier: "unsaved"): JsvmFile[];
export function getField(record: JsvmRecordInput, field: AnyField, modifier?: "unsaved"): unknown {
  const node = ownField("getField", field);
  if (modifier === undefined) {
    const { name, kind, multi } = namedRead("getField", record, node);
    return readValue(record, name, kind, multi);
  }
  const { name, spec } = node;
  if (modifier !== "unsaved" || spec.kind !== "file") throw new PbQueryError(`getField(): ${String(modifier)} is no modifier of the ${spec.kind} field ${name}`);
  return toArray(record.get(`${name}:unsaved`) as ArrayLike<JsvmFile>);
}

/**
 * Sets a field of a native Record with one native set() call; nothing is saved. With a modifier the value is its operand:
 * setField(post, POSTS.tags, "news", "append"), setField(post, POSTS.score, 1, "add").
 */
export function setField<R extends JsvmWritableRecordInput, F extends AnyField>(record: R, field: F & OwnField<R, F> & Settable<F>, value: AssignedValue<DefOfField<F>>): void;
export function setField<R extends JsvmWritableRecordInput, F extends AnyField, M extends ModifierOf<F>>(
  record: R,
  field: F & OwnField<R, F> & Settable<F>,
  value: OperandOf<F, M>,
  modifier: M,
): void;
export function setField(record: JsvmWritableRecordInput, field: AnyField, value: unknown, modifier?: FieldModifier): void {
  const { name, spec } = ownField("setField", field);
  if (spec.kind === "autodate") throw new PbQueryError(`setField(): ${name} is an autodate field, which PocketBase sets itself`);
  const known: { readonly key: string; readonly kinds: readonly FieldKind[] } | undefined =
    modifier === undefined ? { key: "field", kinds: [spec.kind] } : Object.prototype.hasOwnProperty.call(MODIFIERS, modifier) ? MODIFIERS[modifier] : undefined;
  if (known === undefined || !known.kinds.includes(spec.kind)) throw new PbQueryError(`setField(): ${String(modifier)} is no modifier of the ${spec.kind} field ${name}`);
  const key = known.key.replace("field", name);
  rejectSlot(spec.kind, key, value);
  record.set(key, value);
}

const WRITES = { create: "created", build: "built", load: "loaded", validate: "validated", save: "saved", saveNoValidate: "saved", update: "updated", delete: "deleted" } as const;
type WriteOperation = keyof typeof WRITES;

/** The stored name of a collection whose records can be written; views and SQL tables are refused. */
export function writableName(operation: WriteOperation, collection: WritableCollection): string {
  const { name, kind } = (collection as AnyTable)[META];
  if (kind === "base" || kind === "auth") return name;
  throw new PbQueryError(`${operation}(): ${name} is a ${kind}; ${kind} records cannot be ${WRITES[operation]}`);
}

/**
 * Refuses everything but a native Record of the named collection, for update and delete a saved one, reading only members of the given
 * object. The prototype says nothing: a Record that a finder returns has Object.prototype, like an object literal. An object with the
 * same members is therefore left to PocketBase, which throws a TypeError for it and writes nothing.
 */
export function checkWritableRecord(operation: WriteOperation, name: string, record: unknown): asserts record is JsvmWritableRecord {
  const native = record as Partial<JsvmWritableRecord> | null | undefined;
  const saved = operation === "update" || operation === "delete";
  if (typeof native?.collection !== "function" || typeof native.set !== "function") {
    throw new PbQueryError(`${operation}() takes ${saved ? "a record ID or " : ""}a native Record; plain and partial records cannot be ${WRITES[operation]}`);
  }
  const actual = (native.collection() as { readonly name: string } | null | undefined)?.name;
  if (actual === undefined) throw new PbQueryError(`${operation}(): the record has no collection`);
  if (actual !== name) throw new PbQueryError(`${operation}(): the record belongs to ${actual}, not ${name}`);
  if (saved && native.isNew?.() === true) throw new PbQueryError(`${operation}(): the ${name} record is not saved yet`);
}
