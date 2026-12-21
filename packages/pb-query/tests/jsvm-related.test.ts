import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PbQueryError, collection, f } from "../src/index.js";
import { compileRule, eq, path, request, via } from "../src/filter.js";
import { createAuthRecords, createContext, createRecords, type JsvmApp, type JsvmRequestInfo, type JsvmWritableRecord } from "../src/jsvm.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const COMMENTS = collection("comments", "base", { id: f.text({ required: true }), post: f.relation<{ id: string }, "posts">("posts") });
const EXTERNAL_AUTHS = collection("_externalAuths", "base", { provider: f.text({ required: true }) });

const record = (name: string | undefined) => ({ collection: () => (name === undefined ? undefined : { name }), set: () => undefined }) as unknown as JsvmWritableRecord;
const info = { context: "default", method: "GET" } as unknown as JsvmRequestInfo;

/** An app that logs every call and answers with results. */
function stub(results: { readonly [name: string]: unknown } = {}) {
  const calls: unknown[][] = [];
  const app = new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => (calls.push([name, ...args]), results[name]) }) as JsvmApp;
  return { app, calls, records: createRecords(app), auth: createAuthRecords(app) };
}

const refused = (run: () => unknown, message: string) => {
  expect(run).toThrow(PbQueryError);
  expect(run).toThrow(message);
};

beforeEach(() => void vi.stubGlobal("$dbx", { exp: (sql: string, params: object) => ({ sql, params }) }));
afterEach(() => void vi.unstubAllGlobals());

describe("related data of native Records", () => {
  it("expand makes one native call with the relation paths and returns its map of failed paths [api:jsvm.App.expandRecord] [api:jsvm.App.expandRecords] [api:jsvm.expandRecords.failed]", () => {
    const failed = { author: { error: () => "no" } };
    const { calls, records } = stub({ expandRecord: failed, expandRecords: failed });
    const post = record("posts");
    const list = [post, record("posts")];
    expect(records.expand(POSTS, post, [POSTS.author, path(POSTS.editors, via(POSTS.author)), via(COMMENTS.post)])).toBe(failed);
    expect(records.expand(POSTS, list, [POSTS.author])).toBe(failed);
    records.expand(POSTS, [], [POSTS.author]);
    expect(calls).toEqual([
      ["expandRecord", post, ["author", "editors.posts_via_author", "comments_via_post"], null],
      ["expandRecords", list, ["author"], null],
      ["expandRecords", [], ["author"], null],
    ]);
    expect(calls[1]?.[1]).toBe(list);
  });

  it("expand passes the fetch function on as it is [api:jsvm.expandRecords.fetch]", () => {
    const { calls, records } = stub();
    const fetch = () => [];
    records.expand(POSTS, record("posts"), [POSTS.author], { fetch });
    records.expand(POSTS, [record("posts")], [POSTS.author], { fetch });
    expect(calls.map((call) => call[3])).toEqual([fetch, fetch]);
  });

  it("expand reads the collection of the first record of a list only", () => {
    const { records } = stub();
    const native = vi.fn(() => ({ name: "posts" }));
    const post = { collection: native } as unknown as JsvmWritableRecord;
    records.expand(POSTS, [post, post, post], [POSTS.author]);
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("canAccess passes rule values on untouched, compiles conditions and returns the native decision [api:jsvm.App.canAccessRecord] [api:jsvm.canAccessRecord.null] [api:jsvm.canAccessRecord.superuser]", () => {
    for (const decision of [true, false]) {
      const { calls, records } = stub({ canAccessRecord: decision });
      const post = record("posts");
      // What the JSVM gives for a rule of a native collection: an object that equals no string.
      const native = Object("published = true") as string;
      const condition = eq(POSTS.author, request.auth.id);
      for (const rule of [null, "", "published = true", native, condition]) expect(records.canAccess(post, info, rule)).toBe(decision);
      expect(calls.map((call) => call.slice(0, 3))).toEqual(Array(5).fill(["canAccessRecord", post, info]));
      expect(calls.map((call) => call[3])).toEqual([null, "", "published = true", native, "author = @request.auth.id"]);
      expect(calls[3]?.[3]).toBe(native);
      expect(calls[4]?.[3]).toBe(compileRule(POSTS, "view", condition));
    }
  });

  it("findByEmail passes the collection name and the email [api:jsvm.App.findAuthRecordByEmail]", () => {
    const member = record("members");
    const { calls, records } = stub({ findAuthRecordByEmail: member });
    expect(records.findByEmail(MEMBERS, "a@x.test")).toBe(member);
    expect(calls).toEqual([["findAuthRecordByEmail", "members", "a@x.test"]]);
  });

  it("findByEmail and findByToken refuse other than auth collections before any call [api:jsvm.findAuthRecordByEmail.refused-base]", () => {
    const { calls, records } = stub();
    refused(() => records.findByEmail(POSTS as never, "a@x.test"), "findByEmail(): posts is a base, not an auth collection");
    refused(() => records.findByToken(POSTS as never, "token"), "findByToken(): posts is a base, not an auth collection");
    expect(calls).toEqual([]);
  });

  it("findByToken passes the token and the accepted types and refuses a record of another collection [api:jsvm.App.findAuthRecordByToken] [api:jsvm.findAuthRecordByToken.auth] [api:jsvm.findAuthRecordByToken.file] [api:jsvm.findAuthRecordByToken.verification] [api:jsvm.findAuthRecordByToken.passwordReset] [api:jsvm.findAuthRecordByToken.emailChange]", () => {
    const member = record("members");
    const { calls, records } = stub({ findAuthRecordByToken: member });
    expect(records.findByToken(MEMBERS, "token")).toBe(member);
    for (const type of ["auth", "file", "verification", "passwordReset", "emailChange"] as const) records.findByToken(MEMBERS, "token", type);
    records.findByToken(MEMBERS, "token", "auth", "file");
    expect(calls.map(([, , ...types]) => types)).toEqual([[], ["auth"], ["file"], ["verification"], ["passwordReset"], ["emailChange"], ["auth", "file"]]);
    refused(() => stub({ findAuthRecordByToken: record("admins") }).records.findByToken(MEMBERS, "token"), "findByToken(): the record belongs to admins, not members");
  });

  it("refuse plain and partial objects and Records of no or another collection before any call", () => {
    const { calls, records, auth } = stub();
    const partial = Object.freeze({ id: "a" }) as never;
    refused(() => records.expand(POSTS, partial, [POSTS.author]), "expand() takes native Records, not plain or partial ones");
    refused(() => records.expand(POSTS, [record("posts"), partial], [POSTS.author]), "expand() takes native Records");
    refused(() => records.expand(POSTS, null as never, [POSTS.author]), "expand() takes native Records");
    refused(() => records.expand(POSTS, record("members"), [POSTS.author]), "expand(): the record belongs to members, not posts");
    refused(() => records.expand(POSTS, [record(undefined)], [POSTS.author]), "expand(): the record has no collection");
    refused(() => records.canAccess(partial, info, ""), "canAccess() takes native Records");
    refused(() => records.canAccess(record(undefined), info, null), "canAccess(): the record has no collection");
    refused(() => records.canAccess(record("posts"), info, MEMBERS.level.gt(1)), "members");
    refused(() => auth.findAllMFAsByRecord(MEMBERS, partial), "findAllMFAsByRecord() takes native Records");
    refused(() => auth.deleteAllMFAsByRecord(MEMBERS, record("posts")), "deleteAllMFAsByRecord(): the record belongs to posts, not members");
    refused(() => auth.findAllMFAsByRecord(POSTS as never, record("posts")), "posts is a base, not an auth collection");
    refused(() => auth.findAllMFAsByCollection(POSTS as never), "posts is a base, not an auth collection");
    refused(() => auth.findAuthOriginByRecordAndFingerprint(MEMBERS, record("posts"), "x"), "the record belongs to posts, not members");
    expect(calls).toEqual([]);
  });

  it("names the missing native method of an app and passes native errors on", () => {
    refused(() => createAuthRecords({ findCachedCollectionByNameOrId: () => undefined }).deleteExpiredMFAs(), "deleteExpiredMFAs()");
    const failure = new Error("sql: no rows in result set");
    const fail = () => {
      throw failure;
    };
    const app = { findAuthRecordByEmail: fail, canAccessRecord: fail, findMFAById: fail, deleteAllMFAsByRecord: fail } as unknown as JsvmApp;
    expect(() => createRecords(app).findByEmail(MEMBERS, "a")).toThrow(failure);
    expect(() => createRecords(app).canAccess(record("posts"), info, "x")).toThrow(failure);
    expect(() => createAuthRecords(app).findMFAById("a")).toThrow(failure);
    expect(() => createAuthRecords(app).deleteAllMFAsByRecord(MEMBERS, record("members"))).toThrow(failure);
  });

  it("createContext has no auth records", () => {
    expect(Object.keys(createContext(stub().app))).toEqual(["db", "records"]);
  });
});

describe("createAuthRecords()", () => {
  const member = record("members");
  const live = { id: "live" };
  const models = [{ id: "new" }, { id: "old" }];

  it("reads and deletes external auths with the native calls [api:jsvm.App.findAllExternalAuthsByRecord] [api:jsvm.App.findAllExternalAuthsByCollection] [api:jsvm.App.findFirstExternalAuthByExpr] [api:jsvm.App.deleteAllExternalAuthsByRecord]", () => {
    const { calls, auth } = stub({ findCachedCollectionByNameOrId: live, findAllExternalAuthsByRecord: models, findAllExternalAuthsByCollection: models, findFirstExternalAuthByExpr: models[0] });
    const found = auth.findAllExternalAuthsByRecord(MEMBERS, member);
    expect(found).toEqual(models);
    expect(found[0]).toBe(models[0]);
    expect(auth.findAllExternalAuthsByCollection(MEMBERS)).toEqual(models);
    expect(auth.findFirstExternalAuthByExpr(EXTERNAL_AUTHS.provider.eq("google"))).toBe(models[0]);
    expect(auth.deleteAllExternalAuthsByRecord(MEMBERS, member)).toBeUndefined();
    expect(calls).toEqual([
      ["findAllExternalAuthsByRecord", member],
      ["findCachedCollectionByNameOrId", "members"],
      ["findAllExternalAuthsByCollection", live],
      ["findFirstExternalAuthByExpr", { sql: "[[_externalAuths.provider]] = {:f0_p0}", params: { f0_p0: "google" } }],
      ["deleteAllExternalAuthsByRecord", member],
    ]);
  });

  it("reads and deletes MFAs and OTPs with the native calls [api:jsvm.App.findAllMFAsByRecord] [api:jsvm.App.findAllMFAsByCollection] [api:jsvm.App.findMFAById] [api:jsvm.App.deleteAllMFAsByRecord] [api:jsvm.App.deleteExpiredMFAs] [api:jsvm.App.findAllOTPsByRecord] [api:jsvm.App.findAllOTPsByCollection] [api:jsvm.App.findOTPById] [api:jsvm.App.deleteAllOTPsByRecord] [api:jsvm.App.deleteExpiredOTPs]", () => {
    const { calls, auth } = stub({ findCachedCollectionByNameOrId: live, findAllMFAsByRecord: models, findAllMFAsByCollection: models, findMFAById: models[0], findAllOTPsByRecord: models, findAllOTPsByCollection: models, findOTPById: models[1] });
    expect([auth.findAllMFAsByRecord(MEMBERS, member), auth.findAllMFAsByCollection(MEMBERS), auth.findAllOTPsByRecord(MEMBERS, member), auth.findAllOTPsByCollection(MEMBERS)]).toEqual(Array(4).fill(models));
    expect([auth.findMFAById("m"), auth.findOTPById("o")]).toEqual(models);
    auth.deleteAllMFAsByRecord(MEMBERS, member);
    auth.deleteAllOTPsByRecord(MEMBERS, member);
    auth.deleteExpiredMFAs();
    auth.deleteExpiredOTPs();
    expect(calls).toEqual([
      ["findAllMFAsByRecord", member],
      ["findCachedCollectionByNameOrId", "members"],
      ["findAllMFAsByCollection", live],
      ["findAllOTPsByRecord", member],
      ["findCachedCollectionByNameOrId", "members"],
      ["findAllOTPsByCollection", live],
      ["findMFAById", "m"],
      ["findOTPById", "o"],
      ["deleteAllMFAsByRecord", member],
      ["deleteAllOTPsByRecord", member],
      ["deleteExpiredMFAs"],
      ["deleteExpiredOTPs"],
    ]);
  });

  it("reads and deletes auth origins with the native calls [api:jsvm.App.findAllAuthOriginsByRecord] [api:jsvm.App.findAllAuthOriginsByCollection] [api:jsvm.App.findAuthOriginById] [api:jsvm.App.findAuthOriginByRecordAndFingerprint] [api:jsvm.App.deleteAllAuthOriginsByRecord]", () => {
    const { calls, auth } = stub({ findCachedCollectionByNameOrId: live, findAllAuthOriginsByRecord: models, findAllAuthOriginsByCollection: models, findAuthOriginById: models[0], findAuthOriginByRecordAndFingerprint: models[1] });
    expect([auth.findAllAuthOriginsByRecord(MEMBERS, member), auth.findAllAuthOriginsByCollection(MEMBERS)]).toEqual([models, models]);
    expect([auth.findAuthOriginById("a"), auth.findAuthOriginByRecordAndFingerprint(MEMBERS, member, "print")]).toEqual(models);
    auth.deleteAllAuthOriginsByRecord(MEMBERS, member);
    expect(calls).toEqual([
      ["findAllAuthOriginsByRecord", member],
      ["findCachedCollectionByNameOrId", "members"],
      ["findAllAuthOriginsByCollection", live],
      ["findAuthOriginById", "a"],
      ["findAuthOriginByRecordAndFingerprint", member, "print"],
      ["deleteAllAuthOriginsByRecord", member],
    ]);
  });

  it("returns the native models themselves with all their members [api:jsvm.ExternalAuth.preValidate] [api:jsvm.ExternalAuth.proxyRecord] [api:jsvm.ExternalAuth.setProxyRecord] [api:jsvm.ExternalAuth.collectionRef] [api:jsvm.ExternalAuth.setCollectionRef] [api:jsvm.ExternalAuth.recordRef] [api:jsvm.ExternalAuth.setRecordRef] [api:jsvm.ExternalAuth.provider] [api:jsvm.ExternalAuth.setProvider] [api:jsvm.ExternalAuth.providerId] [api:jsvm.ExternalAuth.setProviderId] [api:jsvm.ExternalAuth.created] [api:jsvm.ExternalAuth.updated] [api:jsvm.MFA.preValidate] [api:jsvm.MFA.proxyRecord] [api:jsvm.MFA.setProxyRecord] [api:jsvm.MFA.collectionRef] [api:jsvm.MFA.setCollectionRef] [api:jsvm.MFA.recordRef] [api:jsvm.MFA.setRecordRef] [api:jsvm.MFA.method] [api:jsvm.MFA.setMethod] [api:jsvm.MFA.created] [api:jsvm.MFA.updated] [api:jsvm.MFA.hasExpired] [api:jsvm.OTP.preValidate] [api:jsvm.OTP.proxyRecord] [api:jsvm.OTP.setProxyRecord] [api:jsvm.OTP.collectionRef] [api:jsvm.OTP.setCollectionRef] [api:jsvm.OTP.recordRef] [api:jsvm.OTP.setRecordRef] [api:jsvm.OTP.sentTo] [api:jsvm.OTP.setSentTo] [api:jsvm.OTP.created] [api:jsvm.OTP.updated] [api:jsvm.OTP.hasExpired] [api:jsvm.AuthOrigin.preValidate] [api:jsvm.AuthOrigin.proxyRecord] [api:jsvm.AuthOrigin.setProxyRecord] [api:jsvm.AuthOrigin.collectionRef] [api:jsvm.AuthOrigin.setCollectionRef] [api:jsvm.AuthOrigin.recordRef] [api:jsvm.AuthOrigin.setRecordRef] [api:jsvm.AuthOrigin.fingerprint] [api:jsvm.AuthOrigin.setFingerprint] [api:jsvm.AuthOrigin.created] [api:jsvm.AuthOrigin.updated]", () => {
    const model = record("_mfas");
    const { auth } = stub({ findFirstExternalAuthByExpr: model, findMFAById: model, findOTPById: model, findAuthOriginById: model });
    for (const found of [auth.findFirstExternalAuthByExpr(EXTERNAL_AUTHS.provider.ne("")), auth.findMFAById("a"), auth.findOTPById("a"), auth.findAuthOriginById("a")]) expect(found).toBe(model);
  });
});
