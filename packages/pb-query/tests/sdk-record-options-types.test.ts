import PocketBase, {
  BaseAuthStore,
  ClientResponseError,
  RecordService,
  type BaseModel,
  type BeforeSendResult,
  type CommonOptions,
  type ListOptions,
  type RecordFullListOptions,
  type RecordListOptions,
  type RecordModel,
  type RecordOptions,
  type SendOptions,
} from "pocketbase";
import { describe, expectTypeOf, it } from "vitest";
import { collection, f } from "../src/index.js";
import { createRecords, type AsyncRecordQuery, type AsyncRecords, type ReadOf, type SdkClient, type SdkListResult, type SdkOneOptions } from "../src/sdk.js";
import { POSTS } from "./record-fixture.js";

const STATS = collection("stats", "view", { id: f.text({ required: true }), total: f.number() });

declare const pb: PocketBase;

type Post = { id: string; title: string };
type Expanded = { id: string; title: string; expand?: { author?: { nickname: string } } };

describe("createRecords option types with the installed SDK", () => {
  it("takes the SDK's own send options on every call [api:sdk.SendOptions.index] [api:sdk.SendOptions.fetch] [api:sdk.SendOptions.headers] [api:sdk.SendOptions.body] [api:sdk.SendOptions.query] [api:sdk.SendOptions.params] [api:sdk.SendOptions.requestKey] [api:sdk.SendOptions.$cancelKey] [api:sdk.SendOptions.$autoCancel] [api:sdk.SendOptions.extends.RequestInit] [api:sdk.request.auto-cancellation] [api:sdk.request.no-cancellation] [api:sdk.request.authorization] [api:sdk.request.body-form-data]", () => {
    // Type-only: never executed.
    const check = async (signal: AbortSignal, form: FormData) => {
      const options: SendOptions = {
        fetch: async (url, config) => fetch(url, config),
        headers: { Authorization: "other" },
        query: { q: 1 },
        params: { p: 1 },
        requestKey: null,
        $cancelKey: "key",
        $autoCancel: false,
        cache: "no-store",
        signal,
        trace: "on",
      };
      const records = createRecords(pb);
      const posts = records.from(POSTS);
      // The body and the method belong to the call: a read sends none, a write sends its data.
      const { body, method, ...write } = options;
      void [body, method];
      await posts.fetchPage(1, 2, write);
      await posts.fetchAll(write);
      await posts.fetchAll(2, write);
      await posts.fetchFirst(write);
      await posts.fetchOne(write);
      await posts.getFirstListItem(write);
      await posts.getOne("p1", write);
      // @ts-expect-error a read keeps its own method
      await posts.getOne("p1", { method: "PATCH", body: { score: "abc" } });
      // @ts-expect-error a delete keeps its own method
      await records.delete(POSTS, "p1", { method: "GET" });
      await posts.create({ title: "t" }, write);
      await posts.update("p1", {}, write);
      await records.create(POSTS, { title: "t" }, write);
      await records.update(POSTS, "p1", form, write);
      await records.update(POSTS, "p1", {}, { ...write, extra: { reason: "r" } });
      // @ts-expect-error a second body would replace the typed data
      await records.update(POSTS, "p1", { score: 1 }, { body: { score: "x" } });
      // @ts-expect-error a write keeps its own method
      await posts.create({ title: "t" }, { method: "PUT" });
      // @ts-expect-error a modifier of a field is no extra field
      await records.update(POSTS, "p1", {}, { extra: { "score+": "abc" } });
      // @ts-expect-error a modifier of a field is no extra field
      await records.update(POSTS, "p1", {}, { extra: { "+title": "x" } });
      // @ts-expect-error a modifier of a field is no extra field
      await records.update(POSTS, "p1", {}, { extra: { "title:autogenerate": "x" } });
      // @ts-expect-error the query sets the page size of fetchOne()
      await posts.fetchOne({ perPage: 1 });
      // @ts-expect-error the query sets the page size of fetchOne()
      await posts.fetchOne({ query: { perPage: 1 } });
      // @ts-expect-error fetchPage() takes the page as its argument
      await posts.fetchPage(1, 2, { params: { page: 3 } });
      // @ts-expect-error the query owns the fields
      await posts.getOne("p1", { query: { fields: "id" } });
      // @ts-expect-error the query owns the expand
      await posts.getOne("p1", { params: { expand: "author" } });
      await records.delete(POSTS, "p1", write);
      await records.deleteWithResult(POSTS, "p1", write);
      // @ts-expect-error requestKey is a string or null
      await posts.fetchPage(1, 2, { requestKey: 1 });
      // @ts-expect-error header values are strings
      await posts.getOne("p1", { headers: { a: 1 } });
      // @ts-expect-error header values are strings
      await records.create(POSTS, { title: "t" }, { headers: { a: 1 } });
      // @ts-expect-error requestKey is a string or null
      await records.delete(POSTS, "p1", { requestKey: 1 });
    };
    void check;
  });

  it("refuses the options that the query compiles [api:sdk.CommonOptions.fields] [api:sdk.ListOptions.page] [api:sdk.ListOptions.perPage] [api:sdk.ListOptions.sort] [api:sdk.ListOptions.filter] [api:sdk.ListOptions.skipTotal] [api:sdk.FullListOptions.batch] [api:sdk.RecordOptions.expand] [api:sdk.RecordListOptions] [api:sdk.RecordFullListOptions]", () => {
    // Type-only: never executed.
    const check = async (list: RecordListOptions, full: RecordFullListOptions, common: CommonOptions, record: RecordOptions) => {
      const records = createRecords(pb);
      const posts = records.from(POSTS);
      await posts.fetchPage(1, 2, { skipTotal: true });
      await posts.fetchAll({ batch: 2 });
      const { body: _body, method: _method, ...plain } = common;
      void [_body, _method];
      await records.delete(POSTS, "p1", plain);
      await records.delete(POSTS, "p1", { fields: "id" });
      // @ts-expect-error skipTotal is a boolean
      await posts.fetchPage(1, 2, { skipTotal: "yes" });
      // @ts-expect-error batch is a number
      await posts.fetchAll({ batch: "2" });
      // @ts-expect-error fields of a delete is the native string
      await records.delete(POSTS, "p1", { fields: 1 });
      // @ts-expect-error the filter comes from where()
      await posts.fetchPage(1, 2, { filter: "title != ''" });
      // @ts-expect-error the sort comes from orderBy()
      await posts.fetchAll({ sort: "id" });
      // @ts-expect-error the sort comes from orderBy()
      await posts.fetchAll(2, { sort: "id" });
      // @ts-expect-error the fields come from select()
      await posts.fetchFirst({ fields: "id" });
      // @ts-expect-error the relations come from expand()
      await posts.fetchOne({ expand: "author" });
      // @ts-expect-error the filter comes from where()
      await posts.getFirstListItem({ filter: "title != ''" });
      // @ts-expect-error the fields come from select()
      await posts.getOne("p1", { fields: "id" });
      // @ts-expect-error the fields come from select()
      await posts.create({ title: "t" }, { fields: "id" });
      // @ts-expect-error the relations come from expand()
      await posts.update("p1", {}, { expand: "author" });
      // @ts-expect-error the fields come from select()
      await records.create(POSTS, { title: "t" }, { fields: "id" });
      // @ts-expect-error the relations come from expand()
      await records.update(POSTS, "p1", {}, { expand: "author" });
      // @ts-expect-error list options may hold a filter
      await posts.fetchPage(1, 2, list);
      // @ts-expect-error full list options may hold a filter
      await posts.fetchAll(full);
      // @ts-expect-error record options may hold fields
      await posts.getOne("p1", record);
    };
    void check;
    expectTypeOf<ListOptions["page"]>().toEqualTypeOf<number | undefined>();
  });

  it("types every read by the selection [api:sdk.RecordService.getFullList#1] [api:sdk.RecordService.getFullList#2] [api:sdk.RecordService.getList] [api:sdk.RecordService.getFirstListItem] [api:sdk.RecordService.getOne] [api:sdk.getFullList.pages] [api:sdk.getFirstListItem.not-found] [api:sdk.getOne.empty-id] [api:sdk.ListResult.page] [api:sdk.ListResult.perPage] [api:sdk.ListResult.totalItems] [api:sdk.ListResult.totalPages] [api:sdk.ListResult.items] [api:sdk.BaseModel.index] [api:sdk.BaseModel.id] [api:sdk.RecordModel.collectionId] [api:sdk.RecordModel.collectionName] [api:sdk.RecordModel.expand] [api:sdk.Client.collection] [api:sdk.Client.filter]", () => {
    // Type-only: never executed.
    const check = async () => {
      const posts = createRecords(pb).select(POSTS.id, POSTS.title).from(POSTS);
      const page = await posts.where(POSTS.score.gt(1)).fetchPage(1, 2, { requestKey: null });
      expectTypeOf(page).toEqualTypeOf<SdkListResult<Post>>();
      expectTypeOf(page).toEqualTypeOf<{ page: number; perPage: number; totalItems: number; totalPages: number; items: Post[] }>();
      expectTypeOf(await posts.fetchAll({ batch: 2 })).toEqualTypeOf<Post[]>();
      expectTypeOf(await posts.fetchAll(2, { requestKey: null })).toEqualTypeOf<Post[]>();
      expectTypeOf(await posts.getFirstListItem()).toEqualTypeOf<Post>();
      expectTypeOf(await posts.getOne("p1", { requestKey: null })).toEqualTypeOf<Post>();
      const whole = await createRecords(pb).from(POSTS).expand(POSTS.author).getFirstListItem();
      expectTypeOf(whole.id).toEqualTypeOf<string>();
      expectTypeOf(whole.collectionId).toEqualTypeOf<string>();
      expectTypeOf(whole.collectionName).toEqualTypeOf<string>();
      expectTypeOf(whole.expand?.author?.nickname).toEqualTypeOf<string | undefined>();
      // @ts-expect-error not a field of the collection, where the SDK's RecordModel answers any
      void whole.nickname;
      // @ts-expect-error the batch size is a number
      await posts.fetchAll("2");
    };
    void check;
    expectTypeOf<RecordModel>().toExtend<BaseModel>();
  });

  it("types write responses and both delete forms [api:sdk.RecordService.create] [api:sdk.RecordService.update] [api:sdk.RecordService.delete] [api:sdk.request.body-multipart]", () => {
    // Type-only: never executed.
    const check = async (file: File) => {
      const records = createRecords(pb);
      const answered = records.select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author, { select: [NICKNAME] });
      expectTypeOf(await answered.create({ title: "t" }, { requestKey: null, extra: { reason: "r", upload: file } })).toEqualTypeOf<Expanded>();
      expectTypeOf(await answered.update("p1", { score: 1 })).toEqualTypeOf<Expanded>();
      expectTypeOf(await records.from(POSTS).create({ title: "t" })).toEqualTypeOf<ReadOf<typeof POSTS>>();
      expectTypeOf(await records.create(POSTS, { title: "t" }, { requestKey: null })).toEqualTypeOf<ReadOf<typeof POSTS>>();
      expectTypeOf(await records.delete(POSTS, "p1", { requestKey: null })).toEqualTypeOf<void>();
      expectTypeOf(await records.deleteWithResult(POSTS, "p1", { requestKey: null })).toEqualTypeOf<boolean>();
      // @ts-expect-error title is required
      await answered.create({ score: 1 });
      // @ts-expect-error score is a number
      await answered.update("p1", { score: "1" });
      // @ts-expect-error title is a field of posts; it belongs in data
      await answered.create({ title: "t" }, { extra: { title: "x" } });
      // @ts-expect-error title is a field of posts; it belongs in data
      await records.update(POSTS, "p1", {}, { requestKey: null, extra: { title: "x" } });
      // @ts-expect-error a view takes no writes
      await records.from(STATS).create({ total: 1 });
      // @ts-expect-error a view takes no writes
      await records.from(STATS).update("s1", { total: 1 });
      // @ts-expect-error a view takes no writes
      await records.deleteWithResult(STATS, "s1");
    };
    void check;
  });
});

const NICKNAME = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }) }).nickname;

describe("createRecords option types with other clients", () => {
  it("offers a minimal client only what it declares", () => {
    // Type-only: never executed.
    const check = async (minimal: SdkClient) => {
      const records = createRecords(minimal);
      const posts = records.select(POSTS.id).from(POSTS);
      await posts.fetchPage(1, 2, { skipTotal: true });
      await records.delete(POSTS, "p1", { fields: "id" });
      // @ts-expect-error the client has no getFirstListItem
      await posts.getFirstListItem();
      // @ts-expect-error the client's getFullList takes no batch size
      await posts.fetchAll(2);
      // @ts-expect-error the client declares no requestKey
      await posts.fetchPage(1, 2, { requestKey: null });
      // @ts-expect-error the client declares no headers
      await records.create(POSTS, { title: "t" }, { headers: { a: "1" } });
    };
    void check;
  });

  it("reads the options of a client's own methods and keeps the default types assignable", () => {
    // Type-only: never executed.
    const check = async () => {
      const records: AsyncRecords = createRecords(pb);
      const query: AsyncRecordQuery<typeof POSTS, undefined, unknown> = createRecords(pb).from(POSTS);
      await records.delete(POSTS, "p1");
      await query.fetchAll();
      const traced = { filter: (raw: string) => raw, collection: () => METHODS };
      await createRecords(traced).from(POSTS).getOne("p1", { trace: true });
      // @ts-expect-error the client's own option is a boolean
      await createRecords(traced).from(POSTS).getOne("p1", { trace: "yes" });
    };
    void check;
  });
});

const METHODS = {
  getList: async () => ({ page: 1, perPage: 1, totalItems: 0, totalPages: 0, items: [] }),
  getFullList: async () => [],
  getOne: async (id: string, options: SdkOneOptions & { trace?: boolean }) => ({ id, options }),
  create: async () => ({}),
  update: async () => ({}),
  delete: async () => true,
};

describe("the SDK's own members next to createRecords", () => {
  it("keeps the types of the error [api:sdk.request.error] [api:sdk.ClientResponseError.url] [api:sdk.ClientResponseError.status] [api:sdk.ClientResponseError.response] [api:sdk.ClientResponseError.isAbort] [api:sdk.ClientResponseError.originalError] [api:sdk.ClientResponseError.constructor] [api:sdk.ClientResponseError.data] [api:sdk.ClientResponseError.toJSON] [api:sdk.ClientResponseError.extends.Error]", () => {
    // Type-only: never executed.
    const check = async () => {
      const error = await createRecords(pb).from(POSTS).getOne("p1").then(() => new ClientResponseError({ status: 404 }), (thrown: ClientResponseError) => thrown);
      expectTypeOf(error).toExtend<Error>();
      expectTypeOf(error.url).toEqualTypeOf<string>();
      expectTypeOf(error.status).toEqualTypeOf<number>();
      expectTypeOf(error.isAbort).toEqualTypeOf<boolean>();
      expectTypeOf(error.response).toBeObject();
      expectTypeOf(error.data).toEqualTypeOf<typeof error.response>();
      expectTypeOf(error.originalError).toBeAny();
      expectTypeOf(error.toJSON()).toEqualTypeOf<ClientResponseError>();
    };
    void check;
  });

  it("keeps the types of the client and the service [api:sdk.Client.baseURL] [api:sdk.Client.baseUrl] [api:sdk.Client.baseUrl.set] [api:sdk.Client.beforeSend] [api:sdk.Client.afterSend] [api:sdk.Client.lang] [api:sdk.Client.constructor] [api:sdk.Client.autoCancellation] [api:sdk.Client.cancelRequest] [api:sdk.Client.cancelAllRequests] [api:sdk.BeforeSendResult.index] [api:sdk.BeforeSendResult.url] [api:sdk.BeforeSendResult.options] [api:sdk.RecordService.collectionIdOrName] [api:sdk.RecordService.constructor] [api:sdk.RecordService.baseCrudPath] [api:sdk.RecordService.baseCollectionPath] [api:sdk.RecordService.decode] [api:sdk.RecordService.client]", () => {
    // Type-only: never executed.
    const check = () => {
      const client = new PocketBase("http://pb.test", new BaseAuthStore(), "ko-KR");
      createRecords(client);
      client.baseUrl = "http://other.test";
      expectTypeOf([client.baseURL, client.baseUrl, client.lang]).toEqualTypeOf<string[]>();
      client.beforeSend = (url, options) => {
        expectTypeOf(url).toEqualTypeOf<string>();
        expectTypeOf(options).toEqualTypeOf<SendOptions>();
        const result: BeforeSendResult = { url, options, legacy: true };
        return result;
      };
      client.afterSend = (response: Response, data: unknown) => (response.ok ? data : undefined);
      expectTypeOf(client.autoCancellation(false)).toEqualTypeOf<PocketBase>();
      expectTypeOf(client.cancelRequest("key")).toEqualTypeOf<PocketBase>();
      expectTypeOf(client.cancelAllRequests()).toEqualTypeOf<PocketBase>();
      const service = new RecordService(client, "posts");
      expectTypeOf(client.collection("posts")).toEqualTypeOf<RecordService>();
      expectTypeOf([service.collectionIdOrName, service.baseCrudPath, service.baseCollectionPath]).toEqualTypeOf<string[]>();
      expectTypeOf(service.client).toEqualTypeOf<PocketBase>();
      expectTypeOf(service.decode({ id: "p1" })).toEqualTypeOf<RecordModel>();
    };
    void check;
  });
});
