import PocketBase, { BaseAuthStore, ClientResponseError } from "pocketbase";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eq, gt, like } from "../src/filter.js";
import { InvalidIdentifierError, META, PbQueryError, alias, and, collection, dynamicCollection, f } from "../src/index.js";
import { COLLECTION_METADATA, createCollections, createRecords } from "../src/sdk.js";
import { MEMBERS, POSTS } from "./record-fixture.js";

const STATS = collection("stats", "view", { id: f.text({ required: true }) });
const COMMON = { system: false, hidden: false, presentable: false };
const RULES = { listRule: null, viewRule: "", createRule: "@request.auth.id != ''", updateRule: null, deleteRule: "" };
const AUTH_RULES = { authRule: "verified = true", manageRule: null };
const posts = {
  id: "pbc_posts",
  name: "posts",
  type: "base",
  system: false,
  indexes: [],
  created: "",
  updated: "",
  ...RULES,
  fields: [
    { ...COMMON, id: "t1", name: "id", type: "text", min: 15, primaryKey: true },
    { ...COMMON, id: "s1", name: "state", type: "select", values: ["a"], maxSelect: 1 },
  ],
};
const members = { ...posts, id: "pbc_members", name: "members", type: "auth", ...AUTH_RULES, mfa: { enabled: true, duration: 1, rule: "level > 0" }, authToken: { secret: "SECRET" }, oauth2: { providers: [{ clientSecret: "SECRET" }] } };
const stats = { ...posts, id: "pbc_stats", name: "stats", type: "view", viewQuery: "SELECT SECRET" };

const FIELDS = [
  { ...COMMON, id: "t1", name: "id", kind: "text", min: 15, primaryKey: true },
  { ...COMMON, id: "s1", name: "state", kind: "select", values: ["a"], maxSelect: 1 },
];
const LIVE = { id: "pbc_posts", name: "posts", kind: "base", system: false, fields: FIELDS };
const LISTED = [
  { ...LIVE, rules: RULES },
  { ...LIVE, id: "pbc_members", name: "members", kind: "auth", rules: { ...RULES, ...AUTH_RULES, mfaRule: "level > 0" } },
  { ...LIVE, id: "pbc_stats", name: "stats", kind: "view", rules: { listRule: null, viewRule: "" } },
];

function clientOf(answer: unknown, status = 200) {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (url: string, { signal, ...init }: RequestInit) => {
    sent.push({ url, ...init });
    await Promise.resolve();
    signal?.throwIfAborted();
    return new Response(JSON.stringify(answer), { status });
  });
  return { pb: new PocketBase("http://pb.test", new BaseAuthStore()), sent };
}
/** Fewer items than perPage: the SDK would ask for another page of a full one. */
const page = { page: 1, perPage: 30, totalItems: 3, totalPages: 1, items: [posts, members, stats] };

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: ClientResponseError) => ({ isNative: error instanceof ClientResponseError, status: error.status, isAbort: error.isAbort, response: error.response }),
  );

afterEach(() => vi.unstubAllGlobals());

describe("createCollections of pb-query/sdk", () => {
  it("reads one collection and its rules with one native request each [api:sdk.Client.collections] [api:sdk.CollectionService.getOne] [api:sdk.collection.name] [api:sdk.collection.fields] [api:sdk.collection.system] [api:sdk.collection.listRule] [api:sdk.collection.viewRule] [api:sdk.collection.createRule] [api:sdk.collection.updateRule] [api:sdk.collection.deleteRule] [api:sdk.AuthCollectionModel.authRule] [api:sdk.AuthCollectionModel.manageRule] [api:sdk.AuthCollectionModel.mfa] [api:sdk.MFAConfig.rule] [api:sdk.CollectionField.index] [api:sdk.CollectionField.id] [api:sdk.CollectionField.name] [api:sdk.CollectionField.type] [api:sdk.CollectionField.system] [api:sdk.CollectionField.hidden] [api:sdk.CollectionField.presentable]", async () => {
    const options = { headers: { a: "1" }, query: { q: 1 }, trace: "on" };
    const native = clientOf(posts);
    await native.pb.collections.getOne("posts");
    await native.pb.collections.getOne("posts", structuredClone(options));
    const { pb, sent } = clientOf(posts);
    const collections = createCollections(pb);
    expect(sent).toEqual([]);
    expect(await collections.get(alias(POSTS, "p"))).toStrictEqual(LIVE);
    expect(await collections.rules(POSTS, options)).toStrictEqual(RULES);
    expect(sent).toEqual(native.sent);
    expect(options).toEqual({ headers: { a: "1" }, query: { q: 1 }, trace: "on" });

    const auth = createCollections(clientOf(members).pb);
    expect(await auth.rules(MEMBERS)).toStrictEqual({ ...RULES, ...AUTH_RULES, mfaRule: "level > 0" });
    expect(JSON.stringify(await auth.get(MEMBERS))).not.toContain("SECRET");
    expect(await createCollections(clientOf(stats).pb).rules(STATS)).toStrictEqual({ listRule: null, viewRule: "" });
  });

  it("reads a page, all and the first match with the native requests [api:sdk.CollectionService.getList] [api:sdk.CollectionService.getFullList#1] [api:sdk.CollectionService.getFullList#2] [api:sdk.CollectionService.getFirstListItem] [api:sdk.CollectionModel] [api:sdk.BaseCollectionModel.type] [api:sdk.ViewCollectionModel.type] [api:sdk.AuthCollectionModel.type]", async () => {
    const options = { filter: "system = false", sort: "name", query: { q: 1 } };
    const native = clientOf(page);
    await native.pb.collections.getList(1, 3, structuredClone(options));
    await native.pb.collections.getFullList({ ...structuredClone(options), batch: 50 });
    await native.pb.collections.getFullList(50, structuredClone(options));
    await native.pb.collections.getFullList();
    await native.pb.collections.getFirstListItem("system = false", { query: { q: 1 } });
    const { pb, sent } = clientOf(page);
    const collections = createCollections(pb);
    const notSystem = eq(COLLECTION_METADATA.system, false);
    const typed = { where: notSystem, orderBy: [COLLECTION_METADATA.name.asc()], query: { q: 1 } };
    const result = await collections.fetchPage(1, 3, typed);
    expect(result).toStrictEqual({ ...page, items: LISTED });
    expect(JSON.stringify(result)).not.toContain("SECRET");
    expect(await collections.fetchAll({ ...typed, batch: 50 })).toStrictEqual(LISTED);
    expect(await collections.fetchAll(50, typed)).toStrictEqual(LISTED);
    expect(await collections.fetchAll()).toStrictEqual(LISTED);
    expect(await collections.getFirstListItem(notSystem, { query: { q: 1 } })).toStrictEqual(LISTED[0]);
    expect(sent).toEqual(native.sent);
    expect(typed.query).toEqual({ q: 1 });
    const byName = [COLLECTION_METADATA.name.asc()];
    const mixed = [
      // @ts-expect-error a filter text beside where
      () => collections.fetchPage(1, 3, { where: notSystem, filter: "system = true" }),
      // @ts-expect-error a filter text in params beside orderBy
      () => collections.fetchAll({ orderBy: byName, params: { filter: "system = true" } }),
      // @ts-expect-error a sort text in query beside where
      () => collections.fetchPage(1, 20, { where: notSystem, query: { sort: "-id" } }),
      // @ts-expect-error a sort text in params beside where
      () => collections.fetchAll(50, { where: notSystem, params: { sort: "-id" } }),
      // @ts-expect-error the page belongs to the call
      () => collections.fetchPage(1, 20, { query: { page: 2 } }),
      // @ts-expect-error NULLS FIRST is SQL-only
      () => collections.fetchAll({ orderBy: [COLLECTION_METADATA.name.asc().nullsFirst()] }),
    ];
    const before = sent.length;
    for (const read of mixed) await expect(read()).rejects.toThrow(PbQueryError);
    expect(sent.length).toBe(before);
  });

  it("rejects with the native errors and cancellations", async () => {
    for (const status of [400, 401, 403, 404]) {
      const answer = { status, message: "no", data: {} };
      const native = await failure(clientOf(answer, status).pb.collections.getOne("posts"));
      const collections = createCollections(clientOf(answer, status).pb);
      for (const read of [() => collections.get(POSTS), () => collections.rules(POSTS), () => collections.fetchPage(1, 2), () => collections.fetchAll(), () => collections.getFirstListItem("id = 1")]) {
        expect(await failure(read())).toEqual(native);
      }
    }
    const none = { ...page, items: [] };
    expect(await failure(createCollections(clientOf(none).pb).getFirstListItem("id = 1"))).toEqual(await failure(clientOf(none).pb.collections.getFirstListItem("id = 1")));
    const collections = createCollections(clientOf(posts).pb);
    expect(await Promise.all([failure(collections.get(POSTS)), failure(collections.get(POSTS))])).toEqual([expect.objectContaining({ isNative: true, isAbort: true }), undefined]);
  });

  it("refuses responses without a member instead of reading it as locked", async () => {
    await expect(createCollections(clientOf({ ...posts, viewRule: undefined }).pb).rules(POSTS)).rejects.toThrow("the collection of the response has no viewRule");
    await expect(createCollections(clientOf({ ...posts, fields: [{ name: "id" }] }).pb).get(POSTS)).rejects.toThrow(PbQueryError);
    await expect(createCollections(clientOf(posts).pb).rules(MEMBERS)).rejects.toThrow("members is declared as an auth collection, but the live one is not");
  });

  it("leaves the native service as it is [api:sdk.CollectionService.baseCrudPath] [api:sdk.CollectionService.decode] [api:sdk.CollectionService.client] [api:sdk.CollectionService.constructor]", () => {
    const { pb } = clientOf(posts);
    const service = pb.collections;
    createCollections(pb);
    expect(pb.collections).toBe(service);
    expect(service.client).toBe(pb);
    expect(service.baseCrudPath).toBe("/api/collections");
    expect(service.decode(posts)).toBe(posts);
    expect((Reflect.construct(service.constructor, [pb]) as typeof service).baseCrudPath).toBe("/api/collections");
  });
});

describe("dynamicCollection", () => {
  it("compiles queries and writes like the native calls", async () => {
    const native = clientOf({ ...page, items: [{ id: "n1" }] });
    const notes = native.pb.collection("notes");
    await notes.getFullList({ filter: native.pb.filter("title = {:p0} && score > {:p1} && title ~ {:p2}", { p0: "a'b", p1: 1, p2: "x" }), sort: "-score,id", fields: "id,title" });
    await notes.create({ title: "t", "score+": 1 });
    const { pb, sent } = clientOf({ ...page, items: [{ id: "n1" }] });
    const records = createRecords(pb);
    const NOTES = dynamicCollection("notes", "base", ["title", "score"] as string[]);
    const { id, title, score } = NOTES as Record<string, (typeof NOTES)[string]>;
    await records.select(id!, title!).from(NOTES).where(and(eq(title!, "a'b"), gt(score!, 1), like(title!, "x"))).orderBy(score!.desc(), id!.asc()).fetchAll();
    await records.create(NOTES, { title: "t", "score+": 1 });
    expect(sent).toEqual(native.sent);
  });

  it("takes identifiers only, keeps id a text field and has no ID", () => {
    const NOTES = dynamicCollection("notes", "view", ["id", "title"]);
    expect(Object.keys(NOTES)).toEqual(["id", "title"]);
    expect(NOTES.id.node.spec).toMatchObject({ kind: "text", required: true });
    expect(NOTES[META]).toMatchObject({ name: "notes", kind: "view", id: undefined, recordApi: true });
    expect(Object.isFrozen(NOTES.title)).toBe(true);
    for (const name of ["a b", "", "x = 1 || id", "a.b", "@request.auth.id", "title:lower", "1a"]) {
      expect(() => dynamicCollection("notes", "base", [name]), name).toThrow(InvalidIdentifierError);
      expect(() => dynamicCollection(name, "base", []), name).toThrow(InvalidIdentifierError);
    }
    expect(collection("notes", "base", { title: f.text() }).title).not.toHaveProperty("node.spec.kind", "json");
  });
});
