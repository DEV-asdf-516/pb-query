import { describe, expectTypeOf, it } from "vitest";
import { createDbx, createRecordSql, createRecords, type JsvmApp, type JsvmDb, type JsvmDbApp, type JsvmDbx, type JsvmRecordSqlApp, type JsvmRecordsApp } from "../src/jsvm.js";
import { count } from "../src/sql.js";
import { POSTS } from "./record-fixture.js";

declare const dbx: JsvmDbx;

describe("JSVM adapter app types", () => {
  it("accepts a db()-only app in createDbx and rejects it in createRecords", () => {
    // Type-only: never executed.
    const check = (app: { db(): JsvmDb }) => {
      createDbx(app, dbx).select(count().as("n")).from(POSTS).fetchOne();
      // @ts-expect-error createRecords needs the Record methods, not only db()
      createRecords(app);
    };
    void check;
  });

  it("accepts e.app and a txApp from runInTransaction in every adapter without casts", () => {
    // Type-only: never executed.
    const check = (e: { app: JsvmApp }) => {
      createDbx(e.app, dbx);
      createRecords(e.app);
      createRecordSql(e.app, dbx).from(POSTS);
      e.app.runInTransaction((txApp) => {
        createDbx(txApp, dbx).deleteFrom(POSTS).where(POSTS.id.eq("x")).execute();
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
