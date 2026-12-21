import { describe, expect, it, vi } from "vitest";
import { EMPTY_CONDITION, InvalidIdentifierError, PbQueryError, alias, and, collection, f, not, or, table, type Condition } from "../src/index.js";
import {
  anyEq, anyGt, anyLt, collectionRef, comment, compileFilter, compileRecordQuery, each, eq, filter, geoDistance, gt, jsonPath, lat, length, like, lon, lower, path, recordQuery, strftime, superuserFilter, via,
  type CollectionTarget, type SuperuserTarget,
} from "../src/filter.js";
import { createRecords as createJsvmRecords, type JsvmRecordsApp } from "../src/jsvm.js";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { select } from "../src/sql.js";
import { COMMENTS, DAILY_TOTALS, MEMBERS, POSTS, TEAMS } from "./record-fixture.js";

const PLACES = collection("places", "base", { id: f.text(), category: f.select(["a", "b"]), marks: f.select(["a", "b"], { multi: true }), starts: f.date(), spot: f.geoPoint(), secret: f.password() });
const member = collectionRef(MEMBERS);
const m = collectionRef(MEMBERS, "m");
const post = collectionRef(POSTS, "p");
const place = collectionRef(PLACES);

const text = (condition: Condition<CollectionTarget>) => compileFilter(condition).expression;
/** A field under a request reference, as the rule operands have it. */
const requestField = (name: string) => ({ node: { ...POSTS.title.node, table: "@request.auth", alias: "@request.auth", name, recordPath: true as const } });
const requestCondition = eq(requestField("id") as never, "x" as never) as unknown as Condition<CollectionTarget | SuperuserTarget, "posts">;

function jsvm() {
  const findRecordsByFilter = vi.fn(() => []);
  return { findRecordsByFilter, records: createJsvmRecords({ findRecordsByFilter } as unknown as JsvmRecordsApp) };
}
function sdk() {
  const getFullList = vi.fn<(options: { filter?: string }) => Promise<never[]>>(() => Promise.resolve([]));
  const getList = vi.fn(() => Promise.resolve({ page: 1, perPage: 1, totalItems: 0, totalPages: 0, items: [] }));
  const service = vi.fn(() => ({ getFullList, getList }));
  return { getFullList, getList, service, records: createRecords({ filter: (raw: string) => raw, collection: service } as unknown as SdkClient) };
}

describe("collection references", () => {
  it("names the collection, an alias and the field [api:filter.collection.reference] [api:filter.collection.alias]", () => {
    expect(compileFilter(anyEq(member(MEMBERS.nickname), POSTS.title))).toEqual({ expression: "@collection.members.nickname ?= title", params: {} });
    expect(compileFilter(eq("x", m(MEMBERS.nickname)))).toEqual({ expression: "{:p0} = @collection.members:m.nickname", params: { p0: "x" } });
    expect(text(anyEq(m(path(MEMBERS.team, TEAMS.title)), POSTS.title))).toBe("@collection.members:m.team.title ?= title");
    expect(text(anyEq(post(via(COMMENTS.post, COMMENTS.message)), "x"))).toBe("@collection.posts:p.comments_via_post.message ?= {:p0}");
    expect(text(anyEq(collectionRef(alias(MEMBERS, "other"))(alias(MEMBERS, "other").nickname), "x"))).toBe("@collection.members.nickname ?= {:p0}");
    expect(Object.isFrozen(m(MEMBERS.nickname)) && Object.isFrozen(m(MEMBERS.nickname).node)).toBe(true);
    expect(POSTS.title.node.table).toBe("posts");
  });

  it("takes every modifier, path and function", () => {
    expect(text(anyEq(lower(member(MEMBERS.nickname)), "x"))).toBe("@collection.members.nickname:lower ?= {:p0}");
    expect(text(anyEq(lower(place(PLACES.category)), "a"))).toBe("@collection.places.category:lower ?= {:p0}");
    expect(text(anyEq(place(PLACES.marks), "a"))).toBe("@collection.places.marks:each ?= {:p0}");
    expect(text(anyEq(each(place(PLACES.category)), "a"))).toBe("@collection.places.category:each ?= {:p0}");
    expect(text(anyEq(jsonPath(post(POSTS.meta), "views"), 1))).toBe("@collection.posts:p.meta.views ?= {:p0}");
    expect(text(anyEq(strftime("%Y", place(PLACES.starts)), "2026"))).toBe("strftime({:p0}, @collection.places.starts) ?= {:p1}");
    const distance = geoDistance(lon(place(PLACES.spot)), lat(place(PLACES.spot)), 1, 2);
    expect(text(anyLt(distance, 5))).toBe("geoDistance(@collection.places.spot.lon, @collection.places.spot.lat, {:p0}, {:p1}) ?< {:p2}");
    expect(() => (gt as (a: unknown, b: unknown) => unknown)(distance, 5)).toThrow(PbQueryError);
    expect(() => (lower as (a: unknown) => unknown)(place(PLACES.marks))).toThrow(PbQueryError);
    expect(() => (eq as (a: unknown, b: unknown) => unknown)(place(PLACES.secret), "x")).toThrow(PbQueryError);
  });

  it("has several values, so not() swaps all-of and any-of", () => {
    expect(text(not(eq(member(MEMBERS.nickname), "x")))).toBe("@collection.members.nickname ?!= {:p0}");
    expect(text(not(anyEq(member(MEMBERS.nickname), "x")))).toBe("@collection.members.nickname != {:p0}");
    expect(text(not(anyGt(length(place(PLACES.marks)), 1)))).toBe("@collection.places.marks:length <= {:p0}");
  });

  it("keeps the reference when path() continues from it and in every kind of condition", () => {
    const team = path(m(MEMBERS.team), TEAMS.title);
    const base = "@collection.members:m.team.title";
    expect(text(anyEq(team, "x"))).toBe(`${base} ?= {:p0}`);
    expect(text(team.any().eq("x") as never)).toBe(`${base} ?= {:p0}`);
    expect(text(not(team.all().contains("x") as never))).toBe(`${base} ?!~ {:p0}`);
    expect(text(path(m(MEMBERS.team), TEAMS.id).isEmpty() as never)).toContain("@collection.members:m.team.id");
    expect(text(filter`${m(MEMBERS.nickname)} ?= ${"x"}` as never)).toBe("@collection.members:m.nickname ?= {:p0}");
  });

  it("refuses one alias for two references and allows one reference several times [api:filter.collection.refused-shared-alias]", () => {
    const shared = collectionRef(TEAMS, "m")(TEAMS.title);
    expect(() => text(and(anyEq(m(MEMBERS.nickname), "x"), anyEq(shared, "y")))).toThrow("@collection.members:m and @collection.teams:m share one alias");
    expect(() => text(or(eq(POSTS.score, 1), not(and(anyEq(lower(shared), "y"), comment(anyEq(1, length(m(MEMBERS.team))), "z")))))).toThrow(PbQueryError);
    expect(() => text(anyEq(shared, m(MEMBERS.nickname)))).toThrow(PbQueryError);
    // SQLite compares aliases without case, and an alias can meet the join name of a collection.
    expect(() => text(and(anyEq(m(MEMBERS.nickname), "x"), anyEq(collectionRef(MEMBERS, "M")(MEMBERS.nickname), "y")))).toThrow(PbQueryError);
    const ALIAS_M = collection("alias_m", "base", { id: f.text() });
    expect(() => text(and(anyEq(m(MEMBERS.nickname), "x"), anyEq(collectionRef(ALIAS_M)(ALIAS_M.id), "y")))).toThrow(PbQueryError);
    expect(text(and(anyEq(m(MEMBERS.nickname), "x"), anyEq(m(MEMBERS.team), "y"), anyEq(member(MEMBERS.team), "z")))).toBe(
      "@collection.members:m.nickname ?= {:p0} && @collection.members:m.team ?= {:p1} && @collection.members.team ?= {:p2}",
    );
    // Each filter has its own aliases.
    expect(text(anyEq(shared, "y"))).toBe("@collection.teams:m.title ?= {:p0}");
  });

  it("refuses SQL tables, bad aliases and what is no field of the collection", () => {
    expect(() => collectionRef(DAILY_TOTALS as never)).toThrow(PbQueryError);
    expect(() => collectionRef(table("plain", { id: f.text() }) as never)).toThrow(PbQueryError);
    for (const bad of ["", "a b", "a.b", "x:y", "x = 1 || "]) expect(() => collectionRef(MEMBERS, bad)).toThrow(InvalidIdentifierError);
    for (const bad of [POSTS.title, m(MEMBERS.nickname), via(MEMBERS.team), lower(MEMBERS.nickname), "nickname", undefined]) expect(() => member(bad as never)).toThrow(PbQueryError);
  });

  it("is refused in SQL", () => {
    const reference = m(MEMBERS.nickname);
    expect(() => select(POSTS.id).from(POSTS).where(anyEq(reference, POSTS.title) as never).compile()).toThrow(PbQueryError);
    expect(() => select(POSTS.id).from(POSTS).where(POSTS.title.eq(reference as never)).compile()).toThrow(PbQueryError);
  });
});

describe("query contexts", () => {
  const reference = anyEq(m(MEMBERS.nickname), POSTS.title);

  it("lets JSVM queries take references and refuses @request before a call", () => {
    const { findRecordsByFilter, records } = jsvm();
    records.from(POSTS).where(reference).fetchAll();
    expect(findRecordsByFilter).toHaveBeenCalledExactlyOnceWith("posts", "@collection.members:m.nickname ?= title", "", 0, 0, {});
    for (const condition of [requestCondition, superuserFilter(requestCondition), and(eq(POSTS.score, 1), not(requestCondition))]) {
      expect(() => records.from(POSTS).where(condition as never).fetchAll()).toThrow("queries take no @request operands");
    }
    expect(findRecordsByFilter).toHaveBeenCalledOnce();
  });

  it("refuses references and @request in SDK queries before a request [api:filter.collection.refused-client]", async () => {
    const { service, records } = sdk();
    for (const condition of [reference, requestCondition, and(eq(POSTS.score, 1), not(reference)), comment(reference, "x"), or(superuserFilter(reference), reference)]) {
      const query = records.from(POSTS).where(condition as never);
      expect(() => query.fetchAll()).toThrow("superuserFilter()");
      expect(() => query.fetchPage(1, 10)).toThrow(PbQueryError);
      await expect(query.fetchFirst()).rejects.toThrow(PbQueryError);
      await expect(query.fetchOne()).rejects.toThrow(PbQueryError);
    }
    expect(service).not.toHaveBeenCalled();
  });

  it("sends what superuserFilter() marks, with the same text, and only that", async () => {
    const { getFullList, records } = sdk();
    const marked = superuserFilter(or(reference, requestCondition));
    await records.from(POSTS).where(marked).fetchAll();
    await records.from(POSTS).where(and(eq(POSTS.published, true), not(comment(marked, "x")))).fetchAll();
    await records.from(POSTS).where(superuserFilter(eq(POSTS.published, true))).fetchAll();
    expect(getFullList.mock.calls.map(([options]) => options.filter)).toEqual([
      "@collection.members:m.nickname ?= title || @request.auth.id = {:p0}",
      "// x\npublished = true && (@collection.members:m.nickname != title && @request.auth.id != {:p0})",
      "published = true",
    ]);
  });

  it("keeps aliases apart across marked and unmarked parts and leaves an empty condition alone", () => {
    const shared = superuserFilter(anyEq(collectionRef(TEAMS, "m")(TEAMS.title), "x"));
    expect(() => text(and(reference, shared))).toThrow("share one alias");
    expect(superuserFilter(EMPTY_CONDITION)).toBe(EMPTY_CONDITION);
    expect(() => select(POSTS.id).from(POSTS).where(superuserFilter(eq(POSTS.score, 1)) as never).compile()).toThrow(PbQueryError);
  });

  it("leaves conditions without references unchanged on both runtimes", () => {
    const query = recordQuery().from(POSTS).where(and(like(POSTS.title, "x"), POSTS.tags.any().eq("news")));
    expect(compileRecordQuery(query, "sdk")).toEqual(compileRecordQuery(query));
    expect(compileRecordQuery(query).filter).toBe("title ~ {:p0} && tags:each ?= {:p1}");
  });
});
