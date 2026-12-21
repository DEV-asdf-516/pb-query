import { describe, expect, it } from "vitest";
import { PbQueryError, alias, collection, collectionIdOf, f, nameOf } from "../src/index.js";
import { createCollections, createContext, createDbx, createRecordSql, createRecords, type JsvmApp, type JsvmDbx } from "../src/jsvm.js";

const POSTS = collection("posts", "base", { id: f.text({ required: true }) }, { id: "pbc_snapshot" });
const STATS = collection("stats", "view", { id: f.text({ required: true }) });
const USERS = collection("users", "auth", { id: f.text({ required: true }) });

/** A Go pointer as the JSVM shows it: an object that equals no string or number. */
const pointer = (value: string | number) => ({ toString: () => String(value), toJSON: () => value });

const field = (type: string, settings: Record<string, unknown>) => ({ ...settings, type: () => type, getName: () => settings.name });
const COMMON = { system: false, hidden: false, presentable: false };

const native = (members: Record<string, unknown> = {}) => ({
  id: "pbc_live",
  name: "posts",
  type: "base",
  system: false,
  fields: [],
  listRule: null,
  viewRule: pointer(""),
  createRule: pointer("@request.auth.id != ''"),
  updateRule: null,
  deleteRule: pointer(""),
  authRule: null,
  manageRule: null,
  mfa: { enabled: false, rule: "" },
  ...members,
});

function stub(found: unknown) {
  const calls: string[] = [];
  const app = {
    findCachedCollectionByNameOrId: (name: string) => {
      calls.push(name);
      return found;
    },
  };
  return { app, calls };
}

describe("createCollections", () => {
  it("reads rules as null, the empty string or text, with one cached lookup per call [api:jsvm.Collection.listRule] [api:jsvm.Collection.viewRule] [api:jsvm.Collection.createRule] [api:jsvm.Collection.updateRule] [api:jsvm.Collection.deleteRule] [api:jsvm.Collection.name] [api:jsvm.Collection.type] [api:jsvm.Collection.fields] [api:jsvm.Collection.system] [api:jsvm.Collection.authRule] [api:jsvm.Collection.manageRule] [api:jsvm.Collection.mfa] [api:jsvm.Collection.id]", () => {
    const { app, calls } = stub(native());
    const collections = createCollections(app);
    expect(calls).toEqual([]);
    expect(Object.isFrozen(collections)).toBe(true);
    expect(collections.rules(POSTS)).toStrictEqual({ listRule: null, viewRule: "", createRule: "@request.auth.id != ''", updateRule: null, deleteRule: "" });
    expect(calls).toEqual(["posts"]);
    expect(collections.get(POSTS)).toStrictEqual({ id: "pbc_live", name: "posts", kind: "base", system: false, fields: [] });
    expect(calls).toEqual(["posts", "posts"]);

    const auth = native({ name: "users", type: "auth", system: true, authRule: pointer("verified = true"), manageRule: pointer(""), mfa: { enabled: true, rule: "level > 0" } });
    expect(createCollections(stub(auth).app).rules(USERS)).toStrictEqual({
      listRule: null,
      viewRule: "",
      createRule: "@request.auth.id != ''",
      updateRule: null,
      deleteRule: "",
      authRule: "verified = true",
      manageRule: "",
      mfaRule: "level > 0",
    });
    expect(createCollections(stub(auth).app).get(USERS)).toMatchObject({ kind: "auth", system: true });
    expect(createCollections(stub(native({ name: "stats", type: "view" })).app).rules(STATS)).toStrictEqual({ listRule: null, viewRule: "" });
  });

  it("looks an alias up by its stored name and keeps no value of its own", () => {
    const live = native();
    const { app, calls } = stub(live);
    const collections = createCollections(app);
    expect(collections.rules(alias(POSTS, "p")).listRule).toBeNull();
    live.listRule = pointer("id != ''") as never;
    expect(collections.rules(POSTS).listRule).toBe("id != ''");
    expect(calls).toEqual(["posts", "posts"]);
  });

  it("reads fields with their ID, help text and settings as plain values [api:schema.autodate.id] [api:schema.bool.id] [api:schema.bool.help] [api:schema.date.id] [api:schema.date.help] [api:schema.editor.id] [api:schema.editor.help] [api:schema.email.id] [api:schema.email.help] [api:schema.file.id] [api:schema.file.help] [api:schema.geoPoint.id] [api:schema.geoPoint.help] [api:schema.json.id] [api:schema.json.help] [api:schema.number.id] [api:schema.number.help] [api:schema.password.id] [api:schema.password.help] [api:schema.relation.id] [api:schema.relation.help] [api:schema.select.id] [api:schema.select.help] [api:schema.text.id] [api:schema.text.help] [api:schema.url.id] [api:schema.url.help]", () => {
    const fields = [
      field("text", { ...COMMON, id: "t1", name: "id", help: "", min: 15, pattern: "^[a-z]+$", required: true, primaryKey: true }),
      field("number", { ...COMMON, id: "n1", name: "score", help: "0 to 10", min: pointer(0), max: null, required: false }),
      field("select", { ...COMMON, id: "s1", name: "status", help: "", values: ["a", "b"], maxSelect: 1, required: false }),
      field("autodate", { ...COMMON, id: "a1", name: "created", onCreate: true, onUpdate: false }),
    ];
    expect(createCollections(stub(native({ fields })).app).get(POSTS).fields).toStrictEqual([
      { ...COMMON, id: "t1", name: "id", kind: "text", help: "", min: 15, pattern: "^[a-z]+$", required: true, primaryKey: true },
      { ...COMMON, id: "n1", name: "score", kind: "number", help: "0 to 10", min: 0, max: null, required: false },
      { ...COMMON, id: "s1", name: "status", kind: "select", help: "", values: ["a", "b"], maxSelect: 1, required: false },
      { ...COMMON, id: "a1", name: "created", kind: "autodate", onCreate: true, onUpdate: false },
    ]);
  });

  it.each(["id", "name", "type", "system", "fields"])("get() refuses a native collection without %s", (name) => {
    expect(() => createCollections(stub(native({ [name]: undefined })).app).get(POSTS)).toThrow(new PbQueryError(`createCollections(): the native collection has no ${name}`));
  });

  it.each(["listRule", "viewRule", "createRule", "updateRule", "deleteRule", "authRule", "manageRule", "mfa"])("rules() refuses a native auth collection without %s", (name) => {
    const { app } = stub(native({ type: "auth", [name]: undefined }));
    expect(() => createCollections(app).rules(USERS)).toThrow(new PbQueryError(`createCollections(): the native collection has no ${name}`));
  });

  it("refuses MFA options without a rule, a field without an ID and a missing collection", () => {
    expect(() => createCollections(stub(native({ type: "auth", mfa: {} })).app).rules(USERS)).toThrow(PbQueryError);
    expect(() => createCollections(stub(native({ fields: [field("text", { name: "x" })] })).app).get(POSTS)).toThrow(PbQueryError);
    expect(() => createCollections(stub(null).app).rules(POSTS)).toThrow(PbQueryError);
  });

  it("refuses auth rules of a collection that is no live auth collection", () => {
    expect(() => createCollections(stub(native()).app).rules(USERS)).toThrow(/users is declared as an auth collection/);
  });

  it("passes a native error on unchanged", () => {
    const failure = new Error("sql: no rows in result set");
    const app = {
      findCachedCollectionByNameOrId: () => {
        throw failure;
      },
    };
    for (const read of [() => createCollections(app).get(POSTS), () => createCollections(app).rules(POSTS)]) expect(read).toThrow(failure);
  });
});

describe("native collection members", () => {
  it("stay the caller's own after every factory, which calls none of them [api:jsvm.App.collectionQuery] [api:jsvm.App.findAllCollections] [api:jsvm.App.findCollectionByNameOrId] [api:jsvm.App.findCachedCollectionByNameOrId] [api:jsvm.App.findCollectionReferences] [api:jsvm.App.findCachedCollectionReferences] [api:jsvm.Collection.tableName] [api:jsvm.Collection.baseFilesPath] [api:jsvm.Collection.isBase] [api:jsvm.Collection.isAuth] [api:jsvm.Collection.isView] [api:jsvm.Collection.created] [api:jsvm.Collection.updated] [api:jsvm.collection-argument.name] [api:jsvm.collection-argument.id] [api:jsvm.collection-argument.model]", () => {
    const calls: unknown[][] = [];
    const log = (name: string) => (...args: unknown[]) => {
      calls.push([name, ...args]);
      return name;
    };
    const names = ["collectionQuery", "findAllCollections", "findCachedCollectionByNameOrId", "findCachedCollectionReferences", "findCollectionByNameOrId", "findCollectionReferences"];
    const members = Object.fromEntries([...names, "countRecords"].map((name) => [name, log(name)]));
    const model = Object.freeze({ created: "c", updated: "u", ...Object.fromEntries(["tableName", "baseFilesPath", "isBase", "isAuth", "isView"].map((name) => [name, log(name)])) });
    const app = Object.freeze({ ...members });
    const jsvmApp = app as unknown as JsvmApp;
    createCollections(jsvmApp);
    createContext(jsvmApp);
    createDbx(jsvmApp);
    createRecords(jsvmApp);
    createRecordSql(jsvmApp, {} as JsvmDbx);
    expect(calls).toEqual([]);
    expect(app).toEqual(members);
    for (const argument of [nameOf(POSTS), collectionIdOf(POSTS), model]) app.countRecords?.(argument);
    expect(calls).toEqual([["countRecords", "posts"], ["countRecords", "pbc_snapshot"], ["countRecords", model]]);
  });
});
