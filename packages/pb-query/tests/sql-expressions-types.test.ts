import { describe, expectTypeOf, it } from "vitest";
import { alias, type SharedCondition, type SqlCondition } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { add, caseWhen, div, fn, neg, scalar, select } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;
declare const pb: SdkClient;

const P2 = alias(POSTS, "p2");

describe("SQL expression types", () => {
  it("types arithmetic and CASE select items with SQLite NULL rules and the union of branch values [cov:syntax.expr.add] [cov:syntax.expr.divide] [cov:syntax.expr.unary-minus] [cov:syntax.expr.case-searched] [cov:syntax.expr.case-else]", () => {
    // Type-only: never executed.
    const check = () => {
      const row = createDbx(app)
        .select(
          add(POSTS.score, 1).as("plus"),
          neg(POSTS.score).as("negated"),
          div(POSTS.score, 2).as("half"),
          caseWhen(POSTS.score.gt(5), "high").when(POSTS.score.gt(1), "mid").else("low").as("band"),
          caseWhen(POSTS.score.gt(5), 1).as("maybe"),
        )
        .from(POSTS)
        .fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ plus: number; negated: number; half: number | null; band: "high" | "mid" | "low"; maybe: 1 | null }>();
    };
    void check;
  });

  it("accepts update().set() expressions of the column type over the target [cov:syntax.update-stmt.where] [cov:syntax.update-stmt.expression]", () => {
    const check = () => {
      const db = createDbx(app);
      db.update(POSTS).set({ score: neg(POSTS.score) }).where(POSTS.id.eq("a"));
      db.update(POSTS).set({ status: caseWhen(POSTS.status.eq("draft"), "review").else(POSTS.status), title: fn.lower(POSTS.title) }).allRows();
      db.update(POSTS).set({ score: fn.coalesce(scalar(select(P2.score).from(P2).where(P2.id.eq(POSTS.id))), 0) }).allRows();
    };
    void check;
  });

  it("rejects wrong-type, nullable and out-of-scope set() expressions and mixed CASE kinds", () => {
    const invalid = () => {
      const db = createDbx(app);
      // @ts-expect-error a text expression for a number column
      db.update(POSTS).set({ score: fn.lower(POSTS.title) });
      // @ts-expect-error a nullable expression for a NOT NULL column
      db.update(POSTS).set({ score: scalar(select(P2.score).from(P2).where(P2.id.eq("x"))) });
      // @ts-expect-error division may be NULL
      db.update(POSTS).set({ score: div(POSTS.score, 2) });
      // @ts-expect-error members is not the update target
      db.update(POSTS).set({ score: neg(MEMBERS.level) });
      // @ts-expect-error a CASE value outside the column's select values
      db.update(POSTS).set({ status: caseWhen(POSTS.score.gt(1), "archived").else(POSTS.status) });
      // @ts-expect-error CASE branches must share one kind
      caseWhen(POSTS.score.gt(1), "a").else(1);
    };
    void invalid;
  });

  it("makes field comparisons with expression operands SQL-only and keeps their tables in scope checks", () => {
    expectTypeOf(POSTS.author.eq(MEMBERS.id)).toEqualTypeOf<SharedCondition<"posts" | "members">>();
    expectTypeOf(POSTS.score.gt(1)).toEqualTypeOf<SharedCondition<"posts">>();
    expectTypeOf(POSTS.title.eq(fn.lower(POSTS.title))).toEqualTypeOf<SqlCondition<"posts">>();
    expectTypeOf(POSTS.score.lte(scalar(select(P2.score).from(P2).where(P2.id.eq("x"))))).toEqualTypeOf<SqlCondition<"posts">>();
    const invalid = () => {
      // @ts-expect-error expression comparisons are not Record API conditions
      createRecords(pb).from(POSTS).where(POSTS.title.eq(fn.lower(POSTS.title)));
      // @ts-expect-error a text expression compared with a number field
      POSTS.score.eq(fn.lower(POSTS.title));
      // @ts-expect-error the subquery references members, which the query never joins
      createDbx(app).select(POSTS.id).from(POSTS).where(POSTS.score.lte(scalar(select(P2.score).from(P2).where(P2.author.eq(MEMBERS.id))))).fetch();
      createDbx(app).select(POSTS.id).from(POSTS).innerJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author)).where(POSTS.score.lte(scalar(select(P2.score).from(P2).where(P2.author.eq(MEMBERS.id))))).fetch();
    };
    void invalid;
  });
});
