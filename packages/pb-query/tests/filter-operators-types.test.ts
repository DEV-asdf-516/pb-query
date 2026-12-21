import { describe, expectTypeOf, it } from "vitest";
import { and, collection, f, not, or, type RecordCondition } from "../src/index.js";
import {
  anyEq, anyGt, anyGte, anyLike, anyLt, anyLte, anyNe, anyNotLike, comment, compileFilter, eq, gt, gte, like, lt, lte, ne, notLike, path, recordQuery, via,
} from "../src/filter.js";
import { createRecords as createJsvmRecords, type JsvmApp } from "../src/jsvm.js";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { fn, param, select } from "../src/sql.js";
import { COMMENTS, MEMBERS, POSTS, TEAMS } from "./record-fixture.js";

const FILES = collection("files", "auth", { id: f.text(), secret: f.password(), place: f.geoPoint(), kind: f.select(["image", "text"]) });
const level = path(POSTS.editors, MEMBERS.nickname);

describe("filter operator types", () => {
  it("compare a field with values and fields of its domain on either side [api:filter.sign.eq] [api:filter.sign.neq] [api:filter.sign.lt] [api:filter.sign.lte] [api:filter.sign.gt] [api:filter.sign.gte] [api:filter.empty.equal] [api:filter.empty.not-equal]", () => {
    expectTypeOf(eq(POSTS.score, 1)).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(ne("", POSTS.title)).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(lt(POSTS.score, POSTS.score)).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(lte(POSTS.created, new Date(0))).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(gt(POSTS.created, "2026-01-01 00:00:00.000Z")).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(gte(1, 2)).toEqualTypeOf<RecordCondition<never>>();
    expectTypeOf(eq(POSTS.title, MEMBERS.nickname)).toEqualTypeOf<RecordCondition<"posts" | "members">>();
    expectTypeOf(eq(POSTS.meta, "x")).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(eq(FILES.kind, "image")).toEqualTypeOf<RecordCondition<"files">>();
    expectTypeOf(eq(path(POSTS.author, path(MEMBERS.team, TEAMS.title)), POSTS.title)).toEqualTypeOf<RecordCondition<"posts">>();
    const check = (text: string, maybe: string | undefined) => {
      eq(POSTS.title, text);
      // @ts-expect-error: a number is no text
      eq(POSTS.title, 1);
      // @ts-expect-error: text is no number
      eq("1", POSTS.score);
      // @ts-expect-error: another domain
      eq(POSTS.title, POSTS.score);
      // @ts-expect-error: not one of the select's values
      eq(FILES.kind, "video");
      // @ts-expect-error: not one of the select's values
      ne("video", FILES.kind);
      // @ts-expect-error: only date fields take a Date
      gt(POSTS.title, new Date(0));
      // @ts-expect-error: the value can be undefined
      eq(POSTS.title, maybe);
      // @ts-expect-error: a boolean has no order
      gt(POSTS.published, true);
      // @ts-expect-error: null has no order
      lt(POSTS.score, null);
      // @ts-expect-error: two domains
      eq(1, "1");
    };
    void check;
  });

  it("have an any-of form for each sign [api:filter.sign.any-eq] [api:filter.sign.any-neq] [api:filter.sign.any-lt] [api:filter.sign.any-lte] [api:filter.sign.any-gt] [api:filter.sign.any-gte] [api:filter.sign.any-like] [api:filter.sign.any-not-like]", () => {
    for (const condition of [anyEq(level, "a"), anyNe(level, "a"), anyLt(level, "a"), anyLte(level, "a"), anyGt(level, "a"), anyGte(level, "a"), anyLike(level, "a"), anyNotLike(level, "a")]) {
      expectTypeOf(condition).toEqualTypeOf<RecordCondition<"posts">>();
    }
    expectTypeOf(anyEq(POSTS.tags, "news")).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(anyEq(via(COMMENTS.post, COMMENTS.message), POSTS.title)).toEqualTypeOf<RecordCondition<"posts">>();
    const check = () => {
      // @ts-expect-error: not one of the select's values
      anyEq(POSTS.tags, "sport");
      // @ts-expect-error: a number is no text
      anyGt(level, 1);
      // @ts-expect-error: LIKE reads text
      anyLike(level, 1);
    };
    void check;
  });

  it("read both sides of a pattern as text [api:filter.sign.like] [api:filter.sign.not-like] [api:filter.like.auto-wildcard] [api:filter.like.explicit-wildcard] [api:filter.like.field-pattern]", () => {
    expectTypeOf(like(POSTS.title, "a%")).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(notLike("text", POSTS.title)).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(like(FILES.kind, "im%")).toEqualTypeOf<RecordCondition<"files">>();
    expectTypeOf(like(POSTS.title, MEMBERS.nickname)).toEqualTypeOf<RecordCondition<"posts" | "members">>();
    const check = () => {
      // @ts-expect-error: a number field is no text
      like(POSTS.score, "1");
      // @ts-expect-error: a pattern is text
      like(POSTS.title, 1);
      // @ts-expect-error: null is no pattern
      notLike(POSTS.title, null);
      // @ts-expect-error: a Date is no pattern
      like(POSTS.created, new Date(0));
    };
    void check;
  });

  it("take true, false and null, and no value that a filter cannot hold [api:filter.literal.true] [api:filter.literal.false] [api:filter.literal.null] [api:filter.literal.number] [api:filter.literal.text-double] [api:filter.literal.text-single] [api:filter.literal.text-escape] [api:filter.parameter] [api:filter.parameter.null]", () => {
    expectTypeOf(eq(POSTS.published, true)).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(ne(false, POSTS.published)).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(eq(POSTS.meta, null)).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(anyEq(null, POSTS.author)).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(eq(POSTS.score, -1.5)).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(eq(POSTS.title, `"'\\\n`)).toEqualTypeOf<RecordCondition<"posts">>();
    const check = (bytes: Uint8Array) => {
      // @ts-expect-error: a BLOB is no filter value
      eq(POSTS.title, bytes);
      // @ts-expect-error: an SQL expression
      eq(POSTS.title, fn.lower(POSTS.title));
      // @ts-expect-error: a param() slot
      eq(POSTS.title, param.text("x"));
      // @ts-expect-error: a password field
      eq(FILES.secret, "x");
      // @ts-expect-error: a password field
      eq(FILES.secret, null);
      // @ts-expect-error: a geoPoint field
      eq(FILES.place, null);
      // @ts-expect-error: a back-relation without a field
      anyEq(via(COMMENTS.post), "x");
    };
    void check;
  });

  it("compare a nullable value only where its other members match the domain", () => {
    const check = (text: string | null, count: number | null, kind: "image" | "pdf" | null) => {
      expectTypeOf(eq(POSTS.title, text)).toEqualTypeOf<RecordCondition<"posts">>();
      expectTypeOf(ne(count, POSTS.score)).toEqualTypeOf<RecordCondition<"posts">>();
      // @ts-expect-error: text is no number, even next to null
      eq(POSTS.score, text);
      // @ts-expect-error: text is no number, even next to null
      eq(text, POSTS.score);
      // @ts-expect-error: a number is no text, even next to null
      eq(POSTS.title, count);
      // @ts-expect-error: a number is no text, even next to null
      ne(count, POSTS.title);
      // @ts-expect-error: pdf is no choice of the select
      anyNe(FILES.kind, kind);
    };
    void check;
  });

  it("belong to Record queries of their own collection [api:filter.join.and] [api:filter.join.or] [api:filter.join.precedence] [api:filter.group] [api:filter.limit.length] [api:filter.limit.expressions]", () => {
    expectTypeOf(and(eq(POSTS.score, 1), POSTS.title.eq("x"))).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(or(eq(POSTS.score, 1), not(and(like(POSTS.title, "x"), eq(POSTS.published, true))))).toEqualTypeOf<RecordCondition<"posts">>();
    const check = async (app: JsvmApp, pb: SdkClient) => {
      const many = or(...[1, 2, 3].map((score) => eq(POSTS.score, score)));
      createJsvmRecords(app).from(POSTS).where(many).fetchAll();
      await createRecords(pb).from(POSTS).where(many).fetchAll();
      recordQuery().from(POSTS).where(eq(1, 1));
      // @ts-expect-error: a condition of another collection
      recordQuery().from(POSTS).where(eq(MEMBERS.nickname, "x"));
      // @ts-expect-error: Record-only conditions are refused in SQL
      select(POSTS.id).from(POSTS).where(eq(POSTS.score, 1));
    };
    void check;
  });

  it("keep the condition's type under a comment [api:filter.comment]", () => {
    expectTypeOf(comment(eq(POSTS.score, 1), "one")).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(comment(POSTS.score.eq(1), "one")).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(compileFilter(comment(POSTS.score.eq(1), "one")).expression).toEqualTypeOf<string>();
    const check = () => {
      // @ts-expect-error: an SQL condition
      comment(POSTS.score.isNull(), "one");
      // @ts-expect-error: the text is required
      comment(POSTS.score.eq(1));
    };
    void check;
  });
});
