import { PbQueryError } from "../../ast/errors.js";
import type { SdkOneOptions } from "./records.js";

/** Any call signature the client's own method may have. */
type Call = (...args: never[]) => Promise<unknown>;

/**
 * The client createAuth uses: the PocketBase JS SDK client, or one whose services have only the auth methods that are
 * called. Each member is optional, so a client needs no method it never uses.
 */
export interface SdkAuthClient {
  collection(name: string): {
    listAuthMethods?: Call;
    authWithPassword?: Call;
    authWithOTP?: Call;
    authWithOAuth2?: Call;
    authWithOAuth2Code?: Call;
    authRefresh?: Call;
    requestOTP?: Call;
    requestPasswordReset?: Call;
    confirmPasswordReset?: Call;
    requestVerification?: Call;
    confirmVerification?: Call;
    requestEmailChange?: Call;
    confirmEmailChange?: Call;
    listExternalAuths?: Call;
    unlinkExternalAuth?: Call;
    impersonate?: Call;
  };
}

/** The client createBatch uses: the PocketBase JS SDK client, or one with only its batch service. */
export interface SdkBatchClient {
  createBatch(): {
    collection(name: string): Record<"create" | "update" | "upsert" | "delete", (...args: never[]) => unknown>;
    send: Call;
  };
}

/** The client createFiles uses: the PocketBase JS SDK client, or one with only its file service. Only token() needs getToken. */
export interface SdkFilesClient {
  readonly files: {
    getURL(record: { id: string; collectionId: string }, filename: string, options: SdkValues): string;
    getToken?: Call;
  };
}

/** The client createRealtime uses: the PocketBase JS SDK client, or one whose services have only the realtime methods. */
export interface SdkRealtimeClient {
  filter(raw: string, params?: SdkValues): string;
  collection(name: string): { subscribe: Call; unsubscribe: Call };
}

/** The client createCollections uses: the PocketBase JS SDK client, or one with only the reads of its collection service. */
export interface SdkCollectionsClient {
  readonly collections: Record<"getOne" | "getList" | "getFullList" | "getFirstListItem", Call>;
  /** Binds the values of a metadata condition; only reads with one need it. */
  filter?(raw: string, params?: SdkValues): string;
}

/** Option types for clients whose own methods declare none. */
export type SdkCommonOptions = Pick<SdkOneOptions, "fields">;

/** Names and values the SDK sends as they are: body, query and create data. */
export type SdkValues = Record<string, unknown>;

/** The service pb.collection(name) returns. */
export type ServiceOf<P extends { collection(name: string): unknown }> = ReturnType<P["collection"]>;

interface Signature<A, R> {
  args: A;
  result: R;
}

/**
 * The first and second overload of a method. A method with one signature answers for both: TypeScript then leaves the
 * first pattern's arguments at unknown[].
 */
type Overloads<F> = F extends { (...args: infer A1): infer R1; (...args: infer A2): infer R2 }
  ? unknown[] extends A1
    ? [Signature<A2, R2>, Signature<A2, R2>]
    : [Signature<A1, R1>, Signature<A2, R2>]
  : F extends (...args: infer A) => infer R
    ? [Signature<A, R>, Signature<A, R>]
    : never;

type Member<S, N> = N extends keyof S ? NonNullable<S[N]> : never;

/** What overload O (0 or 1) of method N of service S returns. */
export type ResultOf<S, N extends string, O extends 0 | 1 = 0> = Overloads<Member<S, N>>[O]["result"];

type At<A, I extends number> = A extends readonly unknown[] ? (number extends A["length"] ? A[number] : `${I}` extends keyof A ? A[I] : never) : never;
type ObjectOr<T, Default> = unknown extends T ? Default : [Extract<T, object>] extends [never] ? Default : Extract<T, object>;

/** The object type argument I of overload O of method N takes, or Default when the client declares none there. */
export type ArgumentOf<S, N extends string, I extends number, Default, O extends 0 | 1 = 0> = ObjectOr<At<Overloads<Member<S, N>>[O]["args"], I>, Default>;

/** The query parameters a query compiles from its own steps. A second value for one of them would silently replace a condition or a selection. */
interface CompiledParameters {
  filter?: never;
  sort?: never;
  fields?: never;
  expand?: never;
}

/** The SDK sends the options, their query and their params as one set of query parameters, so each of them is reserved. */
export type Reserved<P> = P & { query?: P; params?: P };

/** The query parameters of a call that sets the page itself. */
interface PageParameters extends CompiledParameters {
  page?: never;
  perPage?: never;
}

/** The body and the method of a call are its own: a read sends none, a write sends its data. */
interface OwnRequest {
  body?: never;
  method?: never;
}

/** ArgumentOf for the options of a call whose filter, sort, fields and expand come from the query. */
export type OptionsOf<S, N extends string, I extends number, Default, O extends 0 | 1 = 0> = ArgumentOf<S, N, I, Default, O> & Reserved<CompiledParameters> & OwnRequest;

/** OptionsOf for a call that also sets the page and the page size. */
export type PageOptionsOf<S, N extends string, I extends number, Default, O extends 0 | 1 = 0> = ArgumentOf<S, N, I, Default, O> & Reserved<PageParameters> & OwnRequest;

/** OptionsOf for a write, whose body is its data and whose method is its own. */
export type WriteOptionsOf<S, N extends string, I extends number, Default> = OptionsOf<S, N, I, Default>;

/** ArgumentOf for a call that compiles nothing, such as delete, but keeps its own method. */
export type RequestOptionsOf<S, N extends string, I extends number, Default> = ArgumentOf<S, N, I, Default> & OwnRequest;

type Values = Record<string, unknown>;
const COMPILED = ["filter", "sort", "fields", "expand"] as const;
const PAGE = [...COMPILED, "page", "perPage"] as const;
const METADATA = ["fields", "expand"] as const;

/**
 * A copy of the options, their query and their params without the reserved names, which none of them may set to a value:
 * the SDK sends all three as one set of query parameters, and a name that is there with undefined still removes the call's own.
 * The body and the method belong to the call.
 */
function owned(operation: string, passed: Values | undefined, names: readonly string[]): Values {
  const options: Values = { ...passed };
  for (const key of ["query", "params"]) {
    const nested = options[key];
    if (typeof nested === "object" && nested !== null) options[key] = { ...(nested as Values) };
  }
  for (const at of [options, options.query, options.params]) {
    if (typeof at !== "object" || at === null) continue;
    for (const name of names) {
      if (!Object.prototype.hasOwnProperty.call(at, name)) continue;
      if ((at as Values)[name] !== undefined) throw new PbQueryError(`${operation}(): the ${name} option comes from the query or the call itself; remove it from the options`);
      delete (at as Values)[name];
    }
  }
  for (const name of ["body", "method"]) {
    if (!Object.prototype.hasOwnProperty.call(options, name)) continue;
    if (options[name] !== undefined) throw new PbQueryError(`${operation}(): the body and the method belong to the call; remove ${name} from the options`);
    delete options[name];
  }
  return options;
}

/** The options a call may pass on, copied: without the compiled ones, the page ones where the call sets the page, or those metadata reads need. */
export const reserved = {
  compiled: (operation: string, options?: Values) => owned(operation, options, COMPILED),
  page: (operation: string, options?: Values) => owned(operation, options, PAGE),
  write: (operation: string, options?: Values) => owned(operation, options, COMPILED),
  request: (operation: string, options?: Values) => owned(operation, options, []),
  metadata: (operation: string, options?: Values) => owned(operation, options, METADATA),
  metadataPage: (operation: string, options?: Values) => owned(operation, options, [...METADATA, "page", "perPage"]),
  metadataFirst: (operation: string, options?: Values) => owned(operation, options, [...METADATA, "filter", "page", "perPage"]),
  metadataQuery: (operation: string, options?: Values) => owned(operation, options, [...METADATA, "filter", "sort", "page", "perPage"]),
};

/** ArgumentOf for reads of collection metadata, whose results need every field of the response. */
export type MetadataOptions<S, N extends string, I extends number, Default, O extends 0 | 1 = 0> = ArgumentOf<S, N, I, Default, O> &
  Reserved<{ fields?: never; expand?: never }> &
  OwnRequest;

/** MetadataOptions for a list read, which sets the page itself. */
export type MetadataPageOptions<S, N extends string, I extends number, O extends 0 | 1 = 0> = MetadataOptions<S, N, I, SdkValues, O> &
  Reserved<{ page?: never; perPage?: never }>;

/** The batch size getFullList takes as its first argument; never when the client declares no such overload. */
export type BatchSizeOf<S> = Extract<At<Overloads<Member<S, "getFullList">>[1]["args"], 0>, number>;

/** What configures a request of its own. An item of a batch is none, so the SDK drops these or sends them as query parameters. */
type RequestOption =
  | "requestKey"
  | "$cancelKey"
  | "$autoCancel"
  | "fetch"
  | "params"
  | "method"
  | "signal"
  | "cache"
  | "credentials"
  | "integrity"
  | "keepalive"
  | "mode"
  | "priority"
  | "redirect"
  | "referrer"
  | "referrerPolicy"
  | "window";

/** The options of a batch item: what the client's method takes without the compiled options and those of a request. */
export type BatchItemOptions<S, N extends string, I extends number> = OptionsOf<S, N, I, SdkOneOptions> & { [K in RequestOption | "body"]?: never };

/** The options of the batch request. Its method and body are the items, and a fields option would cut the typed results. */
export type BatchSendOptions<B> = OptionsOf<B, "send", 0, SdkOneOptions> & { method?: never; body?: never };

/** The options of a subscription. It is no request of its own: the SDK sends its query and headers and ignores the other request options. */
export type SubscriptionOptions<S> = OptionsOf<S, "subscribe", 2, SdkOneOptions> & { [K in RequestOption | "body"]?: never };
