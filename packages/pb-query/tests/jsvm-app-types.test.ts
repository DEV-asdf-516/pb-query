import { describe, expectTypeOf, it } from "vitest";
import { createContext, createDbx, createRecordSql, createRecords, type Dbx, type JsvmApp, type JsvmDb, type JsvmDbApp, type JsvmDbx, type JsvmDbxHelpers, type JsvmRecordSqlApp, type JsvmRecordsApp, type JsvmWritableRecord, type RecordConstructor, type SyncRecords } from "../src/jsvm.js";
import { count } from "../src/sql.js";
import { POSTS } from "./record-fixture.js";

declare const dbx: JsvmDbx;

describe("JSVM adapter app types", () => {
  it("accepts a db()-only app in createDbx and rejects it in createRecords", () => {
    // Type-only: never executed.
    const check = (app: { db(): JsvmDb }) => {
      createDbx(app).select(count().as("n")).from(POSTS).fetchOne();
      // @ts-expect-error createRecords needs the Record methods, not only db()
      createRecords(app);
    };
    void check;
  });

  it("takes (app, options?) and rejects the old dbx argument", () => {
    // Type-only: never executed.
    const check = (app: JsvmApp, helpers: Partial<JsvmDbxHelpers>) => {
      createDbx(app);
      createDbx(app, { helpers });
      // @ts-expect-error the second argument is the options, not $dbx
      createDbx(app, dbx);
      // @ts-expect-error an object literal with exp is not the options
      createDbx(app, { exp: () => ({}) });
      // @ts-expect-error there is no third argument
      createDbx(app, dbx, { helpers });
    };
    void check;
  });

  it("types createContext as both adapters of an app that satisfies both, with the helpers of both", () => {
    // Type-only: never executed.
    const check = (e: { app: JsvmApp }, dbOnly: JsvmDbApp, recordsOnly: JsvmRecordsApp, helpers: Partial<JsvmDbxHelpers> & { Record: RecordConstructor }) => {
      const ctx = createContext(e.app, { helpers });
      expectTypeOf(ctx).toEqualTypeOf<{ readonly db: Dbx; readonly records: SyncRecords }>();
      createContext({ ...dbOnly, ...recordsOnly });
      e.app.runInTransaction((txApp) => void createContext(txApp).records.create(POSTS, { title: "t" }));
      // @ts-expect-error the Record adapter needs the Record methods
      createContext(dbOnly);
      // @ts-expect-error the SQL adapter needs db()
      createContext(recordsOnly);
      // @ts-expect-error the second argument is the options, not $dbx
      createContext(e.app, dbx);
    };
    void check;
  });

  it("accepts an app whose Records lack isNew() and ignoreUnchangedFields()", () => {
    type MinimalRecord = Omit<JsvmWritableRecord, "isNew" | "ignoreUnchangedFields">;
    interface MinimalApp extends Omit<JsvmRecordsApp, "findRecordById" | "save" | "delete"> {
      findRecordById(collection: string, id: string): MinimalRecord;
      save(record: MinimalRecord): void;
      delete(record: MinimalRecord): void;
    }
    // Type-only: never executed.
    const check = (app: MinimalApp, record: MinimalRecord) => {
      createRecords(app).update(POSTS, record, { title: "t" });
      createRecords(app).delete(POSTS, record);
    };
    void check;
  });

  it("accepts e.app and a txApp from runInTransaction in every adapter without casts", () => {
    // Type-only: never executed.
    const check = (e: { app: JsvmApp }) => {
      createDbx(e.app);
      createRecords(e.app);
      createRecordSql(e.app, dbx).from(POSTS);
      e.app.runInTransaction((txApp) => {
        createDbx(txApp).deleteFrom(POSTS).where(POSTS.id.eq("x")).execute();
        createRecords(txApp).create(POSTS, { title: "t" });
        createRecordSql(txApp, dbx).from(POSTS).where(POSTS.id.eq("x"));
      });
    };
    void check;
    expectTypeOf<JsvmApp>().toExtend<JsvmDbApp>();
    expectTypeOf<JsvmApp>().toExtend<JsvmRecordsApp>();
    expectTypeOf<JsvmApp>().toExtend<JsvmRecordSqlApp>();
  });
});
