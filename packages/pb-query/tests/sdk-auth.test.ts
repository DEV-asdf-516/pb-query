import PocketBase, { AsyncAuthStore, BaseAuthStore, ClientResponseError, LocalAuthStore, getTokenPayload, isTokenExpired } from "pocketbase";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PbQueryError, alias, collection, f, table } from "../src/index.js";
import { createAuth, createRecords, type AuthCollection } from "../src/sdk.js";

const USERS = collection("users", "auth", { id: f.text({ required: true }), name: f.text() });
const SUPERUSERS = collection("_superusers", "auth", { id: f.text({ required: true }) });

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
] as const;
type Method = (typeof METHODS)[number];
type Call = (...args: unknown[]) => Promise<unknown>;
type Side = "native" | "pbq";

/** An unsigned token with the given payload. */
const tokenOf = (payload: Record<string, unknown>) => `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
const HOUR = 3600;
const now = () => Math.floor(Date.now() / 1000);

interface Sent {
  method: string | undefined;
  url: string;
  headers: unknown;
  body: unknown;
}

/** A real SDK client whose requests are recorded and answered by `answer`. */
function clientOf(answer: (path: string) => { status?: number; body: unknown } = () => ({ body: {} }), store = new BaseAuthStore()) {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ method: init.method, url, headers: init.headers, body: typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : init.body });
    await Promise.resolve();
    init.signal?.throwIfAborted();
    const { status = 200, body } = answer(new URL(url).pathname);
    return new Response(JSON.stringify(body), { status });
  });
  return { pb: new PocketBase("http://pb.test", store), sent };
}

/** The same call on the native service and through createAuth. */
function call(side: Side, pb: PocketBase, method: Method, ...args: unknown[]): Promise<unknown> {
  if (side === "native") return (pb.collection("users") as unknown as Record<Method, Call>)[method](...args);
  return (createAuth(pb) as unknown as Record<Method, Call>)[method](USERS, ...args);
}

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    (value) => ({ value: value instanceof PocketBase ? { token: value.authStore.token, record: value.authStore.record } : value }),
    (error: unknown) => ({ error, status: (error as ClientResponseError).status, isAbort: (error as ClientResponseError).isAbort }),
  );

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("createAuth", () => {
  it("calls the one service method of the collection with the same arguments and returns its promise [api:sdk.RecordService.listAuthMethods] [api:sdk.RecordService.authWithPassword] [api:sdk.RecordService.authWithOAuth2Code#1] [api:sdk.RecordService.authWithOAuth2Code#2] [api:sdk.RecordService.authWithOAuth2#1] [api:sdk.RecordService.authWithOAuth2#2] [api:sdk.RecordService.authRefresh#1] [api:sdk.RecordService.authRefresh#2] [api:sdk.RecordService.requestPasswordReset#1] [api:sdk.RecordService.requestPasswordReset#2] [api:sdk.RecordService.confirmPasswordReset#1] [api:sdk.RecordService.confirmPasswordReset#2] [api:sdk.RecordService.requestVerification#1] [api:sdk.RecordService.requestVerification#2] [api:sdk.RecordService.confirmVerification#1] [api:sdk.RecordService.confirmVerification#2] [api:sdk.RecordService.requestEmailChange#1] [api:sdk.RecordService.requestEmailChange#2] [api:sdk.RecordService.confirmEmailChange#1] [api:sdk.RecordService.confirmEmailChange#2] [api:sdk.RecordService.listExternalAuths] [api:sdk.RecordService.unlinkExternalAuth] [api:sdk.RecordService.requestOTP] [api:sdk.RecordService.authWithOTP] [api:sdk.RecordService.impersonate]", () => {
    const auth = createAuth({ collection: () => ({ authRefresh: async () => ({}) }) }) as unknown as Record<Method, Call>;
    expect(Object.keys(auth)).toEqual(METHODS);
    expect(Object.isFrozen(auth)).toBe(true);
    const argumentLists = [[], [undefined], ["a", { b: 1 }], ["google", "code", "verifier", "redirect", undefined, { a: 1 }, { q: 2 }]];
    for (const method of METHODS) {
      for (const args of argumentLists) {
        const calls: unknown[] = [];
        const promise = Promise.resolve({});
        const service = {
          [method](this: unknown, ...received: unknown[]) {
            calls.push([this === service, received]);
            return promise;
          },
        };
        const names: string[] = [];
        const pb = { collection: (name: string) => (names.push(name), service) };
        const result = (createAuth(pb) as unknown as Record<Method, Call>)[method](USERS, ...args);
        expect(result).toBe(promise);
        expect(names).toEqual(["users"]);
        expect(calls).toEqual([[true, args]]);
      }
    }
  });

  it("uses the stored name of an alias and passes the very argument objects", async () => {
    const received: unknown[] = [];
    const names: string[] = [];
    const options = { expand: "group" };
    const pb = { collection: (name: string) => (names.push(name), { authRefresh: async (...args: unknown[]) => void received.push(...args) }) };
    await createAuth(pb).authRefresh(alias(USERS, "u"), options);
    expect(names).toEqual(["users"]);
    expect(received[0]).toBe(options);
    expect(options).toEqual({ expand: "group" });
  });

  it("refuses base and view collections, tables and other values before any call", () => {
    const pb = { collection: vi.fn(() => ({ authRefresh: async () => ({}) })) };
    const auth = createAuth(pb) as unknown as Record<Method, (collection: AuthCollection) => unknown>;
    const id = { id: f.text() };
    for (const refused of [collection("posts", "base", id), collection("stats", "view", id), table("totals", id), "users", {}, null, undefined]) {
      for (const method of METHODS) expect(() => auth[method](refused as never), method).toThrow(PbQueryError);
    }
    expect(() => auth.authRefresh(collection("posts", "base", id) as never)).toThrow("authRefresh(): posts is not an auth collection");
    expect(pb.collection).not.toHaveBeenCalled();
  });

  it("leaves a rejection and a synchronous throw of the service as they are", async () => {
    const rejection = new Error("rejected");
    const rejecting = createAuth({ collection: () => ({ authRefresh: () => Promise.reject(rejection) }) });
    await expect(rejecting.authRefresh(USERS)).rejects.toBe(rejection);
    const thrown = new Error("thrown");
    const throwing = createAuth({
      collection: () => ({
        authWithOAuth2: (): Promise<unknown> => {
          throw thrown;
        },
      }),
    });
    expect(() => throwing.authWithOAuth2(USERS, { provider: "google" })).toThrow(thrown);
  });
});

describe("createAuth over the installed SDK", () => {
  const record = { id: "u1", collectionId: "c1", collectionName: "users", name: "Ann", verified: false };
  const token = tokenOf({ id: "u1", type: "auth", collectionId: "c1", exp: now() + HOUR });
  const METHODS_LIST = {
    mfa: { enabled: false, duration: 0 },
    otp: { enabled: true, duration: 180 },
    password: { enabled: true, identityFields: ["email"] },
    oauth2: {
      enabled: true,
      providers: [{ name: "google", displayName: "Google", state: "s", authURL: "https://accounts.test/auth?redirect_uri=", codeVerifier: "v", codeChallenge: "c", codeChallengeMethod: "S256" }],
    },
  };
  const answer = (path: string) => {
    if (path.endsWith("/auth-methods")) return { body: METHODS_LIST };
    if (path.endsWith("/request-otp")) return { body: { otpId: "otp1" } };
    if (path === "/api/collections/_externalAuths/records") return { body: { page: 1, perPage: 1000, totalItems: -1, totalPages: -1, items: [{ id: "e1", provider: "google" }] } };
    if (path.includes("/auth-") || path.includes("/impersonate/")) return { body: { token, record, meta: { isNew: true } } };
    return { body: {} };
  };

  const CASES: [Method, ...unknown[]][] = [
    ["listAuthMethods"],
    ["listAuthMethods", { fields: "otp", headers: { "X-Test": "1" } }],
    ["authWithPassword", "ann", "secret", { expand: "group", mfaId: "m1" }],
    ["authWithOTP", "otp1", "123", { fields: "token" }],
    ["authWithOAuth2", "google", "code", "verifier", "redirect"],
    ["authWithOAuth2", "google", "code", "verifier", "redirect", { name: "Ann" }, { a: 1 }],
    ["authWithOAuth2", "google", "code", "verifier", "redirect", { name: "Ann" }, { a: 1 }, { expand: "group" }],
    ["authWithOAuth2Code", "google", "code", "verifier", "redirect", { name: "Ann" }, { expand: "group" }],
    ["authWithOAuth2Code", "google", "code", "verifier", "redirect", undefined, { a: 1 }, { q: 2 }],
    ["authRefresh"],
    ["authRefresh", { expand: "group", query: { q: 1 } }],
    ["authRefresh", { a: 1 }, { q: 2 }],
    ["requestOTP", "ann@example.test", { fields: "otpId" }],
    ["requestPasswordReset", "ann@example.test", { q: 1 }],
    ["requestPasswordReset", "ann@example.test", { a: 1 }, { q: 2 }],
    ["confirmPasswordReset", token, "p", "p", { q: 1 }],
    ["confirmPasswordReset", token, "p", "p", { a: 1 }, { q: 2 }],
    ["requestVerification", "ann@example.test", { q: 1 }],
    ["requestVerification", "ann@example.test", { a: 1 }, { q: 2 }],
    ["confirmVerification", token, { q: 1 }],
    ["confirmVerification", token, { a: 1 }, { q: 2 }],
    ["requestEmailChange", "new@example.test", { q: 1 }],
    ["requestEmailChange", "new@example.test", { a: 1 }, { q: 2 }],
    ["confirmEmailChange", token, "p", { q: 1 }],
    ["confirmEmailChange", token, "p", { a: 1 }, { q: 2 }],
    ["listExternalAuths", "u1", { fields: "provider" }],
    ["unlinkExternalAuth", "u1", "google", { q: 1 }],
    ["impersonate", "u1", 60, { expand: "group" }],
  ];

  it("sends the native requests, resolves to the native values and leaves the same authStore [api:sdk.RecordAuthResponse.record] [api:sdk.RecordAuthResponse.token] [api:sdk.RecordAuthResponse.meta] [api:sdk.AuthProviderInfo.name] [api:sdk.AuthProviderInfo.displayName] [api:sdk.AuthProviderInfo.state] [api:sdk.AuthProviderInfo.authURL] [api:sdk.AuthProviderInfo.codeVerifier] [api:sdk.AuthProviderInfo.codeChallenge] [api:sdk.AuthProviderInfo.codeChallengeMethod] [api:sdk.AuthMethodsList.mfa] [api:sdk.AuthMethodsList.otp] [api:sdk.AuthMethodsList.password] [api:sdk.AuthMethodsList.oauth2] [api:sdk.OTPResponse.otpId]", async () => {
    for (const [method, ...args] of CASES) {
      const run = async (side: Side) => {
        const { pb, sent } = clientOf(answer);
        pb.authStore.save(token, { ...record });
        const states: unknown[] = [];
        pb.authStore.onChange((changed, model) => void states.push([changed, structuredClone(model)]));
        const result = await outcome(call(side, pb, method, ...structuredClone(args)));
        return { result, sent, states };
      };
      const native = await run("native");
      expect(native.sent.length, method).toBeGreaterThan(0);
      expect(await run("pbq"), `${method} with ${args.length} arguments`).toStrictEqual(native);
    }
  });

  it("separates body and query in every deprecated form", async () => {
    const deprecated = CASES.filter(([method, ...args]) => method !== "authWithOAuth2" && JSON.stringify(args.slice(-2)) === '[{"a":1},{"q":2}]');
    expect(deprecated).toHaveLength(8);
    for (const [method, ...args] of deprecated) {
      const { pb, sent } = clientOf(answer);
      await call("pbq", pb, method, ...args);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.url, method).toMatch(/\?q=2$/);
      expect(sent[0]?.body, method).toMatchObject({ a: 1 });
    }
  });

  it("keeps the native error, abort and the store change of a 401", async () => {
    for (const clears of [true, false]) {
      const run = async (side: Side) => {
        const { pb } = clientOf(() => ({ status: 401, body: { status: 401, message: "no", data: {} } }));
        expect(pb.autoClearAuthStore(clears)).toBe(pb);
        pb.authStore.save(token, record);
        const results = await Promise.all([outcome(call(side, pb, "authRefresh")), outcome(call(side, pb, "authRefresh"))]);
        return { results, kept: pb.authStore.token === token };
      };
      const native = await run("native");
      const pbq = await run("pbq");
      expect(pbq).toEqual(native);
      expect(pbq.results[0]).toMatchObject({ status: 0, isAbort: true });
      expect(pbq.results[1]).toMatchObject({ status: 401, isAbort: false });
      expect((pbq.results[1] as { error: unknown }).error).toBeInstanceOf(ClientResponseError);
      expect(pbq.kept).toBe(!clears);
    }
  });

  /** The server side of the SDK's realtime client: connects at once and delivers `message` when asked. */
  function stubEventSource() {
    const sources: { url: string; closed: boolean; deliver(message: unknown): void }[] = [];
    vi.stubGlobal(
      "EventSource",
      class {
        onerror: unknown;
        private readonly listeners = new Map<string, (event: { lastEventId: string; data: string }) => void>();
        private readonly source;
        constructor(url: string) {
          this.source = { url, closed: false, deliver: (message: unknown) => this.listeners.get("@oauth2")?.({ lastEventId: "client1", data: JSON.stringify(message) }) };
          sources.push(this.source);
        }
        addEventListener(name: string, listener: (event: { lastEventId: string; data: string }) => void) {
          this.listeners.set(name, listener);
          if (name === "PB_CONNECT") queueMicrotask(() => listener({ lastEventId: "client1", data: "{}" }));
        }
        removeEventListener(name: string) {
          this.listeners.delete(name);
        }
        close() {
          this.source.closed = true;
        }
      },
    );
    return sources;
  }

  it("runs the native realtime flow of authWithOAuth2 with its URL callback, options and cancellation [api:sdk.auth.oauth2-realtime] [api:sdk.OAuth2AuthConfig.provider] [api:sdk.OAuth2AuthConfig.scopes] [api:sdk.OAuth2AuthConfig.createData] [api:sdk.OAuth2AuthConfig.urlCallback] [api:sdk.OAuth2AuthConfig.query] [api:sdk.OAuth2UrlCallback]", async () => {
    for (const ending of ["code", "denied", "cancelled", "wrong provider", "callback throws"]) {
      const run = async (side: Side) => {
        const sources = stubEventSource();
        const { pb, sent } = clientOf(answer);
        const urls: string[] = [];
        const result = await outcome(
          call(side, pb, "authWithOAuth2", {
            provider: ending === "wrong provider" ? "github" : "google",
            scopes: ["email", "profile"],
            createData: { name: "Ann" },
            query: { expand: "group" },
            requestKey: "oauth",
            urlCallback: async (url: string) => {
              urls.push(url);
              if (ending === "callback throws") throw new Error("closed");
              if (ending === "cancelled") pb.cancelRequest("oauth");
              else sources[0]?.deliver(ending === "code" ? { state: "client1", code: "code1" } : { state: "client1", error: "access_denied" });
            },
          }),
        );
        return { result, sent, urls, sources: sources.map(({ url, closed }) => ({ url, closed })), token: pb.authStore.token };
      };
      const native = await run("native");
      const pbq = await run("pbq");
      expect(pbq, ending).toEqual(native);
      expect(pbq.sources, ending).toEqual(ending === "wrong provider" ? [] : [{ url: "http://pb.test/api/realtime", closed: true }]);
      expect(pbq.token, ending).toBe(ending === "code" ? token : "");
      if (ending === "cancelled") expect(pbq.result).toMatchObject({ isAbort: true });
      if (ending !== "code") continue;
      expect(pbq.urls).toEqual([expect.stringContaining("scope=email%20profile")]);
      expect(pbq.sent.at(-1)).toMatchObject({
        url: "http://pb.test/api/collections/users/auth-with-oauth2?expand=group",
        body: { provider: "google", code: "code1", codeVerifier: "v", createData: { name: "Ann" } },
      });
    }
  });

  it("opens, navigates and closes the native popup without a URL callback, and throws at once without a window [api:sdk.auth.oauth2-popup]", async () => {
    const run = async (side: Side) => {
      const sources = stubEventSource();
      const { pb } = clientOf(answer);
      const opened: unknown[] = [];
      const popup = {
        location: {
          set href(url: string) {
            opened.push(url);
            sources[0]?.deliver({ state: "client1", code: "code1" });
          },
        },
        close: () => void opened.push("closed"),
      };
      vi.stubGlobal("window", { innerWidth: 800, innerHeight: 600, open: (...args: unknown[]) => (opened.push(args), popup) });
      return { result: await outcome(call(side, pb, "authWithOAuth2", { provider: "google" })), opened };
    };
    const native = await run("native");
    const pbq = await run("pbq");
    expect(pbq).toEqual(native);
    expect(pbq.opened).toEqual([[undefined, "popup_window", expect.any(String)], expect.stringContaining("https://accounts.test/auth"), "closed"]);

    vi.unstubAllGlobals();
    const { pb, sent } = clientOf(answer);
    for (const side of ["native", "pbq"] as const) {
      expect(() => call(side, pb, "authWithOAuth2", { provider: "google" })).toThrow(ClientResponseError);
    }
    expect(sent).toEqual([]);
  });

  it("changes the authStore as native does: record changes, confirmations, MFA and impersonation [api:sdk.auth-store.login] [api:sdk.auth-store.update] [api:sdk.auth-store.delete] [api:sdk.auth-store.verification] [api:sdk.auth-store.email-change] [api:sdk.auth.mfa-id] [api:sdk.auth.impersonate-client]", async () => {
    const run = async (side: Side) => {
      const { pb, sent } = clientOf((path) => (path.endsWith("/records/u1") ? { body: { ...record, name: "Bea" } } : answer(path)));
      const states: unknown[] = [];
      const state = () => states.push([pb.authStore.token, structuredClone(pb.authStore.record)]);
      await call(side, pb, "authWithOTP", "otp1", "123", { mfaId: "m1" });
      state();
      if (side === "native") await pb.collection("users").update("u1", { name: "Bea" });
      else await createRecords(pb).update(USERS, "u1", { name: "Bea" });
      state();
      await call(side, pb, "confirmVerification", token);
      state();
      const other = (await call(side, pb, "impersonate", "u1", 60)) as PocketBase;
      expect(other).not.toBe(pb);
      expect(other.authStore).not.toBe(pb.authStore);
      expect(other.authStore.record).toEqual(record);
      state();
      await call(side, pb, "confirmEmailChange", token, "p");
      state();
      await call(side, pb, "authWithPassword", "ann", "p");
      if (side === "native") await pb.collection("users").delete("u1");
      else await createRecords(pb).delete(USERS, "u1");
      state();
      return { states, sent };
    };
    const native = await run("native");
    const pbq = await run("pbq");
    expect(pbq).toEqual(native);
    const signedIn = (changes: object) => [token, { ...record, ...changes }];
    expect(pbq.states).toMatchObject([
      signedIn({}),
      signedIn({ name: "Bea" }),
      signedIn({ name: "Bea", verified: true }),
      signedIn({ name: "Bea", verified: true }),
      ["", null],
      ["", null],
    ]);
    expect(pbq.sent[0]?.url).toBe("http://pb.test/api/collections/users/auth-with-otp?mfaId=m1");
  });

  it("refreshes a superuser session on its own below autoRefreshThreshold [api:sdk.AuthOptions.autoRefreshThreshold]", async () => {
    const run = async (side: Side) => {
      const { pb, sent } = clientOf(answer);
      const options = { autoRefreshThreshold: 2 * HOUR };
      if (side === "native") await pb.collection("_superusers").authWithPassword("root", "secret", options);
      else await createAuth(pb).authWithPassword(SUPERUSERS, "root", "secret", options);
      await pb.collection("users").getOne("u1");
      return sent;
    };
    const native = await run("native");
    const pbq = await run("pbq");
    expect(pbq).toEqual(native);
    expect(pbq.map(({ url }) => new URL(url).pathname.split("/").at(-1))).toEqual(["auth-with-password", "auth-refresh", "u1"]);
  });

  it("works with every native store and leaves the store and token members as they are [api:sdk.SerializeOptions.encode] [api:sdk.SerializeOptions.maxAge] [api:sdk.SerializeOptions.domain] [api:sdk.SerializeOptions.path] [api:sdk.SerializeOptions.expires] [api:sdk.SerializeOptions.httpOnly] [api:sdk.SerializeOptions.secure] [api:sdk.SerializeOptions.priority] [api:sdk.SerializeOptions.sameSite] [api:sdk.BaseAuthStore.token] [api:sdk.BaseAuthStore.record] [api:sdk.BaseAuthStore.model] [api:sdk.BaseAuthStore.isValid] [api:sdk.BaseAuthStore.isSuperuser] [api:sdk.BaseAuthStore.isAdmin] [api:sdk.BaseAuthStore.isAuthRecord] [api:sdk.BaseAuthStore.save] [api:sdk.BaseAuthStore.clear] [api:sdk.BaseAuthStore.loadFromCookie] [api:sdk.BaseAuthStore.exportToCookie] [api:sdk.BaseAuthStore.onChange] [api:sdk.AsyncAuthStore.constructor] [api:sdk.AsyncAuthStore.save] [api:sdk.AsyncAuthStore.clear] [api:sdk.LocalAuthStore.constructor] [api:sdk.LocalAuthStore.token] [api:sdk.LocalAuthStore.record] [api:sdk.LocalAuthStore.model] [api:sdk.LocalAuthStore.save] [api:sdk.LocalAuthStore.clear] [api:sdk.AuthRecord] [api:sdk.AuthModel] [api:sdk.OnStoreChangeFunc] [api:sdk.AsyncSaveFunc] [api:sdk.AsyncClearFunc] [api:sdk.getTokenPayload] [api:sdk.isTokenExpired] [api:sdk.Client.authStore] [api:sdk.Client.admins] [api:sdk.Client.autoClearAuthStore] [api:sdk.RecordService.isSuperusers]", async () => {
    const run = async (side: Side) => {
      const saved: string[] = [];
      const stores = [
        new BaseAuthStore(),
        new LocalAuthStore("pb_query_test"),
        new AsyncAuthStore({ save: async (payload) => void saved.push(payload), clear: async () => void saved.push("cleared"), initial: JSON.stringify({ token: "initial", record: null }) }),
      ];
      const results: unknown[] = [];
      for (const store of stores) {
        const { pb } = clientOf(answer, store);
        expect(pb.authStore).toBe(store);
        // The asynchronous store loads its initial value first.
        await Promise.resolve();
        await Promise.resolve();
        const changes: unknown[] = [];
        const stop = store.onChange((changed, model) => void changes.push([changed, model]), true);
        await call(side, pb, "authWithPassword", "ann", "secret");
        results.push(store.token, store.record, store.model, store.isValid, store.isSuperuser, store.isAdmin, store.isAuthRecord);
        results.push(getTokenPayload(store.token), isTokenExpired(store.token), isTokenExpired(store.token, 2 * HOUR));
        const cookie = store.exportToCookie();
        const options = { encode: () => "value", maxAge: 60, domain: "example.test", path: "/app", expires: new Date(0), httpOnly: false, secure: false, priority: "high", sameSite: "lax" };
        results.push(cookie, store.exportToCookie(options, "custom"));
        store.clear();
        results.push(store.token, store.record, store.isValid);
        store.loadFromCookie(cookie);
        results.push(store.token, store.record);
        stop();
        store.save("after", null);
        results.push(changes, pb.admins === pb.collection("_superusers"), pb.admins.isSuperusers, pb.collection("users").isSuperusers);
      }
      await vi.waitFor(() => expect(saved).toHaveLength(5));
      return { results, saved };
    };
    const native = await run("native");
    const pbq = await run("pbq");
    expect(pbq).toEqual(native);
    expect(pbq.results.slice(0, 10)).toEqual([token, record, record, true, false, false, true, { id: "u1", type: "auth", collectionId: "c1", exp: expect.any(Number) }, false, true]);
    expect(pbq.results[11]).toBe("custom=value; Max-Age=60; Domain=example.test; Path=/app; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Priority=High; SameSite=Lax");
    expect(pbq.results.slice(12, 17)).toEqual(["", null, false, token, record]);
    expect(pbq.results.slice(18, 21)).toEqual([true, true, false]);
  });
});
