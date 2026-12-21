import PocketBase, { BaseAuthStore, BatchService, ClientResponseError, SubBatchService, type BatchRequest } from "pocketbase";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordQuery } from "../src/filter.js";
import { PbQueryError, alias, collection, f } from "../src/index.js";
import { createBatch } from "../src/sdk.js";
import { param } from "../src/sql.js";
import { COMMENTS, DAILY_TOTALS, POSTS } from "./record-fixture.js";
import { POSTS as FILE_POSTS } from "./schema-fixture.js";

const STATS = collection("stats", "view", { id: f.text({ required: true }), total: f.number() });

type NativeBatch = ReturnType<PocketBase["createBatch"]>;

const payloadOf = (body: unknown) =>
  body instanceof FormData ? [...body].map(([key, value]) => [key, value instanceof File ? value.name : (JSON.parse(value) as unknown)]) : body;

/** A real SDK client whose requests are recorded and answered with one result per item. */
function clientOf(status = 200, answer: unknown = [{ status: 200, body: { id: "p1" } }]) {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (url: string, { body, signal, ...init }: RequestInit) => {
    sent.push({ url, ...init, body: payloadOf(body) });
    await Promise.resolve();
    signal?.throwIfAborted();
    return new Response(JSON.stringify(answer), { status });
  });
  return { pb: new PocketBase("http://pb.test", new BaseAuthStore()), sent };
}

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    (value) => ({ value }),
    (error: ClientResponseError) => ({ error, isNative: error instanceof ClientResponseError, status: error.status, isAbort: error.isAbort, response: error.response }),
  );

/** Sends the native batch and the pb-query one on fresh clients and expects equal requests and outcomes; returns the pb-query run. */
async function equal(native: (batch: NativeBatch) => object | undefined, pbq: (pb: PocketBase) => Promise<unknown>, status?: number, answer?: unknown) {
  const left = clientOf(status, answer);
  const batch = left.pb.createBatch();
  const options = native(batch);
  const expected = { result: await outcome(batch.send(options)), sent: left.sent };
  const right = clientOf(status, answer);
  const actual = { result: await outcome(pbq(right.pb)), sent: right.sent };
  expect(actual).toEqual(expected);
  expect(actual.sent).toHaveLength(1);
  return actual;
}

/** What the server gets for each item. */
const itemsOf = (sent: Record<string, unknown>[]) => ((sent[0]?.body as [string, { requests: unknown[] }][]).find(([key]) => key === "@jsonPayload") ?? [])[1]?.requests;

afterEach(() => vi.unstubAllGlobals());

describe("createBatch over the installed SDK", () => {
  it("sends every item in order in one native request [api:sdk.Client.createBatch] [api:sdk.BatchService.collection] [api:sdk.BatchService.send] [api:sdk.SubBatchService.create] [api:sdk.SubBatchService.update] [api:sdk.SubBatchService.upsert] [api:sdk.SubBatchService.delete] [api:sdk.BatchRequestResult.status] [api:sdk.BatchRequestResult.body] [api:sdk.batch.create] [api:sdk.batch.update] [api:sdk.batch.delete] [api:sdk.batch.upsert]", async () => {
    const results = [{ status: 200, body: { id: "p1" } }, { status: 200, body: { id: "c1" } }, { status: 200, body: { id: "p2" } }, { status: 204, body: null }];
    const { result, sent } = await equal(
      (batch) => {
        batch.collection("posts").create({ title: "t", tags: ["news"] });
        batch.collection("comments").update("c/1", { message: "m" });
        batch.collection("posts").upsert({ id: "p2", "score+": 1 });
        batch.collection("comments").delete("c2");
        return { headers: { a: "1" }, query: { q: 1 }, requestKey: null };
      },
      (pb) =>
        createBatch(pb)
          .create(POSTS, { title: "t", tags: ["news"] })
          .update(COMMENTS, "c/1", { message: "m" })
          .upsert(POSTS, { id: "p2", "score+": 1 })
          .delete(COMMENTS, "c2")
          .send({ headers: { a: "1" }, query: { q: 1 }, requestKey: null }),
      200,
      results,
    );
    expect(result).toEqual({ value: results });
    expect(sent[0]).toMatchObject({ url: "http://pb.test/api/batch?q=1", method: "POST" });
    expect(itemsOf(sent)).toEqual([
      { method: "POST", url: "/api/collections/posts/records", body: { title: "t", tags: ["news"] } },
      { method: "PATCH", url: "/api/collections/comments/records/c%2F1", body: { message: "m" } },
      { method: "PUT", url: "/api/collections/posts/records", body: { id: "p2", "score+": 1 } },
      { method: "DELETE", url: "/api/collections/comments/records/c2", body: {} },
    ]);
  });

  it("puts the options and the returning query of an item into its URL and headers [api:sdk.batch.item-query] [api:sdk.batch.item-headers]", async () => {
    const returning = recordQuery().select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author);
    const compiled = { fields: "id,title,expand.author", expand: "author" };
    const options = () => ({ headers: { a: "1" }, query: { q: 1 }, trace: "on" });
    const { sent } = await equal(
      (batch) => {
        batch.collection("posts").create({ title: "t" }, { ...options(), ...compiled });
        batch.collection("posts").update("p1", { title: "t" }, { ...options(), ...compiled });
        batch.collection("posts").upsert({ title: "t" }, compiled);
        batch.collection("posts").delete("p1", options());
        return undefined;
      },
      (pb) =>
        createBatch(pb)
          .create(POSTS, { title: "t" }, { ...options(), returning })
          .update(POSTS, "p1", { title: "t" }, { ...options(), returning })
          .upsert(alias(POSTS, "p"), { title: "t" }, { returning: recordQuery().select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author) as never })
          .delete(POSTS, "p1", options())
          .send(),
    );
    expect(itemsOf(sent)?.[0]).toMatchObject({ url: "/api/collections/posts/records?q=1&trace=on&fields=id%2Ctitle%2Cexpand.author&expand=author", headers: { a: "1" } });
  });

  it("leaves files and form data to the SDK's conversion [api:sdk.batch.item-files]", async () => {
    const file = new File(["a"], "a.txt");
    const blob = new File(["b"], "b.txt");
    const form = () => {
      const data = new FormData();
      data.append("title", "form");
      data.append("cover", file);
      return data;
    };
    const { sent } = await equal(
      (batch) => {
        batch.collection("posts").create({ title: "t", cover: file, attachments: [file, blob] });
        batch.collection("posts").update("p1", { cover: "", attachments: ["kept.txt", blob] });
        batch.collection("posts").update("p1", form());
        return undefined;
      },
      (pb) =>
        createBatch(pb)
          .create(FILE_POSTS, { title: "t", cover: file, attachments: [file, blob] })
          .update(FILE_POSTS, "p1", { cover: "", attachments: ["kept.txt", blob] })
          .update(FILE_POSTS, "p1", form())
          .send(),
    );
    const parts = (sent[0]?.body as unknown[][]).slice(0, -1);
    expect(parts).toEqual([["requests.0.cover", "a.txt"], ["requests.0.attachments", "a.txt"], ["requests.0.attachments", "b.txt"], ["requests.1.attachments+", "b.txt"], ["requests.2.cover", "a.txt"]]);
  });

  it("sends nothing before send(), keeps every batch as it was and sends a batch again with its own items only", async () => {
    const { pb, sent } = clientOf();
    const base = createBatch(pb).create(POSTS, { title: "base" }, { query: { q: 1 }, trace: "on" });
    const longer = base.delete(POSTS, "p1");
    expect(Object.isFrozen(base)).toBe(true);
    await Promise.resolve();
    expect(sent).toEqual([]);
    await base.send();
    await longer.send();
    await base.send();
    expect(sent.map((request) => itemsOf([request])?.length)).toEqual([1, 2, 1]);
    expect(sent[2]).toEqual(sent[0]);
  });

  it("leaves the caller's data and options as they were and is not changed by them later", async () => {
    const { pb, sent } = clientOf();
    const data = { title: "t" };
    const options = { query: { q: 1 }, headers: { a: "1" }, trace: "on" };
    const before = structuredClone(options);
    const batch = createBatch(pb).create(POSTS, data, { ...options, returning: recordQuery().select(POSTS.id).from(POSTS) }).update(POSTS, "p1", data, options);
    const { query } = options;
    data.title = "changed";
    await batch.send(options);
    expect(options).toEqual(before);
    expect(options.query).toBe(query);
    expect(itemsOf(sent)).toMatchObject([{ body: { title: "t" } }, { body: { title: "t" } }]);
  });

  it("rejects with the one native error of a failed batch, also when it is cancelled [api:sdk.batch.rollback]", async () => {
    const failed = { status: 400, message: "Batch transaction failed.", data: { requests: { 1: { code: "batch_request_failed", message: "Batch request failed.", response: { status: 400 } } } } };
    const { result } = await equal(
      (batch) => {
        batch.collection("posts").create({ title: "t" });
        batch.collection("posts").create({ title: "" });
        return undefined;
      },
      (pb) => createBatch(pb).create(POSTS, { title: "t" }).create(POSTS, { title: "" }).send(),
      400,
      failed,
    );
    expect(result).toMatchObject({ isNative: true, status: 400, response: { data: { requests: { 1: { code: "batch_request_failed" } } } } });
    const { pb } = clientOf();
    const batch = createBatch(pb).delete(POSTS, "p1");
    const [first, second] = await Promise.all([outcome(batch.send()), outcome(batch.send())]);
    expect(first).toMatchObject({ isNative: true, isAbort: true });
    expect(second).toHaveProperty("value");
  });

  it("refuses views, tables, foreign or filtered returning queries and slots before any call [api:sdk.batch.refused-action]", () => {
    const pb = { createBatch: vi.fn() };
    const batch = createBatch(pb);
    expect(Object.keys(batch)).toEqual(["create", "update", "upsert", "delete", "send"]);
    for (const refused of [STATS, DAILY_TOTALS] as never[]) {
      expect(() => batch.create(refused, {} as never)).toThrow(PbQueryError);
      expect(() => batch.update(refused, "x", {} as never)).toThrow(PbQueryError);
      expect(() => batch.upsert(refused, {} as never)).toThrow(PbQueryError);
      expect(() => batch.delete(refused, "x")).toThrow(PbQueryError);
    }
    expect(() => batch.delete(STATS as never, "s1")).toThrow("delete(): stats takes no record writes, so a batch cannot hold it");
    expect(() => batch.create(POSTS, { title: "t" }, { returning: recordQuery().from(COMMENTS) as never })).toThrow("returning selects from comments, not from posts");
    const posts = recordQuery().from(POSTS);
    for (const returning of [posts.where(POSTS.score.gt(1)), posts.orderBy(POSTS.id.asc())]) {
      expect(() => batch.update(POSTS, "p1", {}, { returning: returning as never })).toThrow("remove where() and orderBy()");
    }
    expect(() => batch.create(POSTS, { title: param.text("title") as never })).toThrow(PbQueryError);
    expect(pb.createBatch).not.toHaveBeenCalled();
  });
});

describe("the SDK's own batch members next to createBatch", () => {
  it("collects the native requests as before [api:sdk.BatchRequest.method] [api:sdk.BatchRequest.url] [api:sdk.BatchRequest.json] [api:sdk.BatchRequest.files] [api:sdk.BatchRequest.headers] [api:sdk.BatchService.client] [api:sdk.BatchService.constructor] [api:sdk.SubBatchService.constructor]", async () => {
    const { pb, sent } = clientOf();
    const native = pb.createBatch();
    native.collection("posts").create({ title: "native" });
    await createBatch(pb).create(POSTS, { title: "pbq" }).send();
    await native.send();
    expect(sent.map((request) => itemsOf([request]))).toMatchObject([[{ body: { title: "pbq" } }], [{ body: { title: "native" } }]]);
    expect(native.client).toBe(pb);
    expect(new BatchService(pb).client).toBe(pb);
    const requests: BatchRequest[] = [];
    const file = new File(["a"], "a.txt");
    new SubBatchService(requests, "posts").create({ title: "t", cover: file }, { headers: { a: "1" }, fields: "id" });
    expect(requests).toEqual([{ method: "POST", url: "/api/collections/posts/records?fields=id", json: { title: "t" }, files: { cover: [file] }, headers: { a: "1" } }]);
  });
});
