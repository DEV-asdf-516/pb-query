import { describe, expect, it } from "vitest";
import { PbQueryError, collection, f } from "../src/index.js";
import { path } from "../src/filter.js";
import { createAuthRecords, createCollections, createContext, createRecordSql, createRecords, createUnsafeRecords, type JsvmApp, type JsvmWritableRecord } from "../src/jsvm.js";
import { param } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const STATS = collection("stats", "view", { id: f.text({ required: true }) });

/** A Record and an app that log every call and answer with its name. */
function stub(name = "posts") {
  const calls: unknown[][] = [];
  const log = (member: string) => (...args: unknown[]) => (calls.push([member, ...args]), member);
  const native = new Proxy({}, { get: (_, member: string) => (member === "collection" ? () => ({ name }) : log(member)) }) as JsvmWritableRecord;
  const live = { live: true };
  const app = {
    findCachedCollectionByNameOrId: (own: string) => (calls.push(["findCachedCollectionByNameOrId", own]), live),
    saveNoValidate: log("saveNoValidate"),
    truncateCollection: log("truncateCollection"),
  } as unknown as JsvmApp;
  return { app, calls, native, live, unsafe: createUnsafeRecords(app) };
}
const refused = (run: () => unknown, message: string) => {
  expect(run).toThrow(PbQueryError);
  expect(run).toThrow(message);
};

describe("createUnsafeRecords()", () => {
  it("saveNoValidate passes the same Record on in one call [api:jsvm.App.saveNoValidate]", () => {
    const { calls, native, unsafe } = stub();
    expect(unsafe.saveNoValidate(POSTS, native)).toBeUndefined();
    expect(calls.map(([name]) => name)).toEqual(["saveNoValidate"]);
    expect(calls[0]?.[1]).toBe(native);
  });

  it("truncate makes one cached lookup and one native call on what it returns [api:jsvm.App.truncateCollection]", () => {
    const { calls, live, unsafe } = stub();
    expect(unsafe.truncate(POSTS)).toBeUndefined();
    unsafe.truncate(MEMBERS);
    expect(calls).toEqual([["findCachedCollectionByNameOrId", "posts"], ["truncateCollection", live], ["findCachedCollectionByNameOrId", "members"], ["truncateCollection", live]]);
    expect(calls[1]?.[1]).toBe(live);
  });

  it("truncate and saveNoValidate refuse views and SQL tables before any call and pass native errors on", () => {
    const { calls, native, unsafe } = stub("stats");
    refused(() => unsafe.truncate(STATS as never), "truncate(): stats is a view, which stores no records of its own");
    refused(() => unsafe.saveNoValidate(STATS as never, native), "saveNoValidate(): stats is a view");
    expect(calls).toEqual([]);
    const failure = new Error("the hook refuses");
    const fail = () => {
      throw failure;
    };
    const failing = createUnsafeRecords({ findCachedCollectionByNameOrId: () => ({}), saveNoValidate: fail, truncateCollection: fail });
    expect(() => failing.truncate(POSTS)).toThrow(failure);
    expect(() => failing.saveNoValidate(POSTS, stub().native)).toThrow(failure);
    refused(() => createUnsafeRecords({ findCachedCollectionByNameOrId: () => ({}) }).truncate(POSTS), "truncateCollection()");
  });

  it("reads and sets raw values with one native call each [api:jsvm.Record.getRaw] [api:jsvm.Record.setRaw] [api:jsvm.Record.dbExport] [api:jsvm.Record.fieldsData] [api:jsvm.Record.postScan] [api:field.password.hash]", () => {
    const { app, calls, native, unsafe } = stub();
    expect(unsafe.getRaw(POSTS, native, POSTS.meta)).toBe("getRaw");
    unsafe.setRaw(POSTS, native, POSTS.title, 5);
    expect(unsafe.dbExport(POSTS, native)).toBe("dbExport");
    expect(unsafe.fieldsData(POSTS, native)).toBe("fieldsData");
    unsafe.postScan(POSTS, native);
    expect(calls).toEqual([["getRaw", "meta"], ["setRaw", "title", 5], ["dbExport", app], ["fieldsData"], ["postScan"]]);
    const member = stub("members");
    expect(member.unsafe.passwordHash(MEMBERS, member.native, MEMBERS.password)).toBe("getString");
    expect(member.calls).toEqual([["getString", "password:hash"]]);
  });

  it("changes the visibility of fields by field object [api:jsvm.Record.hide] [api:jsvm.Record.unhide] [api:jsvm.Record.ignoreEmailVisibility] [api:jsvm.Record.withCustomData]", () => {
    const { calls, native, unsafe } = stub("members");
    unsafe.hide(MEMBERS, native, MEMBERS.nickname, MEMBERS.level);
    unsafe.unhide(MEMBERS, native, MEMBERS.email);
    unsafe.ignoreEmailVisibility(MEMBERS, native, true);
    unsafe.withCustomData(MEMBERS, native, false);
    expect(calls).toEqual([["hide", "nickname", "level"], ["unhide", "email"], ["ignoreEmailVisibility", true], ["withCustomData", false]]);
  });

  it("reads and sets the secrets of auth records [api:jsvm.Record.tokenKey] [api:jsvm.Record.setTokenKey] [api:jsvm.Record.refreshTokenKey] [api:jsvm.Record.setRandomPassword]", () => {
    const { calls, native, unsafe } = stub("members");
    expect([unsafe.tokenKey(MEMBERS, native), unsafe.setRandomPassword(MEMBERS, native)]).toEqual(["tokenKey", "setRandomPassword"]);
    unsafe.setTokenKey(MEMBERS, native, "key");
    unsafe.refreshTokenKey(MEMBERS, native);
    expect(calls).toEqual([["tokenKey"], ["setRandomPassword"], ["setTokenKey", "key"], ["refreshTokenKey"]]);
  });

  it("creates every token with its native call [api:jsvm.Record.newAuthToken] [api:jsvm.Record.newStaticAuthToken] [api:jsvm.Record.newVerificationToken] [api:jsvm.Record.newPasswordResetToken] [api:jsvm.Record.newEmailChangeToken] [api:jsvm.Record.newFileToken]", () => {
    const { calls, native, unsafe } = stub("members");
    const tokens = [
      unsafe.newAuthToken(MEMBERS, native),
      unsafe.newStaticAuthToken(MEMBERS, native, 1e9),
      unsafe.newVerificationToken(MEMBERS, native),
      unsafe.newPasswordResetToken(MEMBERS, native),
      unsafe.newEmailChangeToken(MEMBERS, native, "new@x.test"),
      unsafe.newFileToken(MEMBERS, native),
    ];
    expect(calls).toEqual([["newAuthToken"], ["newStaticAuthToken", 1e9], ["newVerificationToken"], ["newPasswordResetToken"], ["newEmailChangeToken", "new@x.test"], ["newFileToken"]]);
    expect(tokens).toEqual(calls.map(([name]) => name));
  });

  it("refuses auth operations on base collections before any call", () => {
    const { calls, native, unsafe } = stub();
    const methods = unsafe as unknown as { readonly [name: string]: (collection: object, record: object, value: unknown) => unknown };
    for (const name of ["ignoreEmailVisibility", "tokenKey", "setTokenKey", "refreshTokenKey", "setRandomPassword", "newAuthToken", "newStaticAuthToken", "newVerificationToken", "newPasswordResetToken", "newEmailChangeToken", "newFileToken"]) {
      refused(() => methods[name]?.(POSTS, native, "x"), `${name}(): posts is a base, not an auth collection`);
    }
    expect(calls).toEqual([]);
  });

  it("refuses plain objects, Records of another collection, foreign fields and slots before any call", () => {
    const { calls, native, unsafe } = stub();
    const plain = { id: "a" } as never;
    refused(() => unsafe.saveNoValidate(POSTS, plain), "saveNoValidate() takes a native Record");
    refused(() => unsafe.saveNoValidate(POSTS, { collection: () => ({ name: "posts" }) } as never), "saveNoValidate() takes a native Record");
    refused(() => unsafe.getRaw(POSTS, plain, POSTS.title), "getRaw() takes native Records");
    refused(() => unsafe.newAuthToken(MEMBERS, plain), "newAuthToken() takes native Records");
    refused(() => unsafe.fieldsData(POSTS, plain), "fieldsData() takes native Records");
    refused(() => unsafe.fieldsData(MEMBERS, native), "the record belongs to posts, not members");
    refused(() => unsafe.saveNoValidate(MEMBERS, native), "the record belongs to posts, not members");
    refused(() => unsafe.tokenKey(MEMBERS, native), "the record belongs to posts, not members");
    refused(() => unsafe.unhide(POSTS, native, POSTS.title, MEMBERS.email as never), "unhide(): members.email is no field of posts");
    refused(() => unsafe.getRaw(POSTS, native, path(POSTS.author, MEMBERS.nickname) as never), "is no field of posts");
    refused(() => unsafe.passwordHash(POSTS, native, POSTS.title as never), "passwordHash(): title is a text field, not a password");
    expect(() => unsafe.setRaw(POSTS, native, POSTS.title, param.text("title"))).toThrow(PbQueryError);
    expect(calls).toEqual([]);
  });

  it("leaves the native members of the app alone and the default factories without a bypass [api:jsvm.App.saveNoValidateWithContext] [api:jsvm.App.unsafeWithoutHooks]", () => {
    const names = ["unsafeWithoutHooks", "saveNoValidateWithContext", "findCachedCollectionByNameOrId", "db"];
    const app = Object.fromEntries(names.map((name) => [name, () => name]));
    const before = { ...app };
    const own = app as unknown as JsvmApp;
    const unsafe = createUnsafeRecords(own);
    const context = createContext(own);
    const defaults = [createRecords(own), context, context.db, context.records, createAuthRecords(own), createCollections(own), createRecordSql(own, {} as never)];
    expect(app).toEqual(before);
    for (const name of names) expect(app[name]).toBe(before[name]);
    expect(Object.keys(unsafe)).not.toContain("unsafeWithoutHooks");
    for (const factory of defaults) expect(Object.keys(factory).filter((key) => key in unsafe)).toEqual([]);
  });
});
