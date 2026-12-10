import { describe, expect, it } from "vitest";
import { EMPTY_CONDITION, PbQueryError, and, not, or, type InNode } from "../src/index.js";
import { select } from "../src/sql.js";
import { POSTS } from "./schema-fixture.js";

function deepFrozen(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(deepFrozen);
}

describe("conditions", () => {
  it("builds frozen comparison nodes with values and field operands", () => {
    const byValue = POSTS.score.gte(10);
    expect(byValue.node).toEqual({ kind: "compare", op: "gte", left: POSTS.score.node, right: { kind: "value", value: 10 } });
    expect(POSTS.author.eq("m1").node).toMatchObject({ right: { value: "m1" } });
    expect(POSTS.title.ne(POSTS.body).node).toMatchObject({ right: POSTS.body.node });
    expect(deepFrozen(byValue)).toBe(true);
  });

  it("converts Date comparison values to PocketBase datetime strings", () => {
    const c = POSTS.created.lt(new Date("2024-01-02T03:04:05.678Z"));
    expect(c.node).toMatchObject({ right: { kind: "value", value: "2024-01-02 03:04:05.678Z" } });
  });

  it("does not change a reused condition when it is composed", () => {
    const shared = POSTS.published.eq(true);
    const before = structuredClone(shared.node);
    const a = shared.and(POSTS.score.gt(1));
    const b = or(shared, POSTS.title.contains("x"));
    const c = not(shared);
    expect(shared.node).toEqual(before);
    expect(deepFrozen(shared)).toBe(true);
    expect(a.node).toMatchObject({ kind: "and", conditions: [before, { kind: "compare", op: "gt" }] });
    expect(b.node).toMatchObject({ kind: "or", conditions: [before, { kind: "like", mode: "contains" }] });
    expect(c.node).toEqual({ kind: "not", condition: before });
    expect([a, b, c].every(deepFrozen)).toBe(true);
  });

  it("drops undefined operands and yields the empty condition when none remain", () => {
    expect(and(undefined)).toBe(EMPTY_CONDITION);
    expect(or()).toBe(EMPTY_CONDITION);
    expect(EMPTY_CONDITION.node).toEqual({ kind: "empty" });
    const only = POSTS.score.eq(1);
    expect(and(undefined, only, undefined)).toBe(only);
    expect(and(only, EMPTY_CONDITION)).toBe(only);
    expect(or(only, EMPTY_CONDITION)).toBe(EMPTY_CONDITION);
  });

  it("treats empty in() as matching nothing and empty notIn() as the empty condition", () => {
    expect(POSTS.status.in([]).node).toEqual({ kind: "in", negated: false, field: POSTS.status.node, values: [] });
    expect(POSTS.status.notIn([])).toBe(EMPTY_CONDITION);
    expect(POSTS.status.in(["draft", "live"]).node).toMatchObject({ values: [{ value: "draft" }, { value: "live" }] });
  });

  it("exposes in() values as frozen value nodes that do not follow later changes of the input array", () => {
    const input: (string | Date)[] = ["2024-01-01 00:00:00.000Z", new Date("2024-01-02T03:04:05.678Z")];
    const c = POSTS.created.in(input);
    const numbers = POSTS.score.notIn([1, 0, 2.5]);
    input[0] = "changed";
    input.push("later");
    const node = c.node as InNode;
    expect(node).toEqual({
      kind: "in",
      negated: false,
      field: POSTS.created.node,
      values: [
        { kind: "value", value: "2024-01-01 00:00:00.000Z" },
        { kind: "value", value: "2024-01-02 03:04:05.678Z" },
      ],
    });
    expect(node.values).toBe(node.values);
    expect(deepFrozen(c)).toBe(true);
    expect((numbers.node as InNode).values.map((value) => value.value)).toEqual([1, 0, 2.5]);
  });

  it("compiles an in() node rebuilt from its public members like the original", () => {
    const c = POSTS.status.in(["draft", "live"]);
    const copy = { ...c, node: structuredClone(c.node) } as typeof c;
    expect(select(POSTS.id).from(POSTS).where(copy).compile()).toEqual(select(POSTS.id).from(POSTS).where(c).compile());
  });

  it("throws PbQueryError for undefined or null comparison values", () => {
    const loose = POSTS.title as unknown as { eq(v: unknown): unknown; in(v: unknown[]): unknown; contains(v: unknown): unknown };
    expect(() => loose.eq(undefined)).toThrow(PbQueryError);
    expect(() => loose.eq(null)).toThrow(PbQueryError);
    expect(() => loose.in(["a", undefined])).toThrow(PbQueryError);
    expect(() => loose.in(["a", null])).toThrow(PbQueryError);
    expect(() => loose.in(new Array(2))).toThrow(PbQueryError);
    expect(() => loose.contains(undefined)).toThrow(PbQueryError);
  });

  it("builds target-specific absence and multi-value nodes", () => {
    expect(POSTS.cover.isEmpty().node).toEqual({ kind: "isEmpty", negated: false, field: POSTS.cover.node });
    expect(POSTS.score.isNotNull().node).toEqual({ kind: "isNull", negated: true, field: POSTS.score.node });
    expect(POSTS.tags.any().eq("news").node).toEqual({
      kind: "element", quantifier: "any", op: "eq", field: POSTS.tags.node, value: { kind: "value", value: "news" },
    });
    expect(POSTS.editors.all().ne("m1").node).toMatchObject({ quantifier: "all", op: "ne" });
  });

  it("builds sort nodes", () => {
    expect(POSTS.created.desc().node).toEqual({ kind: "sort", expr: POSTS.created.node, direction: "desc" });
  });
});
