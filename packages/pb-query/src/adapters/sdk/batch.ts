import { PbQueryError } from "../../ast/errors.js";
import { rejectSlotWrite } from "../../ast/sql.js";
import { compileRecordQuery } from "../../compiler/record.js";
import type { RecordItem, RecordQuery, UnfilteredMarks } from "../../dsl/record.js";
import type { WritableCollection } from "../../dsl/record-write.js";
import { META, type AnyRecordCollection } from "../../schema/tables.js";
import { reserved, type BatchItemOptions, type BatchSendOptions, type SdkBatchClient, type ServiceOf } from "./client.js";
import { isFormData, type SdkCreateOf, type SdkUpdateOf } from "./records.js";

/** The answer to one item of a batch. */
export interface SdkBatchResult<T = unknown> {
  status: number;
  body: T;
}

/** PocketBase updates the record that has the id of the data, else it creates one. */
export type SdkUpsertOf<C> = SdkCreateOf<C> | (SdkUpdateOf<C> & { id: string });

/** The client's own item options, and a query of the collection, without where() and orderBy(), whose select() and expand() shape the body of the result. */
type ItemOptions<C extends AnyRecordCollection, S extends readonly unknown[] | undefined, E, P extends SdkBatchClient, N extends "create" | "update" | "upsert", I extends number> = {
  returning?: RecordQuery<C, S, E, UnfilteredMarks>;
} & BatchItemOptions<BatchCollectionOf<P>, N, I>;

type BatchCollectionOf<P extends SdkBatchClient> = ServiceOf<ReturnType<P["createBatch"]>>;

/**
 * Items for one batch request. Every step returns a new batch, and nothing is sent before send(). R: the results in item order;
 * a batch that is filled in a loop is declared with an array, such as SdkBatch<SdkBatchResult<ReadOf<typeof POSTS>>[]>.
 */
export interface SdkBatch<R extends readonly SdkBatchResult[] = SdkBatchResult[], P extends SdkBatchClient = SdkBatchClient> {
  create<C extends WritableCollection, S extends readonly unknown[] | undefined = undefined, E = unknown>(
    collection: C,
    data: SdkCreateOf<C> | FormData,
    options?: ItemOptions<C, S, E, P, "create", 1>,
  ): SdkBatch<[...R, SdkBatchResult<RecordItem<C, S, E>>], P>;
  update<C extends WritableCollection, S extends readonly unknown[] | undefined = undefined, E = unknown>(
    collection: C,
    id: string,
    data: SdkUpdateOf<C> | FormData,
    options?: ItemOptions<C, S, E, P, "update", 2>,
  ): SdkBatch<[...R, SdkBatchResult<RecordItem<C, S, E>>], P>;
  /** Updates the record with the id of the data, or creates it. */
  upsert<C extends WritableCollection, S extends readonly unknown[] | undefined = undefined, E = unknown>(
    collection: C,
    data: SdkUpsertOf<C> | FormData,
    options?: ItemOptions<C, S, E, P, "upsert", 1>,
  ): SdkBatch<[...R, SdkBatchResult<RecordItem<C, S, E>>], P>;
  delete<C extends WritableCollection>(
    collection: C,
    id: string,
    options?: BatchItemOptions<BatchCollectionOf<P>, "delete", 1> & { returning?: never },
  ): SdkBatch<[...R, SdkBatchResult<null>], P>;
  /** Sends all items in one request and transaction. One failing item rejects with the SDK's error and stores nothing. */
  send(options?: BatchSendOptions<ReturnType<P["createBatch"]>>): Promise<R>;
}

type Values = Record<string, unknown>;
type Method = "create" | "update" | "upsert" | "delete";
interface Item {
  name: string;
  method: Method;
  /** The id and the data, as far as the method takes them. */
  args: readonly unknown[];
  options: Values;
}
interface NativeBatch {
  collection(name: string): Record<Method, (...args: unknown[]) => void>;
  send(options: Values): Promise<unknown>;
}

/** The SDK writes into the options and the query object it gets, so every call gets its own. */
const own = (options: Values = {}): Values => ({ ...options, query: { ...(options.query as Values | undefined) } });

function writableName(method: Method, collection: AnyRecordCollection): string {
  const { name, kind } = collection[META];
  if (kind !== "base" && kind !== "auth") throw new PbQueryError(`${method}(): ${name} takes no record writes, so a batch cannot hold it`);
  return name;
}

/** The fields and expand options of a returning query. */
function selection(method: Method, name: string, returning: RecordQuery<AnyRecordCollection, undefined, unknown>): Values {
  const { collection, filter, sort, fields, expand } = compileRecordQuery(returning, "sdk");
  if (collection !== name) throw new PbQueryError(`${method}(): returning selects from ${collection}, not from ${name}`);
  if (filter !== "" || sort !== "") throw new PbQueryError(`${method}(): returning takes select() and expand() only; remove where() and orderBy()`);
  return { ...(fields === "" ? {} : { fields }), ...(expand === "" ? {} : { expand }) };
}

function batchOf(pb: SdkBatchClient, items: readonly Item[]): SdkBatch {
  const add = (method: Method, collection: AnyRecordCollection, args: readonly unknown[], { returning, ...options }: Values = {}) => {
    const name = writableName(method, collection);
    const passed = method === "delete" ? reserved.request(method, options) : reserved.write(method, options);
    const selected = returning === undefined ? {} : selection(method, name, returning as RecordQuery<AnyRecordCollection, undefined, unknown>);
    return batchOf(pb, [...items, { name, method, args, options: own({ ...passed, ...selected }) }]);
  };
  /** A FormData goes as it is, so its repeated entries and files stay; an object is copied. */
  const written = (data: Values | FormData): Values | FormData => {
    if (isFormData(data)) return data;
    rejectSlotWrite(data);
    return { ...data };
  };
  return Object.freeze({
    create: (collection: WritableCollection, data: Values | FormData, options?: Values) => add("create", collection, [written(data)], options),
    update: (collection: WritableCollection, id: string, data: Values | FormData, options?: Values) => add("update", collection, [id, written(data)], options),
    upsert: (collection: WritableCollection, data: Values | FormData, options?: Values) => add("upsert", collection, [written(data)], options),
    delete: (collection: WritableCollection, id: string, options?: Values) => add("delete", collection, [id], options),
    send: (options?: Values) => {
      const batch = pb.createBatch() as unknown as NativeBatch;
      for (const item of items) batch.collection(item.name)[item.method](...item.args, own(item.options));
      return batch.send(own(reserved.compiled("send", options)));
    },
  }) as unknown as SdkBatch;
}

/**
 * An empty batch of record writes over the client's own batch service. Each send() fills a new native batch and sends it once,
 * so a batch can be sent again or extended without repeating the items of another.
 */
export function createBatch<P extends SdkBatchClient>(pb: P): SdkBatch<[], P> {
  return batchOf(pb, []) as unknown as SdkBatch<[], P>;
}
