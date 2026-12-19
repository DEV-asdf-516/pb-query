import { describe, expectTypeOf, it } from "vitest";
import { alias } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { collate, fn, select, unaryPlus, type Collation } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;

const M2 = alias(MEMBERS, "m2");

describe("collate() and unaryPlus() types", () => {
  it("keep the operand's value, NULL-ability and LEFT JOIN NULL-ability in select rows [cov:syntax.expr.collate] [cov:syntax.expr.unary-plus]", () => {
    // Type-only: never executed.
    const check = () => {
      const db = createDbx(app);
      const plain = db
        .select(MEMBERS.nickname.as("name"), POSTS.score.as("score"), M2.nickname.as("other"), POSTS.status.as("status"), POSTS.publish_at.as("at"))
        .from(POSTS)
        .innerJoin(MEMBERS)
        .on(MEMBERS.id.eq(POSTS.author))
        .leftJoin(M2)
        .on(M2.id.eq(POSTS.author))
        .fetchOne();
      const wrapped = db
        .select(
          collate(MEMBERS.nickname, "NOCASE").as("name"),
          unaryPlus(POSTS.score).as("score"),
          collate(M2.nickname, "RTRIM").as("other"),
          unaryPlus(POSTS.status).as("status"),
          unaryPlus(POSTS.publish_at).as("at"),
        )
        .from(POSTS)
        .innerJoin(MEMBERS)
        .on(MEMBERS.id.eq(POSTS.author))
        .leftJoin(M2)
        .on(M2.id.eq(POSTS.author))
        .fetchOne();
      expectTypeOf(wrapped).toEqualTypeOf(plain);
      expectTypeOf(wrapped.other).toEqualTypeOf<string | null>();
      expectTypeOf(collate(fn.lower(POSTS.title), "BINARY")).toEqualTypeOf(fn.lower(POSTS.title));
    };
    void check;
  });

  it("accepts only the built-in collation literals and operands of the expression's type [cov:collation.nocase] [cov:collation.binary] [cov:collation.rtrim]", () => {
    const check = () => {
      expectTypeOf<Collation>().toEqualTypeOf<"BINARY" | "NOCASE" | "RTRIM">();
      // @ts-expect-error: not a built-in collation
      collate(MEMBERS.nickname, "nocase");
      // @ts-expect-error: custom collations are not accepted
      collate(MEMBERS.nickname, "UNICODE");
      // @ts-expect-error: a plain value is not an expression
      unaryPlus("draft");
      // @ts-expect-error: the select field compares to its options only
      unaryPlus(POSTS.status).eq("gone");
      // @ts-expect-error: a text expression compares to text
      collate(MEMBERS.nickname, "NOCASE").eq(1);
      // @ts-expect-error: the members table is not in FROM or JOIN
      select(POSTS.id).from(POSTS).where(collate(MEMBERS.nickname, "NOCASE").eq("Ann")).compile();
    };
    void check;
  });
});
