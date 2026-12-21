import { describe, expectTypeOf, it } from "vitest";
import {
  createContext, createRecords, createUnsafeRecords, getField, setField,
  type JsvmApp, type JsvmDbApp, type JsvmRecord, type JsvmRecordInput, type JsvmRecordsApp, type JsvmRecordsAppInput, type JsvmWritableRecord, type JsvmWritableRecordInput, type SyncRecords,
} from "../src/jsvm.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

/** core.Model, core.Record and core.App as PocketBase's types.d.ts declares them, reduced to what differs from the public types. */
interface CoreModel {
  tableName(): string;
  pk(): unknown;
  lastSavedPK(): unknown;
  isNew(): boolean;
  markAsNew(): void;
  markAsNotNew(): void;
}
interface CoreRecord extends CoreModel, Omit<JsvmWritableRecord, "expandedOne" | "expandedAll" | "isNew"> {
  expandedOne(name: string): CoreRecord;
  expandedAll(name: string): (CoreRecord | undefined)[];
}
interface CoreApp extends JsvmDbApp, Pick<JsvmRecordsApp, "findCachedCollectionByNameOrId"> {
  findRecordsByFilter(collection: unknown, filter: string, sort: string, limit: number, offset: number, ...params: object[]): (CoreRecord | undefined)[];
  expandRecords(records: (CoreRecord | undefined)[], expands: string[], fetch: (collection: never, ids: string[]) => (CoreRecord | undefined)[]): object;
  findRecordById(collection: unknown, id: string, ...filters: ((query: never) => void)[]): CoreRecord;
  validate(model: CoreModel): void;
  save(model: CoreModel): void;
  delete(model: CoreModel): void;
  isTransactional(): boolean;
}

describe("types of apps and Records", () => {
  it("PocketBase's declarations fit the input types and no public type was widened for them", () => {
    const check = (app: CoreApp, record: CoreRecord) => {
      expectTypeOf(createRecords(app)).toEqualTypeOf<SyncRecords>();
      createContext(app).records.update(POSTS, record, { title: "t" });
      createUnsafeRecords(app).postScan(POSTS, record);
      setField(record, POSTS.title, getField(record, POSTS.title));
      // @ts-expect-error: lists of the public type hold Records only
      const own: JsvmRecord = record;
      // @ts-expect-error: lists of the public type hold Records only
      const ownApp: JsvmRecordsApp = app;
      return [own, ownApp];
    };
    void check;
    expectTypeOf<ReturnType<JsvmRecord["expandedAll"]>>().toEqualTypeOf<ArrayLike<JsvmRecord>>();
    expectTypeOf<ReturnType<JsvmApp["findRecordsByFilter"]>>().toEqualTypeOf<ArrayLike<JsvmRecord>>();
    expectTypeOf<Parameters<JsvmRecordsApp["save"]>>().toEqualTypeOf<[record: JsvmWritableRecord]>();
    expectTypeOf<JsvmRecordsApp>().toExtend<JsvmRecordsAppInput>();
    expectTypeOf<JsvmRecord>().toExtend<JsvmRecordInput>();
    expectTypeOf<JsvmWritableRecord>().toExtend<JsvmWritableRecordInput>();
  });

  it("an application's own app and Record types fit, and code that reads through JsvmApp keeps its Records", () => {
    interface AppRecord extends JsvmWritableRecord {
      readonly id: string;
      email(): string;
    }
    interface App extends JsvmApp {
      findRecordById(collection: string, id: string): AppRecord;
    }
    const check = (app: App, plain: JsvmApp) => {
      const record = app.findRecordById("members", "m1");
      createRecords(app).update(MEMBERS, record, { nickname: record.email() });
      createContext(app).records.delete(MEMBERS, record);
      expectTypeOf(createUnsafeRecords(app).hide(MEMBERS, record, MEMBERS.nickname)).toEqualTypeOf<AppRecord>();
      const records = plain.findRecordsByFilter("posts", "", "", 0, 0, {});
      for (let i = 0; i < records.length; i++) records[i]?.expandedOne("author")?.getString("nickname");
      const [first] = Array.from(records, (found) => found.getString("title"));
      plain.save(plain.findRecordById("posts", first ?? ""));
    };
    void check;
  });

  it("inline test doubles keep the types of their parameters", () => {
    const check = (record: JsvmWritableRecord, loose: JsvmWritableRecord[], db: JsvmDbApp["db"]) => {
      const saved: JsvmWritableRecord[] = [];
      createRecords({
        findRecordsByFilter: (collection, filter, _sort, limit, _offset, params) => {
          expectTypeOf([collection, filter]).toEqualTypeOf<string[]>();
          expectTypeOf(limit).toEqualTypeOf<number>();
          expectTypeOf(params).toEqualTypeOf<Record<string, unknown>>();
          return loose;
        },
        expandRecords: (records, expands) => {
          expectTypeOf(records).toEqualTypeOf<ArrayLike<JsvmRecord>>();
          return expands.length;
        },
        findRecordById: (_collection, id) => (id === "" ? record : loose[0]!),
        findCachedCollectionByNameOrId: (name) => ({ name: name.trim() }),
        validate: (given) => given.set("title", "t"),
        save(given) {
          expectTypeOf(given).toEqualTypeOf<JsvmWritableRecord>();
          given.set("title", given.getString("title"));
          saved.push(given);
        },
        delete: (given) => void saved.splice(saved.indexOf(given), 1),
      });
      createContext({
        db,
        findRecordsByFilter: () => [],
        expandRecords: () => ({}),
        findRecordById: () => record,
        findCachedCollectionByNameOrId: () => ({}),
        save: (given) => void given.set("title", "t"),
        delete: (given) => void saved.push(given),
      });
    };
    void check;
  });

  it("objects that are no app or no Record stay refused", () => {
    const check = (app: CoreApp, record: CoreRecord) => {
      // @ts-expect-error: no app
      createRecords(record);
      // @ts-expect-error: no Record methods
      createContext({ db: app.db });
      // @ts-expect-error: save() takes no name
      createRecords({ ...app, save: (name: string) => void name });
      // @ts-expect-error: no Record
      createRecords(app).save(POSTS, app);
      // @ts-expect-error: a plain object
      createRecords(app).update(POSTS, { id: "a" }, { title: "t" });
      // @ts-expect-error: the title is a text
      setField(record, POSTS.title, 1);
    };
    void check;
  });
});
