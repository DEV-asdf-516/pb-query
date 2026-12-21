import { fileURLToPath } from "node:url";
import PocketBase, { BaseAuthStore, ClientResponseError, RecordService, type SendOptions } from "pocketbase";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { collection, f } from "../../../packages/pb-query/src/index.js";
import { createRecords } from "../../../packages/pb-query/src/sdk.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const GROUPS = collection("groups", "base", { id: f.text({ required: true }), name: f.text({ required: true }) });
const ACCOUNTS = collection("accounts", "auth", { id: f.text({ required: true }), email: f.email({ required: true }), name: f.text() });
const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  slug: f.text(),
  score: f.number(),
  active: f.bool(),
  state: f.select(["draft", "review", "live"], { required: true }),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  group: f.relation<{ id: string; name: string }, "groups">("groups"),
  documents: f.file({ multi: true }),
});

const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const PASSWORD = "pb-query-test";
const GROUP = "group0000000001";
const realFetch = globalThis.fetch;

type Call = (pb: PocketBase) => Promise<unknown>;
/** One operation, written with the SDK and with pb-query. */
type Step = readonly [native: Call, pbq: Call];

/** What differs between two servers becomes a mark: addresses, the superuser's ID, tokens, times and the random part of stored file names. */
const masked = (text: string, { url, superuser }: Side) =>
  text
    .replaceAll(url, "<server>")
    .replaceAll(String(superuser.authStore.record?.id), "<superuser>")
    .replace(/[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, "<token>")
    .replace(/\d{4}-\d\d-\d\d[ T][\d:.]+Z/g, "<time>")
    .replace(/_[a-z0-9]{10}(?=\.)/g, "_<random>");

const bodyOf = (body: unknown) =>
  body instanceof FormData ? [...body].map(([key, value]) => [key, value instanceof File ? { name: value.name, size: value.size } : value]) : body;

const settle = async (calls: Promise<unknown>[]) =>
  (await Promise.allSettled(calls)).map((one) => (one.status === "fulfilled" ? "ok" : { status: one.reason.status, isAbort: one.reason.isAbort }));

async function startSide() {
  const server = await startPocketBase({ migrationsDir });
  const superuser = new PocketBase(server.url, new BaseAuthStore());
  await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
  await superuser.collection("groups").create({ id: GROUP, name: "core" });
  for (const name of ["ann", "bob"]) {
    await superuser.collection("accounts").create({ id: `account00000${name}`, email: `${name}@example.test`, name, password: PASSWORD, passwordConfirm: PASSWORD });
  }
  for (const index of [1, 2, 3, 4, 5]) {
    await superuser.collection("items").create({ id: `item0000000000${index}`, title: `item ${index}`, slug: `s${index}`, score: index, active: index > 1, state: "draft", group: GROUP, owner: "account00000ann" });
  }
  return { url: server.url, superuser, stop: server.stop };
}
type Side = Awaited<ReturnType<typeof startSide>>;

describe("createRecords options next to the native SDK on PocketBase 0.40.6", () => {
  const sides: Side[] = [];

  /** Runs native on one server and pb-query on the other; requests, outcomes and authStore states must be equal. */
  async function equal(steps: readonly Step[], clientOf: (side: Side) => PocketBase | Promise<PocketBase> = ({ superuser }) => superuser) {
    const runs: { requests: string[]; outcomes: Record<string, unknown>[] }[] = [];
    for (const [index, side] of sides.entries()) {
      const pb = await clientOf(side);
      const requests: string[] = [];
      const outcomes: Record<string, unknown>[] = [];
      vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
        const { body, signal, ...rest } = init;
        requests.push(masked(JSON.stringify({ url, ...rest, body: bodyOf(body), signal: signal instanceof AbortSignal }), side));
        return realFetch(url, init);
      });
      for (const step of steps) {
        const outcome = await (index === 0 ? step[0] : step[1])(pb).then(
          (value) => ({ value }),
          (error: unknown) =>
            error instanceof ClientResponseError
              ? { error: { url: error.url, status: error.status, isAbort: error.isAbort, response: error.response, message: error.message } }
              : { error: String(error) },
        );
        const store = { signedIn: pb.authStore.token !== "", record: pb.authStore.record };
        outcomes.push({ resolved: "value" in outcome && outcome.value === undefined, ...(JSON.parse(masked(JSON.stringify({ ...outcome, store }), side)) as object) });
      }
      vi.stubGlobal("fetch", realFetch);
      runs.push({ requests, outcomes });
    }
    const [native, pbq] = runs;
    if (native === undefined || pbq === undefined) throw new Error("two sides run");
    expect(native.outcomes).toHaveLength(steps.length);
    expect(pbq).toEqual(native);
    return pbq;
  }

  beforeAll(async () => {
    sides.push(...(await Promise.all([startSide(), startSide()])));
  });
  afterAll(async () => {
    for (const side of sides) await side.stop();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reads with the same requests and results under every option [api:sdk.SendOptions.index] [api:sdk.SendOptions.fetch] [api:sdk.SendOptions.headers] [api:sdk.SendOptions.query] [api:sdk.SendOptions.params] [api:sdk.SendOptions.requestKey] [api:sdk.SendOptions.$cancelKey] [api:sdk.SendOptions.$autoCancel] [api:sdk.SendOptions.extends.RequestInit] [api:sdk.CommonOptions.fields] [api:sdk.ListOptions.page] [api:sdk.ListOptions.perPage] [api:sdk.ListOptions.sort] [api:sdk.ListOptions.filter] [api:sdk.ListOptions.skipTotal] [api:sdk.RecordOptions.expand] [api:sdk.RecordListOptions] [api:sdk.ListResult.page] [api:sdk.ListResult.perPage] [api:sdk.ListResult.totalItems] [api:sdk.ListResult.totalPages] [api:sdk.ListResult.items] [api:sdk.BaseModel.index] [api:sdk.BaseModel.id] [api:sdk.RecordModel.collectionId] [api:sdk.RecordModel.collectionName] [api:sdk.RecordModel.expand] [api:sdk.RecordService.getList] [api:sdk.RecordService.getOne] [api:sdk.Client.collection] [api:sdk.Client.filter]", async () => {
    const own = vi.fn((url: string | URL | Request, init?: RequestInit) => globalThis.fetch(url, init));
    const optionSets: (() => Omit<SendOptions, "body" | "method">)[] = [
      () => ({}),
      () => ({ skipTotal: true, headers: { "X-Test": "1" } }),
      () => ({ query: { q: 1 }, params: { p: 2 }, trace: "on" }),
      () => ({ requestKey: "mine", fetch: own }),
      () => ({ $cancelKey: "old" }),
      () => ({ $autoCancel: false, cache: "no-store", credentials: "omit" }),
      () => ({ requestKey: null, signal: new AbortController().signal }),
    ];
    const selected = { fields: "id,title,expand.group", expand: "group" };
    const { requests, outcomes } = await equal(
      optionSets.flatMap((options): Step[] => [
        [
          (pb) => pb.collection("items").getList(1, 2, { ...options(), filter: pb.filter("score >= {:min}", { min: 2 }), sort: "-score", ...selected }),
          (pb) => createRecords(pb).select(ITEMS.id, ITEMS.title).from(ITEMS).where(ITEMS.score.gte(2)).expand(ITEMS.group).orderBy(ITEMS.score.desc()).fetchPage(1, 2, options()),
        ],
        [
          (pb) => pb.collection("items").getOne("item00000000002", { ...options(), ...selected }),
          (pb) => createRecords(pb).select(ITEMS.id, ITEMS.title).from(ITEMS).expand(ITEMS.group).getOne("item00000000002", options()),
        ],
        [(pb) => pb.collection("items").getOne("item00000000003", options()), (pb) => createRecords(pb).from(ITEMS).getOne("item00000000003", options())],
      ]),
    );
    expect(requests).toHaveLength(optionSets.length * 3);
    expect(own).toHaveBeenCalledTimes(6);
    expect(outcomes[0]?.value).toMatchObject({ page: 1, perPage: 2, totalItems: 4, totalPages: 2, items: [{ id: "item00000000005", title: "item 5", expand: { group: { name: "core" } } }, { title: "item 4" }] });
    expect(outcomes[3]?.value).toMatchObject({ totalItems: -1, totalPages: -1 });
    expect(outcomes[2]?.value).toMatchObject({ id: "item00000000003", collectionName: "items", collectionId: expect.any(String) });
  });

  it("reads every page in both getFullList forms [api:sdk.FullListOptions.batch] [api:sdk.RecordFullListOptions] [api:sdk.RecordService.getFullList#1] [api:sdk.RecordService.getFullList#2] [api:sdk.getFullList.pages]", async () => {
    const { requests, outcomes } = await equal([
      [(pb) => pb.collection("items").getFullList({ batch: 2, headers: { a: "1" }, sort: "id" }), (pb) => createRecords(pb).from(ITEMS).orderBy(ITEMS.id.asc()).fetchAll({ batch: 2, headers: { a: "1" } })],
      [(pb) => pb.collection("items").getFullList(2, { query: { q: 1 }, sort: "id" }), (pb) => createRecords(pb).from(ITEMS).orderBy(ITEMS.id.asc()).fetchAll(2, { query: { q: 1 } })],
      [(pb) => pb.collection("items").getFullList({ sort: "id" }), (pb) => createRecords(pb).from(ITEMS).orderBy(ITEMS.id.asc()).fetchAll()],
    ]);
    expect(requests).toHaveLength(7);
    for (const { value } of outcomes) expect(value).toHaveLength(5);
  });

  it("gives the first item or the native 404, and the native errors of other calls [api:sdk.RecordService.getFirstListItem] [api:sdk.getFirstListItem.not-found] [api:sdk.getOne.empty-id] [api:sdk.request.error] [api:sdk.request.authorization] [api:sdk.ClientResponseError.url] [api:sdk.ClientResponseError.status] [api:sdk.ClientResponseError.response] [api:sdk.ClientResponseError.isAbort] [api:sdk.ClientResponseError.originalError] [api:sdk.ClientResponseError.constructor] [api:sdk.ClientResponseError.data] [api:sdk.ClientResponseError.toJSON] [api:sdk.ClientResponseError.extends.Error]", async () => {
    const { requests, outcomes } = await equal([
      [
        (pb) => pb.collection("items").getFirstListItem("score > 2", { headers: { a: "1" }, sort: "score", fields: "id" }),
        (pb) => createRecords(pb).select(ITEMS.id).from(ITEMS).where(ITEMS.score.gt(2)).orderBy(ITEMS.score.asc()).getFirstListItem({ headers: { a: "1" } }),
      ],
      [(pb) => pb.collection("items").getFirstListItem("score > 99"), (pb) => createRecords(pb).from(ITEMS).where(ITEMS.score.gt(99)).getFirstListItem()],
      [(pb) => pb.collection("items").getOne(""), (pb) => createRecords(pb).from(ITEMS).getOne("")],
      [(pb) => pb.collection("items").getOne("missing00000000"), (pb) => createRecords(pb).from(ITEMS).getOne("missing00000000")],
      [(pb) => pb.collection("items").create({ title: "", state: "draft" }), (pb) => createRecords(pb).create(ITEMS, { title: "", state: "draft" })],
    ]);
    expect(requests).toHaveLength(4);
    expect(requests.every((request) => request.includes('"Authorization":"<token>"'))).toBe(true);
    expect(outcomes[0]?.value).toEqual({ id: "item00000000003" });
    expect(outcomes.slice(1).map(({ error }) => (error as ClientResponseError).status)).toEqual([404, 404, 404, 400]);

    const guest = await equal(
      [
        [(pb) => pb.collection("items").getOne("item00000000001"), (pb) => createRecords(pb).from(ITEMS).getOne("item00000000001")],
        [(pb) => pb.collection("items").delete("item00000000002"), (pb) => createRecords(pb).deleteWithResult(ITEMS, "item00000000002")],
      ],
      ({ url }) => new PocketBase(url, new BaseAuthStore()),
    );
    expect(guest.requests.some((request) => request.includes("Authorization"))).toBe(false);
    expect(guest.outcomes.map(({ error }) => (error as ClientResponseError).status)).toEqual([404, 404]);

    const thrown: unknown = await createRecords(sides[1]!.superuser).from(ITEMS).getOne("missing00000000").catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(ClientResponseError);
    expect(thrown).toBeInstanceOf(Error);
    const error = thrown as ClientResponseError;
    expect(error.data).toBe(error.response);
    expect(error.originalError).toMatchObject({ status: 404 });
    expect(error.toJSON()).toMatchObject({ status: 404, isAbort: false, url: error.url });
    expect(new ClientResponseError(error.originalError)).toMatchObject({ status: 404, url: error.url, response: error.response });
  });

  it("creates and updates with typed responses, options, files and form data [api:sdk.RecordService.create] [api:sdk.RecordService.update] [api:sdk.SendOptions.body] [api:sdk.request.body-multipart] [api:sdk.request.body-form-data]", async () => {
    const options = () => ({ headers: { a: "1" }, query: { q: 1 }, requestKey: null });
    const selected = { fields: "id,title,expand.group", expand: "group" };
    const query = (pb: PocketBase) => createRecords(pb).select(ITEMS.id, ITEMS.title).from(ITEMS).expand(ITEMS.group);
    const file = () => new File(["bytes"], "document.txt", { type: "text/plain" });
    const form = () => {
      const data = new FormData();
      data.append("title", "from a form");
      data.append("documents+", file());
      return data;
    };
    const data = { id: "item0000000000w", title: "written", slug: "w", state: "draft", group: GROUP } as const;
    const { requests, outcomes } = await equal([
      [(pb) => pb.collection("items").create(data, { ...options(), ...selected }), (pb) => query(pb).create(data, options())],
      [(pb) => pb.collection("items").update(data.id, { title: "again" }, { ...options(), ...selected }), (pb) => query(pb).update(data.id, { title: "again" }, options())],
      [
        (pb) => pb.collection("items").create({ ...data, id: "item0000000000x", slug: "x", marks: ["a", "b"], documents: [file()] }, options()),
        (pb) => createRecords(pb).create(ITEMS, { ...data, id: "item0000000000x", slug: "x", marks: ["a", "b"], documents: [file()] }, options()),
      ],
      [(pb) => pb.collection("items").update("item0000000000x", form()), (pb) => createRecords(pb).update(ITEMS, "item0000000000x", form())],
    ]);
    expect(requests).toHaveLength(4);
    expect(outcomes[0]?.value).toMatchObject({ id: data.id, title: "written", expand: { group: { name: "core" } } });
    expect(outcomes[0]?.value).not.toHaveProperty("state");
    expect(outcomes[1]?.value).toMatchObject({ title: "again" });
    expect(outcomes[2]?.value).toMatchObject({ marks: ["a", "b"], documents: ["document_<random>.txt"] });
    expect(outcomes[3]?.value).toMatchObject({ title: "from a form", documents: ["document_<random>.txt", "document_<random>.txt"] });
  });

  it("deletes to undefined or the native boolean, with the native store change for the signed-in record [api:sdk.RecordService.delete]", async () => {
    const options = () => ({ fields: "id", query: { q: 1 }, headers: { a: "1" } });
    const forms = {
      delete: (id: string): Step => [(pb) => pb.collection("accounts").delete(id, options()).then(() => undefined), (pb) => createRecords(pb).delete(ACCOUNTS, id, options())],
      deleteWithResult: (id: string): Step => [(pb) => pb.collection("accounts").delete(id, options()), (pb) => createRecords(pb).deleteWithResult(ACCOUNTS, id, options())],
    };
    for (const [name, step, resolved] of [
      ["ann", forms.delete, undefined],
      ["bob", forms.deleteWithResult, true],
    ] as const) {
      const id = `account00000${name}`;
      const { requests, outcomes } = await equal([step("missing00000000"), step(id), step(id)], async ({ url }) => {
        const pb = new PocketBase(url, new BaseAuthStore());
        await pb.collection("accounts").authWithPassword(`${name}@example.test`, PASSWORD);
        return pb;
      });
      expect(requests).toHaveLength(3);
      expect(outcomes[0]).toMatchObject({ error: { status: 404 }, store: { signedIn: true } });
      expect(outcomes[1]).toMatchObject({ resolved: resolved === undefined, store: { signedIn: false, record: null } });
      expect(outcomes[1]?.value).toBe(resolved);
      expect(outcomes[2]).toMatchObject({ error: { status: 404 } });
    }
    for (const { superuser } of sides) await expect(superuser.collection("accounts").getFullList()).resolves.toEqual([]);
  });

  it("cancels as the SDK does [api:sdk.request.auto-cancellation] [api:sdk.request.no-cancellation] [api:sdk.Client.autoCancellation] [api:sdk.Client.cancelRequest] [api:sdk.Client.cancelAllRequests]", async () => {
    const cancelling = (get: (pb: PocketBase, options?: Pick<SendOptions, "requestKey" | "signal">) => Promise<unknown>) => async (pb: PocketBase) => {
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
      pb.autoCancellation(false);
      results.push(await settle([get(pb), get(pb)]));
      pb.autoCancellation(true);
      return results;
    };
    const { requests, outcomes } = await equal([
      [cancelling((pb, options) => pb.collection("items").getList(1, 2, options)), cancelling((pb, options) => createRecords(pb).from(ITEMS).fetchPage(1, 2, options))],
      [cancelling((pb, options) => pb.collection("groups").update(GROUP, { name: "core" }, options)), cancelling((pb, options) => createRecords(pb).update(GROUPS, GROUP, { name: "core" }, options))],
    ]);
    const aborted = { status: 0, isAbort: true };
    for (const { value } of outcomes) expect(value).toEqual([[aborted, "ok"], ["ok", "ok"], [aborted], [aborted, aborted], [aborted], ["ok", "ok"]]);
    expect(requests).toHaveLength(20);
  });

  it("runs the client's hooks and leaves the client and service members as they are [api:sdk.Client.baseURL] [api:sdk.Client.baseUrl] [api:sdk.Client.baseUrl.set] [api:sdk.Client.beforeSend] [api:sdk.Client.afterSend] [api:sdk.Client.lang] [api:sdk.Client.constructor] [api:sdk.BeforeSendResult.index] [api:sdk.BeforeSendResult.url] [api:sdk.BeforeSendResult.options] [api:sdk.RecordService.collectionIdOrName] [api:sdk.RecordService.constructor] [api:sdk.RecordService.baseCrudPath] [api:sdk.RecordService.baseCollectionPath] [api:sdk.RecordService.decode] [api:sdk.RecordService.client]", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const hooked = (get: Call) => async (pb: PocketBase) => {
      const seen: unknown[] = [];
      let sent = 0;
      pb.beforeSend = (url, options) => {
        sent += 1;
        seen.push(["before", url, options.method]);
        const headers = { ...options.headers, "X-Hook": String(sent) };
        // The second answer has the form the SDK took before { url, options }.
        return sent === 2 ? { ...options, headers } : { url: `${url}?hooked=${sent}`, options: { ...options, headers } };
      };
      pb.afterSend = (response: Response, data: unknown, options?: SendOptions) => {
        seen.push(["after", response.status, options?.method]);
        return { data, wrapped: true };
      };
      seen.push(await get(pb), await get(pb));
      for (const service of [pb.collection("groups"), new RecordService(pb, "groups")]) {
        seen.push([service.collectionIdOrName, service.baseCrudPath, service.baseCollectionPath, service.client === pb, service.decode({ id: "g" })]);
      }
      return [seen, pb.baseURL, pb.baseUrl, pb.lang];
    };
    const { requests, outcomes } = await equal(
      [[hooked((pb) => pb.collection("groups").getOne(GROUP)), hooked((pb) => createRecords(pb).from(GROUPS).getOne(GROUP))]],
      ({ url }) => {
        const pb = new PocketBase("http://unused.test", new BaseAuthStore(), "ko-KR");
        pb.baseUrl = url;
        return pb;
      },
    );
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain(`/records/${GROUP}?hooked=1`);
    expect(requests.every((request) => request.includes('"Accept-Language":"ko-KR"') && request.includes('"X-Hook"'))).toBe(true);
    expect(JSON.stringify(outcomes[0]?.value)).toContain('"wrapped":true');
    expect((outcomes[0]?.value as unknown[]).slice(1)).toEqual(["<server>", "<server>", "ko-KR"]);
  });
});
