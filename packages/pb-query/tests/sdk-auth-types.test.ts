import PocketBase, {
  AsyncAuthStore,
  BaseAuthStore,
  LocalAuthStore,
  getTokenPayload,
  isTokenExpired,
  type AsyncClearFunc,
  type AsyncSaveFunc,
  type AuthMethodsList,
  type AuthModel,
  type AuthOptions,
  type AuthProviderInfo,
  type AuthRecord,
  type CommonOptions,
  type OAuth2AuthConfig,
  type OAuth2UrlCallback,
  type OnStoreChangeFunc,
  type OTPResponse,
  type RecordAuthResponse,
  type RecordModel,
  type RecordOptions,
  type RecordService,
  type SerializeOptions,
} from "pocketbase";
import { describe, expectTypeOf, it } from "vitest";
import { collection, f, table } from "../src/index.js";
import { createAuth, createRecords, type ReadOf, type SdkAuthResponse, type SdkClient, type SdkCommonOptions, type SdkOAuth2Options, type SdkOneOptions, type SdkValues } from "../src/sdk.js";

const USERS = collection("users", "auth", {
  id: f.text({ required: true }),
  email: f.email({ required: true }),
  name: f.text(),
  role: f.select(["admin", "member"]),
  note: f.text({ hidden: true }),
});
const SUPERUSERS = collection("_superusers", "auth", { id: f.text({ required: true }), email: f.email({ required: true }) });
const POSTS = collection("posts", "base", { id: f.text({ required: true }) });
const STATS = collection("stats", "view", { id: f.text({ required: true }) });
const TOTALS = table("totals", { id: f.text() });

declare const pb: PocketBase;

/** The record of users as the SDK answers it: what hiding or emailVisibility can remove is optional. */
type User = { collectionId: string; collectionName: string; id: string; name: string; role: "admin" | "member" | ""; email?: string; note?: string };

describe("createAuth types with the installed SDK", () => {
  it("types token, record and meta of every sign-in by the collection [api:sdk.RecordService.authWithPassword] [api:sdk.RecordService.authWithOAuth2Code#1] [api:sdk.RecordService.authWithOAuth2Code#2] [api:sdk.RecordService.authWithOAuth2#2] [api:sdk.RecordService.authWithOTP] [api:sdk.RecordService.authRefresh#1] [api:sdk.RecordService.authRefresh#2] [api:sdk.RecordAuthResponse.record] [api:sdk.RecordAuthResponse.token] [api:sdk.RecordAuthResponse.meta]", () => {
    // Type-only: never executed.
    const check = async () => {
      const auth = createAuth(pb);
      const signedIn = [
        await auth.authWithPassword(USERS, "a@example.test", "secret"),
        await auth.authWithOTP(USERS, "otp", "123"),
        await auth.authWithOAuth2(USERS, { provider: "google" }),
        await auth.authWithOAuth2(USERS, "google", "code", "verifier", "https://example.test"),
        await auth.authWithOAuth2Code(USERS, "google", "code", "verifier", "https://example.test"),
        await auth.authWithOAuth2Code(USERS, "google", "code", "verifier", "https://example.test", undefined, { a: 1 }, { q: 2 }),
        await auth.authRefresh(USERS),
        await auth.authRefresh(USERS, { a: 1 }, { q: 2 }),
      ] as const;
      type Each = (typeof signedIn)[number];
      expectTypeOf<Each["record"]>().toEqualTypeOf<ReadOf<typeof USERS>>();
      expectTypeOf<Each["record"]>().toEqualTypeOf<User>();
      expectTypeOf<Each["token"]>().toEqualTypeOf<string>();
      const wide: RecordOptions = { fields: "token" };
      const projected = [
        await auth.authRefresh(USERS, wide),
        await auth.authWithPassword(USERS, "a@example.test", "secret", wide),
        await auth.authRefresh(USERS, { fields: "token" }),
        await auth.authRefresh(USERS, { query: { fields: "record.id" } }),
        await auth.authWithPassword(USERS, "a@example.test", "secret", { fields: "record.id" }),
        await auth.authWithOAuth2(USERS, { provider: "google", query: { fields: "record.id" } }),
        await auth.authRefresh(USERS, undefined, { fields: "record.id" }),
      ] as const;
      for (const response of projected) {
        // @ts-expect-error a field the fields option may have left out
        response.record.name.toUpperCase();
        // @ts-expect-error the token the fields option may have left out
        void response.token.length;
        expectTypeOf(response.record?.name).toEqualTypeOf<string | undefined>();
      }
      expectTypeOf((await auth.authRefresh(USERS, { expand: "group", query: { q: 1 } })).record).toEqualTypeOf<User>();
      const [first] = signedIn;
      expectTypeOf(first).toEqualTypeOf<{ record: User; token: string; meta?: NonNullable<RecordAuthResponse["meta"]> }>();
      // @ts-expect-error email can be missing
      void first.record.email.length;
      // @ts-expect-error a hidden field can be missing
      void first.record.note.length;
      // @ts-expect-error not a field of the collection
      void first.record.nickname;
      // @ts-expect-error meta can be missing
      void first.meta.isNew;
      expectTypeOf((await auth.authRefresh(SUPERUSERS)).record).toEqualTypeOf<ReadOf<typeof SUPERUSERS>>();
    };
    void check;
  });

  it("takes the options and callbacks of the SDK's own signatures [api:sdk.OAuth2AuthConfig.provider] [api:sdk.OAuth2AuthConfig.scopes] [api:sdk.OAuth2AuthConfig.createData] [api:sdk.OAuth2AuthConfig.urlCallback] [api:sdk.OAuth2AuthConfig.query] [api:sdk.OAuth2UrlCallback] [api:sdk.AuthOptions.autoRefreshThreshold]", () => {
    type Auth = ReturnType<typeof createAuth<PocketBase>>;
    // Type-only: never executed.
    const check = async (signal: AbortSignal) => {
      const auth = createAuth(pb);
      const recordOptions: RecordOptions = { expand: "group", fields: "*", query: { q: 1 }, headers: { "X-Test": "1" }, requestKey: null, signal };
      const commonOptions: CommonOptions = { fields: "*", requestKey: "key" };
      const superuser: AuthOptions = { autoRefreshThreshold: 60 };
      await auth.authWithPassword(USERS, "a", "b", recordOptions);
      await auth.authWithPassword(SUPERUSERS, "a", "b", superuser);
      await auth.authWithPassword(SUPERUSERS, "a", "b", { autoRefreshThreshold: 60 });
      await auth.authWithPassword(USERS, "a", "b", { mfaId: "mfa" });
      await auth.authWithOTP(USERS, "a", "b", commonOptions);
      await auth.authWithOTP(USERS, "a", "b", { mfaId: "mfa" });
      await auth.authRefresh(USERS, recordOptions);
      const urlCallback: OAuth2UrlCallback = (url) => void url;
      const config: OAuth2AuthConfig = { provider: "google", scopes: ["email"], createData: { name: "a" }, urlCallback, query: { expand: "group" } };
      await auth.authWithOAuth2(USERS, config);
      await auth.authWithOAuth2(USERS, { ...config, requestKey: "key", urlCallback: async (url) => void expectTypeOf(url).toEqualTypeOf<string>() });
      // @ts-expect-error provider is required
      await auth.authWithOAuth2(USERS, { scopes: ["email"] });
      // @ts-expect-error scopes are strings
      await auth.authWithOAuth2(USERS, { provider: "google", scopes: [1] });
      // @ts-expect-error the callback gets the URL
      await auth.authWithOAuth2(USERS, { provider: "google", urlCallback: (url: number) => void url });
      // @ts-expect-error expand is a string
      await auth.authRefresh(USERS, { expand: 1 });
      // @ts-expect-error requestKey is a string or null
      await auth.authWithPassword(USERS, "a", "b", { requestKey: 1 });
    };
    void check;
    expectTypeOf<OAuth2AuthConfig["provider"]>().toEqualTypeOf<string>();
    expectTypeOf<Extract<Parameters<Auth["listAuthMethods"]>[1], object>>().toEqualTypeOf<CommonOptions>();
    expectTypeOf<Extract<Parameters<Auth["impersonate"]>[3], object>>().toEqualTypeOf<CommonOptions>();
    expectTypeOf<Extract<Parameters<Auth["authWithPassword"]>[3], object>>().toEqualTypeOf<RecordOptions>();
  });

  it("types the other auth methods by the SDK's own results [api:sdk.RecordService.listAuthMethods] [api:sdk.RecordService.requestPasswordReset#1] [api:sdk.RecordService.confirmPasswordReset#1] [api:sdk.RecordService.requestVerification#1] [api:sdk.RecordService.confirmVerification#1] [api:sdk.RecordService.requestEmailChange#1] [api:sdk.RecordService.confirmEmailChange#1] [api:sdk.RecordService.listExternalAuths] [api:sdk.RecordService.unlinkExternalAuth] [api:sdk.RecordService.requestOTP] [api:sdk.RecordService.impersonate] [api:sdk.AuthProviderInfo.name] [api:sdk.AuthProviderInfo.displayName] [api:sdk.AuthProviderInfo.state] [api:sdk.AuthProviderInfo.authURL] [api:sdk.AuthProviderInfo.codeVerifier] [api:sdk.AuthProviderInfo.codeChallenge] [api:sdk.AuthProviderInfo.codeChallengeMethod] [api:sdk.AuthMethodsList.mfa] [api:sdk.AuthMethodsList.otp] [api:sdk.AuthMethodsList.password] [api:sdk.AuthMethodsList.oauth2] [api:sdk.OTPResponse.otpId]", () => {
    // Type-only: never executed.
    const check = async (options: CommonOptions) => {
      const auth = createAuth(pb);
      const methods = await auth.listAuthMethods(USERS, options);
      expectTypeOf(methods).toEqualTypeOf<AuthMethodsList>();
      expectTypeOf(methods.mfa).toEqualTypeOf<{ enabled: boolean; duration: number }>();
      expectTypeOf(methods.otp).toEqualTypeOf<{ enabled: boolean; duration: number }>();
      expectTypeOf(methods.password).toEqualTypeOf<{ enabled: boolean; identityFields: string[] }>();
      expectTypeOf(methods.oauth2).toEqualTypeOf<{ enabled: boolean; providers: AuthProviderInfo[] }>();
      expectTypeOf<Record<"name" | "displayName" | "state" | "authURL" | "codeVerifier" | "codeChallenge" | "codeChallengeMethod", string>>().toEqualTypeOf<{
        [K in keyof (typeof methods.oauth2.providers)[number]]: (typeof methods.oauth2.providers)[number][K];
      }>();
      const otp = await auth.requestOTP(USERS, "a@example.test", options);
      expectTypeOf(otp).toEqualTypeOf<OTPResponse>();
      expectTypeOf(otp.otpId).toEqualTypeOf<string>();
      expectTypeOf(await auth.requestPasswordReset(USERS, "a@example.test", options)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.confirmPasswordReset(USERS, "t", "p", "p", options)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.requestVerification(USERS, "a@example.test", options)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.confirmVerification(USERS, "t", options)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.requestEmailChange(USERS, "b@example.test", options)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.confirmEmailChange(USERS, "t", "p", options)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.listExternalAuths(USERS, "id", options)).toEqualTypeOf<RecordModel[]>();
      expectTypeOf(await auth.unlinkExternalAuth(USERS, "id", "google", options)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.impersonate(USERS, "id", 60, options)).toEqualTypeOf<PocketBase>();
    };
    void check;
  });

  it("types the deprecated body and query forms and requires their query [api:sdk.RecordService.requestPasswordReset#2] [api:sdk.RecordService.confirmPasswordReset#2] [api:sdk.RecordService.requestVerification#2] [api:sdk.RecordService.confirmVerification#2] [api:sdk.RecordService.requestEmailChange#2] [api:sdk.RecordService.confirmEmailChange#2]", () => {
    // Type-only: never executed.
    const check = async (maybe: { q: number } | undefined) => {
      const auth = createAuth(pb);
      const body = { a: 1 };
      const query = { q: 2 };
      expectTypeOf(await auth.requestPasswordReset(USERS, "a", body, query)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.confirmPasswordReset(USERS, "t", "p", "p", body, query)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.requestVerification(USERS, "a", body, query)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.confirmVerification(USERS, "t", body, query)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.requestEmailChange(USERS, "a", body, query)).toEqualTypeOf<boolean>();
      expectTypeOf(await auth.confirmEmailChange(USERS, "t", "p", undefined, query)).toEqualTypeOf<boolean>();
      // @ts-expect-error the query can be undefined
      await auth.authRefresh(USERS, body, maybe);
      // @ts-expect-error the query can be undefined
      await auth.authWithOAuth2Code(USERS, "google", "c", "v", "r", {}, body, undefined);
      // @ts-expect-error the query can be undefined
      await auth.requestPasswordReset(USERS, "a", body, maybe);
      // @ts-expect-error the query can be undefined
      await auth.confirmPasswordReset(USERS, "t", "p", "p", body, undefined);
      // @ts-expect-error the query can be undefined
      await auth.requestVerification(USERS, "a", body, undefined);
      // @ts-expect-error the query can be undefined
      await auth.confirmVerification(USERS, "t", body, undefined);
      // @ts-expect-error the query can be undefined
      await auth.requestEmailChange(USERS, "a", body, undefined);
      // @ts-expect-error the query can be undefined
      await auth.confirmEmailChange(USERS, "t", "p", body, undefined);
      // @ts-expect-error a body is an object
      await auth.authRefresh(USERS, "body", query);
    };
    void check;
  });

  it("keeps the last three arguments of the positional authWithOAuth2 optional [api:sdk.RecordService.authWithOAuth2#1]", () => {
    // Type-only: never executed.
    const check = async (queryParams: RecordOptions) => {
      const auth = createAuth(pb);
      await auth.authWithOAuth2(USERS, "google", "c", "v", "r");
      await auth.authWithOAuth2(USERS, "google", "c", "v", "r", { name: "a" });
      await auth.authWithOAuth2(USERS, "google", "c", "v", "r", { name: "a" }, { a: 1 });
      await auth.authWithOAuth2(USERS, "google", "c", "v", "r", undefined, undefined, queryParams);
      // @ts-expect-error the redirect URL is required
      await auth.authWithOAuth2(USERS, "google", "c", "v");
      // @ts-expect-error queryParams are the SDK's RecordOptions
      await auth.authWithOAuth2(USERS, "google", "c", "v", "r", {}, {}, { expand: 1 });
    };
    void check;
  });

  it("refuses base and view collections, tables and names", () => {
    // Type-only: never executed.
    const check = () => {
      const auth = createAuth(pb);
      // @ts-expect-error a base collection
      void auth.authRefresh(POSTS);
      // @ts-expect-error a view collection
      void auth.authRefresh(STATS);
      // @ts-expect-error an SQL table
      void auth.authRefresh(TOTALS);
      // @ts-expect-error a base collection
      void auth.authWithOAuth2(POSTS, { provider: "google" });
      // @ts-expect-error a view collection
      void auth.authWithOAuth2(STATS, "google", "c", "v", "r");
      // @ts-expect-error an SQL table
      void auth.listAuthMethods(TOTALS);
      // @ts-expect-error a base collection
      void auth.impersonate(POSTS, "id", 60);
      // @ts-expect-error a name
      void auth.requestOTP("users", "a@example.test");
    };
    void check;
  });
});

describe("createAuth types with other clients", () => {
  it("matches a client with one signature per method and offers only its methods", () => {
    // Type-only: never executed.
    const check = async () => {
      const mock = {
        collection: (name: string) => ({
          authRefresh: async (options?: { expand?: string; trace: boolean }) => ({ token: name, record: { id: "u" }, trace: options?.trace }),
          authWithOAuth2: async (options: { provider: string; popup?: boolean }) => ({ token: options.provider, record: {}, meta: { isNew: true } }),
          requestOTP: async () => ({ otpId: "otp" }),
          listAuthMethods: async (): Promise<unknown> => ({}),
        }),
      };
      const auth = createAuth(mock);
      expectTypeOf<keyof typeof auth>().toEqualTypeOf<"authRefresh" | "authWithOAuth2" | "requestOTP" | "listAuthMethods">();
      expectTypeOf(await auth.authRefresh(USERS, { trace: true })).toEqualTypeOf<{ token: string; record: User; trace: boolean | undefined }>();
      expectTypeOf(await auth.authRefresh(USERS, {}, { q: 1 })).toEqualTypeOf<{ token: string; record: User; trace: boolean | undefined }>();
      expectTypeOf(await auth.authWithOAuth2(USERS, { provider: "google", popup: true })).toEqualTypeOf<{ token: string; record: User; meta: { isNew: boolean } }>();
      expectTypeOf(await auth.requestOTP(USERS, "a", { fields: "otpId" })).toEqualTypeOf<{ otpId: string }>();
      // @ts-expect-error the client's options need trace
      await auth.authRefresh(USERS, { expand: "group" });
    };
    void check;
  });

  it("falls back to the structural options and response when the client declares neither", () => {
    // Type-only: never executed.
    const check = async (client: { collection(name: string): Record<"authRefresh" | "authWithOAuth2" | "requestVerification", (...args: unknown[]) => Promise<unknown>> }) => {
      const auth = createAuth(client);
      expectTypeOf(await auth.authRefresh(USERS, { expand: "group" })).toEqualTypeOf<SdkAuthResponse<User>>();
      expectTypeOf(await auth.authRefresh(USERS, { expand: "group", fields: "*" })).toEqualTypeOf<{ token?: string; record?: Partial<User>; meta?: SdkValues }>();
      await auth.requestVerification(USERS, "a", { fields: "id" });
      expectTypeOf<SdkCommonOptions>().toEqualTypeOf<Pick<SdkOneOptions, "fields">>();
      const options: SdkOAuth2Options = { provider: "google", urlCallback: (url) => void url };
      expectTypeOf((await auth.authWithOAuth2(USERS, options)).meta).toEqualTypeOf<SdkValues | undefined>();
      // @ts-expect-error an unknown option
      await auth.authRefresh(USERS, { expnd: "group" });
    };
    void check;
  });

  it("asks CRUD clients for no auth member", () => {
    // Type-only: never executed.
    const check = (crud: SdkClient) => {
      createRecords(crud);
      // @ts-expect-error a CRUD client has no auth method
      createAuth(crud);
    };
    void check;
  });
});

describe("the SDK's own auth members next to createAuth", () => {
  it("keeps the types of the stores, the client members and the token helpers [api:sdk.SerializeOptions.encode] [api:sdk.SerializeOptions.maxAge] [api:sdk.SerializeOptions.domain] [api:sdk.SerializeOptions.path] [api:sdk.SerializeOptions.expires] [api:sdk.SerializeOptions.httpOnly] [api:sdk.SerializeOptions.secure] [api:sdk.SerializeOptions.priority] [api:sdk.SerializeOptions.sameSite] [api:sdk.BaseAuthStore.token] [api:sdk.BaseAuthStore.record] [api:sdk.BaseAuthStore.model] [api:sdk.BaseAuthStore.isValid] [api:sdk.BaseAuthStore.isSuperuser] [api:sdk.BaseAuthStore.isAdmin] [api:sdk.BaseAuthStore.isAuthRecord] [api:sdk.BaseAuthStore.save] [api:sdk.BaseAuthStore.clear] [api:sdk.BaseAuthStore.loadFromCookie] [api:sdk.BaseAuthStore.exportToCookie] [api:sdk.BaseAuthStore.onChange] [api:sdk.AsyncAuthStore.constructor] [api:sdk.AsyncAuthStore.save] [api:sdk.AsyncAuthStore.clear] [api:sdk.LocalAuthStore.constructor] [api:sdk.LocalAuthStore.token] [api:sdk.LocalAuthStore.record] [api:sdk.LocalAuthStore.model] [api:sdk.LocalAuthStore.save] [api:sdk.LocalAuthStore.clear] [api:sdk.AuthRecord] [api:sdk.AuthModel] [api:sdk.OnStoreChangeFunc] [api:sdk.AsyncSaveFunc] [api:sdk.AsyncClearFunc] [api:sdk.getTokenPayload] [api:sdk.isTokenExpired] [api:sdk.Client.authStore] [api:sdk.Client.admins] [api:sdk.Client.autoClearAuthStore] [api:sdk.RecordService.isSuperusers]", () => {
    // Type-only: never executed.
    const check = (saved: string[]) => {
      createAuth(pb);
      const onChange: OnStoreChangeFunc = (token, record) => {
        expectTypeOf(token).toEqualTypeOf<string>();
        expectTypeOf(record).toEqualTypeOf<AuthRecord>();
      };
      const save: AsyncSaveFunc = async (payload) => void saved.push(payload);
      const clear: AsyncClearFunc = async () => void saved.push("");
      const async = new AsyncAuthStore({ save, clear, initial: "" });
      for (const store of [pb.authStore, new BaseAuthStore(), new LocalAuthStore("key"), async]) {
        expectTypeOf(store.token).toEqualTypeOf<string>();
        expectTypeOf(store.record).toEqualTypeOf<AuthRecord>();
        expectTypeOf(store.model).toEqualTypeOf<AuthModel>();
        expectTypeOf([store.isValid, store.isSuperuser, store.isAdmin, store.isAuthRecord]).toEqualTypeOf<boolean[]>();
        expectTypeOf(store.onChange(onChange, true)).toEqualTypeOf<() => void>();
        store.save("token", null);
        store.loadFromCookie("pb_auth=", "pb_auth");
        const options: SerializeOptions = {
          encode: (value) => String(value),
          maxAge: 1,
          domain: "example.test",
          path: "/",
          expires: new Date(0),
          httpOnly: true,
          secure: true,
          priority: "high",
          sameSite: "strict",
        };
        expectTypeOf(store.exportToCookie(options, "pb_auth")).toEqualTypeOf<string>();
        store.clear();
      }
      expectTypeOf(pb.authStore).toEqualTypeOf<BaseAuthStore>();
      expectTypeOf(pb.admins).toEqualTypeOf<RecordService>();
      expectTypeOf(pb.admins.isSuperusers).toEqualTypeOf<boolean>();
      expectTypeOf(pb.autoClearAuthStore(false)).toEqualTypeOf<PocketBase>();
      expectTypeOf(getTokenPayload("token")).toEqualTypeOf<NonNullable<RecordAuthResponse["meta"]>>();
      expectTypeOf(isTokenExpired("token", 60)).toEqualTypeOf<boolean>();
      expectTypeOf<AuthRecord>().toEqualTypeOf<RecordModel | null>();
      expectTypeOf<ReturnType<AsyncSaveFunc>>().toEqualTypeOf<Promise<void>>();
    };
    void check;
  });

  it("keeps the store-changing calls typed: sign-in, record changes, confirmations and the MFA step [api:sdk.auth-store.login] [api:sdk.auth-store.update] [api:sdk.auth-store.delete] [api:sdk.auth-store.verification] [api:sdk.auth-store.email-change] [api:sdk.auth.mfa-id] [api:sdk.auth.impersonate-client] [api:sdk.auth.oauth2-popup] [api:sdk.auth.oauth2-realtime]", () => {
    // Type-only: never executed.
    const check = async () => {
      const auth = createAuth(pb);
      const records = createRecords(pb);
      const { record } = await auth.authWithPassword(USERS, "a", "b");
      expectTypeOf(await records.update(USERS, record.id, { name: "b" })).toEqualTypeOf<User>();
      expectTypeOf(await records.delete(USERS, record.id)).toEqualTypeOf<void>();
      await auth.confirmVerification(USERS, "t");
      await auth.confirmEmailChange(USERS, "t", "p");
      const other = await auth.impersonate(USERS, record.id, 60);
      expectTypeOf(other.authStore).toEqualTypeOf<BaseAuthStore>();
      await auth.authWithOTP(USERS, "otp", "123", { mfaId: "mfa" });
      // Without urlCallback the SDK opens the popup itself.
      await auth.authWithOAuth2(USERS, { provider: "google" });
    };
    void check;
  });
});
