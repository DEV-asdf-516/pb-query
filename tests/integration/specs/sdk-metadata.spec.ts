import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase, { BaseAuthStore, ClientResponseError, type CollectionModel } from "pocketbase";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, gt, like } from "../../../packages/pb-query/src/filter.js";
import { and, collection, dynamicCollection, f, type CollectionKind } from "../../../packages/pb-query/src/index.js";
import { COLLECTION_METADATA, createCollections, createRecords } from "../../../packages/pb-query/src/sdk.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const PASSWORD = "pb-query-test";
const realFetch = globalThis.fetch;
const ID = { id: f.text({ required: true }) };
const ITEMS = collection("items", "base", ID);
const ACCOUNTS = collection("accounts", "auth", ID);
const ABSENT = collection("absent", "base", ID);

/** The expected metadata, written from the native model member by member. */
const metadataOf = (native: CollectionModel) => ({
  id: native.id,
  name: native.name,
  kind: native.type,
  system: native.system,
  fields: native.fields.map(({ type, ...settings }) => ({ ...settings, kind: type })),
});
const rulesOf = (native: CollectionModel) => ({
  listRule: native.listRule,
  viewRule: native.viewRule,
  ...(native.type === "view" ? {} : { createRule: native.createRule, updateRule: native.updateRule, deleteRule: native.deleteRule }),
  ...(native.type === "auth" ? { authRule: native.authRule, manageRule: native.manageRule, mfaRule: native.mfa.rule } : {}),
});
const listedOf = (native: CollectionModel) => ({ ...metadataOf(native), rules: rulesOf(native) });

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    (value) => ({ value }),
    (error: ClientResponseError) => ({
      error: { isNative: error instanceof ClientResponseError, url: error.url, status: error.status, isAbort: error.isAbort, response: error.response, message: error.message },
    }),
  );

describe("createCollections and dynamicCollection next to the native SDK on PocketBase 0.40.6", () => {
  /** Holds the hook bundle in its data directory, which its stop() removes. */
  let holder: Awaited<ReturnType<typeof startPocketBase>>;
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let superuser: PocketBase;
  let member: PocketBase;
  let guest: PocketBase;

  /** The outcome and the requests of a call. */
  async function observed(call: () => Promise<unknown>) {
    const requests: unknown[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      const { signal, ...rest } = init;
      requests.push({ url, ...rest, signal: signal instanceof AbortSignal });
      return realFetch(url, init);
    });
    const result = await outcome(call());
    vi.unstubAllGlobals();
    return { ...result, requests };
  }
  /** Both calls send the same requests and end alike; expected turns the native value into the one of pb-query. */
  async function equal<T>(native: () => Promise<T>, pbq: () => Promise<unknown>, expected: (value: T) => unknown = (value) => value) {
    const left = await observed(native);
    const right = await observed(pbq);
    expect(right).toEqual("value" in left ? { ...left, value: expected(left.value as T) } : left);
    return right as { value?: unknown; error?: ClientResponseError; requests: unknown[] };
  }

  beforeAll(async () => {
    holder = await startPocketBase();
    const hooksDir = join(holder.dataDir, "metadata_hooks");
    await mkdir(hooksDir);
    await bundleHooks(join(hooksSource, "collection-metadata.ts"), "esbuild", join(hooksDir, "collection-metadata.js"));
    await copyFile(join(hooksSource, "collection-metadata-routes.pb.js"), join(hooksDir, "collection-metadata-routes.pb.js"));
    server = await startPocketBase({ hooksDir, migrationsDir });
    const client = () => new PocketBase(server.url, new BaseAuthStore());
    [superuser, member, guest] = [client(), client(), client()];
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collection("accounts").create({ email: "ann@example.test", password: PASSWORD, passwordConfirm: PASSWORD });
    await member.collection("accounts").authWithPassword("ann@example.test", PASSWORD);
    await superuser.collections.create({
      name: "late_notes",
      type: "base",
      listRule: "",
      viewRule: "",
      fields: [{ name: "title", type: "text", required: true }, { name: "score", type: "number" }, { name: "tags", type: "select", values: ["a", "b"], maxSelect: 2 }],
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    await server?.stop();
    await holder?.stop();
  });

  it("reads every collection as the native SDK and the JSVM reader do [api:sdk.Client.collections] [api:sdk.CollectionService.getOne] [api:sdk.collection.name] [api:sdk.collection.fields] [api:sdk.collection.system] [api:sdk.collection.listRule] [api:sdk.collection.viewRule] [api:sdk.collection.createRule] [api:sdk.collection.updateRule] [api:sdk.collection.deleteRule] [api:sdk.AuthCollectionModel.authRule] [api:sdk.AuthCollectionModel.manageRule] [api:sdk.AuthCollectionModel.mfa] [api:sdk.MFAConfig.rule] [api:sdk.CollectionField.index] [api:sdk.CollectionField.id] [api:sdk.CollectionField.name] [api:sdk.CollectionField.type] [api:sdk.CollectionField.system] [api:sdk.CollectionField.hidden] [api:sdk.CollectionField.presentable]", async () => {
    const collections = createCollections(superuser);
    const rules = new Set<string>();
    const kinds = new Set<string>();
    for (const { name, type } of await superuser.collections.getFullList()) {
      const declared = collection(name, type as CollectionKind, ID);
      const metadata = await equal(() => superuser.collections.getOne(name), () => collections.get(declared), metadataOf);
      const live = await equal(() => superuser.collections.getOne(name), () => collections.rules(declared), rulesOf);
      expect([metadata.requests.length, live.requests.length]).toEqual([1, 1]);
      const response = await realFetch(`${server.url}/api/pb-query-test/collection-metadata/live/${name}/${type}`);
      const jsvm = (await response.json()) as { metadata: unknown; rules: unknown };
      expect({ metadata: metadata.value, rules: live.value }).toEqual({ metadata: jsvm.metadata, rules: jsvm.rules });
      kinds.add(type);
      for (const rule of Object.values(live.value as object)) rules.add(rule === null ? "null" : rule === "" ? "empty" : "expression");
    }
    expect(kinds).toEqual(new Set(["base", "auth", "view"]));
    expect(rules).toEqual(new Set(["null", "empty", "expression"]));
  });

  it("reads pages, all collections and the first match with the native requests [api:sdk.CollectionService.getList] [api:sdk.CollectionService.getFullList#1] [api:sdk.CollectionService.getFullList#2] [api:sdk.CollectionService.getFirstListItem] [api:sdk.CollectionModel] [api:sdk.BaseCollectionModel.type] [api:sdk.ViewCollectionModel.type] [api:sdk.AuthCollectionModel.type]", async () => {
    const native = superuser.collections;
    const collections = createCollections(superuser);
    const options = { filter: superuser.filter("system = {:p0}", { p0: false }), sort: "-name", headers: { x_test: "1" }, query: { q: 1 } };
    const typed = { where: eq(COLLECTION_METADATA.system, false), orderBy: [COLLECTION_METADATA.name.desc()], headers: { x_test: "1" }, query: { q: 1 } };
    const all = (list: CollectionModel[]) => list.map(listedOf);
    const page = await equal(() => native.getList(2, 3, structuredClone(options)), () => collections.fetchPage(2, 3, typed), (result) => ({ ...result, items: all(result.items) }));
    expect(page.value).toMatchObject({ page: 2, perPage: 3 });
    const steps = [
      await equal(() => native.getFullList(), () => collections.fetchAll(), all),
      await equal(() => native.getFullList({ ...structuredClone(options), batch: 4 }), () => collections.fetchAll({ ...typed, batch: 4 }), all),
      await equal(() => native.getFullList(4, structuredClone(options)), () => collections.fetchAll(4, typed), all),
      await equal(
        () => native.getFirstListItem(superuser.filter("type = {:p0}", { p0: "view" })),
        () => collections.getFirstListItem(eq(COLLECTION_METADATA.type, "view")),
        listedOf,
      ),
    ];
    // Twelve collections fill three pages of four, so the SDK asks for a fourth.
    expect(steps.map(({ requests }) => requests.length)).toEqual([1, 4, 4, 1]);
    expect(steps[3]?.value).toMatchObject({ name: "item_stats", kind: "view" });
    expect(new Set((steps[0]?.value as { kind: string }[]).map(({ kind }) => kind))).toEqual(new Set(["base", "auth", "view"]));
    expect(typed.query).toEqual({ q: 1 });
  });

  it("rejects guests, members, unknown names, wrong filters and cancelled reads as native", async () => {
    for (const [pb, status] of [[guest, 401], [member, 403]] as const) {
      const created = await observed(async () => createCollections(pb));
      expect(created.requests).toEqual([]);
      const collections = createCollections(pb);
      const steps = [
        await equal(() => pb.collections.getOne("items"), () => collections.get(ITEMS)),
        await equal(() => pb.collections.getOne("accounts"), () => collections.rules(ACCOUNTS)),
        await equal(() => pb.collections.getList(1, 2), () => collections.fetchPage(1, 2)),
        await equal(() => pb.collections.getFullList(), () => collections.fetchAll()),
        await equal(() => pb.collections.getFirstListItem(pb.filter("name = {:p0}", { p0: "items" })), () => collections.getFirstListItem(eq(COLLECTION_METADATA.name, "items"))),
      ];
      expect(steps.map(({ error }) => error?.status)).toEqual([status, status, status, status, status]);
    }
    const native = superuser.collections;
    const collections = createCollections(superuser);
    const refused = [
      await equal(() => native.getOne("absent"), () => collections.get(ABSENT)),
      await equal(() => native.getFirstListItem(superuser.filter("name = {:p0}", { p0: "absent" })), () => collections.getFirstListItem(eq(COLLECTION_METADATA.name, "absent"))),
      await equal(() => native.getList(1, 2, { filter: "missing = 1" }), () => collections.fetchPage(1, 2, { filter: "missing = 1" })),
    ];
    expect(refused.map(({ error }) => error?.status)).toEqual([404, 404, 400]);
    const cancelled = (read: () => Promise<unknown>) => async () => {
      const pending = outcome(read());
      superuser.cancelRequest("metadata");
      return pending;
    };
    const { value } = await equal(cancelled(() => native.getOne("items", { requestKey: "metadata" })), cancelled(() => collections.get(ITEMS, { requestKey: "metadata" })));
    expect(value).toMatchObject({ error: { isAbort: true, status: 0 } });
  });

  it("queries and writes a collection that no generated module knows as the native calls do", async () => {
    const notes = superuser.collection("late_notes");
    const records = createRecords(superuser);
    const { fields, kind } = await createCollections(superuser).get(dynamicCollection("late_notes", "base", []));
    expect(kind).toBe("base");
    const NOTES = dynamicCollection("late_notes", "base", fields.map(({ name }) => name));
    const [title, score] = [NOTES.title!, NOTES.score!];
    const id = "note00000000001";
    const run = async (steps: (() => Promise<unknown>)[]) => {
      const seen = [];
      for (const step of steps) seen.push(await observed(step));
      return seen;
    };
    const native = await run([
      () => notes.create({ id, title: "it's {:p1}", score: 1, tags: ["a"] }),
      () => notes.update(id, { "score+": 2, "tags+": "b" }),
      () => notes.getFullList({ filter: superuser.filter("title = {:p0} && score > {:p1} && title ~ {:p2}", { p0: "it's {:p1}", p1: 1, p2: "it" }), sort: "-score,title", fields: "title,score" }),
      () => notes.getOne(id),
      () => notes.getFullList({ filter: "missing = 1" }),
      () => notes.create({ score: 1 }),
      () => notes.delete(id),
    ]);
    const pbq = await run([
      () => records.create(NOTES, { id, title: "it's {:p1}", score: 1, tags: ["a"] }),
      () => records.update(NOTES, id, { "score+": 2, "tags+": "b" }),
      () => records.select(title, score).from(NOTES).where(and(eq(title, "it's {:p1}"), gt(score, 1), like(title, "it"))).orderBy(score.desc(), title.asc()).fetchAll(),
      () => records.from(NOTES).getOne(id),
      () => records.from(dynamicCollection("late_notes", "base", ["missing"])).where(eq(dynamicCollection("late_notes", "base", ["missing"]).missing, 1)).fetchAll(),
      () => records.create(NOTES, { score: 1 }),
      () => records.deleteWithResult(NOTES, id),
    ]);
    expect(pbq).toEqual(native);
    expect(pbq[2]).toMatchObject({ value: [{ title: "it's {:p1}", score: 3 }] });
    expect(pbq[3]).toMatchObject({ value: { id, collectionName: "late_notes", tags: ["a", "b"] } });
    expect(pbq.map((step) => ("error" in step ? step.error.status : 200))).toEqual([200, 200, 200, 200, 400, 400, 200]);
    expect(pbq.map(({ requests }) => requests.length)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  it("leaves the native collection service as it is [api:sdk.CollectionService.baseCrudPath] [api:sdk.CollectionService.decode] [api:sdk.CollectionService.client] [api:sdk.CollectionService.constructor]", async () => {
    const service = superuser.collections;
    createCollections(superuser);
    expect(superuser.collections).toBe(service);
    expect(service.client).toBe(superuser);
    const other = Reflect.construct(service.constructor, [superuser]) as typeof service;
    const native = await other.getOne("items");
    expect(native).toEqual(await superuser.send(`${service.baseCrudPath}/items`, { method: "GET" }));
    expect(service.decode(native)).toBe(native);
  });
});
