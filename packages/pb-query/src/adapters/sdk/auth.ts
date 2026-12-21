import { PbQueryError } from "../../ast/errors.js";
import type { ReadOf } from "../../dsl/record-write.js";
import { META, type TableMeta } from "../../schema/tables.js";
import type { ArgumentOf, ResultOf, SdkAuthClient, SdkCommonOptions, SdkValues, ServiceOf } from "./client.js";
import type { SdkOneOptions } from "./records.js";

/** Auth collections; base and view collections and SQL tables have no auth methods. */
export interface AuthCollection {
  readonly [META]: TableMeta<string, string, "auth">;
}

/** What signing in resolves to when the client's own method declares nothing. */
export interface SdkAuthResponse<R> {
  token: string;
  record: R;
  meta?: SdkValues;
}

/** authWithOAuth2(options) for clients whose own method declares no options. */
export interface SdkOAuth2Options extends SdkCommonOptions {
  provider: string;
  scopes?: string[];
  createData?: SdkValues;
  urlCallback?: (url: string) => void | Promise<void>;
  query?: SdkOneOptions;
}

/** The client's own response with the record typed by the collection. */
type WithRecord<T, C> = unknown extends T ? SdkAuthResponse<ReadOf<C>> : { [K in keyof T]: K extends "record" ? ReadOf<C> : T[K] };
type Get<T, K extends string> = T extends unknown ? (K extends keyof T ? T[K] : undefined) : never;
/** The fields options the call may pass: at the top, in query and in params. Only undefined leaves the response whole. */
type FieldsOf<F> = Get<F, "fields"> | Get<Get<F, "query">, "fields"> | Get<Get<F, "params">, "fields">;
/** A response cut by a fields option: any member, and any field of the record, may be missing. */
type Projected<T> = { [K in keyof T]?: K extends "record" ? Partial<T[K]> : T[K] };
/** F: the options the call passes; a fields option among them, or one that may be there, cuts the response. */
/** Only options whose fields are surely undefined leave the response whole: any, from an index signature of the SDK, may hold some. */
type Whole<F> = 0 extends 1 & FieldsOf<F> ? false : [FieldsOf<F>] extends [undefined] ? true : false;
type SignedIn<S, N extends string, C, O extends 0 | 1 = 0, F = never> = Promise<
  Whole<F> extends true ? WithRecord<Awaited<ResultOf<S, N, O>>, C> : Projected<WithRecord<Awaited<ResultOf<S, N, O>>, C>>
>;
type None = never;

type RecordOptions<S, N extends string, I extends number, O extends 0 | 1 = 0> = ArgumentOf<S, N, I, SdkOneOptions, O>;
type CommonOptions<S, N extends string, I extends number> = ArgumentOf<S, N, I, SdkCommonOptions>;

/** S: the service of the client. Every deprecated body and query form needs its query: without one the SDK reads the body as options. */
interface AuthMethods<S> {
  listAuthMethods(collection: AuthCollection, options?: CommonOptions<S, "listAuthMethods", 0>): ResultOf<S, "listAuthMethods">;

  authWithPassword<C extends AuthCollection, const F extends RecordOptions<S, "authWithPassword", 2> = None>(
    collection: C,
    usernameOrEmail: string,
    password: string,
    options?: F,
  ): SignedIn<S, "authWithPassword", C, 0, F>;

  authWithOTP<C extends AuthCollection, const F extends CommonOptions<S, "authWithOTP", 2> = None>(
    collection: C,
    otpId: string,
    password: string,
    options?: F,
  ): SignedIn<S, "authWithOTP", C, 0, F>;

  authWithOAuth2<C extends AuthCollection, const F extends ArgumentOf<S, "authWithOAuth2", 0, SdkOAuth2Options, 1>>(collection: C, options: F): SignedIn<S, "authWithOAuth2", C, 1, F>;
  /** @deprecated Use authWithOAuth2Code(), or authWithOAuth2() with options. */
  authWithOAuth2<C extends AuthCollection, const Q extends RecordOptions<S, "authWithOAuth2", 6> = None>(
    collection: C,
    provider: string,
    code: string,
    codeVerifier: string,
    redirectURL: string,
    createData?: ArgumentOf<S, "authWithOAuth2", 4, SdkValues>,
    bodyParams?: SdkValues,
    queryParams?: Q,
  ): SignedIn<S, "authWithOAuth2", C, 0, { query: Q }>;

  authWithOAuth2Code<C extends AuthCollection, const F extends RecordOptions<S, "authWithOAuth2Code", 5> = None>(
    collection: C,
    provider: string,
    code: string,
    codeVerifier: string,
    redirectURL: string,
    createData?: ArgumentOf<S, "authWithOAuth2Code", 4, SdkValues>,
    options?: F,
  ): SignedIn<S, "authWithOAuth2Code", C, 0, F>;
  /** @deprecated Pass options instead of body and query. */
  authWithOAuth2Code<C extends AuthCollection, const Q extends SdkValues>(
    collection: C,
    provider: string,
    code: string,
    codeVerifier: string,
    redirectURL: string,
    createData: ArgumentOf<S, "authWithOAuth2Code", 4, SdkValues, 1> | undefined,
    body: SdkValues | undefined,
    query: Q,
  ): SignedIn<S, "authWithOAuth2Code", C, 1, { query: Q }>;

  authRefresh<C extends AuthCollection, const F extends RecordOptions<S, "authRefresh", 0> = None>(collection: C, options?: F): SignedIn<S, "authRefresh", C, 0, F>;
  /** @deprecated Pass options instead of body and query. */
  authRefresh<C extends AuthCollection, const Q extends SdkValues>(collection: C, body: SdkValues | undefined, query: Q): SignedIn<S, "authRefresh", C, 1, { query: Q }>;

  requestOTP(collection: AuthCollection, email: string, options?: CommonOptions<S, "requestOTP", 1>): ResultOf<S, "requestOTP">;

  requestPasswordReset(collection: AuthCollection, email: string, options?: CommonOptions<S, "requestPasswordReset", 1>): ResultOf<S, "requestPasswordReset">;
  /** @deprecated Pass options instead of body and query. */
  requestPasswordReset(collection: AuthCollection, email: string, body: SdkValues | undefined, query: SdkValues): ResultOf<S, "requestPasswordReset", 1>;

  confirmPasswordReset(
    collection: AuthCollection,
    passwordResetToken: string,
    password: string,
    passwordConfirm: string,
    options?: CommonOptions<S, "confirmPasswordReset", 3>,
  ): ResultOf<S, "confirmPasswordReset">;
  /** @deprecated Pass options instead of body and query. */
  confirmPasswordReset(
    collection: AuthCollection,
    passwordResetToken: string,
    password: string,
    passwordConfirm: string,
    body: SdkValues | undefined,
    query: SdkValues,
  ): ResultOf<S, "confirmPasswordReset", 1>;

  requestVerification(collection: AuthCollection, email: string, options?: CommonOptions<S, "requestVerification", 1>): ResultOf<S, "requestVerification">;
  /** @deprecated Pass options instead of body and query. */
  requestVerification(collection: AuthCollection, email: string, body: SdkValues | undefined, query: SdkValues): ResultOf<S, "requestVerification", 1>;

  confirmVerification(collection: AuthCollection, verificationToken: string, options?: CommonOptions<S, "confirmVerification", 1>): ResultOf<S, "confirmVerification">;
  /** @deprecated Pass options instead of body and query. */
  confirmVerification(collection: AuthCollection, verificationToken: string, body: SdkValues | undefined, query: SdkValues): ResultOf<S, "confirmVerification", 1>;

  requestEmailChange(collection: AuthCollection, newEmail: string, options?: CommonOptions<S, "requestEmailChange", 1>): ResultOf<S, "requestEmailChange">;
  /** @deprecated Pass options instead of body and query. */
  requestEmailChange(collection: AuthCollection, newEmail: string, body: SdkValues | undefined, query: SdkValues): ResultOf<S, "requestEmailChange", 1>;

  confirmEmailChange(
    collection: AuthCollection,
    emailChangeToken: string,
    password: string,
    options?: CommonOptions<S, "confirmEmailChange", 2>,
  ): ResultOf<S, "confirmEmailChange">;
  /** @deprecated Pass options instead of body and query. */
  confirmEmailChange(collection: AuthCollection, emailChangeToken: string, password: string, body: SdkValues | undefined, query: SdkValues): ResultOf<S, "confirmEmailChange", 1>;

  listExternalAuths(collection: AuthCollection, recordId: string, options?: CommonOptions<S, "listExternalAuths", 1>): ResultOf<S, "listExternalAuths">;
  unlinkExternalAuth(collection: AuthCollection, recordId: string, provider: string, options?: CommonOptions<S, "unlinkExternalAuth", 2>): ResultOf<S, "unlinkExternalAuth">;
  impersonate(collection: AuthCollection, recordId: string, duration: number, options?: CommonOptions<S, "impersonate", 2>): ResultOf<S, "impersonate">;
}

/** The auth methods the services of client P have, each taking the auth collection first. */
export type SdkAuth<P extends SdkAuthClient> = Readonly<Pick<AuthMethods<ServiceOf<P>>, keyof AuthMethods<unknown> & keyof ServiceOf<P>>>;

const METHODS = [
  "listAuthMethods",
  "authWithPassword",
  "authWithOTP",
  "authWithOAuth2",
  "authWithOAuth2Code",
  "authRefresh",
  "requestOTP",
  "requestPasswordReset",
  "confirmPasswordReset",
  "requestVerification",
  "confirmVerification",
  "requestEmailChange",
  "confirmEmailChange",
  "listExternalAuths",
  "unlinkExternalAuth",
  "impersonate",
] as const satisfies readonly (keyof AuthMethods<unknown>)[];

/**
 * The auth methods of the client's own record services. Each call is the one SDK call of the same name with the same
 * arguments: its promise is returned as it is, and tokens, the authStore and callbacks stay the SDK's.
 */
export function createAuth<P extends SdkAuthClient>(pb: P): SdkAuth<P> {
  const forward =
    (method: (typeof METHODS)[number]) =>
    (collection: AuthCollection, ...args: unknown[]) => {
      const meta = (collection as Partial<AuthCollection> | undefined)?.[META];
      if (meta?.kind !== "auth") throw new PbQueryError(`${method}(): ${meta?.name ?? "the first argument"} is not an auth collection`);
      const service = pb.collection(meta.name) as Record<typeof method, (...args: unknown[]) => unknown>;
      return service[method](...args);
    };
  return Object.freeze(Object.fromEntries(METHODS.map((method) => [method, forward(method)]))) as unknown as SdkAuth<P>;
}
