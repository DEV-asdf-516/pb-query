import { NoRowsError, PbQueryError, TooManyRowsError } from "../../ast/errors.js";
import type { FieldNode } from "../../ast/nodes.js";
import type { ExpandNode } from "../../ast/record.js";
import { rejectSlotWrite } from "../../ast/sql.js";
import { compileRecordQuery } from "../../compiler/record.js";
import type { RecordCondition } from "../../dsl/conditions.js";
import type { FieldSorts, Sort } from "../../dsl/field.js";
import {
  recordQuery,
  type AliasOf,
  type AnyField,
  type ExpandOf,
  type ExpandOptions,
  type ExpandRelation,
  type RecordQuery,
  type Within,
} from "../../dsl/record.js";
import type { CreateOf, ReadOf, UpdateOf, WritableCollection } from "../../dsl/record-write.js";
import type { AnyRecordCollection } from "../../schema/tables.js";
import { META } from "../../schema/tables.js";
import type { JsvmDbApp } from "./dbx.js";
import type { JsvmRecordSqlApp } from "./record-sql.js";

export interface JsvmField {
  getName(): string;
  type(): string;
  getHidden(): boolean;
  isMultiple?(): boolean;
}

export interface JsvmFieldsList {
  readonly length: number;
  readonly [index: number]: JsvmField;
  getByName(name: string): JsvmField | null | undefined;
}

interface JsvmCollection {
  readonly id: string;
  readonly name: string;
  readonly fields: JsvmFieldsList;
}

export interface JsvmRecord {
  collection(): JsvmCollection;
  get(name: string): unknown;
  getString(name: string): string;
  getFloat(name: string): number;
  getBool(name: string): boolean;
  getStringSlice(name: string): ArrayLike<string>;
  expandedOne(name: string): JsvmRecord | null | undefined;
  expandedAll(name: string): ArrayLike<JsvmRecord>;
}

/** The app methods createRecords uses; e.app and a txApp from runInTransaction both satisfy it. */
export interface JsvmRecordsApp {
  findRecordsByFilter(
    collection: string,
    filter: string,
    sort: string,
    limit: number,
    offset: number,
    params: Record<string, unknown>,
  ): ArrayLike<JsvmRecord>;
  expandRecords(records: ArrayLike<JsvmRecord>, expands: string[], fetchFunc: null): unknown;
  findRecordById(collection: string, id: string): JsvmWritableRecord;
  findCachedCollectionByNameOrId(nameOrId: string): unknown;
  save(record: JsvmWritableRecord): void;
  delete(record: JsvmWritableRecord): void;
}

/** The PocketBase JSVM app (e.app or a txApp); it satisfies every adapter's minimal app type. */
export interface JsvmApp extends JsvmDbApp, JsvmRecordsApp, JsvmRecordSqlApp {
  findCollectionByNameOrId(nameOrId: string): unknown;
  runInTransaction(fn: (txApp: JsvmApp) => void): void;
}

export interface JsvmWritableRecord extends JsvmRecord {
  set(name: string, value: unknown): void;
}

export type RecordConstructor = new (collection: unknown) => JsvmWritableRecord;

export interface RecordsOptions {
  helpers?: { Record?: RecordConstructor };
}

declare const Record: RecordConstructor;

/** Resolved at execution: an injected Record wins, else the JSVM global. */
export function recordConstructor(injected: RecordConstructor | undefined): RecordConstructor {
  if (injected !== undefined) return injected;
  if (typeof Record === "undefined") throw new PbQueryError("Record writes need the PocketBase JSVM global Record");
  return Record;
}

/** JSVM payloads leave out file fields: uploads need native file objects, which plain values cannot carry. */
export type JsvmCreateOf<C> = CreateOf<C, "file">;
export type JsvmUpdateOf<C> = UpdateOf<C, "file">;

export type JsvmReturning = "plain" | "native" | "none";

export interface JsvmWriteOptions {
  /** "plain" (default): the saved record as a plain object. "native": the saved native Record itself. "none": nothing. */
  readonly returning?: JsvmReturning | undefined;
}

interface SavedByReturning<C> {
  plain: ReadOf<C>;
  native: JsvmWritableRecord;
  none: void;
}

type ReturningOf<O> = O extends { readonly returning?: JsvmReturning | undefined }
  ? "returning" extends keyof O
    ? (undefined extends O["returning"] ? "plain" : never) | NonNullable<O["returning"]>
    : "plain"
  : "plain";

/** An argument of a generic type is not checked for excess properties, so an unknown option of O gets the type never; the write rejects it too. */
type OnlyWriteOptions<O> = O extends object ? (Exclude<keyof O, keyof JsvmWriteOptions> extends never ? O : { readonly [K in Exclude<keyof O, keyof JsvmWriteOptions>]: never }) : O;

/** What a write with options O returns: one type per literal mode, the union of the possible ones for a mode known only at runtime. */
export type JsvmSaved<C, O> = SavedByReturning<C>[ReturningOf<O>];

export interface JsvmListResult<T> {
  page: number;
  perPage: number;
  totalItems: number;
  totalPages: number;
  items: T[];
}

type Item<C extends AnyRecordCollection, S extends readonly unknown[] | undefined, E> = NonNullable<RecordQuery<C, S, E>["item"]>;

export interface SyncRecordQuery<C extends AnyRecordCollection, S extends readonly unknown[] | undefined, E> {
  readonly query: RecordQuery<C, S, E>;
  where(condition: RecordCondition<AliasOf<C>>): SyncRecordQuery<C, S, E>;
  expand<const F extends AnyField, const X extends readonly AnyField[] | undefined = undefined>(
    relation: ExpandRelation<C, F>,
    options?: ExpandOptions<F, X>,
  ): SyncRecordQuery<C, S, E & ExpandOf<F, X>>;
  orderBy<const O extends readonly Sort<AliasOf<C>>[]>(...sorts: O & FieldSorts<O>): SyncRecordQuery<C, S, E>;
  fetchPage(page: number, perPage: number): JsvmListResult<Item<C, S, E>>;
  fetchAll(): Item<C, S, E>[];
  fetchFirst(): Item<C, S, E> | null;
  fetchOne(): Item<C, S, E>;
}

export interface SyncRecords {
  select<const S extends readonly AnyField[]>(
    ...fields: S
  ): { from<C extends AnyRecordCollection>(collection: C & Within<S[number], AliasOf<C>>): SyncRecordQuery<C, S, unknown> };
  from<C extends AnyRecordCollection>(collection: C): SyncRecordQuery<C, undefined, unknown>;
  create<C extends WritableCollection, const O extends JsvmWriteOptions | undefined>(collection: C, data: JsvmCreateOf<C>, options: O & OnlyWriteOptions<O>): JsvmSaved<C, O>;
  create<C extends WritableCollection>(collection: C, data: JsvmCreateOf<C>): ReadOf<C>;
  /** record: an id, read with findRecordById, or an already loaded native Record of C, saved without a re-read. */
  update<C extends WritableCollection, const O extends JsvmWriteOptions | undefined>(
    collection: C,
    record: string | JsvmWritableRecord,
    data: JsvmUpdateOf<C>,
    options: O & OnlyWriteOptions<O>,
  ): JsvmSaved<C, O>;
  update<C extends WritableCollection>(collection: C, record: string | JsvmWritableRecord, data: JsvmUpdateOf<C>): ReadOf<C>;
  delete<C extends WritableCollection>(collection: C, id: string): void;
}

type Plain = Record<string, unknown>;

export function toArray<T>(list: ArrayLike<T>): T[] {
  const out: T[] = [];
  for (let i = 0; i < list.length; i++) out.push(list[i] as T);
  return out;
}

function readValue(record: JsvmRecord, name: string, kind: string, multi: boolean): unknown {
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
      const point = record.get(name) as { lon: number; lat: number };
      return { lon: point.lon, lat: point.lat };
    }
    default:
      return record.getString(name);
  }
}

function selectedObject(record: JsvmRecord, fields: readonly FieldNode[]): Plain {
  const out: Plain = {};
  for (const field of fields) out[field.name] = readValue(record, field.name, field.spec.kind, field.spec.multi);
  return out;
}

type VisibleFields = { name: string; kind: string; multi: boolean }[];

/**
 * The visible fields per native collection, kept for one query so its records do not each read them through the JSVM again.
 * Not keyed by collection id: a collection saved between the find and an expand gives the expanded records another schema under the
 * same id. A list, because the JSVM wraps the collection anew on each call: === compares the native object, a Map key does not.
 */
type FieldCache = { collection: JsvmCollection; visible: VisibleFields }[];

/** Without a cache the field list is not built: a single record would never reuse it. */
function fullObject(record: JsvmRecord, cache?: FieldCache): Plain {
  const collection = record.collection();
  const out: Plain = { collectionId: collection.id, collectionName: collection.name };
  const known = cache?.find((entry) => entry.collection === collection)?.visible;
  if (known !== undefined) {
    for (const { name, kind, multi } of known) out[name] = readValue(record, name, kind, multi);
    return out;
  }
  const visible: VisibleFields | undefined = cache && [];
  for (const field of toArray(collection.fields)) {
    if (field.getHidden()) continue;
    const name = field.getName();
    const kind = field.type();
    const multi = field.isMultiple?.() === true;
    out[name] = readValue(record, name, kind, multi);
    visible?.push({ name, kind, multi });
  }
  if (visible !== undefined) cache?.push({ collection, visible });
  return out;
}

/** backRelationMulti: the first segment is a via(relation) back-relation, which is no field of the record's collection. */
function attachExpand(target: Plain, record: JsvmRecord, segments: readonly string[], select: readonly FieldNode[], cache: FieldCache | undefined, backRelationMulti?: boolean): void {
  const [segment, ...rest] = segments as [string, ...string[]];
  const multi = backRelationMulti ?? record.collection().fields.getByName(segment)?.isMultiple?.() === true;
  const natives = multi ? toArray(record.expandedAll(segment)) : [record.expandedOne(segment)].filter((r): r is JsvmRecord => r != null);
  if (natives.length === 0) return;
  const expand = (target.expand ??= {}) as Plain;
  const existing = expand[segment];
  const previous = (multi ? (existing as Plain[] | undefined) : existing === undefined ? undefined : [existing as Plain]) ?? [];
  const children = natives.map((native, i) => {
    const base = select.length === 0 ? fullObject(native, cache) : rest.length === 0 ? selectedObject(native, select) : {};
    const child: Plain = { ...base, ...previous[i] };
    if (rest.length > 0) attachExpand(child, native, rest, select, cache);
    return child;
  });
  expand[segment] = multi ? children : children[0];
}

function toPlain(record: JsvmRecord, select: readonly FieldNode[], expands: readonly ExpandNode[], cache: FieldCache | undefined): Plain {
  const out = select.length === 0 ? fullObject(record, cache) : selectedObject(record, select);
  if (expands.length > 0) out.expand = {};
  for (const e of expands) attachExpand(out, record, e.path, e.select, cache, e.backRelationMulti);
  return out;
}

type AnyQuery = RecordQuery<AnyRecordCollection, readonly unknown[] | undefined, unknown>;

function wrap(app: JsvmRecordsApp, query: AnyQuery): SyncRecordQuery<AnyRecordCollection, undefined, unknown> {
  const run = (limit: number, offset: number): Plain[] => {
    const { collection, filter, params, sort, expand } = compileRecordQuery(query);
    const records = app.findRecordsByFilter(collection, filter, sort, limit, offset, params);
    if (expand !== "") app.expandRecords(records, expand.split(","), null);
    const cache: FieldCache | undefined = records.length > 1 || expand !== "" ? [] : undefined;
    return toArray(records).map((record) => toPlain(record, query.node.select, query.node.expand, cache));
  };
  return Object.freeze({
    query,
    where: (condition: RecordCondition) => wrap(app, query.where(condition)),
    expand: (relation: never, options?: never) => wrap(app, query.expand(relation, options) as AnyQuery),
    orderBy: (...sorts: Sort[]) => wrap(app, query.orderBy(...(sorts as Sort<never>[]))),
    fetchPage: (page: number, perPage: number) => ({
      page,
      perPage,
      totalItems: -1,
      totalPages: -1,
      items: run(perPage, (page - 1) * perPage),
    }),
    fetchAll: () => run(0, 0),
    fetchFirst: () => run(1, 0)[0] ?? null,
    fetchOne: () => {
      const items = run(2, 0);
      if (items.length === 0) throw new NoRowsError(`fetchOne(): no ${query.node.collection} record matched`);
      if (items.length > 1) throw new TooManyRowsError(`fetchOne(): more than one ${query.node.collection} record matched`);
      return items[0];
    },
  }) as unknown as SyncRecordQuery<AnyRecordCollection, undefined, unknown>;
}

function returningOf(options: JsvmWriteOptions | undefined): JsvmReturning {
  if (options === undefined) return "plain";
  if (typeof options !== "object" || options === null || Array.isArray(options)) throw new PbQueryError("write options must be an object such as { returning: \"none\" }");
  const unknown = Object.keys(options).find((key) => key !== "returning");
  if (unknown !== undefined) throw new PbQueryError(`unknown write option ${unknown}; the only option is returning`);
  const { returning = "plain" } = options;
  if (returning !== "plain" && returning !== "native" && returning !== "none") throw new PbQueryError('returning must be "plain", "native" or "none"');
  return returning;
}

function saved(app: JsvmRecordsApp, record: JsvmWritableRecord, data: Record<string, unknown>, returning: JsvmReturning): Plain | JsvmWritableRecord | undefined {
  for (const [key, value] of Object.entries(data)) record.set(key, value);
  app.save(record);
  if (returning === "none") return undefined;
  return returning === "native" ? record : fullObject(record);
}

export function createRecords(app: JsvmRecordsApp, options?: RecordsOptions): SyncRecords {
  const start = recordQuery();
  return Object.freeze({
    select: (...fields: AnyField[]) =>
      Object.freeze({ from: (collection: AnyRecordCollection) => wrap(app, start.select(...fields).from(collection as never) as AnyQuery) }),
    from: (collection: AnyRecordCollection) => wrap(app, start.from(collection) as AnyQuery),
    create: (collection: WritableCollection, data: Record<string, unknown>, writeOptions?: JsvmWriteOptions) => {
      const returning = returningOf(writeOptions);
      rejectSlotWrite(data);
      const NativeRecord = recordConstructor(options?.helpers?.Record);
      const record = new NativeRecord(app.findCachedCollectionByNameOrId(collection[META].name));
      return saved(app, record, data, returning);
    },
    update: (collection: WritableCollection, record: string | JsvmWritableRecord, data: Record<string, unknown>, writeOptions?: JsvmWriteOptions) => {
      const returning = returningOf(writeOptions);
      rejectSlotWrite(data);
      const name = collection[META].name;
      if (typeof record === "string") return saved(app, app.findRecordById(name, record), data, returning);
      const actual = record.collection().name;
      if (actual !== name) throw new PbQueryError(`update(): the record belongs to ${actual}, not ${name}`);
      return saved(app, record, data, returning);
    },
    delete: (collection: WritableCollection, id: string) => {
      app.delete(app.findRecordById(collection[META].name, id));
    },
  }) as unknown as SyncRecords;
}
