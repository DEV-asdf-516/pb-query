import PocketBase, { BaseAuthStore, ClientResponseError, RecordService, type BeforeSendResult, type SendOptions } from "pocketbase";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PbQueryError } from "../src/index.js";
import { createBatch, createCollections, createRealtime, createRecords, type SdkClient } from "../src/sdk.js";
import { POSTS } from "./record-fixture.js";

type Call = (pb: PocketBase) => Promise<unknown>;
interface Answer {
  status?: number;
  body: unknown;
}

const ROW = { id: "p1", collectionId: "c1", collectionName: "posts", title: "one", expand: { author: { id: "m1", nickname: "ann" } } };
const pageOf = (url: URL): Answer => {
  const page = Number(url.searchParams.get("page"));
  const perPage = Number(url.searchParams.get("perPage"));
  const items = Array.from({ length: 5 }, (_, index) => ({ ...ROW, id: `p${index + 1}` })).slice((page - 1) * perPage, page * perPage);
  return { body: { page, perPage, totalItems: 5, totalPages: Math.ceil(5 / perPage), items } };
};
const answer = (url: URL, method: string | undefined): Answer => (method === "GET" && url.pathname.endsWith("/records") ? pageOf(url) : { body: ROW });

const bodyOf = (body: unknown) =>
  body instanceof FormData ? [...body].map(([key, value]) => [key, value instanceof File ? { name: value.name, size: value.size } : value]) : body;

/** A real SDK client whose requests are recorded with everything fetch gets, and answered by `reply`. */
function clientOf(reply: (url: URL, method: string | undefined) => Answer = answer) {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (url: string, { body, signal, ...init }: RequestInit) => {
    sent.push({ url, ...init, body: bodyOf(body), signal: signal instanceof AbortSignal });
    await Promise.resolve();
    signal?.throwIfAborted();
    const { status = 200, body: data } = reply(new URL(url), init.method);
    return new Response(JSON.stringify(data), { status });
  });
  const pb = new PocketBase("http://pb.test", new BaseAuthStore());
  pb.authStore.save("token", { id: "p1", collectionId: "c1", collectionName: "posts", title: "old" });
  return { pb, sent };
}

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    (value) => ({ value }),
    (error: ClientResponseError) => ({ error, isNative: error instanceof ClientResponseError, status: error.status, isAbort: error.isAbort, response: error.response }),
  );

/** Runs both calls on fresh clients and expects equal requests, outcomes and authStore states; returns the pb-query run. */
async function equal(native: Call, pbq: Call, reply?: (url: URL, method: string | undefined) => Answer) {
  const run = async (call: Call) => {
    const { pb, sent } = clientOf(reply);
    const result = await outcome(call(pb));
    return { sent, result, store: { token: pb.authStore.token, record: pb.authStore.record } };
  };
  const expected = await run(native);
  const actual = await run(pbq);
  expect(actual).toEqual(expected);
  return actual;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("createRecords options over the installed SDK", () => {
  it("passes every send option of a read on and sends one native request [api:sdk.SendOptions.index] [api:sdk.SendOptions.fetch] [api:sdk.SendOptions.headers] [api:sdk.SendOptions.query] [api:sdk.SendOptions.params] [api:sdk.SendOptions.requestKey] [api:sdk.SendOptions.$cancelKey] [api:sdk.SendOptions.$autoCancel] [api:sdk.SendOptions.extends.RequestInit] [api:sdk.ListOptions.page] [api:sdk.ListOptions.perPage] [api:sdk.ListOptions.sort] [api:sdk.ListOptions.filter] [api:sdk.ListOptions.skipTotal] [api:sdk.RecordListOptions] [api:sdk.request.authorization]", async () => {
    const own = vi.fn((url: string | URL | Request, init?: RequestInit) => globalThis.fetch(url, init));
    const optionSets: (() => Omit<SendOptions, "body" | "method">)[] = [
      () => ({}),
      () => ({ headers: { "X-Test": "1", Authorization: "other" } }),
      () => ({ query: { q: 1 }, params: { p: 2 }, trace: "on", skipTotal: true }),
      () => ({ requestKey: "mine" }),
      () => ({ requestKey: null, signal: new AbortController().signal }),
      () => ({ $cancelKey: "old" }),
      () => ({ $autoCancel: false }),
      () => ({ fetch: own, cache: "no-store", credentials: "omit", keepalive: true }),
    ];
    const compiled = { filter: 'title = "one"', sort: "-score", fields: "id,title,expand.author", expand: "author" };
    for (const options of optionSets) {
      const { sent } = await equal(
        (pb) => pb.collection("posts").getList(2, 2, { ...options(), ...compiled }),
        (pb) => createRecords(pb).select(POSTS.id, POSTS.title).from(POSTS).where(POSTS.title.eq("one")).expand(POSTS.author).orderBy(POSTS.score.desc()).fetchPage(2, 2, options()),
      );
      expect(sent).toHaveLength(1);
      const { fields, expand } = compiled;
      await equal(
        (pb) => pb.collection("posts").getOne("p1", { ...options(), fields, expand }),
        (pb) => createRecords(pb).select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author).getOne("p1", options()),
      );
    }
    expect(own).toHaveBeenCalledTimes(4);
  });

  it("resolves every read to the native value [api:sdk.RecordService.getList] [api:sdk.RecordService.getOne] [api:sdk.RecordService.getFirstListItem] [api:sdk.ListResult.page] [api:sdk.ListResult.perPage] [api:sdk.ListResult.totalItems] [api:sdk.ListResult.totalPages] [api:sdk.ListResult.items] [api:sdk.BaseModel.index] [api:sdk.BaseModel.id] [api:sdk.RecordModel.collectionId] [api:sdk.RecordModel.collectionName] [api:sdk.RecordModel.expand] [api:sdk.Client.collection] [api:sdk.Client.filter]", async () => {
    const page = await equal(
      (pb) => pb.collection("posts").getList(1, 2),
      (pb) => createRecords(pb).from(POSTS).fetchPage(1, 2),
    );
    expect(page.result).toEqual({ value: { page: 1, perPage: 2, totalItems: 5, totalPages: 3, items: [{ ...ROW, id: "p1" }, { ...ROW, id: "p2" }] } });
    const first = await equal(
      (pb) => pb.collection("posts").getFirstListItem(pb.filter("score > {:min}", { min: 1 }), { headers: { a: "1" }, sort: "id" }),
      (pb) => createRecords(pb).from(POSTS).where(POSTS.score.gt(1)).orderBy(POSTS.id.asc()).getFirstListItem({ headers: { a: "1" } }),
    );
    expect(first.result).toEqual({ value: ROW });
    await equal(
      (pb) => pb.collection("posts").getFirstListItem(""),
      (pb) => createRecords(pb).from(POSTS).getFirstListItem(),
    );
    for (const count of [1, 2]) {
      await equal(
        (pb) => pb.collection("posts").getList(1, count, { skipTotal: true, requestKey: null }).then(({ items }) => (count === 1 ? items[0] : Promise.reject(items.length))).catch(() => "several"),
        (pb) => (count === 1 ? createRecords(pb).from(POSTS).fetchFirst({ requestKey: null }) : createRecords(pb).from(POSTS).fetchOne({ requestKey: null }).catch(() => "several")),
      );
    }
  });

  it("drops reserved options that are there with undefined, so the call's own page, body and method stay [api:sdk.SendOptions.body]", async () => {
    const { pb, sent } = clientOf();
    const unset = (options: unknown) => options as never;
    await createRecords(pb).from(POSTS).fetchPage(2, 3, unset({ page: undefined, perPage: undefined, query: { page: undefined }, params: { perPage: undefined } }));
    await createRecords(pb).update(POSTS, "p1", { score: 123 }, unset({ body: undefined, method: undefined }));
    const [read, write] = sent;
    const url = new URL(read?.url as string);
    expect([url.searchParams.get("page"), url.searchParams.get("perPage")]).toEqual(["2", "3"]);
    expect(write).toMatchObject({ method: "PATCH", body: JSON.stringify({ score: 123 }) });
  });

  it("refuses a method or a body on reads and deletes, and the compiled options of subscriptions, batch sends and metadata reads [api:sdk.SendOptions.body]", async () => {
    const { pb, sent } = clientOf();
    const refused = (options: unknown) => options as never;
    expect(() => createRecords(pb).from(POSTS).getOne("p1", refused({ method: "PATCH", body: { score: "abc" } }))).toThrow(PbQueryError);
    await expect(createRecords(pb).delete(POSTS, "p1", refused({ method: "GET" }))).rejects.toThrow(PbQueryError);
    const wide: Record<string, string> = { fields: "id" };
    expect(() => createRealtime(pb).subscribe(POSTS, "*", () => undefined, refused({ query: wide }))).toThrow(PbQueryError);
    expect(() => createBatch(pb).delete(POSTS, "p1").send(refused({ query: wide }))).toThrow(PbQueryError);
    await expect(createCollections(pb).get(POSTS, refused({ query: wide }))).rejects.toThrow(PbQueryError);
    await expect(createCollections(pb).fetchPage(1, 2, refused({ params: { expand: "x" } }))).rejects.toThrow(PbQueryError);
    expect(sent).toEqual([]);
  });

  it("refuses the options the query or the call sets, at the top, in query and in params, before a request", async () => {
    const { pb, sent } = clientOf();
    const query = createRecords(pb).from(POSTS).where(POSTS.score.gt(1));
    const refused = (options: unknown) => options as never;
    expect(() => query.getFirstListItem(refused({ query: { filter: "other" } }))).toThrow(PbQueryError);
    expect(() => query.fetchPage(1, 1, refused({ query: { filter: "other" } }))).toThrow(PbQueryError);
    expect(() => query.fetchPage(1, 1, refused({ perPage: 5 }))).toThrow(PbQueryError);
    expect(() => query.getOne("p1", refused({ query: { fields: "id" } }))).toThrow(PbQueryError);
    expect(() => query.getOne("p1", refused({ params: { expand: "author" } }))).toThrow(PbQueryError);
    expect(() => query.fetchAll(refused({ page: 2 }))).toThrow(PbQueryError);
    await expect(query.fetchOne(refused({ perPage: 1 }))).rejects.toThrow(PbQueryError);
    await expect(query.fetchOne(refused({ query: { perPage: 1 } }))).rejects.toThrow(PbQueryError);
    await expect(query.fetchFirst(refused({ params: { page: 2 } }))).rejects.toThrow(PbQueryError);
    const records = createRecords(pb);
    expect(() => records.update(POSTS, "p1", { score: 123 }, refused({ body: { score: "override" } }))).toThrow(PbQueryError);
    expect(() => records.create(POSTS, { title: "t" }, refused({ method: "PUT" }))).toThrow(PbQueryError);
    expect(() => records.create(POSTS, { title: "t" }, refused({ query: { fields: "id" } }))).toThrow(PbQueryError);
    for (const key of ["score+", "+tags", "tags-", "title:autogenerate", "id"]) {
      expect(() => records.update(POSTS, "p1", {}, refused({ extra: { [key]: "abc" } }))).toThrow(PbQueryError);
    }
    expect(sent).toEqual([]);
  });

  it("reads all pages with the batch size as an option and as the first argument [api:sdk.FullListOptions.batch] [api:sdk.RecordFullListOptions] [api:sdk.RecordService.getFullList#1] [api:sdk.RecordService.getFullList#2] [api:sdk.getFullList.pages]", async () => {
    const asOption = await equal(
      (pb) => pb.collection("posts").getFullList({ batch: 2, headers: { a: "1" }, sort: "id" }),
      (pb) => createRecords(pb).from(POSTS).orderBy(POSTS.id.asc()).fetchAll({ batch: 2, headers: { a: "1" } }),
    );
    const asArgument = await equal(
      (pb) => pb.collection("posts").getFullList(2, { query: { q: 1 }, sort: "id" }),
      (pb) => createRecords(pb).from(POSTS).orderBy(POSTS.id.asc()).fetchAll(2, { query: { q: 1 } }),
    );
    const whole = await equal(
      (pb) => pb.collection("posts").getFullList(),
      (pb) => createRecords(pb).from(POSTS).fetchAll(),
    );
    expect([asOption, asArgument, whole].map(({ sent }) => sent.length)).toEqual([3, 3, 1]);
  });

  it("answers writes with the selected fields and expands and passes their options on [api:sdk.RecordService.create] [api:sdk.RecordService.update] [api:sdk.CommonOptions.fields] [api:sdk.RecordOptions.expand] [api:sdk.SendOptions.body] [api:sdk.request.body-multipart] [api:sdk.request.body-form-data]", async () => {
    const selected = { fields: "id,title,expand.author", expand: "author" };
    const options = () => ({ headers: { a: "1" }, query: { q: 1 }, requestKey: null });
    const query = (pb: PocketBase) => createRecords(pb).select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author);
    const created = await equal(
      (pb) => pb.collection("posts").create({ title: "t", reason: "import" }, { ...options(), ...selected }),
      (pb) => query(pb).create({ title: "t" }, { ...options(), extra: { reason: "import" } }),
    );
    expect(created.sent).toHaveLength(1);
    expect(created.sent[0]?.url).toBe("http://pb.test/api/collections/posts/records?q=1&fields=id%2Ctitle%2Cexpand.author&expand=author");
    const updated = await equal(
      (pb) => pb.collection("posts").update("p1", { title: "t" }, { ...options(), ...selected }),
      (pb) => query(pb).update("p1", { title: "t" }, options()),
    );
    expect(updated.store.record).toMatchObject({ title: "one" });
    await equal(
      (pb) => pb.collection("posts").create({ title: "t", reason: "import" }, options()),
      (pb) => createRecords(pb).create(POSTS, { title: "t" }, { ...options(), extra: { reason: "import" } }),
    );
    await equal(
      (pb) => pb.collection("posts").update("p1", { title: "t" }, options()),
      (pb) => createRecords(pb).update(POSTS, "p1", { title: "t" }, options()),
    );
    const file = new File(["bytes"], "a.txt");
    const multipart = await equal(
      (pb) => pb.collection("posts").create({ title: "t", tags: ["news"], upload: file }),
      (pb) => createRecords(pb).create(POSTS, { title: "t", tags: ["news"] }, { extra: { upload: file } }),
    );
    expect(multipart.sent[0]?.body).toEqual([["title", "t"], ["@jsonPayload", '{"tags":["news"]}'], ["upload", { name: "a.txt", size: 5 }]]);
    const form = () => {
      const data = new FormData();
      data.append("title", "form");
      return data;
    };
    const sentForm = await equal(
      (pb) => pb.collection("posts").update("p1", form()),
      (pb) => createRecords(pb).update(POSTS, "p1", form()),
    );
    expect(sentForm.sent[0]?.body).toEqual([["title", "form"]]);
  });

  it("refuses where() and orderBy() on create and update, and field names among the extra keys, before a request", () => {
    const { pb, sent } = clientOf();
    const posts = createRecords(pb).from(POSTS);
    for (const query of [posts.where(POSTS.score.gt(1)), posts.orderBy(POSTS.id.asc())]) {
      expect(() => query.create({ title: "t" })).toThrow(PbQueryError);
      expect(() => query.update("p1", { title: "t" })).toThrow("update(): the record is chosen by id; remove where() and orderBy()");
    }
    expect(() => posts.create({ title: "t" }, { extra: { title: "x" } as never })).toThrow(PbQueryError);
    expect(() => posts.update("p1", {}, { extra: { id: "x" } as never })).toThrow(PbQueryError);
    expect(sent).toEqual([]);
  });

  it("deletes with one native request, to undefined and to the native boolean [api:sdk.RecordService.delete]", async () => {
    const options = () => ({ fields: "id", query: { q: 1 }, headers: { a: "1" }, requestKey: null });
    for (const args of [[], [options()]]) {
      const withResult = await equal(
        (pb) => pb.collection("posts").delete("p1", ...structuredClone(args)),
        (pb) => createRecords(pb).deleteWithResult(POSTS, "p1", ...structuredClone(args)),
      );
      expect(withResult.result).toEqual({ value: true });
      const asVoid = await equal(
        (pb) => pb.collection("posts").delete("p1", ...structuredClone(args)).then(() => undefined),
        (pb) => createRecords(pb).delete(POSTS, "p1", ...structuredClone(args)),
      );
      expect(asVoid.result).toEqual({ value: undefined });
      expect(asVoid.sent).toEqual(withResult.sent);
      expect(asVoid.store).toEqual({ token: "", record: null });
    }
    for (const status of [401, 404]) {
      const refused = () => ({ status, body: { status, message: "no", data: {} } });
      for (const method of ["delete", "deleteWithResult"] as const) {
        const { result } = await equal((pb) => pb.collection("posts").delete("p1"), (pb) => createRecords(pb)[method](POSTS, "p1"), refused);
        expect(result).toMatchObject({ isNative: true, status });
      }
    }
  });

  it("leaves the caller's options and their query as they were", async () => {
    const { pb } = clientOf();
    const query = { q: 1 };
    const options = { trace: "on", query, headers: { a: "1" }, requestKey: null };
    const before = structuredClone(options);
    const records = createRecords(pb);
    const posts = records.select(POSTS.id).from(POSTS).expand(POSTS.author);
    const calls: (() => Promise<unknown>)[] = [
      () => posts.fetchPage(1, 2, options),
      () => posts.fetchAll(options),
      () => posts.fetchAll(2, options),
      () => posts.fetchFirst(options),
      () => posts.fetchOne(options).catch(() => undefined),
      () => posts.getFirstListItem(options),
      () => posts.getOne("p1", options),
      () => posts.create({ title: "t" }, options),
      () => posts.update("p1", { title: "t" }, options),
      () => records.create(POSTS, { title: "t" }, options),
      () => records.update(POSTS, "p1", { title: "t" }, options),
      () => records.delete(POSTS, "p1", options),
      () => records.deleteWithResult(POSTS, "p1", options),
    ];
    for (const call of calls) {
      await call();
      expect(options, String(call)).toEqual(before);
      expect(options.query).toBe(query);
    }
  });

  it("gives a minimal client no option argument that it did not get before", async () => {
    const calls: unknown[][] = [];
    const record = (name: string, result: unknown) => async (...args: unknown[]) => (calls.push([name, ...args]), result);
    const pb: SdkClient = {
      filter: (raw) => raw,
      collection: () => ({
        getList: record("getList", { page: 1, perPage: 1, totalItems: 1, totalPages: 1, items: [ROW] }) as never,
        getFullList: record("getFullList", []) as never,
        getOne: record("getOne", ROW),
        create: record("create", ROW),
        update: record("update", ROW),
        delete: record("delete", true),
      }),
    };
    const records = createRecords(pb);
    await records.create(POSTS, { title: "t" });
    await records.create(POSTS, { title: "t" }, { extra: { reason: "r" } });
    await records.update(POSTS, "p1", {});
    await records.delete(POSTS, "p1");
    expect(await records.deleteWithResult(POSTS, "p1")).toBe(true);
    await records.from(POSTS).getOne("p1");
    await records.from(POSTS).fetchAll();
    expect(calls).toStrictEqual([["create", { title: "t" }], ["create", { title: "t", reason: "r" }], ["update", "p1", {}], ["delete", "p1"], ["delete", "p1"], ["getOne", "p1", {}], ["getFullList", {}]]);
  });
});

describe("errors, cancellation and client members next to createRecords", () => {
  it("rejects with the native error [api:sdk.request.error] [api:sdk.getFirstListItem.not-found] [api:sdk.getOne.empty-id] [api:sdk.ClientResponseError.url] [api:sdk.ClientResponseError.status] [api:sdk.ClientResponseError.response] [api:sdk.ClientResponseError.isAbort] [api:sdk.ClientResponseError.originalError] [api:sdk.ClientResponseError.constructor] [api:sdk.ClientResponseError.data] [api:sdk.ClientResponseError.toJSON] [api:sdk.ClientResponseError.extends.Error]", async () => {
    const none = () => ({ body: { page: 1, perPage: 1, totalItems: -1, totalPages: -1, items: [] } });
    const missing = await equal((pb) => pb.collection("posts").getFirstListItem('title = "x"'), (pb) => createRecords(pb).from(POSTS).where(POSTS.title.eq("x")).getFirstListItem(), none);
    expect(missing.result).toMatchObject({ isNative: true, status: 404 });
    const empty = await equal((pb) => pb.collection("posts").getOne(""), (pb) => createRecords(pb).from(POSTS).getOne(""));
    expect(empty).toMatchObject({ sent: [], result: { isNative: true, status: 404 } });

    const invalid = () => ({ status: 400, body: { status: 400, message: "invalid", data: { title: { code: "required" } } } });
    const { result } = await equal((pb) => pb.collection("posts").create({ title: "" }), (pb) => createRecords(pb).create(POSTS, { title: "" }), invalid);
    const { error } = result as { error: ClientResponseError };
    expect(error).toBeInstanceOf(Error);
    expect(error.data).toBe(error.response);
    expect(error.toJSON()).toMatchObject({ url: error.url, status: 400, isAbort: false, response: { message: "invalid" } });
    expect(error.originalError).toMatchObject({ status: 400 });
    expect(new ClientResponseError({ status: 404, response: { message: "gone" } })).toMatchObject({ status: 404, message: "gone", url: "", isAbort: false });
  });

  it("leaves auto-cancellation and cancelling to the SDK [api:sdk.request.auto-cancellation] [api:sdk.request.no-cancellation] [api:sdk.Client.autoCancellation] [api:sdk.Client.cancelRequest] [api:sdk.Client.cancelAllRequests]", async () => {
    const settle = async (calls: Promise<unknown>[]) => (await Promise.allSettled(calls)).map((one) => (one.status === "fulfilled" ? "ok" : one.reason.isAbort === true ? "aborted" : one.reason));
    const steps = (get: (pb: PocketBase, options?: Omit<SendOptions, "body" | "method">) => Promise<unknown>) => async (pb: PocketBase) => {
      const results: unknown[] = [];
      results.push(await settle([get(pb), get(pb)]));
      results.push(await settle([get(pb, { requestKey: null }), get(pb, { requestKey: null })]));
      const keyed = get(pb, { requestKey: "mine" });
      pb.cancelRequest("mine");
      results.push(await settle([keyed]));
      const all = [get(pb, { requestKey: "a" }), get(pb, { requestKey: "b" })];
      pb.cancelAllRequests();
      results.push(await settle(all));
      const controller = new AbortController();
      const signalled = get(pb, { requestKey: null, signal: controller.signal });
      controller.abort();
      results.push(await settle([signalled]));
      expect(pb.autoCancellation(false)).toBe(pb);
      results.push(await settle([get(pb), get(pb)]));
      return results;
    };
    const { result } = await equal(
      steps((pb, options) => pb.collection("posts").getList(1, 2, options)),
      steps((pb, options) => createRecords(pb).from(POSTS).fetchPage(1, 2, options)),
    );
    expect(result).toEqual({ value: [["aborted", "ok"], ["ok", "ok"], ["aborted"], ["aborted", "aborted"], ["aborted"], ["ok", "ok"]] });
  });

  it("runs the client's hooks and leaves its members as they are [api:sdk.Client.baseURL] [api:sdk.Client.baseUrl] [api:sdk.Client.baseUrl.set] [api:sdk.Client.beforeSend] [api:sdk.Client.afterSend] [api:sdk.Client.lang] [api:sdk.Client.constructor] [api:sdk.BeforeSendResult.index] [api:sdk.BeforeSendResult.url] [api:sdk.BeforeSendResult.options] [api:sdk.RecordService.collectionIdOrName] [api:sdk.RecordService.constructor] [api:sdk.RecordService.baseCrudPath] [api:sdk.RecordService.baseCollectionPath] [api:sdk.RecordService.decode] [api:sdk.RecordService.client]", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const steps = (get: Call) => async (pb: PocketBase) => {
      const seen: unknown[] = [];
      pb.baseUrl = "http://other.test";
      pb.lang = "ko-KR";
      const results: BeforeSendResult[] = [{ url: "http://hook.test/x", options: { method: "GET", headers: { hooked: "1" } } }, { method: "GET", headers: { legacy: "1" } }, {}];
      pb.beforeSend = (url, options) => (seen.push(["before", url, options.headers]), results.shift() ?? {});
      pb.afterSend = (response: Response, data: unknown, options?: SendOptions) => (seen.push(["after", response.status, options?.method]), { wrapped: data });
      for (let index = 0; index < 3; index += 1) seen.push(await get(pb));
      const service = pb.collection("posts");
      const other = new RecordService(pb, "posts");
      for (const one of [service, other]) seen.push([one.collectionIdOrName, one.baseCrudPath, one.baseCollectionPath, one.client === pb, one.decode(ROW)]);
      return [seen, pb.baseURL, pb.baseUrl, pb.lang];
    };
    const { sent } = await equal(
      steps((pb) => pb.collection("posts").getOne("p1")),
      steps((pb) => createRecords(pb).from(POSTS).getOne("p1")),
    );
    expect(sent.map(({ url, headers }) => [url, headers])).toEqual([
      ["http://hook.test/x", { hooked: "1" }],
      ["http://other.test/api/collections/posts/records/p1", { legacy: "1" }],
      ["http://other.test/api/collections/posts/records/p1", expect.objectContaining({ "Accept-Language": "ko-KR", Authorization: "token" })],
    ]);
  });
});
