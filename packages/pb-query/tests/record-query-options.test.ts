import { describe, expect, it, vi } from "vitest";
import { PbQueryError, allFields, asc, collection, desc, excerpt, f, pick, randomSort, rowidSort, table } from "../src/index.js";
import { collectionRef, compileRecordQuery, each, jsonPath, lat, length, lower, macro, path, recordQuery, request, strftime, via, type FilterRuntime } from "../src/filter.js";
import { createRecords as createJsvmRecords, type JsvmField, type JsvmRecord, type JsvmRecordsApp } from "../src/jsvm.js";
import { createRecords, type SdkClient } from "../src/sdk.js";

const TEAMS = collection("teams", "base", { id: f.text(), title: f.text() });
const MEMBERS = collection("members", "auth", { id: f.text(), name: f.text(), bio: f.editor(), team: f.relation<{ id: string; title: string }, "teams">("teams") });
const POSTS = collection("posts", "base", {
  id: f.text(),
  title: f.text(),
  body: f.editor(),
  tags: f.select(["a", "b"], { multi: true }),
  meta: f.json<{ rank: number; author: { name: string }; rows: { key: string }[] }>(),
  place: f.geoPoint(),
  author: f.relation<{ id: string; name: string }, "members">("members"),
  parent: f.relation<{ id: string }, "posts">("posts"),
});
const NOTES = collection("notes", "base", { id: f.text(), text: f.text(), post: f.relation<{ id: string }, "posts">("posts"), writer: f.relation<{ id: string; name: string }, "members">("members") });
const CARDS = collection("cards", "base", { id: f.text(), member: f.relation<{ id: string }, "members", { readonly unique: true }>("members", { unique: true }) });

const start = recordQuery().from(POSTS);
const untyped = <F>(fn: F) => fn as unknown as (...args: unknown[]) => never;
const fieldsOf = (...items: unknown[]): string => compileRecordQuery(recordQuery().select(...(items as [])).from(POSTS as never)).fields;

function sdk() {
  const getList = vi.fn((page: number, perPage: number, options: object) => Promise.resolve({ page, perPage, totalItems: -1, totalPages: -1, items: [], options }));
  const getFullList = vi.fn((options: object) => Promise.resolve([options]));
  return { getList, getFullList, records: createRecords({ filter: (raw: string) => raw, collection: () => ({ getList, getFullList }) } as unknown as SdkClient) };
}
function jsvm(records: JsvmRecord[] = []) {
  const findRecordsByFilter = vi.fn<(...args: unknown[]) => JsvmRecord[]>(() => records);
  const expandRecords = vi.fn();
  return { findRecordsByFilter, expandRecords, records: createJsvmRecords({ findRecordsByFilter, expandRecords } as unknown as JsvmRecordsApp) };
}

describe("sorts", () => {
  it("writes field, path and JSON sorts in their direction and order [api:query.sort.asc] [api:query.sort.desc] [api:query.sort.multiple] [api:query.sort.path]", () => {
    const sort = (...sorts: object[]) => compileRecordQuery(start.orderBy(...(sorts as []))).sort;
    expect(sort(POSTS.title.asc())).toBe("title");
    expect(sort(POSTS.title.desc())).toBe("-title");
    expect(sort(path(POSTS.author, MEMBERS.name).desc(), POSTS.title.asc())).toBe("-author.name,title");
    expect(sort(asc(jsonPath(POSTS.meta, "rows", 0, "key")), desc(jsonPath(POSTS.meta, "rank")))).toBe("meta.rows.0.key,-meta.rank");
    expect(sort(asc(lat(POSTS.place)), desc(lower(POSTS.title)), asc(length(POSTS.tags)), desc(each(POSTS.tags)))).toBe("place.lat,-title:lower,tags:length,-tags:each");
    expect(sort(asc(lower(path(POSTS.author, MEMBERS.name))))).toBe("author.name:lower");
  });

  it("writes the special sorts [api:query.sort.random] [api:query.sort.rowid]", () => {
    for (const runtime of ["jsvm", "sdk"] as FilterRuntime[]) {
      expect(compileRecordQuery(start.orderBy(randomSort), runtime).sort).toBe("@random");
      expect(compileRecordQuery(start.orderBy(POSTS.title.asc(), rowidSort.desc()), runtime).sort).toBe("title,-@rowid");
      expect(compileRecordQuery(start.orderBy(rowidSort.asc()), runtime).sort).toBe("@rowid");
    }
  });

  it("refuses what names no column [api:query.sort.refused-value]", () => {
    for (const bad of [macro.now, strftime("%Y", "now"), lower(collectionRef(MEMBERS)(MEMBERS.name)), lower(request.query("q")), POSTS.title, "title", undefined, { node: { kind: "filterPath", field: { name: "x,-y" }, keys: [] } }]) {
      for (const sort of [asc, desc]) expect(() => untyped(sort)(bad)).toThrow(PbQueryError);
    }
  });
});

describe("fields", () => {
  it("writes fields, wildcards and parts of fields [api:query.fields.root] [api:query.fields.nested] [api:query.fields.wildcard]", () => {
    expect(fieldsOf(POSTS.id, POSTS.title)).toBe("id,title");
    expect(fieldsOf(allFields(POSTS))).toBe("*");
    expect(fieldsOf(POSTS.title, pick(POSTS.meta, "author", "name"), pick(POSTS.meta, "rows", "key"), pick(POSTS.place, "lon"))).toBe("title,meta.author.name,meta.rows.key,place.lon");
  });

  it("writes excerpts [api:query.fields.excerpt] [api:query.fields.excerpt-ellipsis]", () => {
    expect(fieldsOf(excerpt(POSTS.body, 20))).toBe("body:excerpt(20)");
    expect(fieldsOf(allFields(POSTS), excerpt(POSTS.body, 20, true))).toBe("*,body:excerpt(20,true)");
    expect(fieldsOf(excerpt(POSTS.body, 20, false))).toBe("body:excerpt(20)");
  });

  it("writes the same inside expands [api:query.fields.nested-wildcard]", () => {
    const query = recordQuery()
      .select(POSTS.title)
      .from(POSTS)
      .expand(POSTS.author, { select: [allFields(MEMBERS), excerpt(MEMBERS.bio, 5)] })
      .expand(path(POSTS.author, MEMBERS.team), { select: [TEAMS.title] });
    expect(compileRecordQuery(query)).toMatchObject({
      fields: "title,expand.author.*,expand.author.bio:excerpt(5),expand.author.expand.team.title",
      expand: "author,author.team",
    });
  });

  it("refuses lengths PocketBase refuses and fields without a text [api:query.fields.refused-excerpt]", () => {
    for (const max of [0, -1, 1.5, NaN, Infinity, "5", "5),id", undefined]) expect(() => untyped(excerpt)(POSTS.body, max)).toThrow(PbQueryError);
    for (const bad of [POSTS.tags, POSTS.meta, POSTS.author, path(POSTS.author, MEMBERS.name), "body", undefined]) expect(() => untyped(excerpt)(bad, 5)).toThrow(PbQueryError);
  });

  it("refuses other modifiers, keys that are syntax and fields of relations [api:query.fields.refused-modifier]", () => {
    for (const bad of [lower(POSTS.title), length(POSTS.tags), jsonPath(POSTS.meta, "rank"), POSTS.title.as("t")]) {
      expect(() => fieldsOf(bad)).toThrow("select() takes fields");
      expect(() => sdk().records.select(bad as never).from(POSTS).fetchAll()).toThrow(PbQueryError);
    }
    for (const key of ["", "a,b", "a.b", "a:excerpt(1)", "*", "a b", 0, undefined]) expect(() => untyped(pick)(POSTS.meta, key)).toThrow(PbQueryError);
    expect(() => untyped(pick)(POSTS.meta)).toThrow("needs a key");
    for (const bad of [POSTS.title, path(POSTS.parent, POSTS.meta), "meta"]) expect(() => untyped(pick)(bad, "a")).toThrow(PbQueryError);
    expect(() => fieldsOf(path(POSTS.author, MEMBERS.name))).toThrow("expand(relation, { select })");
    expect(() => untyped(start.expand)(POSTS.author, { select: [path(MEMBERS.team, TEAMS.title)] })).toThrow("expand(relation, { select })");
    expect(() => untyped(allFields)(table("plain", { id: f.text() }))).toThrow(PbQueryError);
  });

  it("are refused by JSVM queries before a call", () => {
    const { findRecordsByFilter, records } = jsvm();
    for (const item of [allFields(POSTS), excerpt(POSTS.body, 5), pick(POSTS.meta, "rank")]) {
      expect(() => records.select(item as never).from(POSTS).fetchAll()).toThrow("options of SDK queries");
      expect(() => records.from(POSTS).expand(POSTS.parent, { select: [item as never] }).fetchFirst()).toThrow("options of SDK queries");
    }
    expect(findRecordsByFilter).not.toHaveBeenCalled();
  });
});

describe("expands", () => {
  const expandOf = (relation: unknown) => compileRecordQuery(untyped(start.expand)(relation)).expand;

  it("writes relations, back-relations and any path of them [api:query.expand.single] [api:query.expand.multiple] [api:query.expand.nested] [api:query.expand.back-relation] [api:query.expand.legacy-back-relation] [api:query.expand.depth]", () => {
    expect(expandOf(POSTS.author)).toBe("author");
    expect(compileRecordQuery(start.expand(POSTS.author).expand(POSTS.parent)).expand).toBe("author,parent");
    expect(expandOf(path(POSTS.author, MEMBERS.team))).toBe("author.team");
    // The old spelling notes(post) is never written.
    expect(expandOf(via(NOTES.post))).toBe("notes_via_post");
    expect(expandOf(path(via(NOTES.post), NOTES.writer))).toBe("notes_via_post.writer");
    expect(expandOf(via(NOTES.post, NOTES.writer))).toBe("notes_via_post.writer");
    expect(expandOf(path(POSTS.author, via(NOTES.writer)))).toBe("author.notes_via_writer");
    expect(() => expandOf(via(NOTES.post, NOTES.text))).toThrow("needs a relation field");
    const parents = (depth: number): typeof POSTS.parent => (depth === 1 ? POSTS.parent : (path(POSTS.parent, parents(depth - 1)) as unknown as typeof POSTS.parent));
    expect(expandOf(parents(7))).toBe("parent.parent.parent.parent.parent.parent.parent");
  });

  it("keeps back-relations behind a relation out of conditions", () => {
    const back = path(POSTS.author, via(NOTES.writer));
    expect(() => untyped(lower)(back)).toThrow("is a back-relation");
    expect(Object.keys(back)).toEqual(["node"]);
  });

  it("tells the JSVM adapter which segments hold several records", () => {
    const fields = (names: string[]): JsvmField[] => names.map((name) => ({ getName: () => name, type: () => "text", getHidden: () => false, isMultiple: () => false }));
    const record = (id: string, expanded: Record<string, JsvmRecord[]> = {}): JsvmRecord => ({
      collection: () => ({ id: "c", name: "c", fields: Object.assign(fields(["id"]), { getByName: () => undefined }) }),
      get: () => id,
      getString: () => id,
      getFloat: () => 0,
      getBool: () => false,
      getStringSlice: () => [],
      expandedOne: (name) => expanded[name]?.[0],
      expandedAll: (name) => expanded[name] ?? [],
    });
    const card = record("card");
    const notes = [record("n1"), record("n2")];
    const author = record("author", { notes_via_writer: notes, cards_via_member: [card] });
    const { records } = jsvm([record("post", { author: [author] })]);
    const rows = records.select(POSTS.id).from(POSTS).expand(path(POSTS.author, via(NOTES.writer)), { select: [NOTES.id] }).expand(path(POSTS.author, via(CARDS.member)), { select: [CARDS.id] }).fetchAll();
    expect(rows).toEqual([{ id: "post", expand: { author: { expand: { notes_via_writer: [{ id: "n1" }, { id: "n2" }], cards_via_member: { id: "card" } } } } }]);
    const writer = record("writer", { cards_via_member: [card] });
    const deep = jsvm([record("post", { notes_via_post: [record("n1", { writer: [writer] }), record("n2")] })]);
    expect(deep.records.select(POSTS.id).from(POSTS).expand(path(via(NOTES.post), path(NOTES.writer, via(CARDS.member))), { select: [CARDS.id] }).fetchAll()).toEqual([
      { id: "post", expand: { notes_via_post: [{ expand: { writer: { expand: { cards_via_member: { id: "card" } } } } }, {}] } },
    ]);
  });
});

describe("paging", () => {
  it("passes page, perPage and skipTotal to getList [api:query.page] [api:query.per-page] [api:query.skip-total]", async () => {
    const { getList, records } = sdk();
    await records.from(POSTS).fetchPage(3, 1001);
    await records.from(POSTS).fetchPage(1, 5, { skipTotal: true });
    expect(getList.mock.calls).toEqual([[3, 1001, {}], [1, 5, { skipTotal: true }]]);
  });

  it("passes limit and offset to findRecordsByFilter and refuses what reads as no limit", () => {
    const { findRecordsByFilter, records } = jsvm();
    const query = records.from(POSTS).orderBy(rowidSort.asc());
    query.fetchAll();
    query.fetchAll({ limit: 5 });
    query.fetchAll({ offset: 2 });
    query.fetchAll({ limit: 5, offset: 2 });
    expect(findRecordsByFilter.mock.calls.map((call) => call.slice(2, 5))).toEqual([["@rowid", 0, 0], ["@rowid", 5, 0], ["@rowid", 0, 2], ["@rowid", 5, 2]]);
    for (const bad of [{ limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: NaN }, { offset: -1 }, { offset: 0.5 }]) expect(() => query.fetchAll(bad)).toThrow(PbQueryError);
    expect(findRecordsByFilter).toHaveBeenCalledTimes(4);
  });
});
