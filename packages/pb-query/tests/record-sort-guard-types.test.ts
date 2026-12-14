import { describe, it } from "vitest";
import { path, recordQuery } from "../src/filter.js";
import { createRecords as createJsvmRecords, createRecordSql, type JsvmApp, type JsvmDbx, type JsvmRecordSqlApp } from "../src/jsvm.js";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { caseWhen, collate, fn, unaryPlus } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const pb: SdkClient;
declare const app: JsvmApp;
declare const sqlApp: JsvmRecordSqlApp;
declare const dbx: JsvmDbx;

describe("Record orderBy types", () => {
  it("accept field and path sorts and reject expression sorts", () => {
    // Type-only: never executed.
    const check = () => {
      recordQuery().from(POSTS).orderBy(POSTS.score.desc(), path(POSTS.author, MEMBERS.nickname).asc());
      createRecords(pb).from(POSTS).orderBy(POSTS.title.asc());
      createJsvmRecords(app).from(POSTS).orderBy(POSTS.title.asc());
      // @ts-expect-error a collated sort is SQL-only
      recordQuery().from(POSTS).orderBy(collate(POSTS.title, "NOCASE").asc());
      // @ts-expect-error an fn sort is SQL-only
      recordQuery().from(POSTS).orderBy(POSTS.id.asc(), fn.lower(POSTS.title).asc());
      // @ts-expect-error a collated sort is SQL-only
      createRecords(pb).from(POSTS).orderBy(collate(POSTS.title, "NOCASE").asc());
      // @ts-expect-error an fn sort is SQL-only
      createRecords(pb).from(POSTS).orderBy(fn.lower(POSTS.title).desc());
      // @ts-expect-error a unary plus sort is SQL-only
      createJsvmRecords(app).from(POSTS).orderBy(unaryPlus(POSTS.score).asc());
      // @ts-expect-error a CASE sort is SQL-only
      createJsvmRecords(app).from(POSTS).orderBy(caseWhen(POSTS.score.gt(1), 1).else(0).asc());
      // @ts-expect-error createRecordSql orderBy stays field-only
      createRecordSql(sqlApp, dbx).from(POSTS).orderBy(collate(POSTS.title, "NOCASE").asc());
    };
    void check;
  });
});
