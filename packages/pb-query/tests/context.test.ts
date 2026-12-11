import { describe, expect, it } from "vitest";
import { PbQueryError } from "../src/index.js";
import { createContext, type JsvmApp, type JsvmDbxHelpers, type RecordConstructor } from "../src/jsvm.js";
import { POSTS } from "./record-fixture.js";

type Model = Record<string, unknown>;

/** An app that answers every select with one row naming it and logs what it is asked to do. */
function stub(name: string) {
  const calls: string[] = [];
  const app = {
    db: () => {
      calls.push("db");
      const query = {
        bind: () => query,
        all: (rows: Model[]) => void rows.push({ id: name }),
        execute: () => void calls.push("execute"),
      };
      return { newQuery: () => query };
    },
    findRecordsByFilter: () => {
      calls.push("findRecordsByFilter");
      return [];
    },
    findCachedCollectionByNameOrId: () => name,
    save: (record: { collection: unknown }) => void calls.push(`save ${String(record.collection)}`),
  } as unknown as JsvmApp;
  return { app, calls };
}

const helpers = {
  DynamicModel: function (this: Model, shape: Model) {
    Object.assign(this, shape);
  },
  arrayOf: () => [],
  nullString: () => ({}),
  nullInt: () => ({}),
  nullFloat: () => ({}),
  nullBool: () => ({}),
  Record: class {
    constructor(readonly collection: unknown) {}
    set() {}
  },
} as unknown as JsvmDbxHelpers & { Record: RecordConstructor };

describe("createContext", () => {
  it("asks the app for nothing until a query runs and returns a frozen pair of new adapters", () => {
    const { app, calls } = stub("a");
    const ctx = createContext(app, { helpers });
    expect(calls).toEqual([]);
    expect(Object.keys(ctx)).toEqual(["db", "records"]);
    expect(Object.isFrozen(ctx)).toBe(true);
    const other = createContext(app, { helpers });
    expect(other.db).not.toBe(ctx.db);
    expect(other.records).not.toBe(ctx.records);
  });

  it("keeps the SQL and Record calls of interleaved contexts on their own apps", () => {
    const a = stub("a");
    const b = stub("b");
    const first = createContext(a.app, { helpers });
    const second = createContext(b.app, { helpers });
    const pending = first.db.select(POSTS.id).from(POSTS);

    expect(second.db.select(POSTS.id).from(POSTS).fetch()).toEqual([{ id: "b" }]);
    second.records.create(POSTS, { title: "t" }, { returning: "none" });
    expect(a.calls).toEqual([]);

    expect(pending.fetch()).toEqual([{ id: "a" }]);
    first.db.deleteFrom(POSTS).where(POSTS.id.eq("x")).execute();
    first.records.from(POSTS).fetchFirst();
    expect(a.calls).toEqual(["db", "db", "execute", "findRecordsByFilter"]);
    expect(b.calls).toEqual(["db", "save b"]);
  });

  it("looks for the JSVM globals of either adapter only when a call needs them", () => {
    const { app } = stub("a");
    const { db, records } = createContext(app);
    expect(() => db.select(POSTS.id).from(POSTS).fetch()).toThrow(PbQueryError);
    expect(() => records.create(POSTS, { title: "t" })).toThrow(PbQueryError);
  });
});
