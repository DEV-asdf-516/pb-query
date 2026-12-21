import PocketBase, {
  type AuthCollectionModel,
  type BaseCollectionModel,
  type CollectionField,
  type CollectionModel,
  type CollectionService,
  type ListResult,
  type MFAConfig,
  type ViewCollectionModel,
} from "pocketbase";
import { describe, expectTypeOf, it } from "vitest";
import { eq, like } from "../src/filter.js";
import { collate, fn } from "../src/sql.js";
import { collection, dynamicCollection, f, type AnyRecordCollection, type CollectionKind, type DynamicCollection } from "../src/index.js";
import { createCollections as createJsvmCollections, createRecords as createJsvmRecords, type JsvmCollectionsApp, type JsvmRecordsApp } from "../src/jsvm.js";
import {
  COLLECTION_METADATA,
  createBatch,
  createCollections,
  createFiles,
  createRecords,
  type ListedCollection,
  type MetadataQuery,
  type MetadataSort,
  type LiveAuthRules,
  type LiveCollection,
  type LiveField,
  type LiveRules,
  type LiveViewRules,
  type ReadOf,
  type SdkClient,
  type SdkCollectionsClient,
  type SdkListResult,
} from "../src/sdk.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./record-fixture.js";

const STATS = collection("stats", "view", { id: f.text({ required: true }) });

declare const pb: PocketBase;

// Type-only: the checks are never executed.
describe("createCollections types with the installed SDK", () => {
  it("give the result types of the JSVM reader [api:sdk.Client.collections] [api:sdk.CollectionService.getOne] [api:sdk.collection.name] [api:sdk.collection.fields] [api:sdk.collection.system] [api:sdk.collection.listRule] [api:sdk.collection.viewRule] [api:sdk.collection.createRule] [api:sdk.collection.updateRule] [api:sdk.collection.deleteRule] [api:sdk.AuthCollectionModel.authRule] [api:sdk.AuthCollectionModel.manageRule] [api:sdk.AuthCollectionModel.mfa] [api:sdk.MFAConfig.rule] [api:sdk.CollectionField.index] [api:sdk.CollectionField.id] [api:sdk.CollectionField.name] [api:sdk.CollectionField.type] [api:sdk.CollectionField.system] [api:sdk.CollectionField.hidden] [api:sdk.CollectionField.presentable]", () => {
    const check = async (app: JsvmCollectionsApp, any: AnyRecordCollection) => {
      const collections = createCollections(pb);
      const live = await collections.get(POSTS);
      expectTypeOf(createJsvmCollections(app).get(POSTS)).toEqualTypeOf(live);
      expectTypeOf(live).toEqualTypeOf<LiveCollection>();
      expectTypeOf(live.fields).toEqualTypeOf<readonly LiveField[]>();
      expectTypeOf(await collections.rules(POSTS)).toEqualTypeOf<LiveRules>();
      expectTypeOf(await collections.rules(STATS)).toEqualTypeOf<LiveViewRules>();
      expectTypeOf(await collections.rules(MEMBERS)).toEqualTypeOf<LiveAuthRules>();
      expectTypeOf(await collections.rules(any)).toEqualTypeOf<LiveRules | LiveAuthRules | LiveViewRules>();
      // @ts-expect-error a view collection has no create rule
      void (await collections.rules(STATS)).createRule;
      // @ts-expect-error a base collection has no auth rule
      void (await collections.rules(POSTS)).authRule;
      // @ts-expect-error a rule can be null
      void (await collections.rules(POSTS)).viewRule.length;
      // @ts-expect-error an SQL table is no collection
      void collections.get(DAILY_TOTALS);
      // @ts-expect-error a collection object, not its name
      void collections.rules("posts");
      // @ts-expect-error secrets are no metadata
      void live.authToken;
    };
    void check;
  });

  it("give pages, lists and the first match with rules by kind [api:sdk.CollectionService.getList] [api:sdk.CollectionService.getFullList#1] [api:sdk.CollectionService.getFullList#2] [api:sdk.CollectionService.getFirstListItem] [api:sdk.CollectionModel] [api:sdk.BaseCollectionModel.type] [api:sdk.ViewCollectionModel.type] [api:sdk.AuthCollectionModel.type]", () => {
    const check = async () => {
      const collections = createCollections(pb);
      const byName = [COLLECTION_METADATA.name.asc()];
      expectTypeOf(await collections.fetchPage(1, 20, { where: eq(COLLECTION_METADATA.type, "auth"), orderBy: byName, skipTotal: true })).toEqualTypeOf<SdkListResult<ListedCollection>>();
      expectTypeOf(await collections.fetchAll({ batch: 50, orderBy: byName })).toEqualTypeOf<ListedCollection[]>();
      expectTypeOf(await collections.fetchAll(50, { orderBy: byName })).toEqualTypeOf<ListedCollection[]>();
      const first = await collections.getFirstListItem(eq(COLLECTION_METADATA.name, "posts"), { requestKey: null });
      // @ts-expect-error a collection has no such kind
      void collections.getFirstListItem(eq(COLLECTION_METADATA.type, "table"));
      // @ts-expect-error a field of a record collection is no metadata
      void collections.fetchAll({ where: eq(POSTS.title, "t") });
      // @ts-expect-error an SQL-only sort
      void collections.fetchAll({ orderBy: [fn.lower(COLLECTION_METADATA.name).asc()] });
      // @ts-expect-error an SQL-only sort
      void collections.fetchPage(1, 20, { orderBy: [collate(COLLECTION_METADATA.name, "NOCASE").asc()] });
      // @ts-expect-error an SQL-only sort
      void collections.fetchAll(50, { orderBy: [COLLECTION_METADATA.name.asc().nullsFirst()] });
      // @ts-expect-error an SQL-only sort, also in a variable of the query type
      const lowered: MetadataQuery = { orderBy: [fn.lower(COLLECTION_METADATA.name).asc()] };
      // @ts-expect-error NULLS LAST is SQL-only, also in an array of metadata sorts
      const mixed: MetadataSort[] = [COLLECTION_METADATA.created.desc(), COLLECTION_METADATA.name.asc().nullsLast()];
      const sorts: MetadataSort[] = [COLLECTION_METADATA.created.desc(), COLLECTION_METADATA.name.asc()];
      const query: MetadataQuery = { where: eq(COLLECTION_METADATA.system, false), orderBy: sorts };
      void [lowered, mixed];
      void collections.fetchAll(query);
      // @ts-expect-error a filter text beside where
      void collections.fetchAll({ where: eq(COLLECTION_METADATA.system, false), params: { filter: "system = true" } });
      // @ts-expect-error a sort text beside orderBy
      void collections.fetchPage(1, 20, { orderBy: byName, query: { sort: "-id" } });
      // @ts-expect-error the call sets the page
      void collections.fetchPage(1, 20, { perPage: 5 });
      // @ts-expect-error the condition is the filter
      void collections.getFirstListItem(eq(COLLECTION_METADATA.name, "posts"), { query: { filter: "system = true" } });
      void collections.fetchPage(1, 20, { filter: "system = false", sort: "-name", query: { q: 1 } });
      expectTypeOf(first.kind).toEqualTypeOf<CollectionKind>();
      expectTypeOf(first.rules.listRule).toEqualTypeOf<string | null>();
      if (first.kind === "auth") expectTypeOf(first.rules).toEqualTypeOf<LiveAuthRules>();
      // @ts-expect-error only auth collections have an auth rule
      void first.rules.authRule;
      // @ts-expect-error a first match needs a filter
      void collections.getFirstListItem();
    };
    void check;
  });

  it("offer the metadata fields to no record read or write", () => {
    const check = (app: JsvmCollectionsApp, recordsApp: JsvmRecordsApp) => {
      const records = createRecords(pb);
      // @ts-expect-error no Record API serves collection metadata
      void records.delete(COLLECTION_METADATA, "id");
      // @ts-expect-error no Record API serves collection metadata
      void records.update(COLLECTION_METADATA, "id", { name: "n" });
      // @ts-expect-error no Record API serves collection metadata
      void createBatch(pb).create(COLLECTION_METADATA, { name: "n" });
      // @ts-expect-error collection metadata is no collection
      void createJsvmCollections(app).get(COLLECTION_METADATA);
      // @ts-expect-error no Record API serves collection metadata
      void createJsvmRecords(recordsApp).create(COLLECTION_METADATA, { name: "n" });
      // @ts-expect-error no Record API serves collection metadata
      void createJsvmRecords(recordsApp).update(COLLECTION_METADATA, "id", { name: "n" });
    };
    void check;
  });

  it("take the client's options except fields, and offer no changes", () => {
    const check = (signal: AbortSignal) => {
      const collections = createCollections(pb);
      void collections.get(POSTS, { headers: { a: "1" }, query: { q: 1 }, requestKey: "key", signal, fetch });
      // @ts-expect-error header values are strings
      void collections.get(POSTS, { headers: { a: 1 } });
      // @ts-expect-error fields would cut the result
      void collections.rules(POSTS, { fields: "listRule" });
      // @ts-expect-error fields in the query would cut the result too
      void collections.get(POSTS, { query: { fields: "id" } });
      // @ts-expect-error a read keeps its own method
      void collections.get(POSTS, { method: "DELETE" });
      // @ts-expect-error fields would cut the result
      void collections.fetchPage(1, 20, { fields: "id" });
      // @ts-expect-error a sort is text
      void collections.fetchAll({ sort: 1 });
      expectTypeOf<keyof typeof collections>().toEqualTypeOf<"get" | "rules" | "fetchPage" | "fetchAll" | "getFirstListItem">();
    };
    void check;
  });

  it("need the collection service only here", () => {
    const check = (crud: SdkClient, minimal: SdkCollectionsClient) => {
      createRecords(crud);
      // @ts-expect-error a CRUD client has no collection service
      createCollections(crud);
      expectTypeOf(createCollections(minimal).get(POSTS)).toEqualTypeOf<Promise<LiveCollection>>();
    };
    void check;
  });
});

describe("the SDK's own collection members next to createCollections", () => {
  it("keep their types [api:sdk.CollectionService.baseCrudPath] [api:sdk.CollectionService.decode] [api:sdk.CollectionService.client] [api:sdk.CollectionService.constructor]", () => {
    const check = () => {
      createCollections(pb);
      expectTypeOf(pb.collections).toEqualTypeOf<CollectionService>();
      expectTypeOf(pb.collections.client).toEqualTypeOf<PocketBase>();
      expectTypeOf(pb.collections.baseCrudPath).toEqualTypeOf<string>();
      expectTypeOf(pb.collections.decode({})).toEqualTypeOf<CollectionModel>();
      expectTypeOf(pb.collections.getList(1, 1)).toEqualTypeOf<Promise<ListResult<CollectionModel>>>();
      expectTypeOf<CollectionModel>().toEqualTypeOf<BaseCollectionModel | ViewCollectionModel | AuthCollectionModel>();
      expectTypeOf<CollectionModel["type"]>().toEqualTypeOf<CollectionKind>();
      expectTypeOf<CollectionModel["fields"]>().toEqualTypeOf<CollectionField[]>();
      expectTypeOf<AuthCollectionModel["mfa"]>().toEqualTypeOf<MFAConfig>();
    };
    void check;
  });
});

describe("dynamicCollection types", () => {
  it("give unknown values under literal names and a string id", () => {
    const check = async () => {
      const NOTES = dynamicCollection("notes", "base", ["title", "score"]);
      type Note = ReadOf<typeof NOTES>;
      expectTypeOf<Note["title"]>().toEqualTypeOf<unknown>();
      expectTypeOf<Note["id"]>().toEqualTypeOf<string>();
      expectTypeOf<Note["collectionId"]>().toEqualTypeOf<string>();
      const records = createRecords(pb);
      const [note] = await records.select(NOTES.id, NOTES.title).from(NOTES).where(eq(NOTES.title, "t")).where(like(NOTES.score, "1")).orderBy(NOTES.score.desc(), NOTES.id.asc()).fetchAll();
      expectTypeOf(note!).toEqualTypeOf<{ id: string; title: unknown }>();
      expectTypeOf(await records.create(NOTES, { title: "t", score: 1 })).toEqualTypeOf<Note>();
      void records.update(NOTES, "n1", { score: null });
      // @ts-expect-error the value is unknown
      void note!.title.length;
      // @ts-expect-error not a declared name
      void NOTES.missing;
      // @ts-expect-error not a declared name
      void records.create(NOTES, { missing: 1 });
      // @ts-expect-error a field of unknown kind is no file field
      createFiles(pb).url(NOTES, { id: "n1", collectionId: "c" }, NOTES.title, "a.png");
      // @ts-expect-error a kind PocketBase has not
      dynamicCollection("notes", "table", []);
    };
    void check;
  });

  it("take names that are known at run time only and keep them out of typed queries", () => {
    const check = async (name: string, fields: string[], kind: CollectionKind) => {
      const ANY = dynamicCollection(name, kind, fields);
      expectTypeOf(ANY).toEqualTypeOf<DynamicCollection>();
      const records = createRecords(pb);
      const [record] = await records.from(ANY).where(eq(ANY.title!, "t")).orderBy(ANY.title!.asc()).fetchAll();
      expectTypeOf(record!.title).toEqualTypeOf<unknown>();
      // @ts-expect-error the collection of the condition is unknown
      records.from(POSTS).where(eq(ANY.title!, "t"));
      // @ts-expect-error a view takes no writes, and the kind may be one
      void records.create(ANY, { title: "t" });
      void records.create(dynamicCollection(name, "base", fields), { title: "t" });
      expectTypeOf<ReadOf<typeof POSTS>["title"]>().toEqualTypeOf<string>();
      // @ts-expect-error a typed collection has no other fields
      void POSTS.anything;
    };
    void check;
  });
});
