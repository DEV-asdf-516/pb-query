import { describe, expectTypeOf, it } from "vitest";
import { alias, f, table, type SqlCondition } from "../src/index.js";
import { path, recordQuery } from "../src/filter.js";
import { createRecordSql, dbxExp, type JsvmDbx, type JsvmRecordSqlApp } from "../src/jsvm.js";
import { jsonRows, match, select } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmRecordSqlApp;
declare const dbx: JsvmDbx;

const FTS = table("items_fts", { title: f.text(), ref: f.text(), rank: f.number() });
const F = alias(FTS, "f");

describe("match() and joined dbxExp() types", () => {
  it("reference the query alias of the table or column [cov:syntax.expr.match] [cov:module.fts5.match-table] [cov:module.fts5.match-column]", () => {
    // Type-only: never executed.
    const check = () => {
      expectTypeOf(match(FTS, "a")).toEqualTypeOf<SqlCondition<"items_fts">>();
      expectTypeOf(match(F, "a")).toEqualTypeOf<SqlCondition<"f">>();
      expectTypeOf(match(F.title, "a")).toEqualTypeOf<SqlCondition<"f">>();
      select(POSTS.id).from(POSTS).innerJoin(F).on(F.ref.eq(POSTS.id)).where(match(F, "a")).compile();
      createRecordSql(app, dbx).from(POSTS).where(match(POSTS.title, "a"));
      dbxExp(dbx, [POSTS, FTS], match(FTS, "a").and(FTS.ref.eq(POSTS.id)), "m");
      dbxExp(dbx, [POSTS, F, MEMBERS], F.ref.eq(MEMBERS.id), "j");
      dbxExp(dbx, POSTS, POSTS.title.eq("x"), "a");
    };
    void check;
  });

  it("rejects collections, derived tables, non-string targets and queries, and out-of-scope conditions", () => {
    const check = () => {
      const derived = select(FTS.ref).from(FTS).as("d");
      // @ts-expect-error a Record collection is not an FTS table() declaration
      match(POSTS, "a");
      // @ts-expect-error a derived table is not a table() declaration
      match(derived, "a");
      // @ts-expect-error a derived-table field is not a stored column
      match(derived.ref, "a");
      // @ts-expect-error a number column is not a text column
      match(FTS.rank, "a");
      // @ts-expect-error the query is a string
      match(FTS, 1);
      // @ts-expect-error path() fields are not stored columns
      match(path(POSTS.author, MEMBERS.nickname), "a");
      // @ts-expect-error match is an SQL condition
      recordQuery().from(POSTS).where(match(POSTS.title, "a"));
      // @ts-expect-error the FTS table is not in the scope
      dbxExp(dbx, [POSTS], match(FTS, "a"), "m");
      // @ts-expect-error the FTS table is not the single collection
      dbxExp(dbx, POSTS, match(FTS, "a"), "m");
      // @ts-expect-error a derived table is not a scope table
      dbxExp(dbx, [POSTS, derived], POSTS.id.eq("a"), "m");
      // @ts-expect-error jsonRows is not a scope table
      dbxExp(dbx, [POSTS, jsonRows("j", [{ id: "a" }], { id: "text" })], POSTS.id.eq("a"), "m");
      // @ts-expect-error the scope is not empty
      dbxExp(dbx, [], POSTS.id.eq("a"), "m");
    };
    void check;
  });
});
