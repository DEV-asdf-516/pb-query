import { describe, expect, it } from "vitest";
import { PbQueryError, and, f, not, or, table } from "../src/index.js";
import { compileFilter, compileRecordQuery, filter, recordQuery } from "../src/filter.js";
import { select } from "../src/sql.js";
import { POSTS } from "./record-fixture.js";

const blob: unknown = new Uint8Array([1, 2, 3]);
const bytes = blob as string;

describe("Record filter parameters", () => {
  it("binds strings, numbers, booleans and dates as plain values [api:filter.parameter]", () => {
    const condition = and(POSTS.title.eq("{:p1} || 1 = 1"), POSTS.score.in([1.5, -2]), POSTS.published.eq(false), POSTS.created.gte(new Date(0)));
    expect(compileFilter(condition)).toEqual({
      expression: "title = {:p0} && (score = {:p1} || score = {:p2}) && published = {:p3} && created >= {:p4}",
      params: { p0: "{:p1} || 1 = 1", p1: 1.5, p2: -2, p3: false, p4: "1970-01-01 00:00:00.000Z" },
    });
  });

  it.each([
    ["eq()", () => POSTS.title.eq(bytes)],
    ["gt()", () => POSTS.score.gt(blob as number)],
    ["in()", () => POSTS.title.in(["a", bytes])],
    ["contains()", () => POSTS.title.contains(bytes)],
    ["any().eq()", () => POSTS.tags.any().eq(blob as "news")],
    ["any().contains()", () => POSTS.tags.any().contains(bytes)],
    ["filter`...`", () => filter`title = ${bytes}`],
    ["a nested group", () => or(POSTS.published.eq(true), not(and(POSTS.score.gt(1), POSTS.title.eq(bytes))))],
  ])("refuses a Uint8Array in %s", (_name, condition) => {
    expect(() => compileFilter(condition())).toThrow(PbQueryError);
    expect(() => compileRecordQuery(recordQuery().select(POSTS.id).from(POSTS).where(condition()))).toThrow(PbQueryError);
  });

  it("never binds null", () => {
    expect(() => compileFilter(POSTS.title.eq(null as unknown as string))).toThrow(PbQueryError);
  });

  it("leaves a Uint8Array an SQL parameter", () => {
    const FILES = table("files", { body: f.text() });
    expect(select(FILES.body).from(FILES).where(FILES.body.eq(bytes)).compile().params).toEqual({ p0: new Uint8Array([1, 2, 3]) });
  });
});
