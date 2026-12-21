import PocketBase, { BatchService, SubBatchService, type BatchRequest, type BatchRequestResult, type SendOptions } from "pocketbase";
import { describe, expectTypeOf, it } from "vitest";
import { recordQuery } from "../src/filter.js";
import { collection, f } from "../src/index.js";
import { createBatch, createRecords, type ReadOf, type SdkBatch, type SdkBatchClient, type SdkBatchResult, type SdkClient } from "../src/sdk.js";
import { COMMENTS, DAILY_TOTALS, MEMBERS, POSTS } from "./record-fixture.js";
import { POSTS as FILE_POSTS } from "./schema-fixture.js";

const STATS = collection("stats", "view", { id: f.text({ required: true }), total: f.number() });

declare const pb: PocketBase;

type Post = ReadOf<typeof POSTS>;

describe("createBatch types with the installed SDK", () => {
  it("types the results as a tuple in item order [api:sdk.Client.createBatch] [api:sdk.BatchService.collection] [api:sdk.BatchService.send] [api:sdk.SubBatchService.create] [api:sdk.SubBatchService.update] [api:sdk.SubBatchService.upsert] [api:sdk.SubBatchService.delete] [api:sdk.BatchRequestResult.status] [api:sdk.BatchRequestResult.body] [api:sdk.batch.create] [api:sdk.batch.update] [api:sdk.batch.delete] [api:sdk.batch.upsert] [api:sdk.batch.rollback]", () => {
    // Type-only: never executed.
    const check = async () => {
      const results = await createBatch(pb)
        .create(POSTS, { title: "t" })
        .update(COMMENTS, "c1", { message: "m" })
        .upsert(POSTS, { id: "p1", score: 1 })
        .delete(MEMBERS, "m1")
        .send({ requestKey: null });
      expectTypeOf(results).toEqualTypeOf<[SdkBatchResult<Post>, SdkBatchResult<ReadOf<typeof COMMENTS>>, SdkBatchResult<Post>, SdkBatchResult<null>]>();
      expectTypeOf(results[0].status).toEqualTypeOf<number>();
      expectTypeOf(results[0].body.title).toEqualTypeOf<string>();
      expectTypeOf(await createBatch(pb).send()).toEqualTypeOf<[]>();
      // @ts-expect-error the batch has four items
      void results[4];
      // @ts-expect-error not a field of the collection
      void results[0].body.nickname;
    };
    void check;
  });

  it("types a body by the returning query", () => {
    // Type-only: never executed.
    const check = async () => {
      const returning = recordQuery().select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author, { select: [MEMBERS.nickname] });
      type Body = { id: string; title: string; expand?: { author?: { nickname: string } } };
      const results = await createBatch(pb).create(POSTS, { title: "t" }, { returning }).update(POSTS, "p1", {}, { returning }).upsert(POSTS, { title: "t" }, { returning }).send();
      expectTypeOf(results).toEqualTypeOf<[SdkBatchResult<Body>, SdkBatchResult<Body>, SdkBatchResult<Body>]>();
      // @ts-expect-error a query of another collection
      createBatch(pb).create(COMMENTS, { message: "m" }, { returning });
      // @ts-expect-error a delete answers no record
      createBatch(pb).delete(POSTS, "p1", { returning });
      // @ts-expect-error a returning query takes select() and expand() only, not where()
      createBatch(pb).create(POSTS, { title: "t" }, { returning: returning.where(POSTS.score.gt(1)) });
      // @ts-expect-error a returning query takes select() and expand() only, not orderBy()
      createBatch(pb).update(POSTS, "p1", {}, { returning: returning.orderBy(POSTS.title.asc()) });
      // @ts-expect-error the refusal survives a later expand()
      createBatch(pb).upsert(POSTS, { title: "t" }, { returning: returning.where(POSTS.score.gt(1)).expand(POSTS.author) });
    };
    void check;
  });

  it("checks the data of every item and takes uploads [api:sdk.batch.item-files]", () => {
    // Type-only: never executed.
    const check = (file: File) => {
      const batch = createBatch(pb);
      batch.create(FILE_POSTS, { title: "t", cover: file, attachments: ["kept.txt", file] }).update(FILE_POSTS, "p1", { "attachments+": file });
      // @ts-expect-error title is required
      batch.create(POSTS, { score: 1 });
      // @ts-expect-error title is required for a new record, and without an id the upsert creates one
      batch.upsert(POSTS, { score: 1 });
      // @ts-expect-error score is a number
      batch.update(POSTS, "p1", { score: "1" });
      // @ts-expect-error not a field of the collection
      batch.upsert(POSTS, { id: "p1", nickname: "x" });
      // @ts-expect-error a text field takes no upload
      batch.create(POSTS, { title: file });
    };
    void check;
  });

  it("takes the item options that native honors and refuses the others [api:sdk.batch.item-query] [api:sdk.batch.item-headers]", () => {
    // Type-only: never executed.
    const check = (signal: AbortSignal, options: SendOptions, form: FormData) => {
      const batch = createBatch(pb);
      batch.create(POSTS, { title: "t" }, { headers: { a: "1" }, query: { q: 1 }, trace: "on" });
      batch.update(POSTS, "p1", form);
      batch.create(POSTS, form);
      batch.upsert(POSTS, form);
      // @ts-expect-error the body of an item is its data
      batch.update(POSTS, "p1", { score: 1 }, { body: { score: "x" } });
      // @ts-expect-error the returning query owns the fields
      batch.create(POSTS, { title: "t" }, { query: { fields: "id" } });
      batch.delete(POSTS, "p1", { headers: { a: "1" }, query: { q: 1 } });
      void batch.send({ headers: { a: "1" }, query: { q: 1 }, requestKey: "key", signal, fetch });
      // @ts-expect-error header values are strings
      batch.create(POSTS, { title: "t" }, { headers: { a: 1 } });
      // @ts-expect-error an item cannot be cancelled
      batch.create(POSTS, { title: "t" }, { requestKey: null });
      // @ts-expect-error an item cannot be cancelled
      batch.update(POSTS, "p1", {}, { signal });
      // @ts-expect-error an item is not fetched
      batch.upsert(POSTS, { title: "t" }, { fetch });
      // @ts-expect-error the SDK drops params of an item; use query
      batch.delete(POSTS, "p1", { params: { q: 1 } });
      // @ts-expect-error the options of a request hold what an item has not
      batch.delete(POSTS, "p1", options);
      // @ts-expect-error fields come from the returning query
      batch.create(POSTS, { title: "t" }, { fields: "id" });
      // @ts-expect-error expand comes from the returning query
      batch.update(POSTS, "p1", {}, { expand: "author" });
      // @ts-expect-error the body is the items
      void batch.send({ body: form });
      // @ts-expect-error fields would cut the results
      void batch.send({ fields: "status" });
    };
    void check;
  });

  it("refuses views, tables and everything but record writes [api:sdk.batch.refused-action]", () => {
    // Type-only: never executed.
    const check = () => {
      const batch = createBatch(pb);
      expectTypeOf<keyof typeof batch>().toEqualTypeOf<"create" | "update" | "upsert" | "delete" | "send">();
      // @ts-expect-error a batch reads nothing
      batch.getList(POSTS, 1, 2);
      // @ts-expect-error a view takes no writes
      batch.create(STATS, { total: 1 });
      // @ts-expect-error a view takes no writes
      batch.delete(STATS, "s1");
      // @ts-expect-error an SQL table has no Record API
      batch.upsert(DAILY_TOTALS, { total: 1 });
    };
    void check;
  });

  it("fills a batch in a loop when its results are declared as an array", () => {
    // Type-only: never executed.
    const check = async (titles: string[]) => {
      let batch: SdkBatch<SdkBatchResult<Post>[], PocketBase> = createBatch(pb);
      for (const title of titles) batch = batch.create(POSTS, { title });
      expectTypeOf(await batch.send()).toEqualTypeOf<SdkBatchResult<Post>[]>();
      let any: SdkBatch = createBatch(pb);
      any = any.delete(POSTS, "p1");
      expectTypeOf(await any.send()).toEqualTypeOf<SdkBatchResult[]>();
      // @ts-expect-error a comment is no post
      const mixed: typeof batch = batch.create(COMMENTS, { message: "m" });
      void mixed;
    };
    void check;
  });
});

describe("createBatch types with other clients", () => {
  it("needs only the batch service, which a CRUD client does not have", () => {
    // Type-only: never executed.
    const check = async (crud: SdkClient, minimal: SdkBatchClient) => {
      createRecords(crud);
      // @ts-expect-error a CRUD client has no batch
      createBatch(crud);
      expectTypeOf(await createBatch(minimal).delete(POSTS, "p1").send()).toEqualTypeOf<[SdkBatchResult<null>]>();
      // @ts-expect-error the client declares no headers
      createBatch(minimal).delete(POSTS, "p1", { headers: { a: "1" } });
    };
    void check;
  });
});

describe("the SDK's own batch members next to createBatch", () => {
  it("keeps their types [api:sdk.BatchRequest.method] [api:sdk.BatchRequest.url] [api:sdk.BatchRequest.json] [api:sdk.BatchRequest.files] [api:sdk.BatchRequest.headers] [api:sdk.BatchService.client] [api:sdk.BatchService.constructor] [api:sdk.SubBatchService.constructor]", () => {
    // Type-only: never executed.
    const check = async () => {
      createBatch(pb);
      const service = new BatchService(pb);
      expectTypeOf(pb.createBatch()).toEqualTypeOf<BatchService>();
      expectTypeOf(service.client).toEqualTypeOf<PocketBase>();
      const requests: BatchRequest[] = [{ method: "POST", url: "/x", json: { a: 1 }, files: { a: [] }, headers: { a: "1" } }];
      expectTypeOf<Pick<BatchRequest, "method" | "url">>().toEqualTypeOf<{ method: string; url: string }>();
      expectTypeOf<NonNullable<BatchRequest["headers"]>>().toEqualTypeOf<{ [key: string]: string }>();
      expectTypeOf(requests[0]?.json?.a).toBeAny();
      expectTypeOf(requests[0]?.files?.a?.[0]).toBeAny();
      expectTypeOf(new SubBatchService(requests, "posts")).toEqualTypeOf<ReturnType<BatchService["collection"]>>();
      expectTypeOf(await service.send()).toEqualTypeOf<BatchRequestResult[]>();
    };
    void check;
  });
});
