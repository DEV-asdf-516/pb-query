import PocketBase, { BaseAuthStore, ClientResponseError } from "pocketbase";
import { afterEach, describe, expect, it, vi } from "vitest";
import { path } from "../src/filter.js";
import { PbQueryError, alias, collection, f, table } from "../src/index.js";
import { createFiles, createRecords, type SdkFileUrlOptions } from "../src/sdk.js";

const FIELDS = {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  cover: f.file({ thumbs: ["40x20", "40x20t", "40x20b", "40x20f", "0x20", "40x0"] }),
  contract: f.file({ protected: true }),
  parent: f.relation("items"),
};
const ITEMS = collection("items", "base", FIELDS, { id: "pbc_items" });
const MANUAL = collection("items", "base", FIELDS);
const OTHERS = collection("others", "base", FIELDS, { id: "pbc_others" });

const FILE = "a b/ü.png";
const response = { id: "i1", collectionId: "pbc_live", collectionName: "items", title: "t" };

function clientOf(status = 200, answer: unknown = { token: "file-token" }) {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (url: string, { signal, ...init }: RequestInit) => {
    sent.push({ url, ...init });
    await Promise.resolve();
    signal?.throwIfAborted();
    return new Response(JSON.stringify(answer), { status });
  });
  return { pb: new PocketBase("http://pb.test/base", new BaseAuthStore()), sent };
}

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    (value) => ({ value }),
    (error: ClientResponseError) => ({ isNative: error instanceof ClientResponseError, status: error.status, isAbort: error.isAbort, response: error.response }),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("createFiles url()", () => {
  it("gives the native URL for every option and leaves the options as they were [api:sdk.Client.files] [api:sdk.FileService.getURL] [api:sdk.FileOptions.thumb] [api:sdk.FileOptions.download] [api:sdk.file.thumb-default] [api:sdk.file.thumb-crop] [api:sdk.file.thumb-fit] [api:sdk.file.thumb-resize] [api:sdk.file.download-false] [api:sdk.file.token]", () => {
    const { pb, sent } = clientOf();
    const files = createFiles(pb);
    const optionSets: (SdkFileUrlOptions<typeof ITEMS.cover> | undefined)[] = [
      undefined,
      {},
      ...(["100x100", "40x20", "40x20t", "40x20b", "40x20f", "0x20", "40x0"] as const).map((thumb) => ({ thumb })),
      { download: true },
      { download: false, thumb: "40x20" },
      { token: "a.b&c" },
    ];
    for (const options of optionSets) {
      const before = structuredClone(options);
      const url = files.url(ITEMS, response, ITEMS.cover, FILE, options);
      expect(options).toEqual(before);
      expect(url).toBe(pb.files.getURL(response, FILE, structuredClone(options)));
      expect(url.startsWith("http://pb.test/base/api/files/pbc_live/i1/a%20b%2F%C3%BC.png")).toBe(true);
    }
    expect(files.url(ITEMS, response, ITEMS.cover, FILE, { download: false })).not.toContain("download");
    expect(files.url(ITEMS, response, ITEMS.cover, FILE, { download: true, token: "t" })).toMatch(/\?download=true&token=t$/);
    expect(files.url(ITEMS, response, ITEMS.cover, "")).toBe("");
    expect(sent).toEqual([]);
  });

  it("takes the ID of the response, else the one of the schema snapshot, and never the name", () => {
    const getURL = vi.fn(() => "url");
    const files = createFiles({ files: { getURL } });
    files.url(ITEMS, response, ITEMS.cover, FILE);
    files.url(MANUAL, response, MANUAL.cover, FILE);
    files.url(ITEMS, "i1", ITEMS.cover, FILE);
    files.url(ITEMS, { id: "i1" }, ITEMS.cover, FILE);
    files.url(alias(ITEMS, "i"), "i1", alias(ITEMS, "i").cover, FILE);
    const args = (collectionId: string) => [{ id: "i1", collectionId }, FILE, {}];
    expect(getURL.mock.calls).toEqual([args("pbc_live"), args("pbc_live"), args("pbc_items"), args("pbc_items"), args("pbc_items")]);
  });

  it("refuses a record without an ID of its collection and fields of other kinds before getURL is called", () => {
    const getURL = vi.fn(() => "url");
    const files = createFiles({ files: { getURL } });
    for (const record of ["i1", { id: "i1" }, { id: "i1", collectionName: "items" }]) {
      expect(() => files.url(MANUAL, record as never, MANUAL.cover, FILE)).toThrow(PbQueryError);
      expect(() => files.url(MANUAL, record as never, MANUAL.cover, FILE)).toThrow("createCollections(app).get()");
    }
    const TABLE = table("items", FIELDS);
    expect(() => files.url(TABLE as never, "i1" as never, TABLE.cover as never, FILE)).toThrow(PbQueryError);
    for (const field of [ITEMS.title, OTHERS.cover, path(ITEMS.parent, ITEMS.cover)]) {
      expect(() => files.url(ITEMS, response, field as never, FILE)).toThrow("is not a file field of items");
    }
    expect(getURL).not.toHaveBeenCalled();
  });
});

describe("createFiles token()", () => {
  it("sends the one native request and resolves, fails and cancels as native [api:sdk.FileService.getToken]", async () => {
    const options = { headers: { a: "1" }, query: { q: 1 }, trace: "on" };
    for (const [status, answer] of [[200, { token: "file-token" }], [200, {}], [401, { status: 401, message: "no", data: {} }]] as const) {
      const native = clientOf(status, answer);
      const expected = [await outcome(native.pb.files.getToken()), await outcome(native.pb.files.getToken(structuredClone(options)))];
      const { pb, sent } = clientOf(status, answer);
      const files = createFiles(pb);
      expect([await outcome(files.token()), await outcome(files.token(options))]).toEqual(expected);
      expect(sent).toEqual(native.sent);
      expect(sent).toHaveLength(2);
    }
    expect(options).toEqual({ headers: { a: "1" }, query: { q: 1 }, trace: "on" });
    const files = createFiles(clientOf().pb);
    expect(await Promise.all([outcome(files.token()), outcome(files.token())])).toMatchObject([{ isNative: true, isAbort: true }, { value: "file-token" }]);
  });
});

describe("FormData as record data", () => {
  it("reaches the native create and update as the same object [api:sdk.request.body-form-data]", async () => {
    const { pb, sent } = clientOf(200, response);
    const records = createRecords(pb);
    const form = new FormData();
    form.append("title", "t");
    form.append("cover", new File(["a"], "a.png"));
    await records.create(ITEMS, form);
    await records.update(ITEMS, "i1", form, { requestKey: null });
    await records.select(ITEMS.id).from(ITEMS).create(form);
    await records.select(ITEMS.id).from(ITEMS).update("i1", form);
    expect(sent.map(({ method }) => method)).toEqual(["POST", "PATCH", "POST", "PATCH"]);
    for (const { body, headers } of sent) {
      expect(body).toBe(form);
      expect(headers).not.toHaveProperty("Content-Type");
    }
    expect(sent[2]?.url).toMatch(/\?fields=id$/);
  });

  it("knows a FormData of another implementation by its name, as the SDK does", async () => {
    const { pb, sent } = clientOf(200, response);
    const foreign = new (class FormData {
      readonly parts = ["a"];
    })();
    await createRecords(pb).create(ITEMS, foreign as never);
    expect(sent[0]?.body).toBe(foreign);
  });

  it("refuses extra fields next to it before a request", () => {
    const { pb, sent } = clientOf();
    const records = createRecords(pb);
    const form = new FormData();
    expect(() => records.create(ITEMS, form, { extra: { reason: "import" } })).toThrow(PbQueryError);
    expect(() => records.from(ITEMS).update("i1", form, { extra: { reason: "fix" } })).toThrow("append them to it");
    expect(sent).toEqual([]);
  });
});

describe("the SDK's own file members next to createFiles", () => {
  it("leaves them as they are [api:sdk.FileService.getUrl] [api:sdk.FileService.client] [api:sdk.FileService.constructor] [api:sdk.Client.getFileUrl]", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { pb } = clientOf();
    const service = pb.files;
    const url = createFiles(pb).url(ITEMS, response, ITEMS.cover, FILE, { thumb: "40x20" });
    expect(warn).not.toHaveBeenCalled();
    expect(pb.files).toBe(service);
    expect(service.client).toBe(pb);
    expect(service.getUrl(response, FILE, { thumb: "40x20" })).toBe(url);
    expect(pb.getFileUrl(response, FILE, { thumb: "40x20" })).toBe(url);
    expect(warn).toHaveBeenCalledTimes(2);
    const other = Reflect.construct(service.constructor, [pb]) as typeof service;
    expect(other.client).toBe(pb);
    expect(other.getURL(response, FILE, { thumb: "40x20" })).toBe(url);
  });
});
