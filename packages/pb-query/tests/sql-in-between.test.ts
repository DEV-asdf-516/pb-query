import { describe, expect, it } from "vitest";
import { PbQueryError, alias, and, f, inSchema, not, or, table } from "../src/index.js";
import { compileCondition, compileSelectParts, prepareCondition } from "../src/compiler/sql.js";
import { collate, fn, jsonEach, pragmaTable, select } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const NICK = collate(MEMBERS.nickname, "NOCASE");
const P2 = alias(POSTS, "p2");

describe("expression in()/notIn()", () => {
  it("binds 1 and 2 values, renders in([]) as 1 = 0 and drops notIn([]) [cov:syntax.expr.in-list] [cov:syntax.expr.not-in-list]", () => {
    const base = select(MEMBERS.id).from(MEMBERS);
    expect(base.where(NICK.in(["ann"])).compile()).toEqual({
      sql: "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE ([[members.nickname]] COLLATE NOCASE) IN ({:p0})",
      params: { p0: "ann" },
    });
    expect(base.where(NICK.notIn(["ann", "bob"])).compile()).toEqual({
      sql: "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE ([[members.nickname]] COLLATE NOCASE) NOT IN ({:p0}, {:p1})",
      params: { p0: "ann", p1: "bob" },
    });
    expect(base.where(NICK.in([])).compile()).toEqual({ sql: "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE 1 = 0", params: {} });
    expect(base.where(NICK.notIn([])).compile()).toEqual({ sql: "SELECT [[members.id]] AS [[id]] FROM {{members}}", params: {} });
    expect(base.where(fn.length(MEMBERS.nickname).in([3, 4])).compile()).toEqual({
      sql: "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE LENGTH([[members.nickname]]) IN ({:p0}, {:p1})",
      params: { p0: 3, p1: 4 },
    });
  });

  it("throws PbQueryError for a null or undefined element", () => {
    expect(() => NICK.in(["a", null as never])).toThrow(PbQueryError);
    expect(() => NICK.notIn([undefined as never])).toThrow(PbQueryError);
  });

  it("copies the list once by index", () => {
    const values = ["a", "b"];
    const condition = NICK.in(values);
    values.push("c");
    expect(select(MEMBERS.id).from(MEMBERS).where(condition).compile().params).toEqual({ p0: "a", p1: "b" });
  });

  it("renders a correlated single-column subquery and composes with and/or/not [cov:syntax.expr.in-select]", () => {
    const authored = select(P2.title).from(P2).where(P2.author.eq(POSTS.author));
    const query = select(POSTS.id)
      .from(POSTS)
      .where(or(and(collate(POSTS.title, "NOCASE").in(authored), fn.lower(POSTS.title).notIn(["x"])), not(collate(POSTS.title, "RTRIM").notIn(authored))));
    const sub = "SELECT [[p2.title]] AS [[title]] FROM {{posts}} [[p2]] WHERE [[p2.author]] = [[posts.author]]";
    expect(query.compile()).toEqual({
      sql:
        `SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE (([[posts.title]] COLLATE NOCASE) IN (${sub}) ` +
        `AND LOWER([[posts.title]]) NOT IN ({:p0})) OR NOT (([[posts.title]] COLLATE RTRIM) NOT IN (${sub}))`,
      params: { p0: "x" },
    });
    expect(compileSelectParts(query.node).raw).toBe(false);
  });
});

describe("expression inTable()/inTableFunction()", () => {
  const LIST = table("in_list", { v: f.text() });

  it("renders expr [NOT] IN table by its stored name, schema-qualified through inSchema() [cov:syntax.expr.in-table]", () => {
    const base = select(MEMBERS.id).from(MEMBERS);
    expect(base.where(NICK.inTable(LIST)).compile()).toEqual({
      sql: "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE ([[members.nickname]] COLLATE NOCASE) IN {{in_list}}",
      params: {},
    });
    expect(base.where(fn.lower(MEMBERS.nickname).notInTable(alias(LIST, "l"))).compile().sql).toBe(
      "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE LOWER([[members.nickname]]) NOT IN {{in_list}}",
    );
    expect(base.where(NICK.inTable(inSchema("main", LIST))).compile().sql).toBe(
      "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE ([[members.nickname]] COLLATE NOCASE) IN {{main.in_list}}",
    );
    expect(() => NICK.inTable({} as never)).toThrow(PbQueryError);
  });

  it("renders expr [NOT] IN name(args) with the source's arguments bound [cov:syntax.expr.in-table-function]", () => {
    const base = select(MEMBERS.id).from(MEMBERS);
    expect(base.where(fn.lower(MEMBERS.nickname).inTableFunction(pragmaTable.compileOptions().as("o"))).compile().sql).toBe(
      "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE LOWER([[members.nickname]]) IN pragma_compile_options()",
    );
    expect(base.where(NICK.notInTableFunction(jsonEach(MEMBERS.nickname, "$.a").as("j"))).compile()).toEqual({
      sql: "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE ([[members.nickname]] COLLATE NOCASE) NOT IN json_each([[members.nickname]], {:p0})",
      params: { p0: "$.a" },
    });
    expect(() => NICK.inTableFunction(LIST as never)).toThrow(/takes a table function source/);
  });

  it("gives the same SQL and parameters through compileCondition and prepareCondition", () => {
    for (const condition of [NICK.inTable(LIST), NICK.notInTable(inSchema("main", LIST)), NICK.inTableFunction(jsonEach("[1]").as("j"))]) {
      const plain = compileCondition(condition.node);
      const prepared = prepareCondition(condition.node, "s");
      expect(prepared.sql).toBe(plain.sql.replace(/\{:p(\d+)\}/g, "{:s_p$1}"));
      expect(prepared.fixed.map(([, value]) => value)).toEqual(Object.values(plain.params));
    }
  });
});

describe("between()/notBetween()", () => {
  it("renders one native BETWEEN on a collated expression with bound values [cov:syntax.expr.between]", () => {
    const query = select(MEMBERS.id).from(MEMBERS).where(NICK.between("a", "m").and(collate(MEMBERS.nickname, "BINARY").notBetween("x", "z")));
    expect(query.compile()).toEqual({
      sql:
        "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE ([[members.nickname]] COLLATE NOCASE) BETWEEN {:p0} AND {:p1} " +
        "AND ([[members.nickname]] COLLATE BINARY) NOT BETWEEN {:p2} AND {:p3}",
      params: { p0: "a", p1: "m", p2: "x", p3: "z" },
    });
  });

  it("renders field BETWEEN with value, field, expression and Date bounds", () => {
    const query = select(POSTS.id)
      .from(POSTS)
      .innerJoin(MEMBERS)
      .on(MEMBERS.id.eq(POSTS.author))
      .where(
        and(
          MEMBERS.level.between(1, 5),
          POSTS.score.notBetween(MEMBERS.level, fn.length(POSTS.title)),
          POSTS.title.between(MEMBERS.nickname, collate(MEMBERS.nickname, "NOCASE")),
          POSTS.publish_at.between(new Date("2024-01-01T00:00:00.000Z"), "2024-12-31 23:59:59.999Z"),
        ),
      );
    const compiled = query.compile();
    expect(compiled).toEqual({
      sql:
        "SELECT [[posts.id]] AS [[id]] FROM {{posts}} INNER JOIN {{members}} ON [[members.id]] = [[posts.author]] " +
        "WHERE [[members.level]] BETWEEN {:p0} AND {:p1} AND [[posts.score]] NOT BETWEEN [[members.level]] AND LENGTH([[posts.title]]) " +
        "AND [[posts.title]] BETWEEN [[members.nickname]] AND ([[members.nickname]] COLLATE NOCASE) AND [[posts.publish_at]] BETWEEN {:p2} AND {:p3}",
      params: { p0: 1, p1: 5, p2: "2024-01-01 00:00:00.000Z", p3: "2024-12-31 23:59:59.999Z" },
    });
    expect(compiled.sql).not.toMatch(/>=|<=/);
  });
});
