import { describe, expect, expectTypeOf, it } from "vitest";
import { META, alias, and, f, type FieldDef, type Aliased, type RecordCondition, type SharedCondition, type SqlCondition } from "../src/index.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./schema-fixture.js";

describe("type contract", () => {
  it("infers value types per field kind", () => {
    expectTypeOf(POSTS.title.eq("x")).toEqualTypeOf<SharedCondition<"posts">>();
    expectTypeOf(POSTS.title.eq(MEMBERS.nickname)).toEqualTypeOf<SharedCondition<"posts" | "members">>();
    expectTypeOf(POSTS.score.eq(1)).toEqualTypeOf<SharedCondition<"posts">>();
    expectTypeOf(POSTS.published.eq(true)).toEqualTypeOf<SharedCondition<"posts">>();
    expectTypeOf(POSTS.created.gt("2024-01-01")).toEqualTypeOf<SharedCondition<"posts">>();
    expectTypeOf(POSTS.created.gt(new Date())).toEqualTypeOf<SharedCondition<"posts">>();
    expectTypeOf(POSTS.status.eq("draft")).toEqualTypeOf<SharedCondition<"posts">>();
    expectTypeOf(POSTS.status.eq(POSTS.title)).toEqualTypeOf<SharedCondition<"posts">>();
    expectTypeOf(POSTS.tags.any().eq).parameter(0).toEqualTypeOf<"news" | "guide">();
    expectTypeOf(POSTS.author.eq("m1")).toEqualTypeOf<SharedCondition<"posts">>();
    expectTypeOf(POSTS.author.eq(MEMBERS.id)).toEqualTypeOf<SharedCondition<"posts" | "members">>();
    expectTypeOf(POSTS.editors.any().eq).parameter(0).toEqualTypeOf<string>();
    expectTypeOf(POSTS.attachments.all().eq).parameter(0).toEqualTypeOf<string>();
    expectTypeOf(POSTS.title.contains("x")).toEqualTypeOf<SharedCondition<"posts">>();
    expectTypeOf(POSTS.cover.isEmpty()).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(POSTS.score.isNull()).toEqualTypeOf<SqlCondition<"posts">>();
  });

  it("accepts same-domain field comparisons", () => {
    POSTS.author.eq(MEMBERS.id);
    POSTS.status.eq(POSTS.title);
    POSTS.score.gt(MEMBERS.level);
  });

  it("declares relations with the record type and target-name literal as type arguments", () => {
    const author = f.relation<{ id: string }, "members">("members");
    type TargetOf<F> = F extends FieldDef<infer D> ? D["target"] : never;
    expectTypeOf<TargetOf<typeof author>>().toEqualTypeOf<"members">();
    expect(author.spec.relation).toEqual({ target: "members", cardinality: "single" });
    void f.relation<{ id: string }, "members">("members", { multi: true });
  });

  it("rejects unknown members, wrong values and operator-kind mismatches", () => {
    // Type-only cases: never executed, checked by tsc.
    const invalid = () => {
      // @ts-expect-error a relation needs the target name as its second type argument
      f.relation<{ id: string }>("members");
      // @ts-expect-error the target value must be the declared target-name literal
      f.relation<{ id: string }, "members">("posts");
      // @ts-expect-error the target value must be the declared target-name literal (multi)
      f.relation<{ id: string }, "members">("posts", { multi: true });
      // @ts-expect-error unknown field
      void POSTS.nope;
      // @ts-expect-error wrong value type
      POSTS.score.eq("10");
      // @ts-expect-error value outside the select values
      POSTS.status.eq("archived");
      // @ts-expect-error text vs number field comparison
      POSTS.title.eq(POSTS.score);
      // @ts-expect-error gt on bool
      POSTS.published.gt(true);
      // @ts-expect-error contains on number
      POSTS.score.contains("1");
      // @ts-expect-error isEmpty on number
      POSTS.score.isEmpty();
      // @ts-expect-error scalar operator on a multi-value field
      POSTS.tags.eq("news");
      // @ts-expect-error json has no typed operators
      POSTS.meta.eq({ views: 1 });
      // @ts-expect-error password is write-only
      MEMBERS.password.eq("secret");
      // @ts-expect-error undefined is not a comparison value
      POSTS.title.eq(undefined);
      // @ts-expect-error null is not a comparison value
      POSTS.title.eq(null);
    };
    void invalid;
  });

  it("keeps record and SQL conditions apart", () => {
    const record = POSTS.cover.isEmpty();
    const sql = POSTS.score.isNull();
    const shared = POSTS.score.eq(1);
    expectTypeOf(and(shared, record)).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(shared.and(sql)).toEqualTypeOf<SqlCondition<"posts">>();
    expectTypeOf(and(undefined)).toEqualTypeOf<SharedCondition<never>>();
    // @ts-expect-error record and SQL conditions cannot be combined
    and(record, sql);
    // @ts-expect-error record and SQL conditions cannot be combined
    record.or(sql);
    const recordOnly: RecordCondition = shared;
    // @ts-expect-error SQL condition where a record condition is required
    const wrong: RecordCondition = sql;
    void recordOnly;
    void wrong;
  });

  it("types aliases and table kinds", () => {
    const author = alias(MEMBERS, "author");
    expectTypeOf(author).toEqualTypeOf<Aliased<typeof MEMBERS, "author">>();
    expectTypeOf(author.nickname.asc().table).toEqualTypeOf<"author" | undefined>();
    expectTypeOf(POSTS.title.as("headline").outputKey).toEqualTypeOf<"headline" | undefined>();
    expectTypeOf(DAILY_TOTALS[META].recordApi).toEqualTypeOf<false>();
    expectTypeOf(POSTS[META].recordApi).toEqualTypeOf<true>();
  });
});
