import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase, { AsyncAuthStore, BaseAuthStore, ClientResponseError, LocalAuthStore, getTokenPayload, isTokenExpired, type RecordAuthResponse } from "pocketbase";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PbQueryError, collection, f } from "../../../packages/pb-query/src/index.js";
import { createAuth, createRecords, type AuthCollection } from "../../../packages/pb-query/src/sdk.js";
import { bundleHooks } from "../support/bundle.js";
import { startOidcProvider } from "../support/oidc.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const ACCOUNTS = collection("accounts", "auth", { id: f.text({ required: true }), email: f.email({ required: true }), name: f.text(), group: f.relation("groups") });
const GUARDED = collection("guarded_accounts", "auth", { id: f.text({ required: true }), level: f.number() });
const SUPERUSERS = collection("_superusers", "auth", { id: f.text({ required: true }) });
const ITEMS = collection("items", "base", { id: f.text({ required: true }) });
const COLLECTIONS: Record<string, AuthCollection> = { accounts: ACCOUNTS, guarded_accounts: GUARDED, _superusers: SUPERUSERS };

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const PASSWORD = "pb-query-test";
const realFetch = globalThis.fetch;

type Method = keyof ReturnType<typeof createAuth<PocketBase>>;
type Call = (...args: unknown[]) => Promise<unknown>;
type SideName = "native" | "pbq";

/** Everything random or secret becomes a mark, so two runs compare and no failure message shows a token. */
const masked = (text: string, url: string) =>
  text
    .replaceAll(url, "<server>")
    .replaceAll(encodeURIComponent(url), "<server>")
    .replace(/http:\/\/127\.0\.0\.1:\d+/g, "<provider>")
    .replace(/[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, "<token>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/g, "<code>")
    .replace(/[\w-]{30,}/g, "<random>")
    .replace(/\d{4}-\d\d-\d\d[ T][\d:.]+Z/g, "<time>")
    .replace(/(?<=\b|%22)[a-z0-9]{15}\b/g, "<id>")
    .replace(/"password":"\d+"/g, '"password":"<otp>"');

/** One side: its own server, the same steps as the other side, and a trace of what they did. */
async function startSide(name: SideName, hooksDir: string, provider: Awaited<ReturnType<typeof startOidcProvider>>["provider"]) {
  const server = await startPocketBase({ hooksDir, migrationsDir });
  const superuser = new PocketBase(server.url, new BaseAuthStore());
  superuser.autoCancellation(false);
  await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
  await superuser.collections.update("accounts", { oauth2: { enabled: true, providers: [provider] } });

  let trace: unknown[] = [];
  const mark = (value: unknown): unknown => (value === undefined ? undefined : JSON.parse(masked(JSON.stringify(value), server.url)));
  const stateOf = (pb: PocketBase) => ({ signedIn: pb.authStore.token !== "", valid: pb.authStore.isValid, record: pb.authStore.record });
  const describeValue = (value: unknown) => (value instanceof PocketBase ? { client: stateOf(value), baseURL: value.baseURL } : value);
  const describeError = (error: unknown) =>
    error instanceof ClientResponseError
      ? { url: error.url, status: error.status, isAbort: error.isAbort, response: error.response, message: error.message }
      : { message: String(error) };

  return {
    name,
    url: server.url,
    superuser,
    stop: server.stop,
    client: (store: BaseAuthStore = new BaseAuthStore()) => new PocketBase(server.url, store),
    /** Calls the native method or the createAuth one; records the outcome and the client's store after it. */
    async call(pb: PocketBase, method: Method, target: string, ...args: unknown[]): Promise<unknown> {
      const invoke = () =>
        name === "native"
          ? (pb.collection(target) as unknown as Record<Method, Call>)[method](...args)
          : (createAuth(pb) as unknown as Record<Method, Call>)[method](COLLECTIONS[target], ...args);
      try {
        const value = await invoke();
        trace.push(mark({ method, value: describeValue(value), store: stateOf(pb) }));
        return value;
      } catch (error) {
        trace.push(mark({ method, error: describeError(error), store: stateOf(pb) }));
        return error;
      }
    },
    note: (value: unknown) => void trace.push(mark(value)),
    takeTrace() {
      const taken = trace;
      trace = [];
      return taken;
    },
    async member(email: string, data: Record<string, unknown> = {}, target = "accounts") {
      return superuser.collection(target).create({ email, password: PASSWORD, passwordConfirm: PASSWORD, ...data });
    },
    async token(kind: string, email: string, newEmail = ""): Promise<string> {
      const response = await realFetch(`${server.url}/api/pb-query-test/auth-tokens/${kind}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ collection: "accounts", email, newEmail }),
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as { token: string }).token;
    },
    async otpPassword(otpId: string): Promise<string> {
      return vi.waitFor(async () => {
        const response = await realFetch(`${server.url}/api/pb-query-test/auth-tokens/otp/${otpId}`);
        const { password } = (await response.json()) as { password: string };
        expect(password !== "").toBe(true);
        return password;
      });
    },
  };
}
type Side = Awaited<ReturnType<typeof startSide>>;

describe("createAuth next to the native SDK on PocketBase 0.40.6", () => {
  let hooksDir: string;
  let provider: Awaited<ReturnType<typeof startOidcProvider>>;
  const sides: Side[] = [];

  /** Runs the steps on both servers and expects equal requests, results, errors, warnings and store states; returns the pb-query trace. */
  async function equal(steps: (side: Side) => Promise<void>) {
    const runs: { trace: unknown[]; requests: string[]; warnings: string[] }[] = [];
    for (const side of sides) {
      side.takeTrace();
      const requests: string[] = [];
      const warnings: string[] = [];
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
        const headers = Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => `${key}: ${value}`);
        requests.push(masked(`${init?.method} ${url} ${headers.sort().join("; ")} ${String(init?.body ?? "")}`, side.url));
        return realFetch(url, init);
      });
      const warn = vi.spyOn(console, "warn").mockImplementation((message: unknown) => void warnings.push(String(message)));
      await steps(side);
      warn.mockRestore();
      vi.stubGlobal("fetch", realFetch);
      runs.push({ trace: side.takeTrace(), requests, warnings });
    }
    const [native, pbq] = runs;
    if (native === undefined || pbq === undefined) throw new Error("two sides run");
    expect(native.trace.length).toBeGreaterThan(0);
    expect(pbq).toEqual(native);
    return pbq;
  }

  /** What each step answered: "ok" or the error status. */
  const statuses = (trace: unknown[]) =>
    (trace as { method?: string; error?: { status: number } }[]).filter(({ method }) => method !== undefined).map(({ error }) => error?.status ?? "ok");

  beforeAll(async () => {
    hooksDir = await mkdtemp(join(tmpdir(), "pb-query-sdk-auth-hooks-"));
    await bundleHooks(join(hooksSource, "auth-tokens.ts"), "esbuild", join(hooksDir, "auth-tokens.js"));
    await copyFile(join(hooksSource, "auth-tokens-routes.pb.js"), join(hooksDir, "auth-tokens-routes.pb.js"));
    provider = await startOidcProvider({ sub: "oidc-user", email: "oidc@example.test", name: "Oidc User" });
    for (const name of ["native", "pbq"] as const) sides.push(await startSide(name, hooksDir, provider.provider));
  });

  afterAll(async () => {
    for (const side of sides) await side.stop();
    await provider?.stop();
    if (hooksDir) await rm(hooksDir, { recursive: true, force: true });
  });

  beforeEach(() => provider.deny(false));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists the auth methods, signs in and refreshes with the same requests, results and store states [api:sdk.RecordService.listAuthMethods] [api:sdk.RecordService.authWithPassword] [api:sdk.RecordService.authRefresh#1] [api:sdk.RecordService.authRefresh#2] [api:sdk.RecordAuthResponse.record] [api:sdk.RecordAuthResponse.token] [api:sdk.RecordAuthResponse.meta] [api:sdk.AuthProviderInfo.name] [api:sdk.AuthProviderInfo.displayName] [api:sdk.AuthProviderInfo.state] [api:sdk.AuthProviderInfo.authURL] [api:sdk.AuthProviderInfo.codeVerifier] [api:sdk.AuthProviderInfo.codeChallenge] [api:sdk.AuthProviderInfo.codeChallengeMethod] [api:sdk.AuthMethodsList.mfa] [api:sdk.AuthMethodsList.otp] [api:sdk.AuthMethodsList.password] [api:sdk.AuthMethodsList.oauth2] [api:sdk.auth-store.login]", async () => {
    const { trace } = await equal(async (side) => {
      const group = await side.superuser.collection("groups").create({ name: "core" });
      await side.member("ann@example.test", { name: "Ann", group: group.id, private_note: "hidden" });
      await side.member("blocked@example.test", { blocked: true });
      const pb = side.client();
      await side.call(pb, "listAuthMethods", "accounts");
      await side.call(pb, "listAuthMethods", "accounts", { fields: "password,otp" });
      const signedIn = (await side.call(pb, "authWithPassword", "accounts", "ann@example.test", PASSWORD, { expand: "group", headers: { "X-Test": "1" } })) as RecordAuthResponse;
      expect(pb.authStore.token === signedIn.token).toBe(true);
      expect(pb.authStore.record).toEqual(signedIn.record);
      const before = signedIn.token;
      const refreshed = (await side.call(pb, "authRefresh", "accounts")) as RecordAuthResponse;
      expect(pb.authStore.token === refreshed.token && refreshed.token !== "").toBe(true);
      await side.call(pb, "authRefresh", "accounts", { expand: "group", fields: "token,record.id,record.expand.group.name" });
      await side.call(pb, "authRefresh", "accounts", { unused: 1 }, { expand: "group" });
      // Failures: wrong password, authRule, no session, a broken token with and without auto-clearing.
      await side.call(pb, "authWithPassword", "accounts", "ann@example.test", "wrong");
      await side.call(pb, "authWithPassword", "accounts", "blocked@example.test", PASSWORD);
      await side.call(side.client(), "authRefresh", "accounts");
      for (const clears of [false, true]) {
        const broken = side.client().autoClearAuthStore(clears);
        broken.authStore.save(`${before.slice(0, -4)}AAAA`, null);
        await side.call(broken, "authRefresh", "accounts");
        side.note({ clears, kept: broken.authStore.token !== "" });
      }
    });
    expect(statuses(trace)).toEqual(["ok", "ok", "ok", "ok", "ok", "ok", 400, 403, 401, 401, 401]);
    expect(trace).toContainEqual({ clears: false, kept: true });
    expect(trace).toContainEqual({ clears: true, kept: false });
    expect(trace[0]).toMatchObject({
      value: {
        mfa: { enabled: false, duration: 0 },
        otp: { enabled: true, duration: 180 },
        password: { enabled: true, identityFields: ["email"] },
        oauth2: { enabled: true, providers: [{ name: "oidc", displayName: "Test OIDC", codeChallengeMethod: "S256" }] },
      },
    });
    const { value } = trace[2] as { value: { record: Record<string, unknown> } };
    expect(value.record).toMatchObject({ email: "ann@example.test", name: "Ann", collectionName: "accounts", expand: { group: { name: "core" } } });
    expect(value.record).not.toHaveProperty("private_note");
  });

  it("cancels the earlier of two equal calls and an aborted one as native does", async () => {
    const { trace } = await equal(async (side) => {
      const pb = side.client();
      await side.call(pb, "authWithPassword", "accounts", "ann@example.test", PASSWORD);
      const invoke = (options?: object) => (side.name === "native" ? pb.collection("accounts").authRefresh(options) : createAuth(pb).authRefresh(ACCOUNTS, options));
      const settle = async (promises: Promise<unknown>[]) =>
        side.note((await Promise.allSettled(promises)).map((one) => (one.status === "fulfilled" ? "ok" : { status: one.reason.status, isAbort: one.reason.isAbort })));
      await settle([invoke(), invoke()]);
      await settle([invoke({ requestKey: null }), invoke({ requestKey: null })]);
      const keyed = invoke({ requestKey: "mine" });
      pb.cancelRequest("mine");
      await settle([keyed]);
      const controller = new AbortController();
      const signalled = invoke({ requestKey: null, signal: controller.signal });
      controller.abort();
      await settle([signalled]);
      side.note(pb.authStore.isValid);
    });
    const aborted = { status: 0, isAbort: true };
    expect(trace.slice(1)).toEqual([[aborted, "ok"], ["ok", "ok"], [aborted], [aborted], true]);
  });

  it("signs in by one-time password, also as the second step of MFA [api:sdk.RecordService.requestOTP] [api:sdk.RecordService.authWithOTP] [api:sdk.OTPResponse.otpId] [api:sdk.auth.mfa-id]", async () => {
    const { trace, requests } = await equal(async (side) => {
      await side.member("guard@example.test", { level: 1 }, "guarded_accounts");
      const pb = side.client();
      const { otpId } = (await side.call(pb, "requestOTP", "accounts", "ann@example.test", { fields: "otpId" })) as { otpId: string };
      await side.call(pb, "authWithOTP", "accounts", otpId, "wrong");
      await side.call(pb, "authWithOTP", "accounts", otpId, await side.otpPassword(otpId));

      const guarded = side.client();
      const first = (await side.call(guarded, "authWithPassword", "guarded_accounts", "guard@example.test", PASSWORD)) as ClientResponseError;
      const mfaId = first.response.mfaId as string;
      expect(mfaId).toMatch(/^[a-z0-9]{15}$/);
      const second = (await side.call(guarded, "requestOTP", "guarded_accounts", "guard@example.test")) as { otpId: string };
      const password = await side.otpPassword(second.otpId);
      await side.call(guarded, "authWithOTP", "guarded_accounts", second.otpId, password, { mfaId });
    });
    expect(statuses(trace)).toEqual(["ok", 400, "ok", 401, "ok", "ok"]);
    expect(requests.at(-1)).toContain("/auth-with-otp?mfaId=<id>");
  });

  it("confirms verification, password reset and email change, in both call forms, with the native store changes [api:sdk.RecordService.requestPasswordReset#1] [api:sdk.RecordService.requestPasswordReset#2] [api:sdk.RecordService.confirmPasswordReset#1] [api:sdk.RecordService.confirmPasswordReset#2] [api:sdk.RecordService.requestVerification#1] [api:sdk.RecordService.requestVerification#2] [api:sdk.RecordService.confirmVerification#1] [api:sdk.RecordService.confirmVerification#2] [api:sdk.RecordService.requestEmailChange#1] [api:sdk.RecordService.requestEmailChange#2] [api:sdk.RecordService.confirmEmailChange#1] [api:sdk.RecordService.confirmEmailChange#2] [api:sdk.auth-store.verification] [api:sdk.auth-store.email-change]", async () => {
    const { trace } = await equal(async (side) => {
      const email = "confirm@example.test";
      await side.member(email);
      const pb = side.client();
      const anonymous = side.client();
      const signIn = (identity: string, password: string) => side.call(pb, "authWithPassword", "accounts", identity, password);
      const legacy = [{ unused: 1 }, { q: 2 }];

      await signIn(email, PASSWORD);
      await side.call(pb, "requestVerification", "accounts", email, { q: 1 });
      await side.call(pb, "requestVerification", "accounts", email, ...legacy);
      await side.call(pb, "confirmVerification", "accounts", "invalid");
      const verification = await side.token("verification", email);
      await side.call(anonymous, "confirmVerification", "accounts", verification, ...legacy);
      await side.call(pb, "confirmVerification", "accounts", verification, { q: 1 });

      await side.call(anonymous, "requestPasswordReset", "accounts", email, { q: 1 });
      await side.call(anonymous, "requestPasswordReset", "accounts", email, ...legacy);
      await side.call(anonymous, "confirmPasswordReset", "accounts", await side.token("password-reset", email), "changed-1", "changed-1", { q: 1 });
      await side.call(anonymous, "confirmPasswordReset", "accounts", await side.token("password-reset", email), "changed-2", "other");
      await side.call(anonymous, "confirmPasswordReset", "accounts", await side.token("password-reset", email), "changed-2", "changed-2", ...legacy);
      await side.call(pb, "authRefresh", "accounts");

      await signIn(email, "changed-2");
      await side.call(pb, "requestEmailChange", "accounts", "second@example.test", { q: 1 });
      await side.call(pb, "requestEmailChange", "accounts", "second@example.test", ...legacy);
      await side.call(anonymous, "requestEmailChange", "accounts", "second@example.test");
      const toSecond = await side.token("email-change", email, "second@example.test");
      await side.call(pb, "confirmEmailChange", "accounts", toSecond, "wrong");
      await side.call(pb, "confirmEmailChange", "accounts", toSecond, "changed-2", { q: 1 });
      await signIn("second@example.test", "changed-2");
      await side.call(pb, "confirmEmailChange", "accounts", await side.token("email-change", "second@example.test", "third@example.test"), "changed-2", ...legacy);
      await signIn("third@example.test", "changed-2");
    });
    expect(statuses(trace)).toEqual([
      ...["ok", "ok", "ok", 400, "ok", "ok"],
      ...["ok", "ok", "ok", 400, "ok", 401],
      ...["ok", "ok", "ok", 401, 400, "ok", "ok", "ok", "ok"],
    ]);
    const steps = trace as { method: string; store: { signedIn: boolean; record: { verified: boolean } | null } }[];
    expect(steps[4]?.store.signedIn).toBe(false);
    expect(steps[5]?.store.record?.verified).toBe(true);
    expect(steps[17]).toMatchObject({ method: "confirmEmailChange", store: { signedIn: false, record: null } });
    expect(steps[19]).toMatchObject({ method: "confirmEmailChange", store: { signedIn: false, record: null } });
    expect(steps[20]?.store.record).toMatchObject({ email: "third@example.test" });
  });

  it("updates and clears the store when the signed-in record changes or goes [api:sdk.auth-store.update] [api:sdk.auth-store.delete]", async () => {
    const { trace, requests } = await equal(async (side) => {
      const { id } = await side.member("gone@example.test", { name: "before" });
      const pb = side.client();
      await side.call(pb, "authWithPassword", "accounts", "gone@example.test", PASSWORD);
      if (side.name === "native") await pb.collection("accounts").update(id, { name: "after" });
      else await createRecords(pb).update(ACCOUNTS, id, { name: "after" });
      side.note(pb.authStore.record?.name);
      if (side.name === "native") await pb.collection("accounts").delete(id);
      else await createRecords(pb).delete(ACCOUNTS, id);
      side.note([pb.authStore.token === "", pb.authStore.record]);
    });
    expect(trace.slice(1)).toEqual(["after", [true, null]]);
    expect(requests.map((request) => request.split(" ")[0]).slice(-2)).toEqual(["PATCH", "DELETE"]);
  });

  /** Follows the URL as a browser would: the provider redirects to PocketBase, which answers the waiting client. */
  const browse = async (url: string) => void (await realFetch(url));

  it("completes authWithOAuth2 through a local provider with the native realtime connection, options and errors [api:sdk.OAuth2AuthConfig.provider] [api:sdk.OAuth2AuthConfig.scopes] [api:sdk.OAuth2AuthConfig.createData] [api:sdk.OAuth2AuthConfig.urlCallback] [api:sdk.OAuth2AuthConfig.query] [api:sdk.OAuth2UrlCallback] [api:sdk.auth.oauth2-popup] [api:sdk.auth.oauth2-realtime] [api:sdk.RecordService.authWithOAuth2#2]", async () => {
    const { trace, requests } = await equal(async (side) => {
      const opened: string[] = [];
      const NativeEventSource = globalThis.EventSource;
      vi.stubGlobal(
        "EventSource",
        class extends NativeEventSource {
          constructor(url: string) {
            super(url);
            opened.push(url);
          }
        },
      );
      const pb = side.client();
      const urls: string[] = [];
      const urlCallback = async (url: string) => {
        urls.push(url);
        await browse(url);
      };
      const created = (await side.call(pb, "authWithOAuth2", "accounts", {
        provider: "oidc",
        scopes: ["openid", "email"],
        createData: { name: "Created" },
        urlCallback,
      })) as RecordAuthResponse;
      expect(pb.authStore.token === created.token && pb.authStore.isValid).toBe(true);
      await side.call(pb, "authWithOAuth2", "accounts", { provider: "oidc", urlCallback, query: { fields: "token,record.name,meta.isNew" } });
      side.note(urls);

      const anonymous = side.client();
      await side.call(anonymous, "authWithOAuth2", "accounts", { provider: "missing", urlCallback });
      provider.deny(true);
      await side.call(anonymous, "authWithOAuth2", "accounts", { provider: "oidc", urlCallback });
      provider.deny(false);
      await side.call(anonymous, "authWithOAuth2", "accounts", { provider: "oidc", requestKey: "oauth", urlCallback: () => void anonymous.cancelRequest("oauth") });
      await side.call(anonymous, "authWithOAuth2", "accounts", {
        provider: "oidc",
        urlCallback: () => {
          throw new Error("closed");
        },
      });
      // Without a URL callback the SDK opens a popup and sends it to the provider.
      const popup: unknown[] = [];
      const location = {
        set href(url: string) {
          popup.push(url);
          void browse(url);
        },
      };
      vi.stubGlobal("window", {
        innerWidth: 800,
        innerHeight: 600,
        open: (...args: unknown[]) => (popup.push(args), { location, close: () => void popup.push("closed") }),
      });
      await side.call(side.client(), "authWithOAuth2", "accounts", { provider: "oidc" });
      vi.stubGlobal("window", undefined);
      side.note({ popup });
      side.note({ connections: opened.length });
      vi.stubGlobal("EventSource", NativeEventSource);
    });
    const steps = trace as { value?: RecordAuthResponse; error?: { isAbort: boolean } }[];
    expect(statuses(trace)).toEqual(["ok", "ok", 0, 0, 0, 0, "ok"]);
    expect(steps[0]?.value).toMatchObject({ record: { email: "oidc@example.test", name: "Created" }, meta: { isNew: true, email: "oidc@example.test" } });
    expect(steps[1]?.value).toEqual({ token: "<token>", record: { name: "Created" }, meta: { isNew: false } });
    expect(steps[2]).toEqual([expect.stringContaining("scope=openid%20email"), expect.any(String)]);
    expect(steps.map(({ error }) => error?.isAbort).filter((abort) => abort !== undefined)).toEqual([false, false, true, false]);
    expect(trace.at(-2)).toEqual({ popup: [expect.any(Array), expect.stringContaining("<provider>/authorize"), "closed"] });
    expect(trace.at(-1)).toEqual({ connections: 6 });
    expect(requests.filter((request) => request.includes("/auth-with-oauth2"))).toHaveLength(3);
  });

  it("exchanges a provider code in every form of authWithOAuth2Code and the positional authWithOAuth2 [api:sdk.RecordService.authWithOAuth2Code#1] [api:sdk.RecordService.authWithOAuth2Code#2] [api:sdk.RecordService.authWithOAuth2#1]", async () => {
    const redirectURL = "http://127.0.0.1/redirect";
    const { trace, warnings } = await equal(async (side) => {
      const pb = side.client();
      const code = () => provider.issueCode(redirectURL);
      await side.call(pb, "authWithOAuth2Code", "accounts", "oidc", await code(), "verifier", redirectURL, { name: "unused" }, { expand: "group" });
      await side.call(pb, "authWithOAuth2Code", "accounts", "oidc", await code(), "verifier", redirectURL, undefined, { unused: 1 }, { fields: "token" });
      await side.call(pb, "authWithOAuth2", "accounts", "oidc", await code(), "verifier", redirectURL);
      await side.call(pb, "authWithOAuth2", "accounts", "oidc", await code(), "verifier", redirectURL, { name: "unused" }, { unused: 1 }, { fields: "record" });
      await side.call(side.client(), "authWithOAuth2Code", "accounts", "oidc", "invalid", "verifier", redirectURL);
    });
    expect(statuses(trace)).toEqual(["ok", "ok", "ok", "ok", 400]);
    expect(warnings.length).toBeGreaterThanOrEqual(3);
  });

  it("lists and unlinks external auths with the native permissions [api:sdk.RecordService.listExternalAuths] [api:sdk.RecordService.unlinkExternalAuth]", async () => {
    const { trace } = await equal(async (side) => {
      const { id } = await side.superuser.collection("accounts").getFirstListItem('email = "oidc@example.test"');
      await side.call(side.superuser, "listExternalAuths", "accounts", id);
      await side.call(side.superuser, "listExternalAuths", "accounts", id, { fields: "provider,providerId" });
      await side.call(side.client(), "listExternalAuths", "accounts", id);
      await side.call(side.superuser, "unlinkExternalAuth", "accounts", id, "google");
      await side.call(side.superuser, "unlinkExternalAuth", "accounts", id, "oidc");
      await side.call(side.superuser, "listExternalAuths", "accounts", id);
    });
    const steps = trace as { value?: unknown; error?: unknown }[];
    expect(steps[1]?.value).toEqual([{ provider: "oidc", providerId: "oidc-user" }]);
    expect(steps[3]?.error).toMatchObject({ status: 404 });
    expect(steps[4]?.value).toBe(true);
    expect(steps[5]?.value).toEqual([]);
  });

  it("impersonates into a separate client and keeps the caller's session [api:sdk.RecordService.impersonate] [api:sdk.auth.impersonate-client]", async () => {
    const { trace } = await equal(async (side) => {
      const { id } = await side.superuser.collection("accounts").getFirstListItem('email = "ann@example.test"');
      const session = side.superuser.authStore.token;
      const other = (await side.call(side.superuser, "impersonate", "accounts", id, 60, { expand: "group" })) as PocketBase;
      expect(other).toBeInstanceOf(PocketBase);
      expect(side.superuser.authStore.token === session && other.authStore.token !== session).toBe(true);
      side.note({ seen: (await other.collection("accounts").getOne(id)).email, refreshable: getTokenPayload(other.authStore.token).refreshable });
      await side.call(side.client(), "impersonate", "accounts", id, 60);
      const member = side.client();
      await side.call(member, "authWithPassword", "accounts", "ann@example.test", PASSWORD);
      await side.call(member, "impersonate", "accounts", id, 60);
    });
    expect(trace[0]).toMatchObject({
      value: { client: { signedIn: true, valid: true, record: { email: "ann@example.test" } } },
      store: { record: { collectionName: "_superusers" } },
    });
    expect(trace[1]).toEqual({ seen: "ann@example.test", refreshable: false });
    expect(statuses(trace)).toEqual(["ok", 401, "ok", 403]);
  });

  it("refreshes a superuser session on its own below autoRefreshThreshold [api:sdk.AuthOptions.autoRefreshThreshold]", async () => {
    const { requests } = await equal(async (side) => {
      const pb = side.client();
      await side.call(pb, "authWithPassword", "_superusers", SUPERUSER.email, SUPERUSER.password, { autoRefreshThreshold: 10 * 365 * 86400 });
      side.note((await pb.collection("groups").getList(1, 1, { skipTotal: true, fields: "name" })).items);
    });
    const endpoints = requests.map((request) => /<server>[^ ?]*\/([\w-]+)/.exec(request)?.[1]);
    expect(endpoints).toEqual(["auth-with-password", "auth-refresh", "records"]);
  });

  it("leaves the native stores, client members and token helpers as they are [api:sdk.SerializeOptions.encode] [api:sdk.SerializeOptions.maxAge] [api:sdk.SerializeOptions.domain] [api:sdk.SerializeOptions.path] [api:sdk.SerializeOptions.expires] [api:sdk.SerializeOptions.httpOnly] [api:sdk.SerializeOptions.secure] [api:sdk.SerializeOptions.priority] [api:sdk.SerializeOptions.sameSite] [api:sdk.BaseAuthStore.token] [api:sdk.BaseAuthStore.record] [api:sdk.BaseAuthStore.model] [api:sdk.BaseAuthStore.isValid] [api:sdk.BaseAuthStore.isSuperuser] [api:sdk.BaseAuthStore.isAdmin] [api:sdk.BaseAuthStore.isAuthRecord] [api:sdk.BaseAuthStore.save] [api:sdk.BaseAuthStore.clear] [api:sdk.BaseAuthStore.loadFromCookie] [api:sdk.BaseAuthStore.exportToCookie] [api:sdk.BaseAuthStore.onChange] [api:sdk.AsyncAuthStore.constructor] [api:sdk.AsyncAuthStore.save] [api:sdk.AsyncAuthStore.clear] [api:sdk.LocalAuthStore.constructor] [api:sdk.LocalAuthStore.token] [api:sdk.LocalAuthStore.record] [api:sdk.LocalAuthStore.model] [api:sdk.LocalAuthStore.save] [api:sdk.LocalAuthStore.clear] [api:sdk.AuthRecord] [api:sdk.AuthModel] [api:sdk.OnStoreChangeFunc] [api:sdk.AsyncSaveFunc] [api:sdk.AsyncClearFunc] [api:sdk.getTokenPayload] [api:sdk.isTokenExpired] [api:sdk.Client.authStore] [api:sdk.Client.admins] [api:sdk.Client.autoClearAuthStore] [api:sdk.RecordService.isSuperusers]", async () => {
    const { trace } = await equal(async (side) => {
      const saved: string[] = [];
      const stores = [
        new BaseAuthStore(),
        new LocalAuthStore("pb_query_test"),
        new AsyncAuthStore({
          save: async (payload) => void saved.push(payload === "" ? "" : "saved"),
          clear: async () => void saved.push("cleared"),
          initial: Promise.resolve(""),
        }),
      ];
      for (const store of stores) {
        const pb = side.client(store);
        expect(pb.authStore).toBe(store);
        const changes: unknown[] = [];
        const stop = store.onChange((token, record) => void changes.push([token !== "", record?.email]), true);
        await side.call(pb, "authWithPassword", "accounts", "ann@example.test", PASSWORD);
        const { token, record } = store;
        expect(store.model).toEqual(record);
        side.note([store.isValid, store.isSuperuser, store.isAdmin, store.isAuthRecord, isTokenExpired(token), isTokenExpired(token, 10 * 365 * 86400)]);
        side.note(Object.keys(getTokenPayload(token)).sort());
        const cookie = store.exportToCookie();
        side.note(cookie.replace(/=[^;]*/, "=<cookie>").replace(/Expires=[^;]*/, "Expires=<time>"));
        const options = { encode: () => "value", maxAge: 60, domain: "example.test", path: "/app", expires: new Date(0), httpOnly: true, secure: true, priority: "low", sameSite: "strict" };
        side.note(store.exportToCookie(options, "custom"));
        store.clear();
        side.note([store.token, store.record, store.isValid]);
        store.loadFromCookie(cookie);
        expect(store.token === token).toBe(true);
        expect(store.record).toEqual(record);
        await side.call(pb, "authRefresh", "accounts");
        stop();
        store.save("", null);
        side.note(changes);
        expect(pb.admins).toBe(pb.collection("_superusers"));
        side.note([pb.admins.isSuperusers, pb.collection("accounts").isSuperusers]);
        expect(pb.autoClearAuthStore(true)).toBe(pb);
      }
      await vi.waitFor(() => expect(saved).toHaveLength(5));
      side.note(saved);
      const superuser = side.client();
      await side.call(superuser, "authWithPassword", "_superusers", SUPERUSER.email, SUPERUSER.password);
      side.note([superuser.authStore.isSuperuser, superuser.authStore.isAdmin, superuser.authStore.isAuthRecord]);
    });
    expect(trace[1]).toEqual([true, false, false, true, false, true]);
    expect(trace).toContainEqual(["saved", "cleared", "saved", "saved", "saved"]);
    expect(trace.at(-1)).toEqual([true, true, false]);
  });

  it("refuses a base collection before any request, where native gets an error", async () => {
    const [, side] = sides;
    if (side === undefined) throw new Error("two sides run");
    const pb = side.client();
    const requests = vi.fn(realFetch);
    vi.stubGlobal("fetch", requests);
    expect(() => createAuth(pb).authRefresh(ITEMS as never)).toThrow(PbQueryError);
    expect(requests).not.toHaveBeenCalled();
    await expect(pb.collection("items").authRefresh()).rejects.toBeInstanceOf(ClientResponseError);
  });
});
