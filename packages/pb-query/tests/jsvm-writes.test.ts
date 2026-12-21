import { describe, expect, it } from "vitest";
import { PbQueryError, collection, f, table } from "../src/index.js";
import { createCollections, createContext, createDbx, createRecordSql, createRecords, type JsvmApp, type JsvmDbx, type JsvmRecordsApp, type JsvmWritableRecord, type RecordConstructor } from "../src/jsvm.js";

const POSTS = collection("posts", "base", { id: f.text({ required: true }), title: f.text(), score: f.number(), tags: f.select(["a", "b"], { multi: true }) });
const STATS = collection("stats", "view", { id: f.text({ required: true }) });
const TOTALS = table("totals", { id: f.text() });

type Call = unknown[];

/** An app and Records that list their calls; tx() gives another app with its own list. */
function stub() {
  const open = () => {
    const calls: Call[] = [];
    const called = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
    const app = {
      findRecordById: called("findRecordById"),
      findCachedCollectionByNameOrId: (name: string) => ({ name }),
      validate: called("validate"),
      save: called("save"),
      delete: called("delete"),
    } as unknown as JsvmApp;
    return { app, calls };
  };
  const own: Call[] = [];
  const record = (name: string | null, isNew: boolean, members: object = {}): JsvmWritableRecord =>
    ({
      collection: () => (name === null ? null : { id: `id_${name}`, name, fields: [] }),
      isNew: () => isNew,
      set: (...args: unknown[]) => void own.push(["set", ...args]),
      ignoreUnchangedFields: (state: boolean) => void own.push(["ignoreUnchangedFields", state]),
      ...members,
    }) as unknown as JsvmWritableRecord;
  const built: unknown[] = [];
  const created = record("posts", true);
  const Record = function (native: unknown) {
    built.push(native);
    return created;
  } as unknown as RecordConstructor;
  const { app, calls } = open();
  return { app, calls, own, record, created, built, open, records: createRecords(app, { helpers: { Record } }) };
}

describe("build(), load(), validate() and save()", () => {
  it("build makes a new Record of the live collection, sets the data and saves nothing", () => {
    const { calls, own, created, built, records } = stub();
    expect(records.build(POSTS, { "score+": 1, title: "t", tags: undefined as never })).toBe(created);
    expect(built).toEqual([{ name: "posts" }]);
    expect(own).toEqual([["set", "title", "t"], ["set", "score+", 1]]);
    expect(calls).toEqual([]);
  });

  it("validate and save pass the same Record to the app without a find [api:jsvm.App.validate] [api:jsvm.App.save]", () => {
    const { calls, own, record, records } = stub();
    for (const isNew of [true, false]) {
      const target = record("posts", isNew);
      calls.length = own.length = 0;
      expect(records.validate(POSTS, target)).toBeUndefined();
      expect(records.save(POSTS, target)).toBeUndefined();
      expect(calls.map(([name]) => name)).toEqual(["validate", "save"]);
      for (const [, given] of calls) expect(given).toBe(target);
      // A plain native save: the Record is left as the caller set it.
      expect(own).toEqual([]);
    }
  });

  it("saves as app.save does, inside and outside transactions, without asking for one or refreshing the Record", () => {
    const { own, record, created, app } = stub();
    const failure = new Error("title: cannot be blank");
    const scanned = { postScan: () => void own.push(["postScan"]) };
    const Record = function () {
      return Object.assign(created, scanned);
    } as unknown as RecordConstructor;
    const outcome = (members: object, write: (records: ReturnType<typeof createRecords>, target: JsvmWritableRecord) => unknown) => {
      own.length = 0;
      const asked: string[] = [];
      const target = record("posts", false, scanned);
      const { isTransactional, ...rest } = members as { isTransactional?: boolean };
      const ownApp = {
        ...app,
        findRecordById: () => target,
        save: () => void own.push(["save"]),
        ...(isTransactional === undefined ? {} : { isTransactional: () => (asked.push("asked"), isTransactional) }),
        ...rest,
      } as JsvmApp;
      try {
        write(createRecords(ownApp, { helpers: { Record } }), target);
      } catch (error) {
        expect(error).toBe(failure);
      }
      return { asked: asked.length, calls: own.map(([name]) => name).filter((name) => name === "save" || name === "postScan") };
    };
    const plain = { asked: 0, calls: ["save"] };
    const outside = { isTransactional: false };
    const kept: Parameters<typeof outcome>[1][] = [
      (records, target) => records.save(POSTS, target),
      (records, target) => records.update(POSTS, target, {}, { returning: "none" }),
      (records) => records.update(POSTS, "p1", {}, { returning: "native" }),
      (records) => records.create(POSTS, {}, { returning: "native" }),
    ];
    for (const write of kept) {
      expect(outcome(outside, write)).toEqual(plain);
      expect(outcome({ isTransactional: true }, write)).toEqual(plain);
      expect(outcome({}, write)).toEqual(plain);
    }
    expect(outcome(outside, (records) => records.update(POSTS, "p1", {}, { returning: "none" }))).toEqual({ asked: 0, calls: ["save"] });
    expect(outcome(outside, (records) => records.create(POSTS, {}, { returning: "none" }))).toEqual({ asked: 0, calls: ["save"] });
    const fail = () => {
      throw failure;
    };
    expect(outcome({ ...outside, save: fail }, (records, target) => records.save(POSTS, target))).toEqual({ asked: 0, calls: [] });
  });

  it("load uses one native load() for fields and ordered set() calls for modifiers", () => {
    const { calls, own, record, records } = stub();
    const target = record("posts", false, { load: (data: object) => void own.push(["load", data]) });
    records.load(POSTS, target, { title: "t", score: undefined as never });
    expect(own).toEqual([["load", { title: "t" }]]);
    expect(Object.keys(own[0]?.[1] as object)).toEqual(["title"]);
    own.length = 0;
    records.load(POSTS, target, { "tags+": "b", tags: ["a"] });
    expect(own).toEqual([["set", "tags", ["a"]], ["set", "tags+", "b"]]);
    own.length = 0;
    records.load(POSTS, record("posts", true), { title: "t" });
    expect(own).toEqual([["set", "title", "t"]]);
    expect(calls).toEqual([]);
  });

  it("refuse everything but native Records of the writable collection before any call", () => {
    const { calls, own, record, records } = stub();
    const targets: [unknown, string][] = [
      [record("members", false), "belongs to members, not posts"],
      [record(null, true), "no collection"],
      [{ id: "p1", title: "a" }, "partial records cannot be"],
      [Object.freeze({ id: "p1" }), "partial records cannot be"],
      ["p1", "takes a native Record"],
      [null, "takes a native Record"],
    ];
    for (const [target, message] of targets) {
      for (const write of [() => records.load(POSTS, target as never, { title: "x" }), () => records.validate(POSTS, target as never), () => records.save(POSTS, target as never)]) {
        expect(write).toThrow(PbQueryError);
        expect(write).toThrow(message);
      }
    }
    for (const [target, kind] of [[STATS, "view"], [TOTALS, "table"]] as const) {
      const row = record(kind === "view" ? "stats" : "totals", false);
      expect(() => records.create(target as never, {} as never)).toThrow(`${kind} records cannot be created`);
      expect(() => records.build(target as never, {} as never)).toThrow(`${kind} records cannot be built`);
      expect(() => records.load(target as never, row, {} as never)).toThrow(`${kind} records cannot be loaded`);
      expect(() => records.validate(target as never, row)).toThrow(`${kind} records cannot be validated`);
      expect(() => records.save(target as never, row)).toThrow(`${kind} records cannot be saved`);
    }
    expect([...calls, ...own]).toEqual([]);
  });

  it("pass native errors on and need validate() only where it is called", () => {
    const { app, record } = stub();
    const failure = new Error("title: cannot be blank");
    const fail = () => {
      throw failure;
    };
    const records = createRecords({ ...app, validate: fail, save: fail } as JsvmApp);
    expect(() => records.validate(POSTS, record("posts", true))).toThrow(failure);
    expect(() => records.save(POSTS, record("posts", true))).toThrow(failure);
    const minimal = createRecords({ save: app.save } as unknown as JsvmRecordsApp);
    minimal.save(POSTS, record("posts", true));
    expect(() => minimal.validate(POSTS, record("posts", true))).toThrow("validate()");
  });
});

describe("transactions", () => {
  it("bind each adapter to the app it was created from, and none opens a transaction [api:jsvm.App.runInTransaction] [api:jsvm.runInTransaction.commit] [api:jsvm.runInTransaction.nested] [api:jsvm.runInTransaction.rollback] [api:jsvm.App.isTransactional] [api:jsvm.App.delete]", () => {
    const { app, calls, record, open } = stub();
    const tx = open();
    const started: string[] = [];
    const nested = { ...tx.app, isTransactional: () => true, runInTransaction: (fn: (txApp: JsvmApp) => void) => (started.push("inner"), fn(nested)) } as JsvmApp;
    const outer = { ...app, isTransactional: () => false, runInTransaction: (fn: (txApp: JsvmApp) => void) => (started.push("outer"), fn(nested)) } as JsvmApp;
    const outside = createRecords(outer);
    const target = record("posts", false);
    const failure = new Error("roll back");
    const run = () =>
      outer.runInTransaction((txApp) => {
        createRecords(txApp).save(POSTS, target);
        txApp.runInTransaction((inner) => createRecords(inner).delete(POSTS, target));
        expect([outer.isTransactional(), txApp.isTransactional()]).toEqual([false, true]);
        throw failure;
      });
    expect(run).toThrow(failure);
    expect(tx.calls).toEqual([["save", target], ["delete", target]]);
    expect(calls).toEqual([]);
    outside.validate(POSTS, target);
    expect(calls).toEqual([["validate", target]]);
    expect(started).toEqual(["outer", "inner"]);
  });

  it("leave the native members of the app alone after every factory [api:jsvm.App.concurrentDB] [api:jsvm.App.nonconcurrentDB] [api:jsvm.App.modelQuery] [api:jsvm.App.txInfo] [api:jsvm.App.saveWithContext] [api:jsvm.App.deleteWithContext] [api:jsvm.App.validateWithContext]", () => {
    const calls: string[] = [];
    const names = ["concurrentDB", "nonconcurrentDB", "modelQuery", "txInfo", "saveWithContext", "deleteWithContext", "validateWithContext", "db", "runInTransaction", "isTransactional"];
    const members = Object.fromEntries(names.map((name) => [name, () => void calls.push(name)]));
    const app = Object.freeze({ ...members }) as unknown as JsvmApp;
    createCollections(app);
    createContext(app);
    createRecords(app);
    createRecordSql(app, {} as JsvmDbx);
    expect(calls).toEqual([]);
    expect(app).toEqual(members);
  });

  it("createDbx runs on db() of its app [api:jsvm.App.db]", () => {
    const texts: string[] = [];
    const query = { bind: () => query, all: () => undefined };
    const app = { db: () => ({ newQuery: (sql: string) => (texts.push(sql), query) }) } as never;
    const helpers = { DynamicModel: function () {} as never, arrayOf: () => [], nullString: () => ({}), nullInt: () => ({}), nullFloat: () => ({}), nullBool: () => ({}) };
    expect(createDbx(app, { helpers }).select(POSTS.title).from(POSTS).fetch()).toEqual([]);
    expect(texts).toHaveLength(1);
  });
});
