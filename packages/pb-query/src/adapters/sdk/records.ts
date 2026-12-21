import { NoRowsError, PbQueryError, TooManyRowsError } from "../../ast/errors.js";
import { rejectSlotWrite } from "../../ast/sql.js";
import { compileRecordQuery } from "../../compiler/record.js";
import type { Condition, RecordCondition, SuperuserTarget } from "../../dsl/conditions.js";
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
  type SelectItem,
  type SortOf,
  type Within,
} from "../../dsl/record.js";
import type { CreateOf, ReadOf, UpdateOf, WritableCollection } from "../../dsl/record-write.js";
import type { AnyRecordCollection } from "../../schema/tables.js";
import { META } from "../../schema/tables.js";
import { reserved, type BatchSizeOf, type OptionsOf, type PageOptionsOf, type RequestOptionsOf, type SdkCommonOptions, type ServiceOf, type WriteOptionsOf } from "./client.js";

/** SDK create payload: file fields also take Blob (and File) uploads; the PocketBase JS SDK turns them into multipart. */
export type SdkCreateOf<C> = CreateOf<C, never, Blob>;
/** SDK update payload: file fields also take Blob (and File) uploads; the PocketBase JS SDK turns them into multipart. */
export type SdkUpdateOf<C> = UpdateOf<C, never, Blob>;

export interface SdkListOptions {
  filter?: string;
  sort?: string;
  fields?: string;
  expand?: string;
  skipTotal?: boolean;
}

export interface SdkOneOptions {
  fields?: string;
  expand?: string;
}

export interface SdkPageOptions {
  /** Passed to getList: true skips the count query, and the SDK then reports totalItems and totalPages as -1. */
  skipTotal?: boolean;
}

type FieldName<C> = Extract<Exclude<keyof C, typeof META>, string> | "id";
/** A field and every modifier of it that a body can carry: field+, +field, field- and field:modifier. */
type CollectionKeys<C> = FieldName<C> | `${FieldName<C>}${"+" | "-"}` | `+${FieldName<C>}` | `${FieldName<C>}:${string}`;

/** Request-only body fields (read by hooks): any keys except the collection's fields, id and their modifiers. */
export type ExtraFields<C, X> = X & ([Extract<keyof X, CollectionKeys<C>>] extends [never] ? unknown : never);

export interface SdkWriteOptions<X> {
  extra?: X;
}

export interface SdkListResult<T> {
  page: number;
  perPage: number;
  totalItems: number;
  totalPages: number;
  items: T[];
}

export interface SdkClient {
  filter(raw: string, params?: Record<string, unknown>): string;
  collection(name: string): {
    getList(page: number, perPage: number, options: SdkListOptions): Promise<SdkListResult<unknown>>;
    getFullList(options: SdkListOptions): Promise<unknown[]>;
    getOne(id: string, options: SdkOneOptions): Promise<unknown>;
    create(body: Record<string, unknown>): Promise<unknown>;
    update(id: string, body: Record<string, unknown>): Promise<unknown>;
    delete(id: string): Promise<unknown>;
  };
}

type Item<C extends AnyRecordCollection, S extends readonly unknown[] | undefined, E> = NonNullable<RecordQuery<C, S, E>["item"]>;

/** Request-only body fields next to the request options of the client's own create or update. */
type WriteOptions<C, X, S, N extends "create" | "update", I extends number> = SdkWriteOptions<ExtraFields<C, X>> & WriteOptionsOf<S, N, I, SdkOneOptions>;
type WriteData<C, D> = C extends WritableCollection ? D : never;

/** P: the client; every terminal takes the options that the client's own method declares, except those the query compiles. */
export interface AsyncRecordQuery<C extends AnyRecordCollection, S extends readonly unknown[] | undefined, E, P extends SdkClient = SdkClient> {
  readonly query: RecordQuery<C, S, E>;
  where(condition: Condition<SuperuserTarget, AliasOf<C>>): AsyncRecordQuery<C, S, E, P>;
  expand<const F extends AnyField, const X extends readonly SelectItem[] | undefined = undefined>(
    relation: ExpandRelation<C, F>,
    options?: ExpandOptions<F, X>,
  ): AsyncRecordQuery<C, S, E & ExpandOf<F, X>, P>;
  orderBy<const O extends readonly SortOf<C>[]>(...sorts: O & RecordSorts<C, O>): AsyncRecordQuery<C, S, E, P>;
  fetchPage(page: number, perPage: number, options?: PageOptionsOf<ServiceOf<P>, "getList", 2, SdkListOptions>): Promise<SdkListResult<Item<C, S, E>>>;
  /** The record by id with the query's fields and expand; queries with where() or orderBy() are rejected. */
  getOne(id: string, options?: OptionsOf<ServiceOf<P>, "getOne", 1, SdkOneOptions>): Promise<Item<C, S, E>>;
  /** Every match, read in pages of the SDK's batch size. */
  fetchAll(options?: PageOptionsOf<ServiceOf<P>, "getFullList", 0, SdkListOptions>): Promise<Item<C, S, E>[]>;
  fetchAll(batch: BatchSizeOf<ServiceOf<P>>, options?: PageOptionsOf<ServiceOf<P>, "getFullList", 1, SdkListOptions, 1>): Promise<Item<C, S, E>[]>;
  fetchFirst(options?: PageOptionsOf<ServiceOf<P>, "getList", 2, SdkListOptions>): Promise<Item<C, S, E> | null>;
  fetchOne(options?: PageOptionsOf<ServiceOf<P>, "getList", 2, SdkListOptions>): Promise<Item<C, S, E>>;
  /** The first match, or the SDK's 404 ClientResponseError. A client without getFirstListItem cannot call it. */
  getFirstListItem(
    ...options: "getFirstListItem" extends keyof ServiceOf<P> ? [options?: PageOptionsOf<ServiceOf<P>, "getFirstListItem", 1, SdkListOptions>] : [never]
  ): Promise<Item<C, S, E>>;
  /** Creates a record and answers it with the query's fields and expand; queries with where() or orderBy() are rejected. */
  create<const X extends Record<string, unknown> = Record<never, never>>(
    data: WriteData<C, SdkCreateOf<C> | FormData>,
    options?: WriteOptions<C, X, ServiceOf<P>, "create", 1>,
  ): Promise<Item<C, S, E>>;
  /** Updates a record and answers it with the query's fields and expand; queries with where() or orderBy() are rejected. */
  update<const X extends Record<string, unknown> = Record<never, never>>(
    id: string,
    data: WriteData<C, SdkUpdateOf<C> | FormData>,
    options?: WriteOptions<C, X, ServiceOf<P>, "update", 2>,
  ): Promise<Item<C, S, E>>;
}

export interface AsyncRecords<P extends SdkClient = SdkClient> {
  select<const S extends readonly SelectItem[]>(
    ...fields: S & Selectable<S>
  ): { from<C extends AnyRecordCollection>(collection: C & Within<S[number], AliasOf<C>>): AsyncRecordQuery<C, S, unknown, P> };
  from<C extends AnyRecordCollection>(collection: C): AsyncRecordQuery<C, undefined, unknown, P>;
  create<C extends WritableCollection, const X extends Record<string, unknown> = Record<never, never>>(
    collection: C,
    data: SdkCreateOf<C> | FormData,
    options?: WriteOptions<C, X, ServiceOf<P>, "create", 1>,
  ): Promise<ReadOf<C>>;
  update<C extends WritableCollection, const X extends Record<string, unknown> = Record<never, never>>(
    collection: C,
    id: string,
    data: SdkUpdateOf<C> | FormData,
    options?: WriteOptions<C, X, ServiceOf<P>, "update", 2>,
  ): Promise<ReadOf<C>>;
  delete<C extends WritableCollection>(collection: C, id: string, options?: RequestOptionsOf<ServiceOf<P>, "delete", 1, SdkCommonOptions>): Promise<void>;
  /** delete() with the SDK's own result. */
  deleteWithResult<C extends WritableCollection>(collection: C, id: string, options?: RequestOptionsOf<ServiceOf<P>, "delete", 1, SdkCommonOptions>): Promise<boolean>;
}

type AnyQuery = RecordQuery<AnyRecordCollection, readonly unknown[] | undefined, unknown>;

type Options = Record<string, unknown>;

/** The native methods with the arguments the adapter may pass; the public types offer only what the client declares. */
interface Service {
  getList(page: number, perPage: number, options: Options): Promise<SdkListResult<unknown>>;
  getFullList(...args: [options: Options] | [batch: number, options: Options]): Promise<unknown[]>;
  getFirstListItem(filter: string, options: Options): Promise<unknown>;
  getOne(id: string, options: Options): Promise<unknown>;
  create(body: Options | FormData, ...options: Options[]): Promise<unknown>;
  update(id: string, body: Options | FormData, ...options: Options[]): Promise<unknown>;
  delete(id: string, ...options: Options[]): Promise<unknown>;
}
const serviceOf = (pb: SdkClient, name: string) => pb.collection(name) as unknown as Service;

/** The SDK moves options into the query object it is given, so the caller's options and query are copied. */
export function copied(options: Options = {}): Options {
  return options.query === undefined ? { ...options } : { ...options, query: { ...(options.query as Options) } };
}

/** The copied options of a write without a query, which must carry neither the compiled options nor a second body or method. */
function written(operation: string, passed: Options): Options {
  return reserved.write(operation, passed);
}

/** The options argument of a call that gets none when there is nothing to pass on. */
const given = (options: Options): Options[] => (Object.keys(options).length === 0 ? [] : [options]);

function wrap(pb: SdkClient, source: AnyRecordCollection, query: AnyQuery): AsyncRecordQuery<AnyRecordCollection, undefined, unknown> {
  const compiled = (operation: keyof typeof reserved, method: string, passed?: Options) => {
    const { collection, filter, params, sort, fields, expand } = compileRecordQuery(query, "sdk");
    const options = reserved[operation](method, passed);
    if (filter !== "") options.filter = pb.filter(filter, params);
    if (sort !== "") options.sort = sort;
    if (fields !== "") options.fields = fields;
    if (expand !== "") options.expand = expand;
    return { service: serviceOf(pb, collection), options };
  };
  const unfiltered = (method: string, reason: string) => {
    if (query.node.where.kind !== "empty" || query.node.sort.length > 0) throw new PbQueryError(`${method}(): ${reason}; remove where() and orderBy()`);
  };
  const firstRows = async (method: string, count: number, passed?: Options) => {
    const { service, options } = compiled("page", method, passed);
    const { items } = await service.getList(1, count, { skipTotal: true, ...options });
    return items;
  };
  return Object.freeze({
    query,
    where: (condition: RecordCondition) => wrap(pb, source, query.where(condition)),
    expand: (relation: never, options?: never) => wrap(pb, source, query.expand(relation, options) as AnyQuery),
    orderBy: (...sorts: never[]) => wrap(pb, source, query.orderBy(...sorts)),
    fetchPage: (page: number, perPage: number, passed?: Options) => {
      const { service, options } = compiled("page", "fetchPage", passed);
      return service.getList(page, perPage, options);
    },
    getOne: (id: string, passed?: Options) => {
      unfiltered("getOne", "the record is chosen by id");
      const { service, options } = compiled("compiled", "getOne", passed);
      return service.getOne(id, options);
    },
    fetchAll: (first?: number | Options, second?: Options) => {
      const { service, options } = compiled("page", "fetchAll", typeof first === "number" ? second : first);
      return typeof first === "number" ? service.getFullList(first, options) : service.getFullList(options);
    },
    fetchFirst: async (passed?: Options) => {
      const [first] = await firstRows("fetchFirst", 1, passed);
      return first ?? null;
    },
    fetchOne: async (passed?: Options) => {
      const items = await firstRows("fetchOne", 2, passed);
      if (items.length === 0) throw new NoRowsError(`fetchOne(): no ${query.node.collection} record matched`);
      if (items.length > 1) throw new TooManyRowsError(`fetchOne(): more than one ${query.node.collection} record matched`);
      return items[0];
    },
    getFirstListItem: (passed?: Options) => {
      const { service, options } = compiled("page", "getFirstListItem", passed);
      return service.getFirstListItem((options.filter as string | undefined) ?? "", options);
    },
    create: (data: Options | FormData, { extra, ...passed }: Options = {}) => {
      unfiltered("create", "a new record is not searched for");
      const { service, options } = compiled("write", "create", passed);
      return service.create(body(source, data, extra as Options | undefined), ...given(options));
    },
    update: (id: string, data: Options | FormData, { extra, ...passed }: Options = {}) => {
      unfiltered("update", "the record is chosen by id");
      const { service, options } = compiled("write", "update", passed);
      return service.update(id, body(source, data, extra as Options | undefined), ...given(options));
    },
  }) as unknown as AsyncRecordQuery<AnyRecordCollection, undefined, unknown>;
}

/** The SDK's own test, which also knows a FormData that is not the global one. */
export const isFormData = (data: Options | FormData): data is FormData =>
  (data.constructor as { name?: unknown } | undefined)?.name === "FormData" || (typeof FormData !== "undefined" && data instanceof FormData);

/**
 * The request body: a FormData as it is, or data plus request-only extra fields, none of which may be a field of the collection or id. A slot
 * anywhere in what is sent, extra fields included, is rejected.
 */
function body(collection: AnyRecordCollection, data: Options | FormData, extra: Options = {}) {
  const { name, fields } = collection[META];
  if (isFormData(data)) {
    if (Object.keys(extra).length > 0) throw new PbQueryError(`extra fields of ${name} cannot be added to a FormData; append them to it`);
    return data;
  }
  for (const key of Object.keys(extra)) {
    const field = key.replace(/^\+/, "").replace(/[+-]$/, "").replace(/:.*$/, "");
    if (field === "id" || Object.prototype.hasOwnProperty.call(fields, field)) throw new PbQueryError(`extra field ${key} is a field of ${name} or a modifier of one; pass it in data`);
  }
  const sent = { ...data, ...extra };
  rejectSlotWrite(sent);
  return sent;
}

/**
 * Record queries and writes over the client's own record services. Each call is one SDK call that gets the caller's options in
 * a new object; its errors, cancellation, hooks and authStore changes stay the SDK's.
 */
export function createRecords<P extends SdkClient>(pb: P): AsyncRecords<P> {
  const start = recordQuery();
  const deleteWithResult = (collection: WritableCollection, id: string, options?: Options) =>
    serviceOf(pb, collection[META].name).delete(id, ...given(reserved.request("delete", options)));
  return Object.freeze({
    select: (...fields: SelectItem[]) =>
      Object.freeze({ from: (collection: AnyRecordCollection) => wrap(pb, collection, start.select(...fields).from(collection as never) as AnyQuery) }),
    from: (collection: AnyRecordCollection) => wrap(pb, collection, start.from(collection) as AnyQuery),
    create: (collection: WritableCollection, data: Options | FormData, { extra, ...passed }: Options = {}) =>
      serviceOf(pb, collection[META].name).create(body(collection, data, extra as Options | undefined), ...given(written("create", passed))),
    update: (collection: WritableCollection, id: string, data: Options | FormData, { extra, ...passed }: Options = {}) =>
      serviceOf(pb, collection[META].name).update(id, body(collection, data, extra as Options | undefined), ...given(written("update", passed))),
    delete: async (collection: WritableCollection, id: string, options?: Options) => {
      await deleteWithResult(collection, id, options);
    },
    deleteWithResult,
  }) as unknown as AsyncRecords<P>;
}
