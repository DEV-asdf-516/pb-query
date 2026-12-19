import { describe, expect, it } from "vitest";
import { PbQueryError, alias, and, f, table } from "../src/index.js";
import { compileSelectParts } from "../src/compiler/sql.js";
import { createRecordSql, dbxExp, type JsvmDbx, type JsvmRecordQuery, type JsvmWritableRecord, type RecordConstructor } from "../src/jsvm.js";
import { collate, exists, glob, match, select, unaryPlus } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const FTS = table("items_fts", { title: f.text(), ref: f.text() });
const F = alias(FTS, "f");
const P = alias(POSTS, "p");
const dbx: JsvmDbx = { exp: (sql, params) => ({ sql, params }) };

describe("match()", () => {
  it("matches a table through its hidden column under the query alias, and a column by name [cov:syntax.expr.match] [cov:module.fts5.match-table] [cov:module.fts5.match-column]", () => {
    expect(select(FTS.ref).from(FTS).where(match(FTS, "a*")).compile()).toEqual({
      sql: "SELECT [[items_fts.ref]] AS [[ref]] FROM {{items_fts}} WHERE [[items_fts.items_fts]] MATCH {:p0}",
      params: { p0: "a*" },
    });
    expect(select(F.ref).from(F).where(match(F, "a*")).compile()).toEqual({
      sql: "SELECT [[f.ref]] AS [[ref]] FROM {{items_fts}} [[f]] WHERE [[f.items_fts]] MATCH {:p0}",
      params: { p0: "a*" },
    });
    expect(select(F.ref).from(F).where(match(F.title, "x")).compile()).toEqual({
      sql: "SELECT [[f.ref]] AS [[ref]] FROM {{items_fts}} [[f]] WHERE [[f.title]] MATCH {:p0}",
      params: { p0: "x" },
    });
  });

  it("renders inside a join and an exists() subquery that declares the alias, binding FTS syntax unchanged", () => {
    const query = '"quoted phrase" OR pre* NOT x; DROP TABLE posts --';
    const joined = select(POSTS.id).from(POSTS).innerJoin(F).on(F.ref.eq(POSTS.id)).where(match(F, query));
    expect(joined.compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} INNER JOIN {{items_fts}} [[f]] ON [[f.ref]] = [[posts.id]] WHERE [[f.items_fts]] MATCH {:p0}",
      params: { p0: query },
    });
    const nested = select(POSTS.id)
      .from(POSTS)
      .where(exists(select(F.ref).from(F).where(match(F.title, query).and(F.ref.eq(POSTS.id)))));
    expect(nested.compile()).toEqual({
      sql:
        "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE EXISTS (SELECT [[f.ref]] AS [[ref]] FROM {{items_fts}} [[f]] " +
        "WHERE [[f.title]] MATCH {:p0} AND [[f.ref]] = [[posts.id]])",
      params: { p0: query },
    });
    expect(compileSelectParts(nested.node).raw).toBe(false);
  });

  it("renames an outer alias in createRecordSql like any column", () => {
    const calls: unknown[][] = [];
    const native: JsvmRecordQuery = {
      andWhere: (expression) => (calls.push(["andWhere", expression]), native),
      orderBy: () => native,
      limit: () => native,
      offset: () => native,
      all: () => undefined,
    };
    const app = { recordQuery: (name: string) => (calls.push(["recordQuery", name]), native) };
    const helpers = { Record: function () {} as unknown as RecordConstructor, arrayOf: () => [] as unknown as JsvmWritableRecord[] };
    createRecordSql(app, dbx, { helpers })
      .from(P)
      .where(exists(select(F.ref).from(F).where(match(F, "a").and(F.ref.eq(P.id)))))
      .fetch();
    expect(calls).toEqual([
      ["recordQuery", "posts"],
      [
        "andWhere",
        {
          sql: "EXISTS (SELECT [[f.ref]] AS [[ref]] FROM {{items_fts}} [[f]] WHERE [[f.items_fts]] MATCH {:p0} AND [[f.ref]] = [[posts.id]])",
          params: { p0: "a" },
        },
      ],
    ]);
  });

  it("gives a MATCH over a subquery alias that shadows the renamed outer name a fresh alias and keeps the outer reference", () => {
    const calls: unknown[][] = [];
    const native: JsvmRecordQuery = {
      andWhere: (expression) => (calls.push(["andWhere", expression]), native),
      orderBy: () => native,
      limit: () => native,
      offset: () => native,
      all: () => undefined,
    };
    const app = { recordQuery: (name: string) => (calls.push(["recordQuery", name]), native) };
    const helpers = { Record: function () {} as unknown as RecordConstructor, arrayOf: () => [] as unknown as JsvmWritableRecord[] };
    const shadow = alias(FTS, "posts");
    createRecordSql(app, dbx, { helpers })
      .from(P)
      .where(exists(select(shadow.ref).from(shadow).where(match(shadow, "a").and(match(shadow.title, "b")).and(shadow.ref.eq(P.id)))))
      .fetch();
    expect(calls).toEqual([
      ["recordQuery", "posts"],
      [
        "andWhere",
        {
          sql:
            "EXISTS (SELECT [[posts__scope0.ref]] AS [[ref]] FROM {{items_fts}} [[posts__scope0]] " +
            "WHERE ([[posts__scope0.items_fts]] MATCH {:p0} AND [[posts__scope0.title]] MATCH {:p1}) AND [[posts__scope0.ref]] = [[posts.id]])",
          params: { p0: "a", p1: "b" },
        },
      ],
    ]);
  });

  it("throws PbQueryError for a collection, a derived table, a plain value and a non-string query", () => {
    expect(() => match(POSTS as never, "a")).toThrow(PbQueryError);
    expect(() => match(select(FTS.ref).from(FTS).as("d") as never, "a")).toThrow(PbQueryError);
    expect(() => match("items_fts" as never, "a")).toThrow(PbQueryError);
    expect(() => match(FTS, 1 as never)).toThrow(PbQueryError);
    expect(() => match(FTS.title, null as never)).toThrow(PbQueryError);
  });
});

describe("dbxExp() over a joined scope", () => {
  it("compiles a condition over every scope table with prefixed parameters and keeps the single-collection form", () => {
    const condition = and(match(FTS, "a*"), FTS.ref.eq(POSTS.id), unaryPlus(POSTS.status).eq("live"));
    expect(dbxExp(dbx, [POSTS, FTS], condition, "m")).toEqual({
      sql: "[[items_fts.items_fts]] MATCH {:m_p0} AND [[items_fts.ref]] = [[posts.id]] AND (+[[posts.status]]) = {:m_p1}",
      params: { m_p0: "a*", m_p1: "live" },
    });
    expect(dbxExp(dbx, [POSTS, F], F.ref.eq(POSTS.id), "j")).toEqual({ sql: "[[f.ref]] = [[posts.id]]", params: {} });
    expect(dbxExp(dbx, POSTS, POSTS.score.gt(5), "b")).toEqual({ sql: "[[posts.score]] > {:b_p0}", params: { b_p0: 5 } });
  });

  it("throws PbQueryError for an empty scope or a slot that is no declared table", () => {
    expect(() => dbxExp(dbx, [] as never, POSTS.score.gt(1) as never, "a")).toThrow(PbQueryError);
    expect(() => dbxExp(dbx, [POSTS, {}] as never, POSTS.score.gt(1) as never, "a")).toThrow(PbQueryError);
  });
});

describe("new conditions together", () => {
  it("leave a reused builder unchanged and number parameters once, in order, across subqueries", () => {
    const base = select(POSTS.id).from(POSTS).innerJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author));
    const before = base.compile();
    const attack = "x'; DROP TABLE posts; --";
    const query = base.where(
      and(
        collate(MEMBERS.nickname, "NOCASE").eq(attack),
        glob(POSTS.title, "[0-9]*"),
        MEMBERS.level.between(1, 9),
        exists(select(F.ref).from(F).where(match(F, '"a b" OR c*').and(F.ref.eq(POSTS.id)))),
        unaryPlus(POSTS.title).in(["live", attack]),
      ),
    );
    expect(base.compile()).toEqual(before);
    const compiled = query.compile();
    expect(compiled).toEqual({
      sql:
        "SELECT [[posts.id]] AS [[id]] FROM {{posts}} INNER JOIN {{members}} ON [[members.id]] = [[posts.author]] " +
        "WHERE ([[members.nickname]] COLLATE NOCASE) = {:p0} AND [[posts.title]] GLOB {:p1} AND [[members.level]] BETWEEN {:p2} AND {:p3} " +
        "AND EXISTS (SELECT [[f.ref]] AS [[ref]] FROM {{items_fts}} [[f]] WHERE [[f.items_fts]] MATCH {:p4} AND [[f.ref]] = [[posts.id]]) " +
        "AND (+[[posts.title]]) IN ({:p5}, {:p6})",
      params: { p0: attack, p1: "[0-9]*", p2: 1, p3: 9, p4: '"a b" OR c*', p5: "live", p6: attack },
    });
    expect(compiled.sql).not.toContain("DROP");
    expect(compiled.sql).not.toContain("a b");
  });
});
