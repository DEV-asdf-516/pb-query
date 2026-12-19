import { describe, expectTypeOf, it } from "vitest";
import { alias } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { and, or } from "../src/index.js";
import { exists, notExists, scalar, select, sql, type CompiledSql } from "../src/sql.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;

describe("SQL select types", () => {
  it("infers the goal example row with LEFT JOIN columns as T | null [cov:syntax.join-operator.left] [cov:syntax.join-constraint.on] [cov:syntax.select-core.where] [cov:syntax.select-core.from-table] [cov:syntax.expr.greater-equal] [cov:syntax.expr.not-equal-ansi] [cov:syntax.expr.and] [cov:syntax.expr.equal] [cov:syntax.select-stmt.order-by] [cov:syntax.ordering-term.asc] [cov:syntax.result-column.alias] [cov:syntax.ordering-term.desc] [cov:syntax.select-stmt.limit]", () => {
    // Type-only: never executed.
    const check = () => {
      const rows = createDbx(app)
        .select(MEMBERS.id.as("userId"), MEMBERS.nickname.as("name"), POSTS.title)
        .from(MEMBERS)
        .leftJoin(POSTS)
        .on(POSTS.author.eq(MEMBERS.id))
        .where(MEMBERS.nickname.ne("").and(MEMBERS.level.gte(18)))
        .orderBy(MEMBERS.nickname.desc(), MEMBERS.id.asc())
        .limit(20)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ userId: string; name: string; title: string | null }[]>();
    };
    void check;
  });

  it("types inner joins, stored values and fetch contracts [cov:syntax.join-operator.inner]", () => {
    // Type-only: never executed.
    const check = () => {
      const author = alias(MEMBERS, "author");
      const query = createDbx(app)
        .select(POSTS.score, POSTS.published, POSTS.status, POSTS.tags, POSTS.meta, author.level.as("authorLevel"))
        .from(POSTS)
        .innerJoin(author)
        .on(POSTS.author.eq(author.id));
      type Row = { score: number; published: boolean; status: "draft" | "review" | "live"; tags: string; meta: string | null; authorLevel: number };
      expectTypeOf(query.fetchFirst()).toEqualTypeOf<Row | null>();
      expectTypeOf(query.fetchOne()).toEqualTypeOf<Row>();
      expectTypeOf(select(DAILY_TOTALS.total).from(DAILY_TOTALS).compile()).toEqualTypeOf<CompiledSql>();
      expectTypeOf(select(DAILY_TOTALS.total).from(DAILY_TOTALS).row).toEqualTypeOf<{ total: number } | undefined>();
    };
    void check;
  });

  it("rejects tables outside FROM/JOIN, duplicate output keys and foreign sorts", () => {
    // Type-only cases: never executed, checked by tsc.
    const invalid = () => {
      // @ts-expect-error posts is not in FROM/JOIN
      select(MEMBERS.id, POSTS.title).from(MEMBERS).compile();
      // @ts-expect-error posts is not in FROM/JOIN
      createDbx(app).select(POSTS.title).from(MEMBERS).fetch();
      // @ts-expect-error duplicate output key id without alias
      select(MEMBERS.id, POSTS.id);
      // @ts-expect-error duplicate output key from an alias
      select(MEMBERS.id, POSTS.title.as("id"));
      // @ts-expect-error sort on a table outside FROM/JOIN
      select(MEMBERS.id).from(MEMBERS).orderBy(POSTS.title.asc());
      // @ts-expect-error joining the same alias twice
      select(MEMBERS.id).from(MEMBERS).innerJoin(MEMBERS);
      // @ts-expect-error Record-only condition in SQL
      select(POSTS.id).from(POSTS).where(POSTS.cover.isEmpty());
      // @ts-expect-error wrong value type
      select(POSTS.id).from(POSTS).where(POSTS.score.eq("1"));
    };
    void invalid;
    select(MEMBERS.id, POSTS.id.as("postId")).from(MEMBERS).innerJoin(POSTS).on(POSTS.author.eq(MEMBERS.id)).compile();
  });

  it("rejects conditions that reference tables outside FROM/JOIN in every clause", () => {
    // Type-only cases: never executed, checked by tsc.
    const invalid = () => {
      // @ts-expect-error WHERE references posts, which is not in FROM/JOIN
      select(MEMBERS.id).from(MEMBERS).where(POSTS.score.gt(1)).compile();
      // @ts-expect-error a field operand of another table is a table reference too
      select(MEMBERS.id).from(MEMBERS).where(MEMBERS.id.eq(POSTS.author)).compile();
      // @ts-expect-error HAVING references posts
      select(MEMBERS.id).from(MEMBERS).having(POSTS.score.gt(1)).compile();
      // @ts-expect-error ON references a table that is joined later
      select(MEMBERS.id).from(MEMBERS).innerJoin(POSTS).on(DAILY_TOTALS.total.gt(1)).compile();
      // @ts-expect-error nested conditions keep their tables
      select(MEMBERS.id).from(MEMBERS).where(and(MEMBERS.level.gt(1), or(POSTS.score.gt(1), MEMBERS.level.lt(5)))).compile();
      // @ts-expect-error the subquery's correlated reference to posts is not in the outer FROM/JOIN
      select(MEMBERS.id).from(MEMBERS).where(exists(select(POSTS.id).from(POSTS).where(POSTS.author.eq(MEMBERS.id).and(DAILY_TOTALS.total.gt(1))))).compile();
      // @ts-expect-error IN (subquery) over posts correlated to a table the outer query lacks
      select(MEMBERS.id).from(MEMBERS).where(MEMBERS.id.in(select(POSTS.author).from(POSTS).where(POSTS.score.gt(DAILY_TOTALS.total)))).compile();
      // @ts-expect-error a scalar subquery's outer reference must be in the outer scope
      select(MEMBERS.id).from(MEMBERS).where(scalar(select(POSTS.score).from(POSTS).where(POSTS.score.gt(DAILY_TOTALS.total))).lt(MEMBERS.level)).compile();
      // @ts-expect-error UPDATE conditions are limited to the written table
      createDbx(app).update(POSTS).set({ score: 1 }).where(MEMBERS.level.gt(1));
      // @ts-expect-error DELETE conditions are limited to the written table
      createDbx(app).deleteFrom(POSTS).where(MEMBERS.level.gt(1));
    };
    void invalid;
  });

  it("keeps in-scope and correlated references valid [cov:syntax.expr.exists] [cov:syntax.expr.scalar-subquery] [cov:syntax.delete-stmt.where]", () => {
    // Type-only: never executed.
    const check = () => {
      select(MEMBERS.id).from(MEMBERS).where(MEMBERS.level.gt(1)).having(MEMBERS.level.lt(9)).compile();
      select(MEMBERS.id).from(MEMBERS).innerJoin(POSTS).on(POSTS.author.eq(MEMBERS.id)).where(POSTS.score.gt(1)).compile();
      select(MEMBERS.id)
        .from(MEMBERS)
        .where(exists(select(POSTS.id).from(POSTS).where(POSTS.author.eq(MEMBERS.id))))
        .compile();
      select(MEMBERS.id)
        .from(MEMBERS)
        .where(notExists(select(POSTS.id).from(POSTS).where(POSTS.author.eq(MEMBERS.id).and(POSTS.score.gt(1)))))
        .compile();
      select(MEMBERS.id)
        .from(MEMBERS)
        .where(MEMBERS.id.in(select(POSTS.author).from(POSTS).where(POSTS.score.gt(1))))
        .compile();
      select(MEMBERS.id.as("id"))
        .from(MEMBERS)
        .where(scalar(select(POSTS.score).from(POSTS).where(POSTS.author.eq(MEMBERS.id))).lt(MEMBERS.level))
        .compile();
      select(MEMBERS.id).from(MEMBERS).where(sql`${MEMBERS.level} > 1`).compile();
      select(MEMBERS.id).from(MEMBERS).where(and(undefined)).compile();
      createDbx(app).update(POSTS).set({ score: 1 }).where(POSTS.id.eq("p1"));
      createDbx(app).deleteFrom(POSTS).where(POSTS.id.eq("p1"));
      createDbx(app)
        .select(MEMBERS.id)
        .from(MEMBERS)
        .where(exists(select(POSTS.id).from(POSTS).where(POSTS.author.eq(MEMBERS.id))))
        .fetch();
      select(MEMBERS.id)
        .from(MEMBERS)
        .union(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.level.gt(1)))
        .compile();
    };
    void check;
  });
});
