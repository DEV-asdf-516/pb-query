import { describe, expectTypeOf, it } from "vitest";
import { alias, type SharedCondition } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { count, keyset, scalar, select, sum, type SqlCompound, type SqlSelect } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;

const P2 = alias(POSTS, "p2");

describe("derived table types", () => {
  it("types derived columns from the subquery row and counts a correlated LIMITed subquery [cov:syntax.table-or-subquery.subquery-alias]", () => {
    // Type-only: never executed.
    const check = () => {
      const ahead = select(P2.id, P2.score).from(P2).where(P2.score.gt(POSTS.score)).limit(5).as("ahead");
      expectTypeOf(ahead.score.gt(1)).toEqualTypeOf<SharedCondition<"ahead">>();
      const row = createDbx(app)
        .select(POSTS.title, scalar(select(count().as("n")).from(ahead)).as("rank"))
        .from(POSTS)
        .fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ title: string; rank: number | null }>();

      const totals = select(POSTS.author, sum(POSTS.score).as("total"), POSTS.status).from(POSTS).groupBy(POSTS.author).as("totals");
      const joined = createDbx(app)
        .select(MEMBERS.nickname, totals.total, totals.author, totals.status)
        .from(MEMBERS)
        .leftJoin(totals)
        .on(totals.author.eq(MEMBERS.id))
        .where(totals.status.eq("live"))
        .orderBy(totals.total.desc())
        .fetchOne();
      expectTypeOf(joined).toEqualTypeOf<{
        nickname: string;
        total: number | null;
        author: string | null;
        status: "draft" | "review" | "live" | null;
      }>();
    };
    void check;
  });

  it("rejects missing derived columns, hidden inner tables and outer tables out of scope", () => {
    // Type-only: never executed.
    const check = () => {
      const inner = select(P2.id).from(P2).where(P2.score.gt(POSTS.score)).limit(5).as("ahead");
      // @ts-expect-error the derived table has no score column
      void inner.score;
      const plain = select(P2.id).from(P2).as("plain");
      select(count().as("n")).from(plain).where(plain.id.eq("x")).compile();
      // @ts-expect-error the enclosing query sees the derived alias, not the inner table p2
      select(count().as("n")).from(plain).where(P2.id.eq("x")).compile();
      // @ts-expect-error posts, referenced by the derived table, is not in scope
      select(count().as("n")).from(inner).compile();
      // @ts-expect-error posts, referenced by the counting subquery, is missing from the enclosing query
      select(MEMBERS.id, scalar(select(count().as("n")).from(inner)).as("rank")).from(MEMBERS).compile();
      select(POSTS.id, scalar(select(count().as("n")).from(inner)).as("rank")).from(POSTS).compile();
      // @ts-expect-error a joined derived table cannot reference the tables it is joined to (no LATERAL)
      select(POSTS.id).from(POSTS).innerJoin(inner);
      // @ts-expect-error the derived alias must be new to the query
      select(P2.id).from(P2).innerJoin(select(POSTS.id).from(POSTS).as("p2"));
      // @ts-expect-error derived tables are SQL sources, not write targets
      createDbx(app).deleteFrom(inner);
    };
    void check;
  });

  it("types crossJoin like innerJoin and keyset over derived columns [cov:syntax.join-operator.cross]", () => {
    // Type-only: never executed.
    const check = () => {
      const row = createDbx(app).select(POSTS.title, MEMBERS.nickname).from(POSTS).crossJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author)).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ title: string; nickname: string }>();
      // @ts-expect-error the cross-joined alias is already in the query
      select(POSTS.id).from(POSTS).crossJoin(POSTS);
      const ranked = select(POSTS.id, POSTS.score).from(POSTS).as("ranked");
      const order = [ranked.score.desc(), ranked.id.asc()] as const;
      select(ranked.id).from(ranked).where(keyset(order, { score: 1, id: "a" })).compile();
      // @ts-expect-error the cursor needs every sort key
      keyset(order, { score: 1 });
    };
    void check;
  });
});

describe(".query types of createDbx builders", () => {
  it("types .query as the DSL builder of the same items, scope and rows [cov:syntax.compound-operator.union] [cov:syntax.select-stmt.compound] [cov:syntax.compound-operator.union-all]", () => {
    // Type-only: never executed.
    const check = () => {
      const dsl = select(POSTS.id, MEMBERS.nickname).from(POSTS).leftJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author));
      const query = createDbx(app).select(POSTS.id, MEMBERS.nickname).from(POSTS).leftJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author));
      expectTypeOf(query.query).toEqualTypeOf<typeof dsl>();
      expectTypeOf(query.query).toExtend<SqlSelect<readonly [typeof POSTS.id, typeof MEMBERS.nickname], "posts" | "members", "members", "posts" | "members">>();
      expectTypeOf(query.where(POSTS.score.gt(1)).limit(1).query.compile()).toEqualTypeOf<ReturnType<typeof dsl.compile>>();

      type Row = { id: string; nickname: string | null };
      const compound = query.union(query).unionAll(query.query).union({ query: query.query });
      expectTypeOf(compound.query).toEqualTypeOf<SqlCompound<Row, never, [string, string | null]>>();
      expectTypeOf(compound.fetch()).toEqualTypeOf<Row[]>();
      const ids = createDbx(app).select(POSTS.author).from(POSTS);
      void select(MEMBERS.id).from(MEMBERS).where(MEMBERS.id.in(ids.query)).compile();
      // @ts-expect-error query is readonly
      query.query = dsl;
    };
    void check;
  });
});
