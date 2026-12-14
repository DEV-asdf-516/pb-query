import { describe, expect, it } from "vitest";
import { and } from "../src/index.js";
import { caseWhen, collate, select, sql, unaryPlus } from "../src/sql.js";
import { POSTS } from "./schema-fixture.js";

const where = (condition: unknown) => select(POSTS.id).from(POSTS).where(condition as never).compile();

describe("expression and condition methods", () => {
  it("keep sql`...` both an expression and a condition", () => {
    const raw = sql.text`${POSTS.title}`;
    expect(where(raw.eq("a")).sql).toBe("SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE ([[posts.title]]) = {:p0}");
    expect(where(raw.and(POSTS.score.gt(1))).sql).toBe("SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE ([[posts.title]]) AND [[posts.score]] > {:p0}");
    expect(raw.not().node.kind).toBe("not");
    expect(raw.as("t").node.kind).toBe("exprAlias");
  });

  it("chain caseWhen() when, else and the expression methods", () => {
    const kind = caseWhen(POSTS.score.gt(10), "high").when(POSTS.score.gt(5), "mid").else("low");
    expect(where(kind.eq("high")).sql).toBe(
      "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE (CASE WHEN [[posts.score]] > {:p0} THEN {:p1} WHEN [[posts.score]] > {:p2} THEN {:p3} ELSE {:p4} END) = {:p5}",
    );
    expect(caseWhen(POSTS.score.gt(10), 1).isNull().node.kind).toBe("exprIsNull");
  });

  it("keep methods taken off an expression or a condition working", () => {
    const { eq, between, asc } = collate(POSTS.title, "NOCASE");
    expect(where(eq("a")).params).toEqual({ p0: "a" });
    expect(between("a", "b").node.kind).toBe("between");
    expect(asc().node.kind).toBe("sort");
    const { and: both, or: either, not } = unaryPlus(POSTS.score).eq(1);
    expect(both(POSTS.title.eq("t")).node.kind).toBe("and");
    expect(either(POSTS.title.eq("t")).node.kind).toBe("or");
    expect(not().node.kind).toBe("not");
    const { and: rawAnd } = sql`1 = 1`;
    expect(rawAnd(POSTS.title.eq("t")).node.kind).toBe("and");
  });

  it("give the same method on every read, and leave methods out of a spread or Object.assign() copy", () => {
    const condition = POSTS.score.eq(1);
    const expression = collate(POSTS.title, "NOCASE");
    expect(condition.not).toBe(condition.not);
    expect(expression.eq).toBe(expression.eq);
    expect(POSTS.score.eq(1).not).not.toBe(condition.not);
    const spread = { ...condition } as Partial<typeof condition>;
    const assigned = Object.assign({}, expression) as Partial<typeof expression>;
    expect(spread.node).toBe(condition.node);
    expect(spread.not).toBeUndefined();
    expect(assigned.node).toBe(expression.node);
    expect(assigned.eq).toBeUndefined();
  });

  it("freeze expressions, conditions and their nodes", () => {
    for (const value of [collate(POSTS.title, "NOCASE"), unaryPlus(POSTS.score).eq(1), sql`1`, caseWhen(POSTS.score.gt(1), 1), and(POSTS.score.gt(1), POSTS.score.lt(5))]) {
      expect(Object.isFrozen(value)).toBe(true);
      expect(Object.isFrozen(value.node)).toBe(true);
      expect(() => Object.assign(value, { node: null })).toThrow(TypeError);
    }
  });
});
