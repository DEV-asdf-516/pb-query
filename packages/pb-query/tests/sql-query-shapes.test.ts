import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InvalidIdentifierError, PbQueryError, alias, type SqlCondition } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { count, keyset, scalar, select, sum } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const P2 = alias(POSTS, "p2");

let shapes: Record<string, unknown>[] = [];
const helpers = {
  DynamicModel: function DynamicModel(this: Record<string, unknown>, shape: Record<string, unknown>) {
    shapes.push(shape);
  },
  arrayOf: () => [],
  nullString: () => ({ null: "string" }),
  nullInt: () => ({ null: "int" }),
  nullFloat: () => ({ null: "float" }),
  nullBool: () => ({ null: "bool" }),
};

beforeEach(() => {
  shapes = [];
  Object.assign(globalThis, helpers);
});

afterEach(() => {
  for (const name of Object.keys(helpers)) delete (globalThis as Record<string, unknown>)[name];
});

describe("derived tables", () => {
  it("counts a LIMITed correlated subquery with the LIMIT kept inside the derived table", () => {
    const ahead = select(P2.id).from(P2).where(P2.author.eq(POSTS.author).and(P2.score.gt(POSTS.score))).limit(3).as("ahead");
    const compiled = select(POSTS.title, scalar(select(count().as("n")).from(ahead)).as("rank"))
      .from(POSTS)
      .where(POSTS.status.eq("live"))
      .compile();
    expect(compiled).toEqual({
      sql:
        "SELECT [[posts.title]] AS [[title]], (SELECT COUNT(*) AS [[n]] FROM (SELECT [[p2.id]] AS [[id]] FROM {{posts}} [[p2]] " +
        "WHERE [[p2.author]] = [[posts.author]] AND [[p2.score]] > [[posts.score]] LIMIT 3) [[ahead]]) AS [[rank]] FROM {{posts}} WHERE [[posts.status]] = {:p0}",
      params: { p0: "live" },
    });
  });

  it("exposes derived columns as fields of the alias and binds inner and outer values in one namespace [cov:syntax.table-or-subquery.subquery-alias]", () => {
    const totals = select(POSTS.author, sum(POSTS.score).as("total"))
      .from(POSTS)
      .where(POSTS.published.eq(true))
      .groupBy(POSTS.author)
      .as("totals");
    const query = select(MEMBERS.nickname, totals.total)
      .from(totals)
      .innerJoin(MEMBERS)
      .on(MEMBERS.id.eq(totals.author))
      .where(totals.total.gt(10))
      .orderBy(totals.total.desc());
    const compiled = query.compile();
    expect(compiled).toEqual({
      sql:
        "SELECT [[members.nickname]] AS [[nickname]], [[totals.total]] AS [[total]] FROM (SELECT [[posts.author]] AS [[author]], " +
        "SUM([[posts.score]]) AS [[total]] FROM {{posts}} WHERE [[posts.published]] = {:p1} GROUP BY [[posts.author]]) [[totals]] " +
        "INNER JOIN {{members}} ON [[members.id]] = [[totals.author]] WHERE [[totals.total]] > {:p0} ORDER BY [[totals.total]] DESC",
      params: { p0: 10, p1: true },
    });
    expect(query.compile()).toEqual(compiled);
    expect(totals.total.node.spec.notNull).toBe(false);
    expect(totals.author.node.spec.notNull).toBe(true);
  });

  it("joins derived tables and compound queries, and keeps compiled subqueries reusable", () => {
    const live = select(POSTS.author.as("who")).from(POSTS).where(POSTS.status.eq("live"));
    const recent = live.union(select(P2.author.as("who")).from(P2).where(P2.score.gt(1))).as("recent");
    expect(select(MEMBERS.nickname).from(MEMBERS).leftJoin(recent).on(recent.who.eq(MEMBERS.id)).compile()).toEqual({
      sql:
        "SELECT [[members.nickname]] AS [[nickname]] FROM {{members}} LEFT JOIN (SELECT [[posts.author]] AS [[who]] FROM {{posts}} " +
        "WHERE [[posts.status]] = {:p0} UNION SELECT [[p2.author]] AS [[who]] FROM {{posts}} [[p2]] WHERE [[p2.score]] > {:p1}) [[recent]] ON [[recent.who]] = [[members.id]]",
      params: { p0: "live", p1: 1 },
    });
    expect(live.compile()).toEqual({ sql: "SELECT [[posts.author]] AS [[who]] FROM {{posts}} WHERE [[posts.status]] = {:p0}", params: { p0: "live" } });
  });

  it("validates the alias and rejects an alias already in the query", () => {
    const inner = select(POSTS.id).from(POSTS);
    expect(() => inner.as("bad alias")).toThrow(InvalidIdentifierError);
    expect(() => inner.as("x]]; DROP TABLE posts; --")).toThrow(InvalidIdentifierError);
    const clash = inner.as("members");
    expect(() => select(MEMBERS.id).from(MEMBERS).innerJoin(clash as never)).toThrow(PbQueryError);
  });

  it("scans derived columns with the subquery's nullability", () => {
    const app = {
      db: () => ({ newQuery: () => ({ bind: () => ({ all: () => undefined }) }) }),
    } as unknown as JsvmApp;
    const inner = select(MEMBERS.id, MEMBERS.nickname, POSTS.title, sum(POSTS.score).as("total"), count().as("n"))
      .from(MEMBERS)
      .leftJoin(POSTS)
      .on(POSTS.author.eq(MEMBERS.id))
      .groupBy(MEMBERS.id)
      .as("stats");
    createDbx(app).select(inner.nickname, inner.title, inner.total, inner.n).from(inner).fetch();
    expect(shapes).toEqual([{ nickname: "", title: { null: "string" }, total: { null: "float" }, n: -0 }]);
  });
});

describe("crossJoin", () => {
  it("renders CROSS JOIN with an ON condition [cov:syntax.join-operator.cross]", () => {
    const compiled = select(POSTS.title, MEMBERS.nickname)
      .from(POSTS)
      .crossJoin(MEMBERS)
      .on(MEMBERS.id.eq(POSTS.author).and(MEMBERS.level.gt(2)))
      .compile();
    expect(compiled).toEqual({
      sql:
        "SELECT [[posts.title]] AS [[title]], [[members.nickname]] AS [[nickname]] FROM {{posts}} CROSS JOIN {{members}} " +
        "ON [[members.id]] = [[posts.author]] AND [[members.level]] > {:p0}",
      params: { p0: 2 },
    });
    expect(() => select(POSTS.id).from(POSTS).crossJoin(POSTS as never)).toThrow(PbQueryError);
  });
});

describe("keyset outer bound", () => {
  it("adds the first sort's bound for two or more sorts in its direction", () => {
    const base = select(POSTS.id).from(POSTS);
    const where = (condition: SqlCondition<"posts">) => base.where(condition).compile();
    expect(where(keyset([POSTS.score.asc(), POSTS.id.asc()], { score: 2, id: "b" }))).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.score]] >= {:p0} AND ([[posts.score]] > {:p1} OR ([[posts.score]] = {:p2} AND [[posts.id]] > {:p3}))",
      params: { p0: 2, p1: 2, p2: 2, p3: "b" },
    });
    expect(where(keyset([POSTS.score.desc(), POSTS.id.desc()], { score: 2, id: "b" })).sql).toBe(
      "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.score]] <= {:p0} AND ([[posts.score]] < {:p1} OR ([[posts.score]] = {:p2} AND [[posts.id]] < {:p3}))",
    );
    expect(where(keyset([POSTS.score.desc()], { score: 2 }))).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.score]] < {:p0}",
      params: { p0: 2 },
    });
  });
});
