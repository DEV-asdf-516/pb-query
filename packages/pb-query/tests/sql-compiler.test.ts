import { describe, expect, it } from "vitest";
import { EMPTY_CONDITION, InvalidIdentifierError, PbQueryError, alias, and, not, or } from "../src/index.js";
import { compileSelectParts } from "../src/compiler/sql.js";
import { count, fn, jsonRows, select, selectDistinct, sql } from "../src/sql.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./schema-fixture.js";

describe("SQL select compiler", () => {
  it("compiles the goal example with dbx quoting and {:pN} params [cov:syntax.join-operator.left] [cov:syntax.join-constraint.on] [cov:syntax.select-core.where] [cov:syntax.select-core.from-table] [cov:syntax.expr.greater-equal] [cov:syntax.expr.not-equal-ansi] [cov:syntax.expr.and] [cov:syntax.expr.equal] [cov:syntax.select-stmt.order-by] [cov:syntax.ordering-term.asc] [cov:syntax.result-column.alias] [cov:syntax.ordering-term.desc] [cov:syntax.select-stmt.limit]", () => {
    const query = select(MEMBERS.id.as("userId"), MEMBERS.nickname.as("name"), POSTS.title)
      .from(MEMBERS)
      .leftJoin(POSTS)
      .on(POSTS.author.eq(MEMBERS.id))
      .where(MEMBERS.nickname.ne("").and(MEMBERS.level.gte(18)))
      .orderBy(MEMBERS.nickname.desc(), MEMBERS.id.asc())
      .limit(20);
    expect(query.compile()).toEqual({
      sql:
        "SELECT [[members.id]] AS [[userId]], [[members.nickname]] AS [[name]], [[posts.title]] AS [[title]] " +
        "FROM {{members}} LEFT JOIN {{posts}} ON [[posts.author]] = [[members.id]] " +
        "WHERE [[members.nickname]] <> {:p0} AND [[members.level]] >= {:p1} " +
        "ORDER BY [[members.nickname]] DESC, [[members.id]] ASC LIMIT 20",
      params: { p0: "", p1: 18 },
    });
  });

  it("parenthesizes nested and/or and renders NOT explicitly", () => {
    const condition = or(and(POSTS.score.gt(1), POSTS.score.lt(5)), not(or(POSTS.published.eq(true), POSTS.title.eq("x"))));
    expect(select(POSTS.id).from(POSTS).where(condition).compile()).toEqual({
      sql:
        "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE ([[posts.score]] > {:p0} AND [[posts.score]] < {:p1}) " +
        "OR NOT ([[posts.published]] = {:p2} OR [[posts.title]] = {:p3})",
      params: { p0: 1, p1: 5, p2: true, p3: "x" },
    });
    expect(select(POSTS.id).from(POSTS).where(and(POSTS.score.gt(1), or(POSTS.score.lt(0), POSTS.score.gt(9)))).compile().sql).toBe(
      "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.score]] > {:p0} AND ([[posts.score]] < {:p1} OR [[posts.score]] > {:p2})",
    );
  });

  it("binds quotes and special characters and escapes LIKE wildcards", () => {
    const tricky = `it's "q" ]] {{x}} {:p9} 50%_off \\`;
    const compiled = select(POSTS.id).from(POSTS).where(POSTS.title.eq(tricky).or(POSTS.title.contains("50%_"))).compile();
    expect(compiled.sql).toBe(
      "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.title]] = {:p0} OR [[posts.title]] LIKE {:p1} ESCAPE '\\'",
    );
    expect(compiled.params).toEqual({ p0: tricky, p1: "%50\\%\\_%" });
    expect(select(POSTS.id).from(POSTS).where(POSTS.title.startsWith("a").and(POSTS.title.endsWith("z"))).compile().params).toEqual({
      p0: "a%",
      p1: "%z",
    });
  });

  it("renders NULL checks, empty conditions and empty IN", () => {
    const base = select(POSTS.id).from(POSTS);
    expect(base.where(POSTS.publish_at.isNull().or(POSTS.score.isNotNull())).compile().sql).toBe(
      "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.publish_at]] IS NULL OR [[posts.score]] IS NOT NULL",
    );
    expect(base.where(and(undefined)).compile()).toEqual({ sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}}", params: {} });
    expect(base.where(POSTS.id.in([])).compile().sql).toBe("SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE 1 = 0");
    expect(base.where(POSTS.id.notIn([])).compile().sql).toBe("SELECT [[posts.id]] AS [[id]] FROM {{posts}}");
    expect(base.where(POSTS.id.in(["a", "b"])).where(POSTS.status.notIn(["draft"])).compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.id]] IN ({:p0}, {:p1}) AND [[posts.status]] NOT IN ({:p2})",
      params: { p0: "a", p1: "b", p2: "draft" },
    });
  });

  it("renders inJson()/notInJson() as one JSON binding and empty lists like in()/notIn()", () => {
    const base = select(POSTS.id).from(POSTS);
    expect(base.where(POSTS.id.inJson(["a", 'b"\'); --'])).where(POSTS.score.notInJson([1, -2.5])).where(POSTS.title.eq("t")).compile()).toEqual({
      sql:
        "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE ([[posts.id]] IN (SELECT value FROM json_each({:p0})) AND " +
        "[[posts.score]] NOT IN (SELECT value FROM json_each({:p1}))) AND [[posts.title]] = {:p2}",
      params: { p0: JSON.stringify(["a", 'b"\'); --']), p1: "[1,-2.5]", p2: "t" },
    });
    expect(base.where(POSTS.created.inJson([new Date("2024-01-02T03:04:05.678Z")])).compile().params).toEqual({ p0: '["2024-01-02 03:04:05.678Z"]' });
    expect(base.where(POSTS.id.inJson([])).compile()).toEqual(base.where(POSTS.id.in([])).compile());
    expect(POSTS.id.notInJson([])).toBe(EMPTY_CONDITION);
    const ids = ["a"];
    const reused = base.where(POSTS.id.inJson(ids));
    ids.push("b");
    expect(reused.compile().params).toEqual({ p0: '["a"]' });
  });

  it("serializes the checked values of an Array subclass in inJson()/notInJson()", () => {
    class WithToJson extends Array<string> {
      toJSON() {
        return [null];
      }
    }
    class WithSlice extends Array<string> {
      override slice(): never[] {
        return [];
      }
    }
    for (const ids of [new WithToJson(), new WithSlice()]) {
      ids.push("a", "b");
      for (const condition of [POSTS.id.inJson(ids), POSTS.id.notInJson(ids)]) {
        expect(select(POSTS.id).from(POSTS).where(condition).compile().params).toEqual({ p0: '["a","b"]' });
      }
    }
  });

  it("rejects inJson() values that would silently match nothing or make NOT IN unknown", () => {
    const list = (field: { inJson(values: never[]): unknown; notInJson(values: never[]): unknown }, value: unknown) => [
      () => field.inJson([value as never]),
      () => field.notInJson([value as never]),
    ];
    const invalid = [
      ...[null, undefined, 5, true, {}, ["a"]].flatMap((value) => list(POSTS.id, value)),
      ...[null, undefined, "5", Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, 127801656723022460].flatMap((value) => list(POSTS.score, value)),
    ];
    for (const build of invalid) expect(build).toThrow(PbQueryError);
    expect(() => POSTS.score.inJson([Number.MAX_SAFE_INTEGER, 1e-300, 0.1])).not.toThrow();
  });

  it("quotes aliased tables, inner joins, distinct and offset [cov:syntax.join-operator.inner]", () => {
    const author = alias(MEMBERS, "author");
    const editor = alias(MEMBERS, "editor");
    const compiled = selectDistinct(POSTS.title, author.nickname.as("authorName"), editor.nickname.as("editorName"))
      .from(POSTS)
      .innerJoin(author)
      .on(POSTS.author.eq(author.id))
      .leftJoin(editor)
      .on(editor.nickname.eq("bob"))
      .offset(5)
      .compile();
    expect(compiled).toEqual({
      sql:
        "SELECT DISTINCT [[posts.title]] AS [[title]], [[author.nickname]] AS [[authorName]], [[editor.nickname]] AS [[editorName]] " +
        "FROM {{posts}} INNER JOIN {{members}} [[author]] ON [[posts.author]] = [[author.id]] " +
        "LEFT JOIN {{members}} [[editor]] ON [[editor.nickname]] = {:p0} LIMIT -1 OFFSET 5",
      params: { p0: "bob" },
    });
    expect(select(DAILY_TOTALS.day).from(DAILY_TOTALS).limit(0).offset(2).compile().sql).toBe(
      "SELECT [[daily_totals.day]] AS [[day]] FROM {{daily_totals}} LIMIT 0 OFFSET 2",
    );
  });

  it("numbers params without collisions across ON and WHERE", () => {
    const compiled = select(MEMBERS.id, POSTS.title.as("postTitle"))
      .from(MEMBERS)
      .leftJoin(POSTS)
      .on(POSTS.author.eq(MEMBERS.id).and(POSTS.score.gt(1)))
      .where(MEMBERS.nickname.eq("ann").or(MEMBERS.level.in([1, 2])))
      .compile();
    expect(compiled.sql).toContain("ON [[posts.author]] = [[members.id]] AND [[posts.score]] > {:p0}");
    expect(compiled.sql).toContain("WHERE [[members.nickname]] = {:p1} OR [[members.level]] IN ({:p2}, {:p3})");
    expect(compiled.params).toEqual({ p0: 1, p1: "ann", p2: 1, p3: 2 });
  });

  it("numbers params in the order select, joins, WHERE, GROUP BY, HAVING, ORDER BY and FROM", () => {
    const src = jsonRows("src", [{ id: "j" }], { id: "text" });
    const compiled = select(sql<string>`${"select"}`.as("s"), count().as("n"))
      .from(src)
      .leftJoin(POSTS)
      .on(POSTS.title.eq("join"))
      .where(POSTS.title.ne("where"))
      .groupBy(fn.coalesce(POSTS.title, "group"))
      .having(count().gt(7))
      .orderBy(fn.coalesce(POSTS.title, "order").desc())
      .limit(4)
      .offset(2)
      .compile();
    expect(compiled.params).toEqual({ p0: "select", p1: "join", p2: "where", p3: "group", p4: 7, p5: "order", p6: '[{"id":"j"}]' });
    expect(Object.keys(compiled.params)).toEqual(["p0", "p1", "p2", "p3", "p4", "p5", "p6"]);
    expect(compiled.sql).toBe(
      "SELECT ({:p0}) AS [[s]], COUNT(*) AS [[n]] FROM json_each({:p6}) [[src]] LEFT JOIN {{posts}} ON [[posts.title]] = {:p1} " +
        "WHERE [[posts.title]] <> {:p2} GROUP BY COALESCE([[posts.title]], {:p3}) HAVING COUNT(*) > {:p4} " +
        "ORDER BY COALESCE([[posts.title]], {:p5}) DESC LIMIT 4 OFFSET 2",
    );
  });

  it("gives the clause parts a limit and an offset only when the query has them, and marks raw fragments of any clause", () => {
    const base = select(POSTS.id).from(POSTS);
    expect(compileSelectParts(base.node)).toStrictEqual({
      distinct: false,
      select: ["[[posts.id]] AS [[id]]"],
      from: "{{posts}}",
      joins: [],
      where: "",
      groupBy: [],
      having: "",
      orderBy: [],
      params: {},
      raw: false,
    });
    expect(compileSelectParts(base.limit(0).offset(2).node)).toMatchObject({ limit: 0, offset: 2 });
    expect(Object.keys(compileSelectParts(base.limit(3).node))).not.toContain("offset");
    expect(compileSelectParts(base.where(sql`1 = 1`).node).raw).toBe(true);
    const derived = select(sql.int`1`.as("one")).from(POSTS).as("d");
    expect(compileSelectParts(select(derived.one).from(derived).node).raw).toBe(true);
  });

  it("reuses conditions and queries without changing them and compiles deterministically", () => {
    const published = POSTS.published.eq(true);
    const first = select(POSTS.id).from(POSTS).where(published);
    const second = select(POSTS.title).from(POSTS).where(POSTS.score.gt(3)).where(published);
    const extended = first.where(POSTS.title.contains("x")).orderBy(POSTS.id.asc()).limit(3);
    const before = first.compile();
    const interleaved = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? second : extended).compile());
    expect(first.compile()).toEqual(before);
    expect(before).toEqual({ sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.published]] = {:p0}", params: { p0: true } });
    expect(new Set(interleaved.filter((_, i) => i % 2 === 0).map((c) => JSON.stringify(c))).size).toBe(1);
    expect(new Set(interleaved.filter((_, i) => i % 2 === 1).map((c) => JSON.stringify(c))).size).toBe(1);
    expect(second.compile().params).toEqual({ p0: 3, p1: true });
    expect(extended.compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.published]] = {:p0} AND [[posts.title]] LIKE {:p1} ESCAPE '\\' ORDER BY [[posts.id]] ASC LIMIT 3",
      params: { p0: true, p1: "%x%" },
    });
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.node)).toBe(true);
  });

  it("rejects invalid identifiers, duplicate output keys, repeated aliases and bad limits at build time", () => {
    expect(() => POSTS.title.as("bad alias")).toThrow(InvalidIdentifierError);
    expect(() => alias(POSTS, "p]]; DROP")).toThrow(InvalidIdentifierError);
    expect(() => (select as (...items: unknown[]) => unknown)(MEMBERS.id, POSTS.id)).toThrow(PbQueryError);
    expect(() => (select as (...items: unknown[]) => unknown)()).toThrow(PbQueryError);
    expect(() => (selectDistinct as (...items: unknown[]) => unknown)()).toThrow(PbQueryError);
    expect(() => select(POSTS.id).from(POSTS).innerJoin(POSTS as never)).toThrow(PbQueryError);
    expect(() => select(POSTS.id).from(POSTS).limit(-1)).toThrow(PbQueryError);
    expect(() => select(POSTS.id).from(POSTS).offset(1.5)).toThrow(PbQueryError);
  });

  it("refuses Record-only condition nodes", () => {
    expect(() => select(POSTS.id).from(POSTS).where(POSTS.cover.isEmpty() as never).compile()).toThrow(PbQueryError);
  });
});
