import { fileURLToPath } from "node:url";
import PocketBase, { BaseAuthStore, BatchService, ClientResponseError, SubBatchService, type BatchRequest } from "pocketbase";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { recordQuery } from "../../../packages/pb-query/src/filter.js";
import { PbQueryError, collection, f } from "../../../packages/pb-query/src/index.js";
import { createBatch } from "../../../packages/pb-query/src/sdk.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const GROUPS = collection("groups", "base", { id: f.text({ required: true }), name: f.text({ required: true }), region: f.text() });
const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  slug: f.text(),
  score: f.number(),
  active: f.bool(),
  state: f.select(["draft", "review", "live"], { required: true }),
  group: f.relation<{ id: string; name: string }, "groups">("groups"),
  cover: f.file(),
  documents: f.file({ multi: true }),
});
const ITEM_STATS = collection("item_stats", "view", { id: f.text({ required: true }), title: f.text() });

const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const GROUP = "group0000000001";
const realFetch = globalThis.fetch;

type NativeBatch = ReturnType<PocketBase["createBatch"]>;

/** What differs between two servers becomes a mark: addresses, tokens, times and the random part of stored file names, which a batch adds twice. */
const masked = (text: string, url: string) =>
  text
    .replaceAll(url, "<server>")
    .replace(/[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, "<token>")
    .replace(/\d{4}-\d\d-\d\d[ T][\d:.]+Z/g, "<time>")
    .replace(/(?:_[a-z0-9]{10})+(?=\.)/g, "_<random>");

const bodyOf = (body: unknown) => (body instanceof FormData ? [...body].map(([key, value]) => [key, value instanceof File ? { name: value.name, size: value.size } : value]) : body);

async function startSide() {
  const server = await startPocketBase({ migrationsDir });
  const superuser = new PocketBase(server.url, new BaseAuthStore());
  await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
  await superuser.collection("groups").create({ id: GROUP, name: "core" });
  return { url: server.url, superuser, stop: server.stop };
}
type Side = Awaited<ReturnType<typeof startSide>>;

describe("createBatch next to the native SDK on PocketBase 0.40.6", () => {
  const sides: Side[] = [];

  /**
   * Sends the native batch on one server and the pb-query batch on the other. The requests, the result or error, the authStore
   * and the rows and file bytes afterwards must be equal, with one request each.
   */
  async function equal(native: (batch: NativeBatch) => object | undefined, pbq: (pb: PocketBase) => Promise<unknown>, clientOf: (side: Side) => PocketBase = ({ superuser }) => superuser) {
    const runs = [];
    for (const [index, side] of sides.entries()) {
      const pb = clientOf(side);
      const mark = (value: unknown): unknown => JSON.parse(masked(JSON.stringify(value), side.url));
      const requests: unknown[] = [];
      vi.stubGlobal("fetch", (url: string, { body, signal, ...init }: RequestInit) => {
        requests.push(mark({ url, ...init, body: bodyOf(body), signal: signal instanceof AbortSignal }));
        return realFetch(url, { ...init, body: body ?? null, signal: signal ?? null });
      });
      const send = async () => {
        if (index === 1) return pbq(pb);
        const batch = pb.createBatch();
        return batch.send(native(batch));
      };
      const outcome = await send().then(
        (value) => ({ value }),
        (error: ClientResponseError) => ({ error: { isNative: error instanceof ClientResponseError, url: error.url, status: error.status, isAbort: error.isAbort, response: error.response, message: error.message } }),
      );
      vi.stubGlobal("fetch", realFetch);
      const items = await side.superuser.collection("items").getFullList({ sort: "id" });
      const files: string[] = [];
      for (const item of items) {
        for (const name of [item.cover as string, ...(item.documents as string[])].filter((file) => file !== "")) {
          files.push(await (await realFetch(side.superuser.files.getURL(item, name))).text());
        }
      }
      const groups = await side.superuser.collection("groups").getFullList({ sort: "id" });
      runs.push({ requests, outcome: mark(outcome), signedIn: pb.authStore.isValid, rows: mark({ items, groups }), files });
    }
    const [left, right] = runs;
    if (left === undefined || right === undefined) throw new Error("two sides run");
    expect(right).toEqual(left);
    expect(right.requests).toHaveLength(1);
    return right as typeof right & { outcome: { value?: { status: number; body: unknown }[]; error?: ClientResponseError }; rows: { items: Record<string, unknown>[]; groups: Record<string, unknown>[] } };
  }

  beforeAll(async () => {
    sides.push(...(await Promise.all([startSide(), startSide()])));
  });
  afterAll(async () => {
    for (const side of sides) await side.stop();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("writes to two collections in one request with typed results in item order [api:sdk.Client.createBatch] [api:sdk.BatchService.collection] [api:sdk.BatchService.send] [api:sdk.SubBatchService.create] [api:sdk.SubBatchService.update] [api:sdk.SubBatchService.upsert] [api:sdk.SubBatchService.delete] [api:sdk.BatchRequestResult.status] [api:sdk.BatchRequestResult.body] [api:sdk.batch.create] [api:sdk.batch.update] [api:sdk.batch.delete] [api:sdk.batch.upsert]", async () => {
    const item = { id: "item00000000001", title: "one", slug: "s1", state: "draft", group: GROUP } as const;
    const { outcome, rows } = await equal(
      (batch) => {
        batch.collection("items").create(item);
        batch.collection("groups").update(GROUP, { region: "eu" });
        batch.collection("items").upsert({ id: item.id, title: "upserted", "score+": 2 });
        batch.collection("groups").upsert({ id: "group0000000002", name: "new" });
        batch.collection("groups").create({ id: "group0000000003", name: "gone" });
        batch.collection("groups").delete("group0000000003");
        return { headers: { a: "1" }, requestKey: null };
      },
      (pb) =>
        createBatch(pb)
          .create(ITEMS, item)
          .update(GROUPS, GROUP, { region: "eu" })
          .upsert(ITEMS, { id: item.id, title: "upserted", "score+": 2 })
          .upsert(GROUPS, { id: "group0000000002", name: "new" })
          .create(GROUPS, { id: "group0000000003", name: "gone" })
          .delete(GROUPS, "group0000000003")
          .send({ headers: { a: "1" }, requestKey: null }),
    );
    expect(outcome.value?.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200, 204]);
    expect(outcome.value?.[2]?.body).toMatchObject({ id: item.id, title: "upserted", score: 2, collectionName: "items" });
    expect(outcome.value?.[5]?.body).toBeNull();
    expect(rows.groups.map(({ name, region }) => [name, region])).toEqual([["core", "eu"], ["new", ""]]);
    expect(rows.items).toMatchObject([{ title: "upserted", score: 2 }]);
  });

  it("answers an item with its selected fields and relations and takes its query and headers [api:sdk.batch.item-query] [api:sdk.batch.item-headers]", async () => {
    const returning = recordQuery().select(ITEMS.id, ITEMS.title).from(ITEMS).expand(ITEMS.group, { select: [GROUPS.name] });
    const compiled = { fields: "id,title,expand.group.name", expand: "group" };
    const data = { id: "item00000000002", title: "two", slug: "s2", state: "draft", group: GROUP } as const;
    const { outcome } = await equal(
      (batch) => {
        batch.collection("items").create(data, { headers: { "X-Item": "1" }, query: { q: 1 }, ...compiled });
        batch.collection("items").update(data.id, { title: "again" }, compiled);
        batch.collection("items").upsert({ id: data.id, title: "last" }, compiled);
        return undefined;
      },
      (pb) =>
        createBatch(pb)
          .create(ITEMS, data, { headers: { "X-Item": "1" }, query: { q: 1 }, returning })
          .update(ITEMS, data.id, { title: "again" }, { returning })
          .upsert(ITEMS, { id: data.id, title: "last" }, { returning })
          .send(),
    );
    const bodyWith = (title: string) => ({ status: 200, body: { id: data.id, title, expand: { group: { name: "core" } } } });
    expect(outcome.value).toEqual([bodyWith("two"), bodyWith("again"), bodyWith("last")]);

    // The server runs an item with the item's own headers: a signed-in batch may hold a guest's item.
    const guest = await equal(
      (batch) => {
        batch.collection("items").update(data.id, { title: "guest" }, { headers: { Authorization: "invalid" } });
        return undefined;
      },
      (pb) => createBatch(pb).update(ITEMS, data.id, { title: "guest" }, { headers: { Authorization: "invalid" } }).send(),
    );
    expect(guest.requests[0]).toMatchObject({ body: [["@jsonPayload", expect.stringContaining('"headers":{"Authorization":"invalid"}')]] });
  });

  it("stores the files of items as the native batch does [api:sdk.batch.item-files]", async () => {
    const file = (name: string) => new File([`bytes of ${name}`], `${name}.txt`, { type: "text/plain" });
    const data = { id: "item00000000003", title: "files", slug: "s3", state: "draft" } as const;
    const form = () => {
      const body = new FormData();
      body.append("title", "from a form");
      body.append("documents+", file("formdata"));
      return body;
    };
    const { outcome, files } = await equal(
      (batch) => {
        batch.collection("items").create({ ...data, cover: file("cover"), documents: [file("first"), file("second")] });
        batch.collection("items").update(data.id, { cover: "", "documents+": file("third") });
        batch.collection("items").update(data.id, form());
        return undefined;
      },
      (pb) =>
        createBatch(pb)
          .create(ITEMS, { ...data, cover: file("cover"), documents: [file("first"), file("second")] })
          .update(ITEMS, data.id, { cover: "", "documents+": file("third") })
          .update(ITEMS, data.id, form())
          .send(),
    );
    expect(outcome.value?.[0]?.body).toMatchObject({ cover: "cover_<random>.txt", documents: ["first_<random>.txt", "second_<random>.txt"] });
    expect(outcome.value?.[2]?.body).toMatchObject({ title: "from a form", cover: "" });
    expect(files).toEqual(["bytes of first", "bytes of second", "bytes of third", "bytes of formdata"]);
  });

  it("stores nothing when one item fails and rejects with the native error [api:sdk.batch.rollback]", async () => {
    const before = await sides[1]!.superuser.collection("items").getFullList({ sort: "id" });
    const data = { id: "item00000000009", title: "nine", slug: "s9", state: "draft" } as const;
    const { outcome, rows } = await equal(
      (batch) => {
        batch.collection("items").create(data);
        batch.collection("items").create({ ...data, id: "item0000000000a", slug: "sa", title: "" });
        batch.collection("groups").delete(GROUP);
        return undefined;
      },
      (pb) =>
        createBatch(pb)
          .create(ITEMS, data)
          .create(ITEMS, { ...data, id: "item0000000000a", slug: "sa", title: "" })
          .delete(GROUPS, GROUP)
          .send(),
    );
    expect(outcome.error).toMatchObject({ isNative: true, status: 400, response: { data: { requests: { 1: { code: "batch_request_failed", response: { data: { title: { code: "validation_required" } } } } } } } });
    expect(rows.items.map(({ id, title }) => [id, title])).toEqual(before.map(({ id, title }) => [id, title]));
    expect(rows.groups.map(({ id }) => id)).toContain(GROUP);

    const guest = await equal(
      (batch) => {
        batch.collection("items").create(data);
        return undefined;
      },
      (pb) => createBatch(pb).create(ITEMS, data).send(),
      ({ url }) => new PocketBase(url, new BaseAuthStore()),
    );
    expect(guest.outcome.error).toMatchObject({ status: 400, response: { data: { requests: { 0: { response: { status: 400 } } } } } });
  });

  it("refuses what PocketBase refuses in a batch, before a request [api:sdk.batch.refused-action]", async () => {
    const [, side] = sides;
    if (side === undefined) throw new Error("two sides run");
    const pb = side.superuser;
    // The public SDK cannot build such an item either; the server hides its "unknown batch request action" behind a general text.
    const read = await pb
      .send("/api/batch", { method: "POST", body: { requests: [{ method: "GET", url: "/api/collections/items/records" }] } })
      .catch((error: unknown) => error as ClientResponseError);
    expect(read).toMatchObject({ status: 400, response: { data: { requests: { 0: { code: "batch_request_failed", response: { status: 400 } } } } } });
    const view = pb.createBatch();
    view.collection("item_stats").delete("item00000000001");
    await expect(view.send()).rejects.toMatchObject({ status: 400, response: { data: { requests: { 0: { response: { message: "Unsupported collection type." } } } } } });

    const requests = vi.fn(realFetch);
    vi.stubGlobal("fetch", requests);
    expect(createBatch(pb)).not.toHaveProperty("getList");
    expect(() => createBatch(pb).delete(ITEM_STATS as never, "item00000000001")).toThrow(PbQueryError);
    expect(requests).not.toHaveBeenCalled();
  });

  it("leaves the native batch services as they are [api:sdk.BatchRequest.method] [api:sdk.BatchRequest.url] [api:sdk.BatchRequest.json] [api:sdk.BatchRequest.files] [api:sdk.BatchRequest.headers] [api:sdk.BatchService.client] [api:sdk.BatchService.constructor] [api:sdk.SubBatchService.constructor]", async () => {
    const [, side] = sides;
    if (side === undefined) throw new Error("two sides run");
    const pb = side.superuser;
    const native = new BatchService(pb);
    expect(native.client).toBe(pb);
    native.collection("groups").create({ id: "group000000000n", name: "native" });
    const [own] = await createBatch(pb).create(GROUPS, { id: "group000000000q", name: "pbq" }).send();
    expect(own.body.name).toBe("pbq");
    await expect(native.send()).resolves.toMatchObject([{ status: 200, body: { name: "native" } }]);
    const requests: BatchRequest[] = [];
    const file = new File(["a"], "a.txt");
    new SubBatchService(requests, "items").update("i", { title: "t", cover: file }, { headers: { a: "1" } });
    expect(requests).toEqual([{ method: "PATCH", url: "/api/collections/items/records/i", json: { title: "t" }, files: { cover: [file] }, headers: { a: "1" } }]);
  });
});
