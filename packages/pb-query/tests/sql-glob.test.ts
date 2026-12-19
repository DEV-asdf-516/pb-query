import { describe, expect, it } from "vitest";
import { PbQueryError, alias, or } from "../src/index.js";
import { compileSelectParts } from "../src/compiler/sql.js";
import { collate, fn, glob, notGlob, select } from "../src/sql.js";
import { POSTS } from "./schema-fixture.js";

const P2 = alias(POSTS, "p2");
const base = select(POSTS.id).from(POSTS);

describe("glob()/notGlob()", () => {
  it.each(["Item [0-9]*", "a?c", "[^a]%_\\"])("binds the pattern %j unchanged", (pattern) => {
    expect(base.where(glob(POSTS.title, pattern)).compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.title]] GLOB {:p0}",
      params: { p0: pattern },
    });
    expect(base.where(notGlob(POSTS.title, pattern)).compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.title]] NOT GLOB {:p0}",
      params: { p0: pattern },
    });
  });

  it("renders collated and fn values, and OR around them, without LIKE escaping [cov:syntax.expr.glob] [cov:syntax.expr.not-glob]", () => {
    const query = base.where(or(glob(collate(POSTS.title, "NOCASE"), "a*"), notGlob(fn.lower(POSTS.title), "%_")));
    expect(query.compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE ([[posts.title]] COLLATE NOCASE) GLOB {:p0} OR LOWER([[posts.title]]) NOT GLOB {:p1}",
      params: { p0: "a*", p1: "%_" },
    });
    expect(compileSelectParts(query.node).raw).toBe(false);
  });

  it("renders a field pattern from an alias as a column", () => {
    const query = base.innerJoin(P2).on(P2.id.eq(POSTS.id)).where(glob(POSTS.title, P2.title));
    expect(query.compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} INNER JOIN {{posts}} [[p2]] ON [[p2.id]] = [[posts.id]] WHERE [[posts.title]] GLOB [[p2.title]]",
      params: {},
    });
  });

  it("throws PbQueryError for a plain value or a null pattern", () => {
    expect(() => glob("title" as never, "a*")).toThrow(PbQueryError);
    expect(() => notGlob(POSTS.title, null as never)).toThrow(PbQueryError);
    expect(() => glob(POSTS.title, undefined as never)).toThrow(PbQueryError);
  });
});
