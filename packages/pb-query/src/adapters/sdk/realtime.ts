import { PbQueryError } from "../../ast/errors.js";
import { compileRecordQuery } from "../../compiler/record.js";
import type { RecordItem, RecordQuery, UnsortedMarks } from "../../dsl/record.js";
import { META, type AnyRecordCollection, type TableMeta } from "../../schema/tables.js";
import { reserved, type SdkRealtimeClient, type ServiceOf, type SubscriptionOptions } from "./client.js";

/** One change of a record, as the SDK passes it to the callback. */
export interface SdkRecordEvent<T = unknown> {
  action: "create" | "update" | "delete";
  record: T;
}

/** The client's own query and headers, and a query of the collection, without orderBy(), whose where() chooses the events and whose select() and expand() shape their record. */
type SubscribeOptions<C extends AnyRecordCollection, S extends readonly unknown[] | undefined, E, P extends SdkRealtimeClient> = {
  returning?: RecordQuery<C, S, E, UnsortedMarks>;
} & SubscriptionOptions<ServiceOf<P>>;

export interface SdkRealtime<P extends SdkRealtimeClient = SdkRealtimeClient> {
  /**
   * Calls back for every change of the record with the id topic, or with "*" of any record of the collection, that the
   * subscriber may see. Resolves to the SDK's function that removes this one listener.
   */
  subscribe<C extends AnyRecordCollection, S extends readonly unknown[] | undefined = undefined, E = unknown>(
    collection: C,
    topic: string,
    callback: (event: SdkRecordEvent<RecordItem<C, S, E>>) => void,
    options?: SubscribeOptions<C, S, E, P>,
  ): Promise<() => Promise<void>>;
  /**
   * Removes every listener of the topic, or without a topic every subscription of the collection. Without a topic the SDK
   * also removes those of collections whose name starts with the name of this one.
   */
  unsubscribe(collection: AnyRecordCollection, topic?: string): Promise<void>;
}

type Values = Record<string, unknown>;
interface Service {
  subscribe(topic: string, callback: (event: never) => void, ...options: Values[]): Promise<() => Promise<void>>;
  unsubscribe(...topic: string[]): Promise<void>;
}

function nameOf(method: string, collection: AnyRecordCollection): string {
  const { name, recordApi } = collection[META] as TableMeta;
  if (!recordApi) throw new PbQueryError(`${method}(): ${name} is an SQL table; only PocketBase collections have realtime events`);
  return name;
}

/** Realtime subscriptions over the client's own record services, so the one connection, its reconnects and its errors stay the SDK's. */
export function createRealtime<P extends SdkRealtimeClient>(pb: P): SdkRealtime<P> {
  const serviceOf = (name: string) => pb.collection(name) as unknown as Service;
  const compiled = (name: string, { returning, ...passed }: Values): Values => {
    const options = reserved.compiled("subscribe", passed);
    if (returning === undefined) return options;
    const { collection, filter, params, sort, fields, expand } = compileRecordQuery(returning as RecordQuery<AnyRecordCollection, undefined, unknown>, "sdk");
    if (collection !== name) throw new PbQueryError(`subscribe(): returning selects from ${collection}, not from ${name}`);
    if (sort !== "") throw new PbQueryError("subscribe(): events come in the order of the changes; remove orderBy()");
    if (filter !== "") options.filter = pb.filter(filter, params);
    if (fields !== "") options.fields = fields;
    if (expand !== "") options.expand = expand;
    return options;
  };
  return Object.freeze({
    subscribe: (collection: AnyRecordCollection, topic: string, callback: (event: never) => void, options?: Values) => {
      const name = nameOf("subscribe", collection);
      const given = options === undefined ? [] : [compiled(name, options)];
      return serviceOf(name).subscribe(topic, callback, ...given);
    },
    unsubscribe: (collection: AnyRecordCollection, ...topic: string[]) => serviceOf(nameOf("unsubscribe", collection)).unsubscribe(...topic),
  }) as unknown as SdkRealtime<P>;
}
