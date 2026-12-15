import { NoRowsError, PbQueryError, TooManyRowsError } from "../../ast/errors.js";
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

type CollectionKeys<C> = Exclude<keyof C, typeof META> | "id";

/** Request-only body fields (read by hooks): any keys except the collection's fields and id. */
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

export interface AsyncRecordQuery<C extends AnyRecordCollection, S extends readonly unknown[] | undefined, E> {
  readonly query: RecordQuery<C, S, E>;
  where(condition: RecordCondition<AliasOf<C>>): AsyncRecordQuery<C, S, E>;
  expand<const F extends AnyField, const X extends readonly AnyField[] | undefined = undefined>(
    relation: ExpandRelation<C, F>,
    options?: ExpandOptions<F, X>,
  ): AsyncRecordQuery<C, S, E & ExpandOf<F, X>>;
  orderBy<const O extends readonly Sort<AliasOf<C>>[]>(...sorts: O & FieldSorts<O>): AsyncRecordQuery<C, S, E>;
  fetchPage(page: number, perPage: number, options?: SdkPageOptions): Promise<SdkListResult<Item<C, S, E>>>;
  /** The record by id with the query's fields and expand; queries with where() or orderBy() are rejected. */
  getOne(id: string): Promise<Item<C, S, E>>;
  fetchAll(): Promise<Item<C, S, E>[]>;
  fetchFirst(): Promise<Item<C, S, E> | null>;
  fetchOne(): Promise<Item<C, S, E>>;
}

export interface AsyncRecords {
  select<const S extends readonly AnyField[]>(
    ...fields: S
  ): { from<C extends AnyRecordCollection>(collection: C & Within<S[number], AliasOf<C>>): AsyncRecordQuery<C, S, unknown> };
  from<C extends AnyRecordCollection>(collection: C): AsyncRecordQuery<C, undefined, unknown>;
  create<C extends WritableCollection, const X extends Record<string, unknown> = Record<never, never>>(
    collection: C,
    data: SdkCreateOf<C>,
    options?: SdkWriteOptions<ExtraFields<C, X>>,
  ): Promise<ReadOf<C>>;
  update<C extends WritableCollection, const X extends Record<string, unknown> = Record<never, never>>(
    collection: C,
    id: string,
    data: SdkUpdateOf<C>,
    options?: SdkWriteOptions<ExtraFields<C, X>>,
  ): Promise<ReadOf<C>>;
  delete<C extends WritableCollection>(collection: C, id: string): Promise<void>;
}

type AnyQuery = RecordQuery<AnyRecordCollection, readonly unknown[] | undefined, unknown>;

function wrap(pb: SdkClient, query: AnyQuery): AsyncRecordQuery<AnyRecordCollection, undefined, unknown> {
  const compiled = () => {
    const { collection, filter, params, sort, fields, expand } = compileRecordQuery(query);
    const options: SdkListOptions = {};
    if (filter !== "") options.filter = pb.filter(filter, params);
    if (sort !== "") options.sort = sort;
    if (fields !== "") options.fields = fields;
    if (expand !== "") options.expand = expand;
    return { service: pb.collection(collection), options };
  };
  return Object.freeze({
    query,
    where: (condition: RecordCondition) => wrap(pb, query.where(condition)),
    expand: (relation: never, options?: never) => wrap(pb, query.expand(relation, options) as AnyQuery),
    orderBy: (...sorts: Sort[]) => wrap(pb, query.orderBy(...(sorts as Sort<never>[]))),
    fetchPage: (page: number, perPage: number, pageOptions?: SdkPageOptions) => {
      const { service, options } = compiled();
      if (pageOptions?.skipTotal !== undefined) options.skipTotal = pageOptions.skipTotal;
      return service.getList(page, perPage, options);
    },
    getOne: (id: string) => {
      if (query.node.where.kind !== "empty" || query.node.sort.length > 0) {
        throw new PbQueryError("getOne(): the record is chosen by id; remove where() and orderBy()");
      }
      const { service, options } = compiled();
      const one: SdkOneOptions = {};
      if (options.fields !== undefined) one.fields = options.fields;
      if (options.expand !== undefined) one.expand = options.expand;
      return service.getOne(id, one);
    },
    fetchAll: () => {
      const { service, options } = compiled();
      return service.getFullList(options);
    },
    fetchFirst: async () => {
      const { service, options } = compiled();
      const { items } = await service.getList(1, 1, { skipTotal: true, ...options });
      return items[0] ?? null;
    },
    fetchOne: async () => {
      const { service, options } = compiled();
      const { items } = await service.getList(1, 2, { skipTotal: true, ...options });
      if (items.length === 0) throw new NoRowsError(`fetchOne(): no ${query.node.collection} record matched`);
      if (items.length > 1) throw new TooManyRowsError(`fetchOne(): more than one ${query.node.collection} record matched`);
      return items[0];
    },
  }) as unknown as AsyncRecordQuery<AnyRecordCollection, undefined, unknown>;
}

/**
 * The request body: data plus request-only extra fields, none of which may be a field of the collection or id. A slot
 * anywhere in what is sent, extra fields included, is rejected.
 */
function body(collection: WritableCollection, data: Record<string, unknown>, options?: SdkWriteOptions<Record<string, unknown>>) {
  const extra = options?.extra ?? {};
  const fields = collection[META].fields;
  for (const key of Object.keys(extra)) {
    if (key === "id" || Object.prototype.hasOwnProperty.call(fields, key)) throw new PbQueryError(`extra field ${key} is a field of ${collection[META].name}; pass it in data`);
  }
  const sent = { ...data, ...extra };
  rejectSlotWrite(sent);
  return sent;
}

export function createRecords(pb: SdkClient): AsyncRecords {
  const start = recordQuery();
  return Object.freeze({
    select: (...fields: AnyField[]) =>
      Object.freeze({ from: (collection: AnyRecordCollection) => wrap(pb, start.select(...fields).from(collection as never) as AnyQuery) }),
    from: (collection: AnyRecordCollection) => wrap(pb, start.from(collection) as AnyQuery),
    create: (collection: WritableCollection, data: Record<string, unknown>, options?: SdkWriteOptions<Record<string, unknown>>) =>
      pb.collection(collection[META].name).create(body(collection, data, options)),
    update: (collection: WritableCollection, id: string, data: Record<string, unknown>, options?: SdkWriteOptions<Record<string, unknown>>) =>
      pb.collection(collection[META].name).update(id, body(collection, data, options)),
    delete: async (collection: WritableCollection, id: string) => {
      await pb.collection(collection[META].name).delete(id);
    },
  }) as unknown as AsyncRecords;
}
