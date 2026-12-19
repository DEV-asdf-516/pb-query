import { describe, expect, it } from "vitest";
import { InvalidIdentifierError, PbQueryError, alias, and } from "../src/index.js";
import { compileSelectParts } from "../src/compiler/sql.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { caseWhen, collate, count, fn, select, sql, unaryPlus, type Collation } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

type Model = Record<string, unknown>;

const M2 = alias(MEMBERS, "m2");

/** The DynamicModel shapes a dbx run scans its rows into. */
function scanShapes(run: (db: ReturnType<typeof createDbx>) => unknown): Model[] {
  const shapes: Model[] = [];
  const builder: unknown = new Proxy({}, { get: () => () => builder });
  const app = {
    db: () => ({ select: () => builder, newQuery: () => builder }),
  } as unknown as JsvmApp;
  const db = createDbx(app, {
    helpers: {
      DynamicModel: function (this: Model, shape: Model) {
        shapes.push(shape);
      } as never,
      arrayOf: () => [] as Model[],
      nullString: () => ({ null: "string" }),
      nullInt: () => ({ null: "int" }),
      nullFloat: () => ({ null: "float" }),
      nullBool: () => ({ null: "bool" }),
    },
  });
  run(db);
  return shapes;
}

describe("collate()", () => {
  it("renders the collated expression on the left of a comparison and in ORDER BY with the name bare [cov:syntax.expr.collate] [cov:collation.nocase]", () => {
    const query = select(MEMBERS.id).from(MEMBERS).where(collate(MEMBERS.nickname, "NOCASE").eq("Ann")).orderBy(collate(MEMBERS.nickname, "NOCASE").asc());
    expect(query.compile()).toEqual({
      sql: "SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE ([[members.nickname]] COLLATE NOCASE) = {:p0} ORDER BY ([[members.nickname]] COLLATE NOCASE) ASC",
      params: { p0: "Ann" },
    });
  });

  it("renders BINARY and RTRIM, a collated select alias, GROUP BY and HAVING with every value bound [cov:collation.binary] [cov:collation.rtrim]", () => {
    const query = select(collate(MEMBERS.nickname, "RTRIM").as("name"), count().as("n"))
      .from(MEMBERS)
      .where(
        collate(MEMBERS.nickname, "BINARY")
          .ne("x")
          .and(collate(fn.trim(MEMBERS.nickname), "RTRIM").gte("b")),
      )
      .groupBy(collate(MEMBERS.nickname, "RTRIM"))
      .having(collate(MEMBERS.nickname, "RTRIM").lt("z"))
      .orderBy(collate(MEMBERS.nickname, "BINARY").desc());
    expect(query.compile()).toEqual({
      sql:
        "SELECT ([[members.nickname]] COLLATE RTRIM) AS [[name]], COUNT(*) AS [[n]] FROM {{members}} " +
        "WHERE ([[members.nickname]] COLLATE BINARY) <> {:p0} AND (TRIM([[members.nickname]]) COLLATE RTRIM) >= {:p1} " +
        "GROUP BY ([[members.nickname]] COLLATE RTRIM) HAVING ([[members.nickname]] COLLATE RTRIM) < {:p2} ORDER BY ([[members.nickname]] COLLATE BINARY) DESC",
      params: { p0: "x", p1: "b", p2: "z" },
    });
  });

  it.each(["nocase", "BOGUS", "NOCASE; DROP TABLE members"])("throws InvalidIdentifierError for the collation %j", (name) => {
    expect(() => collate(MEMBERS.nickname, name as Collation)).toThrow(InvalidIdentifierError);
    expect(() => collate(MEMBERS.nickname, name as Collation)).toThrow(/BINARY, NOCASE, RTRIM/);
  });

  it("throws PbQueryError for a plain value operand", () => {
    expect(() => collate("Ann" as never, "NOCASE")).toThrow(PbQueryError);
    expect(() => unaryPlus(1 as never)).toThrow(PbQueryError);
  });
});

describe("unaryPlus()", () => {
  it("renders (+x) in WHERE, and(), ORDER BY and SELECT with no CAST or + 0 [cov:syntax.expr.unary-plus]", () => {
    const query = select(unaryPlus(POSTS.status).as("status"), unaryPlus(POSTS.score).as("score"))
      .from(POSTS)
      .where(and(unaryPlus(POSTS.status).eq("live"), unaryPlus(POSTS.score).gt(3)))
      .orderBy(unaryPlus(POSTS.score).desc());
    expect(query.compile()).toEqual({
      sql:
        "SELECT (+[[posts.status]]) AS [[status]], (+[[posts.score]]) AS [[score]] FROM {{posts}} " +
        "WHERE (+[[posts.status]]) = {:p0} AND (+[[posts.score]]) > {:p1} ORDER BY (+[[posts.score]]) DESC",
      params: { p0: "live", p1: 3 },
    });
  });
});

describe("collate() and unaryPlus() as operands", () => {
  it("render as SQL, never as bound values, on the right of comparisons, in caseWhen, fn arguments and sql``", () => {
    const query = select(
      caseWhen(POSTS.score.gt(1), unaryPlus(POSTS.title)).else(collate(POSTS.title, "NOCASE")).as("label"),
      fn.lower(collate(POSTS.title, "NOCASE")).as("low"),
      fn.abs(unaryPlus(POSTS.score)).as("size"),
    )
      .from(POSTS)
      .where(POSTS.title.eq(collate(POSTS.body, "NOCASE")).and(fn.lower(POSTS.title).eq(unaryPlus(POSTS.title))));
    expect(query.compile()).toEqual({
      sql:
        "SELECT (CASE WHEN [[posts.score]] > {:p0} THEN (+[[posts.title]]) ELSE ([[posts.title]] COLLATE NOCASE) END) AS [[label]], " +
        "LOWER(([[posts.title]] COLLATE NOCASE)) AS [[low]], ABS((+[[posts.score]])) AS [[size]] FROM {{posts}} " +
        "WHERE [[posts.title]] = ([[posts.body]] COLLATE NOCASE) AND LOWER([[posts.title]]) = (+[[posts.title]])",
      params: { p0: 1 },
    });
    expect(compileSelectParts(query.node).raw).toBe(false);

    const raw = select(POSTS.id)
      .from(POSTS)
      .where(sql`${collate(POSTS.title, "NOCASE")} = ${unaryPlus(POSTS.body)}`);
    expect(raw.compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE (([[posts.title]] COLLATE NOCASE) = (+[[posts.body]]))",
      params: {},
    });
    expect(compileSelectParts(raw.node).raw).toBe(true);
  });
});

describe("collate() and unaryPlus() scan", () => {
  it("scan selected items with the operand's slot, LEFT JOIN making them nullable", () => {
    const shapes = scanShapes((db) => {
      db.select(MEMBERS.nickname.as("c0"), POSTS.score.as("c1"), M2.nickname.as("c2"), POSTS.status.as("c3"))
        .from(POSTS)
        .innerJoin(MEMBERS)
        .on(MEMBERS.id.eq(POSTS.author))
        .leftJoin(M2)
        .on(M2.id.eq(POSTS.author))
        .fetch();
      db.select(
        collate(MEMBERS.nickname, "NOCASE").as("c0"),
        unaryPlus(POSTS.score).as("c1"),
        collate(M2.nickname, "RTRIM").as("c2"),
        unaryPlus(POSTS.status).as("c3"),
      )
        .from(POSTS)
        .innerJoin(MEMBERS)
        .on(MEMBERS.id.eq(POSTS.author))
        .leftJoin(M2)
        .on(M2.id.eq(POSTS.author))
        .fetch();
    });
    expect(shapes).toHaveLength(2);
    expect(shapes[1]).toEqual(shapes[0]);
    expect(shapes[1]).toEqual({ c0: "", c1: -0, c2: { null: "string" }, c3: "" });
  });
});
