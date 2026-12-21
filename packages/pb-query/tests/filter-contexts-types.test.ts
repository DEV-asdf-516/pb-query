import { describe, expectTypeOf, it } from "vitest";
import { and, collection, f, not, or, type Condition, type RecordCondition } from "../src/index.js";
import {
  anyEq, anyLt, collectionRef, comment, compileFilter, eq, geoDistance, jsonPath, lat, length, like, lon, lower, path, recordQuery, superuserFilter, via,
  type CollectionField, type CollectionTarget, type RequestTarget, type SuperuserTarget,
} from "../src/filter.js";
import { createRecords as createJsvmRecords, type JsvmApp } from "../src/jsvm.js";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { select } from "../src/sql.js";
import { COMMENTS, DAILY_TOTALS, MEMBERS, POSTS, TEAMS } from "./record-fixture.js";

const PLACES = collection("places", "base", { id: f.text(), spot: f.geoPoint(), category: f.select(["a", "b"]) });
const place = collectionRef(PLACES);
const member = collectionRef(MEMBERS, "m");
const post = collectionRef(POSTS);
const reference = anyEq(member(MEMBERS.nickname), POSTS.title);
declare const onRequest: Condition<RequestTarget, "posts">;

describe("query context types", () => {
  it("type a reference's fields, relations and operands like the collection's own [api:filter.collection.reference] [api:filter.collection.alias] [api:filter.collection.refused-shared-alias]", () => {
    expectTypeOf(member(MEMBERS.nickname)).toEqualTypeOf<CollectionField<"members", typeof MEMBERS.nickname>>();
    expectTypeOf(reference).toEqualTypeOf<Condition<CollectionTarget, "posts">>();
    expectTypeOf(eq("x", member(path(MEMBERS.team, TEAMS.title)))).toEqualTypeOf<Condition<CollectionTarget, never>>();
    expectTypeOf(anyEq(post(via(COMMENTS.post, COMMENTS.message)), "x")).toEqualTypeOf<Condition<CollectionTarget, never>>();
    expectTypeOf(anyEq(lower(member(MEMBERS.nickname)), POSTS.title)).toEqualTypeOf<Condition<CollectionTarget, "posts">>();
    expectTypeOf(anyEq(length(post(POSTS.tags)), jsonPath(post(POSTS.meta), "views"))).toEqualTypeOf<Condition<CollectionTarget, never>>();
    expectTypeOf(anyEq(lower(place(PLACES.category)), "a")).toEqualTypeOf<Condition<CollectionTarget, never>>();
    const check = () => {
      // @ts-expect-error: a field of another collection
      member(POSTS.title);
      // @ts-expect-error: no such field
      member(MEMBERS.missing);
      // @ts-expect-error: a back-relation without a field
      post(via(COMMENTS.post));
      // @ts-expect-error: not one of the select's values
      anyEq(post(POSTS.tags), "sport");
      // @ts-expect-error: another domain
      anyEq(member(MEMBERS.nickname), POSTS.score);
      // @ts-expect-error: a score has no lower case
      lower(post(POSTS.score));
      // @ts-expect-error: the distances to all records compare as any-of only
      eq(geoDistance(lon(place(PLACES.spot)), lat(place(PLACES.spot)), 2, 3), 1);
      anyLt(geoDistance(lon(place(PLACES.spot)), lat(place(PLACES.spot)), 2, 3), 1);
      // @ts-expect-error: an SQL table
      collectionRef(DAILY_TOTALS);
    };
    void check;
  });

  it("give and(), or() and not() the narrower context", () => {
    const plain = eq(POSTS.score, 1);
    expectTypeOf(plain).toEqualTypeOf<RecordCondition<"posts">>();
    expectTypeOf(not(reference)).toEqualTypeOf<Condition<CollectionTarget, "posts">>();
    expectTypeOf(comment(reference, "x")).toEqualTypeOf<Condition<CollectionTarget, "posts">>();
    const check = (app: JsvmApp) => {
      const jsvm = createJsvmRecords(app).from(POSTS);
      for (const mixed of [and(plain, reference), and(reference, plain), or(POSTS.title.eq("x"), reference), plain.and(reference), reference.or(plain)]) {
        jsvm.where(mixed);
        // @ts-expect-error: a plain Record condition no longer
        expectTypeOf(mixed).toExtend<RecordCondition<"posts">>();
      }
      // @ts-expect-error: @request in one part
      jsvm.where(and(reference, onRequest));
      // @ts-expect-error: @request in one part
      jsvm.where(plain.or(onRequest));
      const rule: Condition<RequestTarget, "posts">[] = [plain, reference, onRequest, and(plain, reference, onRequest), POSTS.title.eq("x")];
      void rule;
    };
    void check;
  });

  it("let JSVM queries take references and no @request operands", () => {
    const check = (app: JsvmApp) => {
      const query = createJsvmRecords(app).from(POSTS);
      query.where(reference).fetchAll();
      query.where(eq(POSTS.score, 1)).where(POSTS.title.eq("x"));
      query.where(superuserFilter(reference));
      compileFilter(reference);
      // @ts-expect-error: @request belongs in rules
      query.where(onRequest);
      // @ts-expect-error: the mark changes nothing for JSVM queries
      query.where(superuserFilter(onRequest));
      // @ts-expect-error: @request belongs in rules
      compileFilter(onRequest);
      // @ts-expect-error: a condition of another collection
      query.where(anyEq(member(MEMBERS.nickname), TEAMS.title));
    };
    void check;
  });

  it("let SDK queries take references only inside superuserFilter() [api:filter.collection.refused-client]", () => {
    const check = (pb: SdkClient) => {
      const query = createRecords(pb).from(POSTS);
      query.where(eq(POSTS.score, 1)).where(POSTS.title.eq("x"));
      // @ts-expect-error: not marked
      query.where(reference);
      // @ts-expect-error: not marked
      query.where(onRequest);
      // @ts-expect-error: one part is not marked
      query.where(and(superuserFilter(reference), reference));
      query.where(superuserFilter(reference));
      query.where(superuserFilter(onRequest));
      query.where(superuserFilter(eq(POSTS.score, 1)));
      query.where(and(eq(POSTS.score, 1), superuserFilter(reference)));
      query.where(not(superuserFilter(or(reference, onRequest))));
      // @ts-expect-error: a condition of another collection
      query.where(superuserFilter(eq(TEAMS.title, "x")));
      const both: Condition<CollectionTarget | SuperuserTarget, "posts"> = superuserFilter(reference);
      void both;
    };
    void check;
  });

  it("keep references out of SQL and SQL conditions out of filters", () => {
    const check = () => {
      // @ts-expect-error: a reference in SQL
      select(POSTS.id).from(POSTS).where(reference);
      // @ts-expect-error: a marked condition in SQL
      select(POSTS.id).from(POSTS).where(superuserFilter(eq(POSTS.score, 1)));
      // @ts-expect-error: an SQL condition
      superuserFilter(POSTS.score.isNull());
      // @ts-expect-error: a shared query takes plain Record conditions
      recordQuery().from(POSTS).where(reference);
      // @ts-expect-error: a reference is no field to select
      recordQuery().select(member(MEMBERS.nickname)).from(POSTS);
      like(member(MEMBERS.nickname), "x");
    };
    void check;
  });
});
