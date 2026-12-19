import { describe, expect, it } from "vitest";
import { InvalidIdentifierError, PbQueryError, alias, and, not } from "../src/index.js";
import { compileFilter, filter } from "../src/filter.js";
import { avg, count, countDistinct, exists, fn, keyset, max, min, notExists, scalar, select, sql, sum } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

describe("advanced SQL compilation", () => {
  it("renders aggregates with GROUP BY and HAVING [cov:syntax.select-core.group-by] [cov:syntax.select-core.having] [cov:fn.count/0] [cov:syntax.aggregate-function-invocation.star] [cov:fn.sum/1] [cov:syntax.aggregate-function-invocation.args] [cov:fn.min/1] [cov:fn.max/1] [cov:fn.avg/1]", () => {
    const compiled = select(
      POSTS.author,
      count().as("total"),
      countDistinct(POSTS.status).as("statuses"),
      sum(POSTS.score).as("scoreSum"),
      min(POSTS.title).as("firstTitle"),
      max(POSTS.score).as("best"),
      avg(POSTS.score).as("mean"),
    )
      .from(POSTS)
      .where(POSTS.published.eq(true))
      .groupBy(POSTS.author)
      .having(count().gt(1).and(sum(POSTS.score).gte(2.5)))
      .orderBy(count().desc(), POSTS.author.asc())
      .compile();
    expect(compiled).toEqual({
      sql:
        "SELECT [[posts.author]] AS [[author]], COUNT(*) AS [[total]], COUNT(DISTINCT [[posts.status]]) AS [[statuses]], " +
        "SUM([[posts.score]]) AS [[scoreSum]], MIN([[posts.title]]) AS [[firstTitle]], MAX([[posts.score]]) AS [[best]], " +
        "AVG([[posts.score]]) AS [[mean]] FROM {{posts}} WHERE [[posts.published]] = {:p0} GROUP BY [[posts.author]] " +
        "HAVING COUNT(*) > {:p1} AND SUM([[posts.score]]) >= {:p2} ORDER BY COUNT(*) DESC, [[posts.author]] ASC",
      params: { p0: true, p1: 1, p2: 2.5 },
    });
  });

  it("numbers parameters across nested subqueries in one namespace [cov:syntax.expr.exists] [cov:syntax.expr.scalar-subquery]", () => {
    const author = alias(MEMBERS, "author");
    const recent = select(POSTS.author).from(POSTS).where(POSTS.score.gt(5));
    const postCount = select(count().as("n")).from(POSTS).where(POSTS.author.eq(MEMBERS.id).and(POSTS.title.ne("x")));
    const compiled = select(MEMBERS.nickname, scalar(postCount).as("posts"))
      .from(MEMBERS)
      .where(
        and(
          MEMBERS.level.gt(1),
          MEMBERS.id.in(recent),
          exists(select(author.id).from(author).where(author.nickname.eq("ann"))),
          notExists(select(POSTS.id).from(POSTS).where(POSTS.status.eq("draft"))),
          MEMBERS.id.notIn(select(POSTS.author).from(POSTS).where(POSTS.score.lt(0))),
        ),
      )
      .compile();
    expect(compiled.sql).toBe(
      "SELECT [[members.nickname]] AS [[nickname]], (SELECT COUNT(*) AS [[n]] FROM {{posts}} WHERE [[posts.author]] = [[members.id]] AND [[posts.title]] <> {:p0}) AS [[posts]] " +
        "FROM {{members}} WHERE [[members.level]] > {:p1} AND [[members.id]] IN (SELECT [[posts.author]] AS [[author]] FROM {{posts}} WHERE [[posts.score]] > {:p2}) " +
        "AND EXISTS (SELECT [[author.id]] AS [[id]] FROM {{members}} [[author]] WHERE [[author.nickname]] = {:p3}) " +
        "AND NOT EXISTS (SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.status]] = {:p4}) " +
        "AND [[members.id]] NOT IN (SELECT [[posts.author]] AS [[author]] FROM {{posts}} WHERE [[posts.score]] < {:p5})",
    );
    expect(compiled.params).toEqual({ p0: "x", p1: 1, p2: 5, p3: "ann", p4: "draft", p5: 0 });
    expect(Object.keys(compiled.params)).toHaveLength(new Set(Object.keys(compiled.params)).size);
    expect(recent.compile()).toEqual({
      sql: "SELECT [[posts.author]] AS [[author]] FROM {{posts}} WHERE [[posts.score]] > {:p0}",
      params: { p0: 5 },
    });
    expect(() => scalar(select(POSTS.id, POSTS.title).from(POSTS))).toThrow(PbQueryError);
  });

  it("renders UNION and UNION ALL, wrapping members that sort or limit [cov:syntax.compound-operator.union] [cov:syntax.select-stmt.compound] [cov:syntax.compound-operator.union-all]", () => {
    const published = select(POSTS.title).from(POSTS).where(POSTS.published.eq(true));
    const top = select(POSTS.title).from(POSTS).orderBy(POSTS.score.desc()).limit(1);
    const drafts = select(POSTS.title).from(POSTS).where(POSTS.status.eq("draft"));
    const compiled = published.union(top).unionAll(drafts).limit(10).offset(2).compile();
    expect(compiled).toEqual({
      sql:
        "SELECT [[posts.title]] AS [[title]] FROM {{posts}} WHERE [[posts.published]] = {:p0} " +
        "UNION SELECT * FROM (SELECT [[posts.title]] AS [[title]] FROM {{posts}} ORDER BY [[posts.score]] DESC LIMIT 1) " +
        "UNION ALL SELECT [[posts.title]] AS [[title]] FROM {{posts}} WHERE [[posts.status]] = {:p1} LIMIT 10 OFFSET 2",
      params: { p0: true, p1: "draft" },
    });
    expect(published.compile().params).toEqual({ p0: true });
  });

  it("renders every SQL function with bound literal arguments [cov:fn.lower/1] [cov:fn.length/1] [cov:fn.coalesce/-4] [cov:fn.nullif/2] [cov:fn.date/-1]", () => {
    const compiled = select(
      fn.lower(POSTS.title).as("a"),
      fn.upper(POSTS.title).as("b"),
      fn.trim(POSTS.title).as("c"),
      fn.length(POSTS.title).as("d"),
      fn.substr(POSTS.title, 1, 3).as("e"),
      fn.replace(POSTS.title, "a", "b").as("f"),
      fn.abs(POSTS.score).as("g"),
      fn.round(POSTS.score, 1).as("h"),
      fn.coalesce(POSTS.publish_at, POSTS.created, "never").as("i"),
      fn.nullif(POSTS.title, "").as("j"),
      fn.date(POSTS.created).as("k"),
      fn.datetime(POSTS.created, "+1 day").as("l"),
      fn.strftime("%Y", POSTS.created).as("m"),
    )
      .from(POSTS)
      .where(fn.lower(POSTS.title).eq("x"))
      .compile();
    expect(compiled.sql).toBe(
      "SELECT LOWER([[posts.title]]) AS [[a]], UPPER([[posts.title]]) AS [[b]], TRIM([[posts.title]]) AS [[c]], LENGTH([[posts.title]]) AS [[d]], " +
        "SUBSTR([[posts.title]], {:p0}, {:p1}) AS [[e]], REPLACE([[posts.title]], {:p2}, {:p3}) AS [[f]], ABS([[posts.score]]) AS [[g]], " +
        "ROUND([[posts.score]], {:p4}) AS [[h]], COALESCE([[posts.publish_at]], [[posts.created]], {:p5}) AS [[i]], NULLIF([[posts.title]], {:p6}) AS [[j]], " +
        "DATE([[posts.created]]) AS [[k]], DATETIME([[posts.created]], {:p7}) AS [[l]], STRFTIME({:p8}, [[posts.created]]) AS [[m]] " +
        "FROM {{posts}} WHERE LOWER([[posts.title]]) = {:p9}",
    );
    expect(compiled.params).toEqual({ p0: 1, p1: 3, p2: "a", p3: "b", p4: 1, p5: "never", p6: "", p7: "+1 day", p8: "%Y", p9: "x" });
  });

  it("builds keyset conditions for mixed sort directions", () => {
    const condition = keyset([POSTS.score.desc(), POSTS.id.asc()], { score: 5, id: "abc" });
    expect(select(POSTS.id).from(POSTS).where(condition).compile()).toEqual({
      sql:
        "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.score]] <= {:p0} AND ([[posts.score]] < {:p1} OR ([[posts.score]] = {:p2} AND [[posts.id]] > {:p3}))",
      params: { p0: 5, p1: 5, p2: 5, p3: "abc" },
    });
    expect(() => keyset([POSTS.score.desc()], {} as { score: number })).toThrow(PbQueryError);
    expect(() => keyset([count().desc()], {})).toThrow(PbQueryError);
  });

  it("binds plain values in sql`...` and renders pb-query objects as identifiers and fragments", () => {
    const attack = "x'); DELETE FROM posts; --";
    const raw = sql`${POSTS.title} = ${attack} OR ${MEMBERS} IS NOT NULL OR ${fn.lower(POSTS.title)} = ${POSTS.score.gt(1)}`;
    const compiled = select(POSTS.id).from(POSTS).innerJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author)).where(raw.and(POSTS.score.lt(9))).compile();
    expect(compiled.sql).toBe(
      "SELECT [[posts.id]] AS [[id]] FROM {{posts}} INNER JOIN {{members}} ON [[members.id]] = [[posts.author]] WHERE ([[posts.title]] = {:p0} OR {{members}} IS NOT NULL OR LOWER([[posts.title]]) = ([[posts.score]] > {:p1})) AND [[posts.score]] < {:p2}",
    );
    expect(compiled.params).toEqual({ p0: attack, p1: 1, p2: 9 });
    const author = alias(MEMBERS, "author");
    expect(select(sql.text`upper(${author.nickname})`.as("loud")).from(author).compile().sql).toBe(
      "SELECT (upper([[author.nickname]])) AS [[loud]] FROM {{members}} [[author]]",
    );
    expect(select(author.id).from(author).where(sql`${author} = 1`).compile().sql).toContain("WHERE ([[author]] = 1)");
    // @ts-expect-error a subquery is not an interpolation
    expect(() => sql`${select(POSTS.id).from(POSTS)}`).toThrow(PbQueryError);
    // @ts-expect-error undefined is not a bindable value
    expect(() => sql`${undefined}`).toThrow(PbQueryError);
  });

  it("binds plain values in filter`...` and renders fields and conditions", () => {
    const attack = `a" || id != "`;
    const raw = filter`${POSTS.title} ~ ${attack} || ${POSTS.score.gt(1).and(POSTS.score.lt(5))}`;
    expect(compileFilter(and(raw, POSTS.published.eq(true)))).toEqual({
      expression: "(title ~ {:p0} || (score > {:p1} && score < {:p2})) && published = {:p3}",
      params: { p0: attack, p1: 1, p2: 5, p3: true },
    });
    expect(() => compileFilter(not(raw))).toThrow(PbQueryError);
    // @ts-expect-error a table is not a filter interpolation
    expect(() => filter`${MEMBERS}`).toThrow(PbQueryError);
  });

  it("rejects invalid aliases on expressions when declared", () => {
    expect(() => count().as("bad name")).toThrow(InvalidIdentifierError);
    expect(() => sql<string>`1`.as("x;--")).toThrow(InvalidIdentifierError);
  });
});
