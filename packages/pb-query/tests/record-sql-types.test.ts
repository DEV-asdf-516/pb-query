import { describe, expectTypeOf, it } from "vitest";
import { createRecordSql, dbxExp, type JsvmApp, type JsvmDbx, type JsvmRecordSqlApp, type NativeRecord } from "../src/jsvm.js";
import { exists, neg, select } from "../src/sql.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp & JsvmRecordSqlApp;
declare const dbx: JsvmDbx;

describe("createRecordSql and dbxExp types", () => {
  it("accepts conditions and sorts of the collection, subqueries included, and returns native Records", () => {
    // Type-only: never executed.
    const check = () => {
      const records = createRecordSql(app, dbx)
        .from(POSTS)
        .where(POSTS.score.gt(1).and(exists(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.id.eq(POSTS.author)))))
        .orderBy(POSTS.score.desc())
        .fetch();
      expectTypeOf(records).toEqualTypeOf<NativeRecord<typeof POSTS>[]>();
      dbxExp(dbx, POSTS, POSTS.title.eq("x"), "a");
      dbxExp(dbx, POSTS, POSTS.title.eq("x"), "_b2");
      // $dbx may be omitted; options then come second.
      expectTypeOf(createRecordSql(app).from(POSTS).fetch()).toEqualTypeOf<NativeRecord<typeof POSTS>[]>();
      createRecordSql(app, { helpers: {} });
      createRecordSql(app, dbx, { helpers: {} });
    };
    void check;
  });

  it("rejects other tables, SQL-only tables and missing or invalid prefixes", () => {
    // Type-only: never executed.
    const check = () => {
      // @ts-expect-error a condition on another table
      createRecordSql(app, dbx).from(POSTS).where(MEMBERS.level.gt(1));
      // @ts-expect-error a sort on another table
      createRecordSql(app, dbx).from(POSTS).orderBy(MEMBERS.level.asc());
      // @ts-expect-error an expression sort is not a field sort
      createRecordSql(app, dbx).from(POSTS).orderBy(neg(POSTS.score).asc());
      // @ts-expect-error SQL-only tables have no Records
      createRecordSql(app, dbx).from(DAILY_TOTALS);
      // @ts-expect-error options cannot come second and third
      createRecordSql(app, { helpers: {} }, { helpers: {} });
      // @ts-expect-error a condition on another table
      dbxExp(dbx, POSTS, MEMBERS.level.gt(1), "a");
      // @ts-expect-error the prefix is required
      dbxExp(dbx, POSTS, POSTS.title.eq("x"));
      // @ts-expect-error the prefix must be an identifier
      dbxExp(dbx, POSTS, POSTS.title.eq("x"), "a-b");
      // @ts-expect-error the prefix must be an identifier
      dbxExp(dbx, POSTS, POSTS.title.eq("x"), "1a");
      // @ts-expect-error the prefix must be an identifier
      dbxExp(dbx, POSTS, POSTS.title.eq("x"), "");
      // @ts-expect-error SQL-only tables have no Records
      dbxExp(dbx, DAILY_TOTALS, DAILY_TOTALS.total.gt(1), "a");
    };
    void check;
  });
});
