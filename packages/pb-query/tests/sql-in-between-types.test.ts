import { describe, expectTypeOf, it } from "vitest";
import { alias, f, inSchema, table, type SqlCondition } from "../src/index.js";
import { path, recordQuery } from "../src/filter.js";
import { collate, fn, jsonEach, pragmaTable, select } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const P2 = alias(POSTS, "p2");

describe("expression inTable()/inTableFunction() types", () => {
  it("type IN table over the expression's tables only [cov:syntax.expr.in-table]", () => {
    const check = () => {
      const list = table("in_list", { v: f.text() });
      const nick = collate(MEMBERS.nickname, "NOCASE");
      expectTypeOf(nick.inTable(list)).toEqualTypeOf<SqlCondition<"members">>();
      expectTypeOf(nick.notInTable(inSchema("main", list))).toEqualTypeOf<SqlCondition<"members">>();
      select(MEMBERS.id).from(MEMBERS).where(nick.inTable(list)).compile();
      // @ts-expect-error: a table operand, not a value list
      nick.inTable(["a"]);
      // @ts-expect-error: the expression reads posts, which is not in FROM
      select(MEMBERS.id).from(MEMBERS).where(collate(POSTS.title, "NOCASE").inTable(list)).compile();
    };
    void check;
  });

  it("type IN name(args) with the tables its arguments read [cov:syntax.expr.in-table-function]", () => {
    const check = () => {
      const nick = collate(MEMBERS.nickname, "NOCASE");
      expectTypeOf(nick.inTableFunction(pragmaTable.compileOptions().as("o"))).toEqualTypeOf<SqlCondition<"members">>();
      expectTypeOf(nick.notInTableFunction(jsonEach(POSTS.title).as("j"))).toEqualTypeOf<SqlCondition<"members" | "posts">>();
      // @ts-expect-error: a table function source, not a table
      nick.inTableFunction(POSTS);
      // @ts-expect-error: the arguments read posts, which is not in FROM
      select(MEMBERS.id).from(MEMBERS).where(nick.inTableFunction(jsonEach(POSTS.title).as("j"))).compile();
    };
    void check;
  });
});

describe("expression in()/between() and field between() types", () => {
  it("returns SQL conditions over the expression's, bounds' and subquery's outer tables [cov:syntax.expr.between] [cov:syntax.expr.in-list] [cov:syntax.expr.not-in-list] [cov:syntax.expr.in-select]", () => {
    // Type-only: never executed.
    const check = () => {
      const nick = collate(MEMBERS.nickname, "NOCASE");
      expectTypeOf(nick.in(["a"])).toEqualTypeOf<SqlCondition<"members">>();
      expectTypeOf(nick.notIn([])).toEqualTypeOf<SqlCondition<"members">>();
      expectTypeOf(collate(POSTS.title, "NOCASE").in(select(P2.title).from(P2).where(P2.author.eq(POSTS.author)))).toEqualTypeOf<SqlCondition<"posts">>();
      expectTypeOf(nick.between("a", POSTS.title)).toEqualTypeOf<SqlCondition<"members" | "posts">>();
      expectTypeOf(POSTS.score.between(1, MEMBERS.level)).toEqualTypeOf<SqlCondition<"posts" | "members">>();
      expectTypeOf(POSTS.title.notBetween(fn.lower(MEMBERS.nickname), "z")).toEqualTypeOf<SqlCondition<"posts" | "members">>();
      expectTypeOf(POSTS.publish_at.between(new Date(), "2025-01-01 00:00:00.000Z")).toEqualTypeOf<SqlCondition<"posts">>();
      select(MEMBERS.id).from(MEMBERS).where(nick.in(["a"]).and(MEMBERS.level.between(1, 2))).compile();
    };
    void check;
  });

  it("rejects wrong-domain values and bounds, out-of-scope bounds and between on non-range fields", () => {
    const check = () => {
      const nick = collate(MEMBERS.nickname, "NOCASE");
      // @ts-expect-error a text expression takes text list values
      nick.in([1]);
      // @ts-expect-error a text expression takes a text subquery
      nick.in(select(POSTS.score).from(POSTS));
      // @ts-expect-error a multi-column subquery cannot feed IN
      nick.in(select(MEMBERS.id, MEMBERS.nickname).from(MEMBERS));
      // @ts-expect-error a multi-column subquery cannot feed NOT IN
      nick.notIn(select(MEMBERS.id, MEMBERS.nickname).from(MEMBERS));
      // @ts-expect-error a zero-column subquery cannot feed IN
      nick.in(select().from(MEMBERS));
      // @ts-expect-error a zero-column subquery cannot feed NOT IN
      nick.notIn(select().from(MEMBERS));
      // @ts-expect-error a text expression takes text bounds
      nick.between(1, 2);
      // @ts-expect-error a number field takes number bounds
      POSTS.score.between("a", POSTS.title);
      // @ts-expect-error a select field takes its options as bounds
      POSTS.status.between("draft", "gone");
      // @ts-expect-error bool fields have no between
      POSTS.published.between(false, true);
      // @ts-expect-error relation fields have no between
      POSTS.author.between("a", "b");
      // @ts-expect-error multi fields have no between
      POSTS.tags.between("news", "guide");
      // @ts-expect-error path() fields have Record API operators only
      path(POSTS.author, MEMBERS.nickname).between("a", "b");
      // @ts-expect-error between is an SQL condition
      recordQuery().from(POSTS).where(POSTS.score.between(1, 2));
      // @ts-expect-error the members table is not in FROM or JOIN
      select(POSTS.id).from(POSTS).where(POSTS.score.between(1, MEMBERS.level)).compile();
      // @ts-expect-error the members table is not in FROM or JOIN
      select(POSTS.id).from(POSTS).where(collate(MEMBERS.nickname, "NOCASE").in(["a"])).compile();
    };
    void check;
  });
});
