import { NoRowsError, PbQueryError, TooManyRowsError } from "../../ast/errors.js";
import type { FieldNode } from "../../ast/nodes.js";
import type { ExpandNode, SelectNode } from "../../ast/record.js";
import { compileRecordQuery } from "../../compiler/record.js";
import { compileRule } from "../../compiler/rule.js";
import type { CollectionTarget, Condition, RecordCondition, RequestTarget, SqlCondition } from "../../dsl/conditions.js";
import type { FieldInfoOf, FieldSorts, RecordPath, Sort } from "../../dsl/field.js";
import {
  recordQuery,
  type AliasOf,
  type AnyField,
  type ExpandOf,
  type ExpandOptions,
  type ExpandRelation,
  type RecordQuery,
  type RecordSorts,
  type Selectable,
  type SelectedRecord,
  type SortOf,
  type ValueOf,
  type Within,
} from "../../dsl/record.js";
import type { CreateOf, ReadOf, UpdateOf, WritableCollection } from "../../dsl/record-write.js";
import { collection as declareCollection } from "../../dsl/tables.js";
import type { AnyRecordCollection } from "../../schema/tables.js";
import { META } from "../../schema/tables.js";
import type { JsvmAuthRecordsApp } from "./auth-records.js";
import type { LiveRule } from "./collections.js";
import type { JsvmDbApp, JsvmDbx } from "./dbx.js";
import { checkWritableRecord, namedRead, readValue, rejectSlot, toArray, writableName, type FieldRead, type JsvmFile, type NativeRecord, type OfCollection, type ReadableFields } from "./native.js";
import { dbxExp, type JsvmRecordSqlApp } from "./record-sql.js";

export { toArray };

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

/**
 * The app methods createRecords uses; e.app and a txApp from runInTransaction both satisfy it. The optional ones are needed
 * only by the method that calls them.
 */
export interface JsvmRecordsApp {
  findRecordsByFilter(
    collection: string,
    filter: string,
    sort: string,
    limit: number,
    offset: number,
    params: Record<string, unknown>,
  ): ArrayLike<JsvmRecord>;
  expandRecords(records: ArrayLike<JsvmRecord>, expands: string[], fetchFunc: unknown): unknown;
  expandRecord?(record: unknown, expands: string[], fetchFunc: unknown): unknown;
  canAccessRecord?(record: unknown, requestInfo: JsvmRequestInfo, accessRule: unknown): boolean;
  findAuthRecordByEmail?(collection: string, email: string): unknown;
  findAuthRecordByToken?(token: string, ...validTypes: string[]): unknown;
  findRecordById(collection: string, id: string, ...filters: unknown[]): JsvmWritableRecord;
  findRecordsByIds?(collection: string, ids: string[], ...filters: unknown[]): ArrayLike<unknown>;
  findAllRecords?(collection: string, ...expressions: unknown[]): ArrayLike<unknown>;
  findFirstRecordByData?(collection: string, key: string, value: unknown): unknown;
  findFirstRecordByFilter?(collection: string, filter: string, params: Record<string, unknown>): unknown;
  countRecords?(collection: string, ...expressions: unknown[]): number;
  findRecordByViewFile?(collection: string, field: string, filename: string): unknown;
  findCachedCollectionByNameOrId(nameOrId: string): unknown;
  validate?(record: JsvmWritableRecord): void;
  save(record: JsvmWritableRecord): void;
  delete(record: JsvmWritableRecord): void;
  /** Asked after a save of a Record the caller keeps. */
  isTransactional?(): boolean;
}

/** The PocketBase JSVM app (e.app or a txApp); it satisfies every adapter's minimal app type. */
export interface JsvmApp extends JsvmDbApp, JsvmRecordsApp, JsvmRecordSqlApp, JsvmAuthRecordsApp {
  findCollectionByNameOrId(nameOrId: string): unknown;
  /**
   * Commits when fn returns and rolls everything back when an error leaves it. Create adapters from txApp inside. A call on
   * txApp runs in the same transaction without a savepoint: an error of it that is caught does not undo its writes.
   */
  runInTransaction(fn: (txApp: JsvmApp) => void): void;
  isTransactional(): boolean;
}

export interface JsvmWritableRecord extends JsvmRecord {
  set(name: string, value: unknown): void;
  /** Native Records always have the optional members; consumer types and test doubles may leave them out. */
  isNew?(): boolean;
  load?(data: Record<string, unknown>): void;
  ignoreUnchangedFields?(state: boolean): unknown;
}

/**
 * A Record as parameters take it: JsvmRecord, or core.Record of PocketBase's types.d.ts, which declares lists of Records with
 * undefined elements.
 */
export interface JsvmRecordInput extends Omit<JsvmRecord, "expandedOne" | "expandedAll"> {
  expandedOne(name: string): JsvmRecordInput | null | undefined;
  expandedAll(name: string): ArrayLike<JsvmRecordInput | undefined>;
}

/** A Record that is written: JsvmWritableRecord or core.Record. */
export interface JsvmWritableRecordInput extends JsvmRecordInput, Pick<JsvmWritableRecord, "set" | "isNew" | "load" | "ignoreUnchangedFields"> {}

/** What PocketBase's types.d.ts declares as core.Model in place of a Record. */
interface JsvmModel {
  isNew?(): boolean;
}

/** The app as createRecords and createContext take it: JsvmRecordsApp, or core.App of PocketBase's types.d.ts. */
export interface JsvmRecordsAppInput extends Omit<JsvmRecordsApp, "findRecordsByFilter" | "expandRecords" | "findRecordById" | "validate" | "save" | "delete"> {
  findRecordsByFilter(...args: Parameters<JsvmRecordsApp["findRecordsByFilter"]>): ArrayLike<JsvmRecordInput | undefined>;
  expandRecords(records: ArrayLike<JsvmRecordInput | undefined>, expands: string[], fetchFunc: unknown): unknown;
  findRecordById(...args: Parameters<JsvmRecordsApp["findRecordById"]>): JsvmWritableRecordInput;
  validate?(record: JsvmModel): void;
  save(record: JsvmModel): void;
  delete(record: JsvmModel): void;
}

/** The request a rule is decided for: e.requestInfo() or a new RequestInfo(), never a plain object. */
export interface JsvmRequestInfo {
  readonly context: string;
  readonly method: string;
  hasSuperuserAuth(): boolean;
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

/**
 * JSVM create payload: file fields take native files, such as $filesystem.fileFromPath(), and stored names. Lists may hold
 * undefined, because PocketBase declares the result of e.findUploadedFiles() with it.
 */
export type JsvmCreateOf<C> = CreateOf<C, never, JsvmFile | undefined>;
/** JSVM update payload, with the file values of JsvmCreateOf. */
export type JsvmUpdateOf<C> = UpdateOf<C, never, JsvmFile | undefined>;

export type JsvmReturning = "plain" | "native" | "none";

export interface JsvmWriteOptions {
  /** "plain" (default): the saved record as a plain object. "native": the saved native Record itself. "none": nothing. */
  readonly returning?: JsvmReturning | undefined;
}

interface SavedByReturning<C> {
  plain: ReadOf<C>;
  native: NativeRecord<C>;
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

export interface JsvmFetchOptions {
  /** At most this many records. */
  readonly limit?: number;
  /** Leaves out this many records first; give an order with it. */
  readonly offset?: number;
}

export interface SyncRecordQuery<C extends AnyRecordCollection, S extends readonly unknown[] | undefined, E> {
  readonly query: RecordQuery<C, S, E>;
  where(condition: Condition<CollectionTarget, AliasOf<C>>): SyncRecordQuery<C, S, E>;
  expand<const F extends AnyField, const X extends readonly AnyField[] | undefined = undefined>(
    relation: ExpandRelation<C, F>,
    options?: ExpandOptions<F, X> & { select: ReadableFields<X> },
  ): SyncRecordQuery<C, S, E & ExpandOf<F, X>>;
  orderBy<const O extends readonly SortOf<C>[]>(...sorts: O & RecordSorts<C, O>): SyncRecordQuery<C, S, E>;
  fetchPage(page: number, perPage: number): JsvmListResult<Item<C, S, E>>;
  fetchAll(options?: JsvmFetchOptions): Item<C, S, E>[];
  fetchFirst(): Item<C, S, E> | null;
  fetchOne(): Item<C, S, E>;
}

/** The native query of an ID finder, as its callback filters get it. Conditions and sorts add to those already there. */
export interface FinderQuery<C extends AnyRecordCollection> {
  where(condition: SqlCondition<AliasOf<C>>): FinderQuery<C>;
  orderBy<const S extends readonly Sort<AliasOf<C>>[]>(...sorts: S & FieldSorts<S>): FinderQuery<C>;
  /** findById() always reads one record, whatever the limit. */
  limit(count: number): FinderQuery<C>;
  offset(count: number): FinderQuery<C>;
}

/** Narrows an ID finder: an SQL condition on C, or a callback that changes the query. */
export type FinderFilter<C extends AnyRecordCollection> = SqlCondition<AliasOf<C>> | ((query: FinderQuery<C>) => void);

/** Some columns of a record as a frozen plain object. It is no native Record, so update() and delete() refuse it. */
export type PartialRecord<S extends readonly unknown[]> = Readonly<SelectedRecord<S>>;

type OwnField<C, F> = F extends RecordPath ? never : Within<F, AliasOf<C>>;
/** Lists, JSON and points are stored as JSON text and passwords as hashes, so their values equal no column value. */
type FindableValue<F> = FieldInfoOf<F>["def"] extends infer D extends FieldInfoOf<F>["def"]
  ? D["multi"] extends true
    ? never
    : D["kind"] extends "json" | "geoPoint" | "password"
      ? never
      : ValueOf<D>
  : never;
type ViewCollection = AnyRecordCollection & { readonly [META]: { readonly kind: "view" } };

export type AuthCollection = AnyRecordCollection & { readonly [META]: { readonly kind: "auth" } };

/** The table of a Record typed by its collection; never for an application's own Record type, which names none. */
type TableOfRecord<R> = Extract<R[Extract<keyof R, symbol>], string>;
type RuleTable<R> = [TableOfRecord<R>] extends [never] ? string : TableOfRecord<R>;

type ExpandRelations<C, F extends readonly unknown[]> = { [K in keyof F]: ExpandRelation<C, F[K]> };
/** Reads the records of one relation instead of PocketBase, for example only those the request may see. */
export type ExpandFetch = (collection: { readonly id: string; readonly name: string }, ids: string[]) => ArrayLike<JsvmRecordInput | undefined>;
/** PocketBase's error for each relation path that could not be expanded. */
export type ExpandFailures = { readonly [path: string]: { error(): string } };
export type TokenType = "auth" | "file" | "verification" | "passwordReset" | "emailChange";

export interface SyncRecordSelect<S extends readonly AnyField[]> {
  from<C extends AnyRecordCollection>(collection: C & Within<S[number], AliasOf<C>>): SyncRecordQuery<C, S, unknown>;
  /** findById() that reads the selected columns only. */
  findById<C extends AnyRecordCollection>(collection: C & Within<S[number], AliasOf<C>>, id: string, ...filters: FinderFilter<C>[]): PartialRecord<S>;
  /** findByIds() that reads the selected columns only. */
  findByIds<C extends AnyRecordCollection>(collection: C & Within<S[number], AliasOf<C>>, ids: readonly string[], ...filters: FinderFilter<C>[]): PartialRecord<S>[];
}

/**
 * The find methods and count() are PocketBase's own finders, one native call each: they return its native Records in its order,
 * and those for one record throw its error when there is none.
 */
export interface SyncRecords {
  /** Passwords and the token key of auth collections are not selected; createUnsafeRecords() reads them. */
  select<const S extends readonly AnyField[]>(...fields: S & Selectable<S> & ReadableFields<S>): SyncRecordSelect<S>;
  from<C extends AnyRecordCollection>(collection: C): SyncRecordQuery<C, undefined, unknown>;
  findById<C extends AnyRecordCollection>(collection: C, id: string, ...filters: FinderFilter<C>[]): NativeRecord<C>;
  /** The records that exist, each once and not in the order of ids. */
  findByIds<C extends AnyRecordCollection>(collection: C, ids: readonly string[], ...filters: FinderFilter<C>[]): NativeRecord<C>[];
  /** The records that match every SQL condition; all of them without one. */
  findAll<C extends AnyRecordCollection>(collection: C, ...conditions: SqlCondition<AliasOf<C>>[]): NativeRecord<C>[];
  /** The first record whose field has the value. */
  findFirstByData<C extends AnyRecordCollection, F extends AnyField>(collection: C, field: F & OwnField<C, F>, value: FindableValue<F>): NativeRecord<C>;
  /** The first record that matches a Record condition; and() matches every record. */
  findFirstByFilter<C extends AnyRecordCollection>(collection: C, condition: Condition<CollectionTarget, AliasOf<C>>): NativeRecord<C>;
  /** The records that match a Record condition; and() matches every record. */
  findByFilter<C extends AnyRecordCollection, const O extends readonly SortOf<C>[] = []>(
    collection: C,
    condition: Condition<CollectionTarget, AliasOf<C>>,
    options?: JsvmFetchOptions & { readonly orderBy?: O & RecordSorts<C, O> },
  ): NativeRecord<C>[];
  /** How many records match every SQL condition. */
  count<C extends AnyRecordCollection>(collection: C, ...conditions: SqlCondition<AliasOf<C>>[]): number;
  /** The record a file of a view comes from. It belongs to the collection the view reads, so its type names none. */
  findByViewFile<C extends ViewCollection, F extends AnyField>(
    view: C,
    field: F & OwnField<C, F> & (FieldInfoOf<F>["def"]["kind"] extends "file" ? unknown : never),
    filename: string,
  ): JsvmWritableRecord & { readonly id: string };
  /**
   * Loads relations of one or several native Records of C into their expand, with one native call, and returns the paths that
   * failed; an empty object means none did. It checks no rule: pass fetch to leave out records the request may not see.
   */
  expand<C extends AnyRecordCollection, const F extends readonly AnyField[]>(
    collection: C,
    records: (JsvmRecordInput & OfCollection<C>) | ArrayLike<(JsvmRecordInput & OfCollection<C>) | undefined>,
    relations: F & ExpandRelations<C, F>,
    options?: { readonly fetch?: ExpandFetch | undefined },
  ): ExpandFailures;
  /**
   * PocketBase's decision whether the request may access the record under the rule: null lets in superusers only and "" everyone.
   * rule: such as createCollections(app).rules(POSTS).viewRule, or a condition as compileRule() takes it.
   */
  canAccess<R extends JsvmRecordInput>(record: R, requestInfo: JsvmRequestInfo, rule: LiveRule | Condition<RequestTarget, RuleTable<R>>): boolean;
  /** The record of an auth collection with the email. */
  findByEmail<C extends AuthCollection>(collection: C, email: string): NativeRecord<C>;
  /**
   * The record of an auth collection a valid token was issued for; a token of another collection throws PbQueryError. Name the
   * types you accept: without one a token of any type is valid, a file token too.
   */
  findByToken<C extends AuthCollection>(collection: C, token: string, ...types: TokenType[]): NativeRecord<C>;
  create<C extends WritableCollection, const O extends JsvmWriteOptions | undefined>(collection: C, data: JsvmCreateOf<C>, options: O & OnlyWriteOptions<O>): JsvmSaved<C, O>;
  create<C extends WritableCollection>(collection: C, data: JsvmCreateOf<C>): ReadOf<C>;
  /**
   * record: an id, read with findRecordById, or an already loaded native Record of C, saved without a re-read as app.save
   * saves it: every column, or only the changed ones of a Record read with a column subset on which the caller called
   * ignoreUnchangedFields(true).
   */
  update<C extends WritableCollection, const O extends JsvmWriteOptions | undefined>(
    collection: C,
    record: string | JsvmWritableRecordInput,
    data: JsvmUpdateOf<C>,
    options: O & OnlyWriteOptions<O>,
  ): JsvmSaved<C, O>;
  update<C extends WritableCollection>(collection: C, record: string | JsvmWritableRecordInput, data: JsvmUpdateOf<C>): ReadOf<C>;
  /** A new native Record of C with the data, not saved yet. */
  build<C extends WritableCollection>(collection: C, data: JsvmCreateOf<C>): NativeRecord<C>;
  /** Sets the data on a native Record of C, new or stored, as update() does, and saves nothing. */
  load<C extends WritableCollection>(collection: C, record: JsvmWritableRecordInput, data: JsvmUpdateOf<C>): void;
  /** Runs PocketBase's validation and its hooks on a native Record of C and throws its error; nothing is saved. */
  validate<C extends WritableCollection>(collection: C, record: JsvmWritableRecordInput): void;
  /** Saves a native Record of C as app.save does: a new one is inserted, a stored one is saved as update() saves it. */
  save<C extends WritableCollection>(collection: C, record: JsvmWritableRecordInput): void;
  /** record: an id, read with findRecordById, or an already loaded native Record of C, deleted without a re-read. */
  delete<C extends WritableCollection>(collection: C, record: string | JsvmWritableRecordInput): void;
}

type Plain = Record<string, unknown>;

function readFields(record: JsvmRecord, fields: readonly FieldRead[], out: Plain = {}): Plain {
  for (const { name, kind, multi } of fields) out[name] = readValue(record, name, kind, multi);
  return out;
}

/**
 * How the selected fields are read, by the select list of the query or of one expand, whose records are of one collection: only the
 * first record is asked. Kept for one query, because the live collection can change before the next.
 */
type SelectedReads = Map<readonly FieldNode[], readonly FieldRead[]>;

const namedReads = (record: JsvmRecord, select: readonly FieldNode[]): readonly FieldRead[] => select.map((field) => namedRead("select", record, field));

function selectedReads(record: JsvmRecord, select: readonly FieldNode[], reads: SelectedReads): readonly FieldRead[] {
  const known = reads.get(select);
  if (known !== undefined) return known;
  const fields = namedReads(record, select);
  reads.set(select, fields);
  return fields;
}

type VisibleFields = FieldRead[];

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
  if (known !== undefined) return readFields(record, known, out);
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

/** The JSVM has no fields option, and the adapter reads whole fields from the native Record. */
function checkFields(select: readonly SelectNode[]): void {
  for (const { kind } of select) {
    if (kind !== "field") throw new PbQueryError("allFields(), pick() and excerpt() are options of SDK queries; a JSVM query selects fields");
  }
}

/**
 * Whether the live relation of a step of an expand is a list, by the path up to it. Kept for one query: all records of a step are
 * of one collection, so only the first one is asked.
 */
type ListSteps = Map<string, boolean>;

function isListStep(record: JsvmRecord, path: readonly string[], depth: number, steps: ListSteps): boolean {
  const step = path.slice(0, depth + 1).join(".");
  const known = steps.get(step);
  if (known !== undefined) return known;
  const isList = record.collection().fields.getByName(path[depth] as string)?.isMultiple?.() === true;
  steps.set(step, isList);
  return isList;
}

/** What the expands of one query share. */
interface ExpandReads {
  readonly steps: ListSteps;
  readonly selected: SelectedReads;
}

/** The records of one step of an expand, found but not read yet. */
interface ExpandedStep {
  readonly segment: string;
  readonly multi: boolean;
  readonly children: readonly ExpandedChild[];
}

/** fields: undefined reads the whole record. */
interface ExpandedChild {
  readonly record: JsvmRecord;
  readonly fields: readonly FieldRead[] | undefined;
  readonly next: ExpandedStep | undefined;
}

const NO_FIELDS: readonly FieldRead[] = [];

/**
 * Finds the records of one step of an expand and how they are read. Reading waits until every step is known, so a refused field
 * throws before any value of the query is read.
 * depth: the segment of the path to attach. A back-relation is no field of the record's collection, so the path says what it is.
 */
function expandedStep(record: JsvmRecord, expanded: ExpandNode, depth: number, reads: ExpandReads): ExpandedStep | undefined {
  const { path, backRelationMulti, nestedBackRelations } = expanded;
  const segment = path[depth] as string;
  const last = depth === path.length - 1;
  const multi = (depth === 0 ? backRelationMulti : nestedBackRelations?.[depth]) ?? isListStep(record, path, depth, reads.steps);
  const select = expanded.select as readonly FieldNode[];
  const childOf = (child: JsvmRecord): ExpandedChild => ({
    record: child,
    fields: select.length === 0 ? undefined : last ? selectedReads(child, select, reads.selected) : NO_FIELDS,
    next: last ? undefined : expandedStep(child, expanded, depth + 1, reads),
  });
  if (multi) {
    const children = toArray(record.expandedAll(segment));
    return children.length === 0 ? undefined : { segment, multi, children: children.map(childOf) };
  }
  const child = record.expandedOne(segment);
  return child === null || child === undefined ? undefined : { segment, multi, children: [childOf(child)] };
}

function readChild({ record, fields, next }: ExpandedChild, previous: Plain | undefined, cache: FieldCache | undefined): Plain {
  const child = fields === undefined ? fullObject(record, cache) : readFields(record, fields);
  // Two paths can share a step; what the first one attached stays.
  if (previous !== undefined) Object.assign(child, previous);
  if (next !== undefined) attachStep(child, next, cache);
  return child;
}

function attachStep(target: Plain, { segment, multi, children }: ExpandedStep, cache: FieldCache | undefined): void {
  const expand = (target.expand ??= {}) as Plain;
  const existing = expand[segment];
  expand[segment] = multi
    ? children.map((child, i) => readChild(child, (existing as Plain[] | undefined)?.[i], cache))
    : readChild(children[0] as ExpandedChild, existing as Plain | undefined, cache);
}

/** Decides every read of the query, those of its expands included, before the first value is read. */
function readRecords(records: readonly JsvmRecord[], select: readonly FieldNode[], expands: readonly ExpandNode[]): Plain[] {
  const [first] = records;
  if (first === undefined) return [];
  const cache: FieldCache | undefined = records.length > 1 || expands.length > 0 ? [] : undefined;
  const fields = select.length === 0 ? undefined : namedReads(first, select);
  const read = (record: JsvmRecord): Plain => (fields === undefined ? fullObject(record, cache) : readFields(record, fields));
  if (expands.length === 0) return records.map(read);
  const reads: ExpandReads = { steps: new Map(), selected: new Map() };
  const steps = records.map((record) => expands.map((expanded) => expandedStep(record, expanded, 0, reads)));
  return records.map((record, i) => {
    const out = read(record);
    out.expand = {};
    for (const step of steps[i] as (ExpandedStep | undefined)[]) if (step !== undefined) attachStep(out, step, cache);
    return out;
  });
}

/** PocketBase reads a limit of 0 or less as no limit; a caller that writes 0 on purpose passes it on with lowestLimit 0. */
function checkPaging(operation: string, { limit, offset }: JsvmFetchOptions, lowestLimit: 0 | 1): void {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < lowestLimit)) throw new PbQueryError(`${operation}(): limit must be a whole number of at least ${lowestLimit}, got ${limit}`);
  if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) throw new PbQueryError(`${operation}(): offset must be a whole number of at least 0, got ${offset}`);
}

type AnyQuery = RecordQuery<AnyRecordCollection, readonly unknown[] | undefined, unknown>;

function wrap(app: JsvmRecordsApp, query: AnyQuery): SyncRecordQuery<AnyRecordCollection, undefined, unknown> {
  const run = (limit: number, offset: number): Plain[] => {
    const { collection, filter, params, sort, expand } = compileRecordQuery(query, "jsvm");
    const select = query.node.select as readonly FieldNode[];
    checkFields(select);
    for (const e of query.node.expand) checkFields(e.select);
    const records = app.findRecordsByFilter(collection, filter, sort, limit, offset, params);
    if (expand !== "") app.expandRecords(records, expand.split(","), null);
    return readRecords(toArray(records), select, query.node.expand);
  };
  return Object.freeze({
    query,
    where: (condition: RecordCondition) => wrap(app, query.where(condition)),
    expand: (relation: never, options?: never) => wrap(app, query.expand(relation, options) as AnyQuery),
    orderBy: (...sorts: never[]) => wrap(app, query.orderBy(...sorts)),
    fetchPage: (page: number, perPage: number) => ({
      page,
      perPage,
      totalItems: -1,
      totalPages: -1,
      items: run(perPage, (page - 1) * perPage),
    }),
    fetchAll: (options: JsvmFetchOptions = {}) => {
      checkPaging("fetchAll", options, 1);
      return run(options.limit ?? 0, options.offset ?? 0);
    },
    fetchFirst: () => run(1, 0)[0] ?? null,
    fetchOne: () => {
      const items = run(2, 0);
      if (items.length === 0) throw new NoRowsError(`fetchOne(): no ${query.node.collection} record matched`);
      if (items.length > 1) throw new TooManyRowsError(`fetchOne(): more than one ${query.node.collection} record matched`);
      return items[0];
    },
  }) as unknown as SyncRecordQuery<AnyRecordCollection, undefined, unknown>;
}

export function memberOf<A extends object, K extends keyof A & string>(app: A, name: K): NonNullable<A[K]> {
  const member = app[name];
  if (typeof member !== "function") throw new PbQueryError(`this method needs ${name}() of the PocketBase app`);
  return member.bind(app) as NonNullable<A[K]>;
}

/** PocketBase panics on objects that are no native Records, and no hook can catch that. */
function checkNative(operation: string, record: unknown): asserts record is JsvmRecord {
  if (typeof (record as Partial<JsvmRecord> | null | undefined)?.collection !== "function") throw new PbQueryError(`${operation}() takes native Records, not plain or partial ones`);
}

function collectionNameOf(operation: string, record: unknown): string {
  checkNative(operation, record);
  const name = (record.collection() as { readonly name: string } | null | undefined)?.name;
  if (name === undefined) throw new PbQueryError(`${operation}(): the record has no collection`);
  return name;
}

/** Refuses everything but a native Record of the named collection, for operations that write nothing to it. */
export function checkRecordOf(operation: string, name: string, record: unknown): asserts record is JsvmRecord {
  const actual = collectionNameOf(operation, record);
  if (actual !== name) throw new PbQueryError(`${operation}(): the record belongs to ${actual}, not ${name}`);
}

export function authName(operation: string, collection: AnyRecordCollection): string {
  const { name, kind } = collection[META];
  if (kind !== "auth") throw new PbQueryError(`${operation}(): ${name} is a ${kind}, not an auth collection`);
  return name;
}

declare const $dbx: JsvmDbx;

/** Compiles the SQL conditions of one finder call. PocketBase binds a reused parameter name to its last value, so each gets its own. */
export function expressions(collection: AnyRecordCollection): (condition: SqlCondition) => unknown {
  const { name, alias } = collection[META];
  let next = 0;
  return (condition) => {
    if (alias !== name) throw new PbQueryError(`finders read ${name} under its own name; write their conditions on ${name}, not on the alias ${alias}`);
    if (typeof $dbx === "undefined") throw new PbQueryError("SQL conditions of finders need the PocketBase JSVM global $dbx");
    return dbxExp($dbx, collection, condition as SqlCondition<never>, `f${next++}`);
  };
}

/** The members of PocketBase's select query that finders use. */
interface NativeQuery {
  select(...columns: string[]): unknown;
  andWhere(expression: unknown): unknown;
  andOrderBy(...columns: string[]): unknown;
  limit(count: number): unknown;
  offset(count: number): unknown;
}

function sortColumn(table: string, { node }: Sort): string {
  const field = node.expr as FieldNode | { readonly kind: "other" };
  if (field.kind !== "field" || field.recordPath === true) throw new PbQueryError("orderBy() of a finder query takes sorts of the collection's own fields");
  return `[[${table}.${field.name}]] ${node.direction === "desc" ? "DESC" : "ASC"}`;
}

/** One native callback per filter, in the order of the filters. */
function nativeFilters(collection: AnyRecordCollection, filters: readonly FinderFilter<AnyRecordCollection>[]): ((query: NativeQuery) => void)[] {
  const expression = expressions(collection);
  return filters.map((filter) => (native: NativeQuery) => {
    if (typeof filter !== "function") {
      native.andWhere(expression(filter));
      return;
    }
    const query = Object.freeze({
      where: (condition: SqlCondition) => {
        native.andWhere(expression(condition));
        return query;
      },
      orderBy: (...sorts: Sort[]) => {
        native.andOrderBy(...sorts.map((sort) => sortColumn(collection[META].name, sort)));
        return query;
      },
      limit: (count: number) => {
        // dbx reads every row for a negative limit.
        if (count < 0) throw new PbQueryError(`limit() must be a non-negative count, got ${count}`);
        native.limit(count);
        return query;
      },
      offset: (count: number) => {
        native.offset(count);
        return query;
      },
    }) as unknown as FinderQuery<AnyRecordCollection>;
    filter(query);
  });
}

/** A field of the collection itself, passed to a native finder by its name. */
function ownFieldNode(operation: string, collection: AnyRecordCollection, { node }: AnyField): FieldNode {
  const { name } = collection[META];
  if (node.recordPath === true || node.table !== name) throw new PbQueryError(`${operation}(): ${node.table}.${node.name} is no field of ${name}`);
  return node;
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

const hasModifiers = (collection: WritableCollection, data: Record<string, unknown>): boolean => {
  const { fields } = collection[META];
  return Object.keys(data).some((key) => !(key in fields));
};

/** record.set(key, undefined) clears the field as null does, so such keys are left out. */
function setAll(collection: WritableCollection, record: JsvmWritableRecord, data: Record<string, unknown>): void {
  const keys = Object.keys(data);
  // PocketBase's own order for request bodies: shorter keys first, so a field is set before its modifiers.
  if (hasModifiers(collection, data)) keys.sort((a, b) => a.length - b.length);
  for (const key of keys) {
    const value = data[key];
    if (value !== undefined) record.set(key, value);
  }
}

function saved(
  app: JsvmRecordsApp,
  collection: WritableCollection,
  record: JsvmWritableRecord,
  data: Record<string, unknown>,
  returning: JsvmReturning,
): Plain | JsvmWritableRecord | undefined {
  setAll(collection, record, data);
  // A plain native save: every column of a full Record, the changed ones only where the caller set ignoreUnchangedFields(true).
  app.save(record);
  if (returning === "none") return undefined;
  return returning === "native" ? record : fullObject(record);
}

function rejectSlots(collection: WritableCollection, data: Record<string, unknown>): void {
  const { fields } = collection[META];
  for (const key of Object.keys(data)) {
    const value = data[key];
    // A slot is an object, or inside of one.
    if (typeof value === "object" && value !== null) rejectSlot(fields[key.replace(/^\+|[+-]$/g, "")]?.spec.kind, key, value);
  }
}

const start = /* @__PURE__ */ recordQuery();

const compiled = (collection: AnyRecordCollection, condition: RecordCondition, sorts: readonly never[] = []) =>
  compileRecordQuery(start.from(collection).where(condition).orderBy(...sorts) as AnyQuery, "jsvm");

function newRecord(app: JsvmRecordsApp, options: RecordsOptions | undefined, name: string): JsvmWritableRecord {
  const RecordClass = recordConstructor(options?.helpers?.Record);
  return new RecordClass(app.findCachedCollectionByNameOrId(name));
}

type LaterOperations = Omit<SyncRecords, "select" | "from" | "create" | "update" | "delete">;

const LATER: unique symbol = Symbol("pb-query.laterOperations");

function laterOperations(app: JsvmRecordsApp, options: RecordsOptions | undefined): LaterOperations {
  return {
    findById: (collection: AnyRecordCollection, id: string, ...filters: FinderFilter<AnyRecordCollection>[]) =>
      app.findRecordById(collection[META].name, id, ...nativeFilters(collection, filters)),
    findByIds: (collection: AnyRecordCollection, ids: string[], ...filters: FinderFilter<AnyRecordCollection>[]) =>
      toArray(memberOf(app, "findRecordsByIds")(collection[META].name, ids, ...nativeFilters(collection, filters))),
    findAll: (collection: AnyRecordCollection, ...conditions: SqlCondition[]) =>
      toArray(memberOf(app, "findAllRecords")(collection[META].name, ...conditions.map(expressions(collection)))),
    findFirstByData: (collection: AnyRecordCollection, field: AnyField, value: unknown) => {
      const { name, spec } = ownFieldNode("findFirstByData", collection, field);
      if (spec.multi || spec.kind === "json" || spec.kind === "geoPoint" || spec.kind === "password") {
        throw new PbQueryError(`findFirstByData(): ${name} is a ${spec.multi ? "multiple " : ""}${spec.kind} field, whose stored text is not its value`);
      }
      rejectSlot(spec.kind, name, value);
      return memberOf(app, "findFirstRecordByData")(collection[META].name, name, value);
    },
    findFirstByFilter: (collection: AnyRecordCollection, condition: RecordCondition) => {
      const { filter, params } = compiled(collection, condition);
      return memberOf(app, "findFirstRecordByFilter")(collection[META].name, filter, params);
    },
    findByFilter: (collection: AnyRecordCollection, condition: RecordCondition, finderOptions: JsvmFetchOptions & { readonly orderBy?: readonly never[] } = {}) => {
      checkPaging("findByFilter", finderOptions, 0);
      const { filter, params, sort } = compiled(collection, condition, finderOptions.orderBy);
      return toArray(app.findRecordsByFilter(collection[META].name, filter, sort, finderOptions.limit ?? 0, finderOptions.offset ?? 0, params));
    },
    count: (collection: AnyRecordCollection, ...conditions: SqlCondition[]) =>
      memberOf(app, "countRecords")(collection[META].name, ...conditions.map(expressions(collection))),
    findByViewFile: (view: AnyRecordCollection, field: AnyField, filename: string) =>
      memberOf(app, "findRecordByViewFile")(view[META].name, ownFieldNode("findByViewFile", view, field).name, filename),
    expand: (collection: AnyRecordCollection, records: JsvmRecord | ArrayLike<JsvmRecord>, relations: readonly AnyField[], { fetch = null }: { readonly fetch?: ExpandFetch | null } = {}) => {
      const { name } = collection[META];
      const query = relations.reduce<AnyQuery>((built, relation) => built.expand(relation as never) as AnyQuery, start.from(collection) as AnyQuery);
      const paths = compileRecordQuery(query, "jsvm").expand.split(",");
      if (typeof (records as Partial<ArrayLike<JsvmRecord>> | null)?.length !== "number") {
        checkRecordOf("expand", name, records);
        return memberOf(app, "expandRecord")(records, paths, fetch);
      }
      const list = records as ArrayLike<JsvmRecord>;
      // PocketBase takes the collection of the first record for all of them.
      if (list.length > 0) checkRecordOf("expand", name, list[0]);
      for (let i = 1; i < list.length; i++) checkNative("expand", list[i]);
      return app.expandRecords(list, paths, fetch);
    },
    canAccess: (record: JsvmRecord, requestInfo: JsvmRequestInfo, rule: LiveRule | Condition<RequestTarget>) => {
      const name = collectionNameOf("canAccess", record);
      // Every kind of collection has a view rule, so its name is enough to compile for. A rule value may be a Go string pointer.
      const isCondition = (rule as Partial<Condition> | null | undefined)?.node !== undefined;
      const value = isCondition ? compileRule(declareCollection(name, "base", {}), "view", rule as Condition<RequestTarget, string>) : rule;
      return memberOf(app, "canAccessRecord")(record, requestInfo, value);
    },
    findByEmail: (collection: AuthCollection, email: string) => memberOf(app, "findAuthRecordByEmail")(authName("findByEmail", collection), email),
    findByToken: (collection: AuthCollection, token: string, ...types: TokenType[]) => {
      const name = authName("findByToken", collection);
      const record = memberOf(app, "findAuthRecordByToken")(token, ...types);
      checkRecordOf("findByToken", name, record);
      return record;
    },
    build: (collection: WritableCollection, data: Record<string, unknown>) => {
      const name = writableName("build", collection);
      rejectSlots(collection, data);
      const record = newRecord(app, options, name);
      setAll(collection, record, data);
      return record;
    },
    load: (collection: WritableCollection, record: JsvmWritableRecord, data: Record<string, unknown>) => {
      checkWritableRecord("load", writableName("load", collection), record);
      rejectSlots(collection, data);
      // Native load() is one call but sets the keys in no fixed order, which modifiers need.
      if (record.load === undefined || hasModifiers(collection, data)) setAll(collection, record, data);
      else record.load(Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)));
    },
    validate: (collection: WritableCollection, record: JsvmWritableRecord) => {
      checkWritableRecord("validate", writableName("validate", collection), record);
      memberOf(app, "validate")(record);
    },
    save: (collection: WritableCollection, record: JsvmWritableRecord) => {
      checkWritableRecord("save", writableName("save", collection), record);
      app.save(record);
    },
  } as unknown as LaterOperations;
}

/**
 * Builds these operations when one of them is first used: most adapters live for one request and use one or two, and in the JSVM
 * the functions of all would take longer to create than the rest of the adapter.
 */
const laterGetters: LaterOperations & ThisType<{ readonly [LATER]: () => LaterOperations }> = {
  get findById() {
    return this[LATER]().findById;
  },
  get findByIds() {
    return this[LATER]().findByIds;
  },
  get findAll() {
    return this[LATER]().findAll;
  },
  get findFirstByData() {
    return this[LATER]().findFirstByData;
  },
  get findFirstByFilter() {
    return this[LATER]().findFirstByFilter;
  },
  get findByFilter() {
    return this[LATER]().findByFilter;
  },
  get count() {
    return this[LATER]().count;
  },
  get findByViewFile() {
    return this[LATER]().findByViewFile;
  },
  get expand() {
    return this[LATER]().expand;
  },
  get canAccess() {
    return this[LATER]().canAccess;
  },
  get findByEmail() {
    return this[LATER]().findByEmail;
  },
  get findByToken() {
    return this[LATER]().findByToken;
  },
  get build() {
    return this[LATER]().build;
  },
  get load() {
    return this[LATER]().load;
  },
  get validate() {
    return this[LATER]().validate;
  },
  get save() {
    return this[LATER]().save;
  },
};

export function createRecords(app: JsvmRecordsApp, options?: RecordsOptions): SyncRecords;
export function createRecords(app: JsvmRecordsAppInput, options?: RecordsOptions): SyncRecords;
export function createRecords(given: JsvmRecordsAppInput, options?: RecordsOptions): SyncRecords {
  const app = given as JsvmRecordsApp;
  let later: LaterOperations | undefined;
  return Object.freeze({
    __proto__: laterGetters,
    [LATER]: () => (later ??= laterOperations(app, options)),
    select: (...fields: AnyField[]) => {
      const from = (collection: AnyRecordCollection) => start.select(...fields).from(collection as never) as AnyQuery;
      const partial = (collection: AnyRecordCollection, filters: readonly FinderFilter<AnyRecordCollection>[]) => {
        const select = from(collection).node.select as readonly FieldNode[];
        checkFields(select);
        const { name } = collection[META];
        const columns = (query: NativeQuery): void => void query.select(...select.map((field) => `${name}.${field.name}`));
        const reads: SelectedReads = new Map();
        return { callbacks: [columns, ...nativeFilters(collection, filters)], read: (record: JsvmRecord) => Object.freeze(readFields(record, selectedReads(record, select, reads))) };
      };
      return Object.freeze({
        from: (collection: AnyRecordCollection) => wrap(app, from(collection)),
        findById: (collection: AnyRecordCollection, id: string, ...filters: FinderFilter<AnyRecordCollection>[]) => {
          const { callbacks, read } = partial(collection, filters);
          return read(app.findRecordById(collection[META].name, id, ...callbacks));
        },
        findByIds: (collection: AnyRecordCollection, ids: string[], ...filters: FinderFilter<AnyRecordCollection>[]) => {
          const { callbacks, read } = partial(collection, filters);
          return toArray(memberOf(app, "findRecordsByIds")(collection[META].name, ids, ...callbacks) as ArrayLike<JsvmRecord>).map(read);
        },
      });
    },
    from: (collection: AnyRecordCollection) => wrap(app, start.from(collection) as AnyQuery),
    create: (collection: WritableCollection, data: Record<string, unknown>, writeOptions?: JsvmWriteOptions) => {
      const returning = returningOf(writeOptions);
      rejectSlots(collection, data);
      const name = writableName("create", collection);
      return saved(app, collection, newRecord(app, options, name), data, returning);
    },
    update: (collection: WritableCollection, record: string | JsvmWritableRecord, data: Record<string, unknown>, writeOptions?: JsvmWriteOptions) => {
      const returning = returningOf(writeOptions);
      rejectSlots(collection, data);
      const name = writableName("update", collection);
      if (typeof record === "string") return saved(app, collection, app.findRecordById(name, record), data, returning);
      checkWritableRecord("update", name, record);
      return saved(app, collection, record, data, returning);
    },
    delete: (collection: WritableCollection, record: string | JsvmWritableRecord) => {
      const name = writableName("delete", collection);
      if (typeof record === "string") return app.delete(app.findRecordById(name, record));
      checkWritableRecord("delete", name, record);
      app.delete(record);
    },
  }) as unknown as SyncRecords;
}
