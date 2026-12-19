import { describe, expectTypeOf, it } from "vitest";
import { alias, type SqlCondition } from "../src/index.js";
import { recordQuery } from "../src/filter.js";
import { collate, fn, glob, notGlob, select, unaryPlus } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const P2 = alias(POSTS, "p2");

describe("glob()/notGlob() types", () => {
  it("are SQL conditions over the tables of the value and the pattern [cov:syntax.expr.glob] [cov:syntax.expr.not-glob]", () => {
    // Type-only: never executed.
    const check = () => {
      expectTypeOf(glob(POSTS.title, "a*")).toEqualTypeOf<SqlCondition<"posts">>();
      expectTypeOf(notGlob(collate(MEMBERS.nickname, "NOCASE"), P2.title)).toEqualTypeOf<SqlCondition<"members" | "p2">>();
      expectTypeOf(glob(fn.lower(POSTS.title), fn.upper(MEMBERS.nickname))).toEqualTypeOf<SqlCondition<"posts" | "members">>();
      glob(unaryPlus(POSTS.status), "d*");
      select(POSTS.id).from(POSTS).where(glob(POSTS.title, "a*")).compile();
    };
    void check;
  });

  it("rejects non-string arguments, out-of-scope patterns and Record API use", () => {
    const check = () => {
      // @ts-expect-error a number field is not a string value
      glob(POSTS.score, "1*");
      // @ts-expect-error a number pattern is not a string
      glob(POSTS.title, 1);
      // @ts-expect-error a number field pattern is not a string
      notGlob(POSTS.title, POSTS.score);
      // @ts-expect-error a plain string is not a value expression
      glob("title", "a*");
      // @ts-expect-error the pattern's table is not in FROM or JOIN
      select(POSTS.id).from(POSTS).where(glob(POSTS.title, P2.title)).compile();
      // @ts-expect-error glob is an SQL condition
      recordQuery().from(POSTS).where(glob(POSTS.title, "a*"));
    };
    void check;
  });
});
