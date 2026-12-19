import { describe, expectTypeOf, it } from "vitest";
import { filter } from "../src/filter.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { avg, count, countDistinct, fn, keyset, max, min, scalar, select, sql, sum } from "../src/sql.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;

describe("advanced SQL types", () => {
  it("follows SQLite aggregate NULL rules [cov:syntax.select-core.group-by] [cov:syntax.select-core.having] [cov:fn.count/0] [cov:syntax.aggregate-function-invocation.star] [cov:fn.sum/1] [cov:syntax.aggregate-function-invocation.args] [cov:fn.min/1] [cov:fn.max/1] [cov:fn.avg/1]", () => {
    // Type-only: never executed.
    const check = () => {
      const row = createDbx(app)
        .select(
          POSTS.author,
          count().as("total"),
          countDistinct(POSTS.status).as("statuses"),
          sum(POSTS.score).as("scoreSum"),
          min(POSTS.title).as("firstTitle"),
          max(POSTS.score).as("best"),
          avg(POSTS.score).as("mean"),
        )
        .from(POSTS)
        .groupBy(POSTS.author)
        .having(count().gt(1))
        .fetchOne();
      expectTypeOf(row).toEqualTypeOf<{
        author: string;
        total: number;
        statuses: number;
        scoreSum: number | null;
        firstTitle: string | null;
        best: number | null;
        mean: number | null;
      }>();
    };
    void check;
  });

  it("types functions, scalar subqueries, LEFT JOIN propagation and raw expressions [cov:fn.lower/1] [cov:fn.length/1] [cov:fn.coalesce/-4] [cov:fn.nullif/2] [cov:fn.date/-1]", () => {
    // Type-only: never executed.
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.lower(MEMBERS.nickname).as("lowered"),
          fn.length(POSTS.title).as("titleLength"),
          fn.coalesce(POSTS.title, "none").as("titleOrNone"),
          fn.nullif(MEMBERS.nickname, "").as("nick"),
          fn.date(MEMBERS.nickname).as("day"),
          scalar(select(count().as("n")).from(DAILY_TOTALS)).as("totals"),
          sql<string>`'x'`.as("rawText"),
          sql.int`length(${MEMBERS.nickname})`.as("rawInt"),
          sql.real`${POSTS.score} * 2`.as("rawReal"),
          sql.bool`${MEMBERS.level} > 1`.as("rawBool"),
          sql.text`upper(${MEMBERS.nickname})`.as("rawUpper"),
        )
        .from(MEMBERS)
        .leftJoin(POSTS)
        .on(POSTS.author.eq(MEMBERS.id))
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<
        {
          lowered: string;
          titleLength: number | null;
          titleOrNone: string;
          nick: string | null;
          day: string | null;
          totals: number | null;
          rawText: string;
          rawInt: number | null;
          rawReal: number | null;
          rawBool: boolean | null;
          rawUpper: string | null;
        }[]
      >();
      const union = select(POSTS.title).from(POSTS).union(select(MEMBERS.nickname.as("title")).from(MEMBERS));
      expectTypeOf(union.row).toEqualTypeOf<{ title: string } | undefined>();
    };
    void check;
  });

  it("rejects invalid advanced queries", () => {
    // Type-only cases: never executed, checked by tsc.
    const invalid = () => {
      // @ts-expect-error group by a table outside FROM/JOIN
      select(count().as("n")).from(MEMBERS).groupBy(POSTS.author);
      // @ts-expect-error aggregate over a table outside FROM/JOIN
      select(sum(POSTS.score).as("s")).from(MEMBERS).compile();
      // @ts-expect-error aggregates and expressions need an alias in a select list
      select(count());
      // @ts-expect-error sum over a text field
      sum(POSTS.title);
      // @ts-expect-error lower over a number field
      fn.lower(POSTS.score);
      // @ts-expect-error comparing a count with a string
      count().gt("1");
      // @ts-expect-error union members must produce the same row type
      select(POSTS.title).from(POSTS).union(select(POSTS.score.as("title")).from(POSTS));
      // @ts-expect-error a non-text raw expression cannot be a select column
      sql<number>`1`.as("n");
      // @ts-expect-error an explicit type argument accepts only scalar interpolations
      void sql<string>`upper(${POSTS.title})`;
      // @ts-expect-error an explicit type argument on a typed variant accepts only scalar interpolations
      void sql.real<number>`${POSTS.score} * 2`;
      // @ts-expect-error a condition cannot be interpolated into an explicitly typed raw call
      void sql<boolean>`NOT (${POSTS.score.gt(1)})`;
      // @ts-expect-error a table cannot be interpolated into an explicitly typed raw call
      void sql.int<number>`(SELECT COUNT(*) FROM ${POSTS})`;
      // @ts-expect-error a raw condition over a table outside FROM/JOIN
      select(MEMBERS.id).from(MEMBERS).where(sql`${POSTS.score} > 1`).compile();
      // @ts-expect-error a raw select column over a table outside FROM/JOIN
      select(sql.int`length(${POSTS.title})`.as("n")).from(MEMBERS).compile();
      // @ts-expect-error a raw condition interpolating a table outside FROM/JOIN
      select(MEMBERS.id).from(MEMBERS).where(sql`EXISTS (SELECT 1 FROM ${POSTS})`).compile();
      // @ts-expect-error a raw condition wrapping a condition over a table outside FROM/JOIN
      select(MEMBERS.id).from(MEMBERS).where(sql`NOT (${POSTS.score.gt(1)})`).compile();
      // @ts-expect-error a raw expression compared inside a condition keeps its tables
      select(MEMBERS.id).from(MEMBERS).where(sql.real`${POSTS.score}`.gt(1)).compile();
      // @ts-expect-error keyset cursor values follow the sort fields
      keyset([POSTS.score.desc(), POSTS.id.asc()], { score: "5", id: "a" });
      // @ts-expect-error keyset cursor needs every sort key
      keyset([POSTS.score.desc(), POSTS.id.asc()], { score: 5 });
    };
    void invalid;
    select(count().as("n")).from(POSTS).groupBy(POSTS.author, fn.lower(POSTS.title)).compile();
    select(sql<string>`upper(${"x"})`.as("x"), sql.real<number>`${1.5} * ${2}`.as("y")).from(MEMBERS).compile();
    select(MEMBERS.id).from(MEMBERS).leftJoin(POSTS).on(sql`${POSTS.author} = ${MEMBERS.id}`).where(sql.real`${POSTS.score}`.gt(1)).compile();
    keyset([POSTS.score.desc(), POSTS.id.asc()], { score: 5, id: "a" });
  });

  it("keeps raw tags to their own target's conditions and to the query scope", () => {
    const invalid = () => {
      // @ts-expect-error isEmpty is a Record API condition
      void sql`${POSTS.title.isEmpty()}`;
      // @ts-expect-error element conditions are Record API conditions
      void sql`${POSTS.tags.any().eq("news")}`;
      // @ts-expect-error isNull is an SQL condition
      void filter`${POSTS.score.isNull()}`;
      // @ts-expect-error an SQL condition's table must be in FROM/JOIN
      select(MEMBERS.id).from(MEMBERS).where(sql`${POSTS.score.isNull()}`).compile();
    };
    void invalid;
    const valid = [sql`${POSTS.score.gt(1)} AND ${POSTS.score.isNull()}`, filter`${POSTS.title.isEmpty()} && ${POSTS.score.gt(1)}`];
    void valid;
  });
});
