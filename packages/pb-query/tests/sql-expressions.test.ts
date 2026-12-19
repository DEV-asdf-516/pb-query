import { describe, expect, it } from "vitest";
import { PbQueryError, alias } from "../src/index.js";
import { compileFilter } from "../src/filter.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { add, caseWhen, div, fn, mul, neg, scalar, select, sub } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const db = createDbx({} as JsvmApp);
const P2 = alias(POSTS, "p2");

describe("SQL expressions", () => {
  it("renders arithmetic, negation and CASE in parentheses with every plain value bound [cov:syntax.expr.add] [cov:syntax.expr.divide] [cov:syntax.expr.unary-minus] [cov:syntax.expr.case-searched] [cov:syntax.expr.case-else]", () => {
    const query = select(
      add(POSTS.score, 1).as("plus"),
      sub(10, POSTS.score).as("minus"),
      mul(POSTS.score, neg(POSTS.score)).as("times"),
      div(POSTS.score, 2).as("half"),
      caseWhen(POSTS.score.gt(5), "high").when(POSTS.score.gt(1), "mid").else("low").as("band"),
    )
      .from(POSTS)
      .where(add(POSTS.score, 2).gt(3))
      .groupBy(POSTS.id)
      .orderBy(neg(POSTS.score).asc());
    expect(query.compile()).toEqual({
      sql:
        "SELECT ([[posts.score]] + {:p0}) AS [[plus]], ({:p1} - [[posts.score]]) AS [[minus]], ([[posts.score]] * (-[[posts.score]])) AS [[times]], " +
        "([[posts.score]] / {:p2}) AS [[half]], (CASE WHEN [[posts.score]] > {:p3} THEN {:p4} WHEN [[posts.score]] > {:p5} THEN {:p6} ELSE {:p7} END) AS [[band]] " +
        "FROM {{posts}} WHERE ([[posts.score]] + {:p8}) > {:p9} GROUP BY [[posts.id]] ORDER BY (-[[posts.score]]) ASC",
      params: { p0: 1, p1: 10, p2: 2, p3: 5, p4: "high", p5: 1, p6: "mid", p7: "low", p8: 2, p9: 3 },
    });
  });

  it("sets expressions in UPDATE and keeps plain strings as bound values [cov:syntax.update-stmt.expression]", () => {
    expect(
      db
        .update(POSTS)
        .set({
          score: neg(POSTS.score),
          title: "fn.lower(title)",
          status: caseWhen(POSTS.status.eq("draft"), "review").when(POSTS.status.eq("review"), "live").else(POSTS.status),
        })
        .where(POSTS.id.in(["a", "b"]))
        .compile(),
    ).toEqual({
      sql:
        "UPDATE {{posts}} SET [[score]] = (-[[posts.score]]), [[title]] = {:p0}, [[status]] = (CASE WHEN [[posts.status]] = {:p1} THEN {:p2} " +
        "WHEN [[posts.status]] = {:p3} THEN {:p4} ELSE [[posts.status]] END) WHERE [[posts.id]] IN ({:p5}, {:p6})",
      params: { p0: "fn.lower(title)", p1: "draft", p2: "review", p3: "review", p4: "live", p5: "a", p6: "b" },
    });
    expect(db.update(POSTS).set({ title: fn.lower(POSTS.title), score: add(POSTS.score, 1.5) }).allRows().compile()).toEqual({
      sql: "UPDATE {{posts}} SET [[title]] = LOWER([[posts.title]]), [[score]] = ([[posts.score]] + {:p0})",
      params: { p0: 1.5 },
    });
  });

  it("compares fields with scalar subqueries, fn.* and arithmetic as SQL conditions", () => {
    const neighbours = select(POSTS.id)
      .from(POSTS)
      .where(POSTS.score.lte(scalar(select(P2.score).from(P2).where(P2.id.eq("x")))).and(POSTS.title.eq(fn.lower(POSTS.title))).and(POSTS.score.gt(mul(2, 3))));
    expect(neighbours.compile()).toEqual({
      sql:
        "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE ([[posts.score]] <= (SELECT [[p2.score]] AS [[score]] FROM {{posts}} [[p2]] WHERE [[p2.id]] = {:p0}) " +
        "AND [[posts.title]] = LOWER([[posts.title]])) AND [[posts.score]] > ({:p1} * {:p2})",
      params: { p0: "x", p1: 2, p2: 3 },
    });
  });

  it("rejects CASE branches of different kinds and SQL-only comparisons forced into Record filters", () => {
    expect(() => caseWhen(POSTS.score.gt(1), "a").when(POSTS.score.gt(2), 1 as never)).toThrow(PbQueryError);
    expect(() => caseWhen(POSTS.score.gt(1), 1).else(true as never)).toThrow(PbQueryError);
    expect(() => compileFilter(POSTS.title.eq(fn.lower(MEMBERS.nickname)) as never)).toThrow(PbQueryError);
  });
});
