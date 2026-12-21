import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import PocketBase, { BaseAuthStore, ClientResponseError } from "pocketbase";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { META, PbQueryError, collection, collectionIdOf, f } from "../../../packages/pb-query/src/index.js";
import { createFiles, createRecords, type ReadOf } from "../../../packages/pb-query/src/sdk.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const FIELDS = {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  slug: f.text(),
  active: f.bool(),
  state: f.select(["draft", "review", "live"], { required: true }),
  owner: f.relation("accounts"),
  cover: f.file({ thumbs: ["40x20", "40x20t", "40x20b", "40x20f", "0x20", "40x0"] }),
  documents: f.file({ multi: true }),
  contract: f.file({ protected: true }),
};
const ITEMS = collection("items", "base", FIELDS, { id: "pbc_710432678" });
const MANUAL = collection("items", "base", FIELDS);
const ITEM_STATS = collection("item_stats", "view", { id: f.text({ required: true }), title: f.text(), cover: f.file() });

const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const PASSWORD = "pb-query-test";
const realFetch = globalThis.fetch;
type Item = ReadOf<typeof ITEMS>;

/** An 80x60 image whose rows all differ, so every crop of it has other bytes. */
function png(): Uint8Array<ArrayBuffer> {
  const chunk = (type: string, data: Buffer) => {
    const content = Buffer.concat([Buffer.from(type), data]);
    const frame = Buffer.alloc(8);
    frame.writeUInt32BE(data.length, 0);
    frame.writeUInt32BE(crc32(content), 4);
    return Buffer.concat([frame.subarray(0, 4), content, frame.subarray(4)]);
  };
  const header = Buffer.from([0, 0, 0, 80, 0, 0, 0, 60, 8, 2, 0, 0, 0]);
  const rows = Array.from({ length: 60 }, (_, y) => Buffer.from([0, ...Array.from({ length: 80 }, (_, x) => [x * 3, y * 4, 128]).flat()]));
  return Uint8Array.from(Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]));
}
const IMAGE = png();
const EVERY_BYTE = Uint8Array.from({ length: 256 }, (_, index) => index);

const text = (name: string) => new File([`bytes of ${name}`], `${name}.txt`, { type: "text/plain" });
/** A stored name without the random part PocketBase adds. */
const original = (stored: string) => stored.replace(/_[a-z0-9]{10}(?=\.)/, "");

describe("createFiles and uploads next to the native SDK on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let superuser: PocketBase;
  let ann: PocketBase;
  let bob: PocketBase;
  let item: Item;
  let count = 0;

  const base = () => {
    count += 1;
    return { title: `item ${count}`, slug: `s${count}`, state: "draft", owner: ann.authStore.record!.id } as const;
  };
  async function get(url: string) {
    const response = await realFetch(url);
    const headers = Object.fromEntries([...response.headers].filter(([name]) => name !== "date"));
    return { status: response.status, headers, bytes: Buffer.from(await response.arrayBuffer()) };
  }
  /** The answers to the pb-query URL and the native one, which must be the same URL and answer. */
  async function same(url: string, native: string) {
    expect(url).toBe(native);
    const answer = await get(url);
    expect(answer).toEqual(await get(native));
    return answer;
  }

  beforeAll(async () => {
    server = await startPocketBase({ migrationsDir });
    superuser = new PocketBase(server.url, new BaseAuthStore()).autoCancellation(false);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const member = async (name: string) => {
      const email = `${name}@example.test`;
      await superuser.collection("accounts").create({ email, password: PASSWORD, passwordConfirm: PASSWORD });
      const pb = new PocketBase(server.url, new BaseAuthStore());
      await pb.collection("accounts").authWithPassword(email, PASSWORD);
      return pb;
    };
    [ann, bob] = await Promise.all([member("ann"), member("bob")]);
    item = await createRecords(superuser).create(ITEMS, {
      ...base(),
      cover: new File([IMAGE], "cover.png", { type: "image/png" }),
      documents: [text("first"), new File([EVERY_BYTE], "bytes.bin")],
      contract: text("contract"),
    });
  });
  afterAll(async () => {
    await server?.stop();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("serves the stored bytes under the native URL, from a response and from a record ID [api:sdk.Client.files] [api:sdk.FileService.getURL] [api:sdk.FileOptions.download] [api:sdk.file.download-false]", async () => {
    expect((await superuser.collections.getOne("items")).id).toBe(collectionIdOf(ITEMS));
    const files = createFiles(superuser);
    const native = (name: string, options?: object) => superuser.files.getURL(item, name, options);
    for (const [url, name, bytes] of [
      [files.url(ITEMS, item, ITEMS.cover, item.cover), item.cover, IMAGE],
      [files.url(ITEMS, item.id, ITEMS.cover, item.cover), item.cover, IMAGE],
      [files.url(MANUAL, item, MANUAL.cover, item.cover), item.cover, IMAGE],
      [files.url(ITEMS, item, ITEMS.documents, item.documents[0]!), item.documents[0]!, Buffer.from("bytes of first")],
      [files.url(ITEMS, item.id, ITEMS.documents, item.documents[1]!), item.documents[1]!, EVERY_BYTE],
    ] as const) {
      const answer = await same(url, native(name));
      expect(answer.status).toBe(200);
      expect(answer.bytes.equals(bytes)).toBe(true);
    }
    const shown = await same(files.url(ITEMS, item, ITEMS.cover, item.cover, { download: false }), native(item.cover, { download: false }));
    const saved = await same(files.url(ITEMS, item, ITEMS.cover, item.cover, { download: true }), native(item.cover, { download: true }));
    expect([shown, saved].map(({ headers }) => headers["content-disposition"]?.split(";")[0])).toEqual(["inline", "attachment"]);

    const stats = await createRecords(superuser).from(ITEM_STATS).getOne(item.id);
    const fromView = await same(files.url(ITEM_STATS, stats, ITEM_STATS.cover, stats.cover), superuser.files.getURL(stats, stats.cover));
    expect(fromView.bytes.equals(IMAGE)).toBe(true);

    const getURL = vi.spyOn(superuser.files, "getURL");
    // @ts-expect-error no ID in the declaration or the record
    expect(() => files.url(MANUAL, item.id, MANUAL.cover, item.cover)).toThrow(PbQueryError);
    expect(getURL).not.toHaveBeenCalled();
    expect(MANUAL[META].id).toBeUndefined();
  });

  it("serves every thumb size of the field as native does [api:sdk.FileOptions.thumb] [api:sdk.file.thumb-default] [api:sdk.file.thumb-crop] [api:sdk.file.thumb-fit] [api:sdk.file.thumb-resize]", async () => {
    const sizes: Record<string, [number, number]> = {};
    const contents = new Set<string>();
    for (const thumb of ["100x100", "40x20", "40x20t", "40x20b", "40x20f", "0x20", "40x0"] as const) {
      const { status, bytes } = await same(createFiles(superuser).url(ITEMS, item, ITEMS.cover, item.cover, { thumb }), superuser.files.getURL(item, item.cover, { thumb }));
      expect(status).toBe(200);
      sizes[thumb] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
      contents.add(bytes.toString("base64"));
    }
    expect(sizes).toMatchObject({ "100x100": [100, 100], "40x20": [40, 20], "40x20t": [40, 20], "40x20b": [40, 20], "0x20": [27, 20], "40x0": [40, 30] });
    expect(sizes["40x20f"]?.[1]).toBe(20);
    expect(contents.has(Buffer.from(IMAGE).toString("base64"))).toBe(false);
    expect(contents.size).toBeGreaterThanOrEqual(6);
  });

  it("serves a protected file only with the token of a record that the view rule admits [api:sdk.file.token] [api:sdk.FileService.getToken]", async () => {
    const requests: string[] = [];
    const run = async (token: (pb: PocketBase) => Promise<string>) => {
      requests.length = 0;
      vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
        requests.push(JSON.stringify({ url, method: init.method, headers: init.headers, body: init.body }));
        return realFetch(url, init);
      });
      const tokens = [await token(ann), await token(bob)];
      const guest = await token(new PocketBase(server.url, new BaseAuthStore())).catch((error: unknown) => error as ClientResponseError);
      vi.stubGlobal("fetch", realFetch);
      return { tokens, guest, requests: [...requests] };
    };
    const native = await run((pb) => pb.files.getToken({ headers: { a: "1" } }));
    const pbq = await run((pb) => createFiles(pb).token({ headers: { a: "1" } }));
    expect(pbq.requests.length === 3 && pbq.requests.every((request, index) => request === native.requests[index])).toBe(true);
    for (const { guest } of [native, pbq]) {
      expect(guest).toBeInstanceOf(ClientResponseError);
      expect(guest).toMatchObject({ status: 401, isAbort: false });
    }
    const answers = async ({ tokens }: typeof native) =>
      Promise.all([undefined, ...tokens].map(async (token) => {
        const options = token === undefined ? {} : { token };
        const url = createFiles(ann).url(ITEMS, item, ITEMS.contract, item.contract, options);
        expect(url === ann.files.getURL(item, item.contract, { ...options })).toBe(true);
        const { status, bytes } = await get(url);
        return [status, status === 200 ? bytes.toString() : ""];
      }));
    const expected = [[404, ""], [200, "bytes of contract"], [404, ""]];
    expect(await answers(native)).toEqual(expected);
    expect(await answers(pbq)).toEqual(expected);
  });

  it("stores every payload form as native does and stops serving removed files", async () => {
    const form = (entries: [string, string | File][]) => {
      const data = new FormData();
      for (const [key, value] of entries) data.append(key, value);
      return data;
    };
    const files = createFiles(superuser);
    const records = createRecords(superuser);
    const service = superuser.collection("items");
    type Data = Parameters<typeof records.update<typeof ITEMS>>[2];
    const ways = {
      native: { create: (data: FormData) => service.create<Item>(data), update: (id: string, data: Data) => service.update<Item>(id, data) },
      pbq: { create: (data: FormData) => records.create(ITEMS, data), update: (id: string, data: Data) => records.update(ITEMS, id, data) },
    };
    const view = async (record: Item) => ({
      title: record.title,
      names: [record.cover, ...record.documents].map(original),
      bytes: await Promise.all([record.cover, ...record.documents].filter((name) => name !== "").map(async (name) => (await get(files.url(ITEMS, record, ITEMS.documents, name))).bytes.toString())),
    });
    const run = async ({ create, update }: (typeof ways)["native"]) => {
      const views: unknown[] = [];
      const removed: number[] = [];
      const goneFrom = async (record: Item, names: string[]) => {
        for (const name of names) removed.push((await get(files.url(ITEMS, record.id, ITEMS.documents, name))).status);
      };
      const created = await create(form([["title", "form"], ["state", "draft"], ["slug", `form${(count += 1)}`], ["cover", text("cover")], ["documents", text("aaaa")], ["documents", text("bbbb")]]));
      views.push(await view(created));
      const appended = await update(created.id, form([["title", "appended"], ["documents+", text("cccc")]]));
      views.push(await view(appended));
      const prepended = await update(created.id, { "+documents": text("dddd") });
      views.push(await view(prepended));
      const [, first] = prepended.documents;
      const shrunk = await update(created.id, { "documents-": first! });
      views.push(await view(shrunk));
      await goneFrom(created, [first!]);
      const replaced = await update(created.id, { cover: text("other"), documents: [shrunk.documents[0]!, new Blob(["blob"])] });
      views.push(await view(replaced));
      await goneFrom(created, [created.cover, ...shrunk.documents.slice(1)]);
      const cleared = await update(created.id, { cover: "", documents: [] });
      views.push(await view(cleared));
      await goneFrom(created, [replaced.cover, ...replaced.documents]);
      return { views, removed };
    };
    const native = await run(ways.native);
    const pbq = await run(ways.pbq);
    expect(pbq).toEqual(native);
    expect(pbq.views[0]).toEqual({ title: "form", names: ["cover.txt", "aaaa.txt", "bbbb.txt"], bytes: ["bytes of cover", "bytes of aaaa", "bytes of bbbb"] });
    expect(pbq.views.at(-1)).toEqual({ title: "appended", names: [""], bytes: [] });
    expect(pbq.removed.length).toBeGreaterThanOrEqual(6);
    expect(new Set(pbq.removed)).toEqual(new Set([404]));
  });

  it("sends the FormData of create and update as the native request [api:sdk.request.body-form-data]", async () => {
    const form = (title: string) => {
      const data = new FormData();
      for (const [key, value] of [["title", title], ["state", "draft"], ["slug", title]] as const) data.append(key, value);
      data.append("documents", text("sent"));
      return data;
    };
    const run = async (write: (data: FormData) => Promise<{ id: string }>) => {
      const requests: unknown[] = [];
      vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
        requests.push({ url, method: init.method, headers: init.headers, body: [...(init.body as FormData)].map(([key, value]) => [key, value instanceof File ? value.name : value]) });
        return realFetch(url, init);
      });
      const { id } = await write(form("sent"));
      await superuser.collection("items").delete(id).catch(() => undefined);
      return requests.slice(0, 1);
    };
    expect(await run((data) => createRecords(superuser).select(ITEMS.id).from(ITEMS).create(data))).toEqual(await run((data) => superuser.collection("items").create(data, { fields: "id" })));
  });

  it("leaves the native file members as they are [api:sdk.FileService.getUrl] [api:sdk.FileService.client] [api:sdk.FileService.constructor] [api:sdk.Client.getFileUrl]", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const service = superuser.files;
    const url = createFiles(superuser).url(ITEMS, item, ITEMS.cover, item.cover);
    expect(warn).not.toHaveBeenCalled();
    expect(superuser.files).toBe(service);
    expect(service.client).toBe(superuser);
    const other = Reflect.construct(service.constructor, [superuser]) as typeof service;
    for (const native of [service.getUrl(item, item.cover), superuser.getFileUrl(item, item.cover), other.getURL(item, item.cover)]) {
      expect((await same(url, native)).status).toBe(200);
    }
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
