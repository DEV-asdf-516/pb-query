import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PbQueryError, allFields, asc, excerpt, pick, randomSort, rowidSort } from "pb-query";
import { lower, macro, path } from "pb-query/filter";
import { createRecords } from "pb-query/sdk";
import PocketBase, { ClientResponseError, type RecordListOptions } from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCOUNTS, EXPANDS, ITEMS, ITEM_STATS, LABELS, PAGES, SORTS, tree, type Results, type Sides, type Tree } from "../hooks/record-query-options.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;
const TOTAL = 10;

describe("Record query options next to the native options on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let superuser: PocketBase;
  let guest: PocketBase;
  const jsvm: Results[] = [];

  const answer = async (call: () => Promise<unknown>): Promise<unknown> => {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof ClientResponseError)) throw error;
      return `${error.status} ${String(error.response.message ?? "")}`;
    }
  };
  /** The paths of the requests a call sends, without their query. */
  const requestsOf = async (pb: PocketBase, call: () => Promise<unknown>): Promise<{ result: unknown; requests: string[] }> => {
    const requests: string[] = [];
    pb.beforeSend = (url, options) => {
      requests.push(new URL(url).pathname);
      return { url, options };
    };
    try {
      return { result: await answer(call), requests };
    } finally {
      delete pb.beforeSend;
    }
  };
  const nativeList = (pb: PocketBase, options: RecordListOptions, perPage = 200) => answer(() => pb.collection("items").getList(1, perPage, options));
  const rowsOf = <T>(side: Sides<T>["native"]): T => {
    if ("error" in side) throw new Error(side.error);
    return side.rows;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-record-query-options-hooks-"));
    await Promise.all(BUNDLERS.map((bundler) => bundleHooks(join(hooksSource, "record-query-options.ts"), bundler, join(bundleDir, `record-query-options-${bundler}.js`))));
    await copyFile(join(hooksSource, "record-query-options-routes.pb.js"), join(bundleDir, "record-query-options-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir });
    superuser = new PocketBase(server.url);
    guest = new PocketBase(server.url);
    for (const pb of [superuser, guest]) pb.autoCancellation(false);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);

    const create = async (collection: string, data: Record<string, unknown>) => (await superuser.collection(collection).create(data)).id;
    const secret = { password: "pb-query-test", passwordConfirm: "pb-query-test" };
    const group = await create("groups", { name: "team" });
    const ann = await create("accounts", { ...secret, email: "ann@example.test", name: "Ann", group });
    const bob = await create("accounts", { ...secret, email: "bob@example.test", name: "Bob" });
    await create("profiles", { account: ann, motto: "onward" });
    const [red, blue] = [await create("labels", { title: "red", weight: 1 }), await create("labels", { title: "blue", weight: 5 })];
    const items: string[] = [];
    for (let i = 0; i < TOTAL - 1; i++) {
      const data = {
        slug: `item-${(i * 4) % 9}`, title: `${i % 2 === 0 ? "B" : "a"} title ${i}`, state: "live", active: i % 3 !== 0, score: i % 3, internal: "secret",
        body: `<h1>Head ${i}</h1><p>Some <b>bold</b>   text &amp; more 한글</p><script>no()</script>`,
        marks: i % 2 === 0 ? ["a"] : ["b"], meta: { n: 9 - i, html: "<i>one two</i>", o: { a: i, b: 2 }, rows: [{ name: `r${9 - i}`, v: 1 }, { name: "s" }] },
        place: { lon: i, lat: 40 - i }, owner: i % 2 === 0 ? ann : bob, labels: i % 2 === 0 ? [red] : [blue, red], parent: items[i - 1] ?? "",
      };
      items.push(await create("items", data));
    }
    await create("items", { slug: "bare", title: "bare", state: "draft" });
    for (const [item, author, message] of [[items[8], ann, "first"], [items[8], bob, "second"], [items[2], ann, "third"]]) await create("remarks", { item, author, message });
    for (const bundler of BUNDLERS) jsvm.push(await superuser.send(`/api/pb-query-test/record-query-options/${bundler}`, { method: "GET" }));
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  /** The order of both runtimes under both the native and the typed sort. */
  const orderOf = async (name: string): Promise<string[]> => {
    const { native, sorts } = SORTS[name] as (typeof SORTS)[string];
    const pbq = await createRecords(superuser).select(ITEMS.slug).from(ITEMS).orderBy(...(sorts as [])).fetchPage(1, 200);
    expect(pbq, name).toEqual(await nativeList(superuser, { sort: native, fields: "slug" }));
    const order = pbq.items.map(({ slug }) => slug);
    expect(order, name).toHaveLength(TOTAL);
    expect(jsvm).toHaveLength(BUNDLERS.length);
    for (const results of jsvm) {
      const result = results.sorts[name] as Sides<string[]>;
      expect(rowsOf(result.pbq), name).toEqual(rowsOf(result.native));
      expect(rowsOf(result.pbq), name).toEqual(order);
    }
    return order;
  };

  it("sorts by fields in both directions [api:query.sort.asc] [api:query.sort.desc] [api:query.sort.multiple]", async () => {
    const ascending = await orderOf("asc");
    expect(await orderOf("desc")).toEqual([...ascending].reverse());
    expect(new Set([ascending, await orderOf("multiple")].map(String)).size).toBe(2);
  });

  it("sorts by relation paths, JSON keys and modifiers [api:query.sort.path]", async () => {
    const names = ["path", "json", "json-index", "geo", "lower", "length", "each"];
    const orders = [];
    for (const name of names) orders.push(String(await orderOf(name)));
    expect(new Set(orders).size).toBeGreaterThan(4);
  });

  it("sorts by the insertion order [api:query.sort.rowid]", async () => {
    const inserted = await orderOf("rowid");
    expect(inserted.at(-1)).toBe("bare");
    expect(await orderOf("rowid-desc")).toEqual([...inserted].reverse());
  });

  it("gives every record once in a random order [api:query.sort.random]", async () => {
    const all = [...(await orderOf("asc"))].sort();
    const orders = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const rows = (await createRecords(superuser).select(ITEMS.slug).from(ITEMS).orderBy(randomSort).fetchAll()).map(({ slug }) => slug);
      expect([...rows].sort()).toEqual(all);
      orders.add(String(rows));
    }
    // Ten records in the same order five times would be one case in 10!^4.
    expect(orders.size).toBeGreaterThan(1);
    for (const { random } of jsvm) for (const side of [random.native, random.pbq]) expect([...rowsOf(side)].sort()).toEqual(all);
  });

  it("refuses sorts native refuses [api:query.sort.refused-value]", async () => {
    for (const { refused } of jsvm) {
      expect(refused["macro"]).toEqual({ native: expect.stringContaining('invalid sort field "@now"'), pbq: "PbQueryError" });
      expect(refused["other-field"]).toEqual({ native: expect.stringContaining('invalid sort field "missing"'), pbq: "PbQueryError" });
      // A type error only: native answers.
      expect(refused["view-rowid"]).toEqual({ native: expect.stringContaining("no such column: _rowid_"), pbq: expect.stringContaining("no such column: _rowid_") });
      expect(refused["limit"]).toEqual({ native: String(TOTAL), pbq: "PbQueryError" });
    }
    expect(() => asc(macro.now as never)).toThrow(PbQueryError);
    for (const sort of ["@now", "missing"]) expect(await nativeList(superuser, { sort })).toMatch(/^400/);
    expect(await answer(() => createRecords(superuser).from(ITEM_STATS).orderBy(rowidSort.asc() as never).fetchAll())).toMatch(/^400/);
  });

  /** The response of the typed selection is the native one for both users, who see other fields. */
  const sameFields = async (fields: string, build: (records: ReturnType<typeof createRecords>) => { fetchPage(page: number, perPage: number): Promise<unknown> }, expand?: string) => {
    const first: Record<string, unknown>[] = [];
    for (const pb of [superuser, guest]) {
      const options = { fields, sort: "-@rowid", ...(expand === undefined ? {} : { expand }) };
      const pbq = await build(createRecords(pb)).fetchPage(1, 200);
      expect(pbq, fields).toEqual(await nativeList(pb, options));
      const { items } = pbq as { items: Record<string, unknown>[] };
      expect(items.length).toBeGreaterThan(0);
      first.push(items.find(({ title }) => title !== "bare") as Record<string, unknown>);
    }
    return { superuser: first[0] as Record<string, unknown>, guest: first[1] as Record<string, unknown> };
  };
  const newest = rowidSort.desc();

  it("selects fields and parts of them [api:query.fields.root] [api:query.fields.nested]", async () => {
    const root = await sameFields("title,score", (records) => records.select(ITEMS.title, ITEMS.score).from(ITEMS).orderBy(newest));
    expect(root.superuser).toEqual({ title: "B title 8", score: 2 });
    const parts = await sameFields("title,meta.o.a,meta.rows.name,place.lon", (records) =>
      records.select(ITEMS.title, pick(ITEMS.meta, "o", "a"), pick(ITEMS.meta, "rows", "name"), pick(ITEMS.place, "lon")).from(ITEMS).orderBy(newest),
    );
    expect(parts.superuser).toEqual({ title: "B title 8", meta: { o: { a: 8 }, rows: [{ name: "r1" }, { name: "s" }] }, place: { lon: 8 } });
    const expanded = await sameFields(
      "title,expand.owner.name",
      (records) => records.select(ITEMS.title).from(ITEMS).expand(ITEMS.labels, { select: [LABELS.title] }).orderBy(newest),
      "labels",
    ).catch((error: unknown) => error);
    // Other fields than the native ones are noticed.
    expect(expanded).toBeInstanceOf(Error);
    await sameFields("title,expand.labels.title", (records) => records.select(ITEMS.title).from(ITEMS).expand(ITEMS.labels, { select: [LABELS.title] }).orderBy(newest), "labels");
  });

  it("selects every field with a wildcard, also in an expand [api:query.fields.wildcard] [api:query.fields.nested-wildcard]", async () => {
    const all = await sameFields("*", (records) => records.select(allFields(ITEMS)).from(ITEMS).orderBy(newest));
    expect(all.superuser).toMatchObject({ internal: "secret", title: "B title 8" });
    expect(all.guest).not.toHaveProperty("internal");
    const narrowed = await sameFields("*,meta.n", (records) => records.select(allFields(ITEMS), pick(ITEMS.meta, "n")).from(ITEMS).orderBy(newest));
    expect(narrowed.superuser).toMatchObject({ meta: { n: 1 }, place: { lon: 8, lat: 32 } });
    const nested = await sameFields(
      "title,expand.parent.*,expand.parent.body:excerpt(4)",
      (records) => records.select(ITEMS.title).from(ITEMS).expand(ITEMS.parent, { select: [allFields(ITEMS), excerpt(ITEMS.body, 4)] }).orderBy(newest),
      "parent",
    );
    expect(nested.superuser).toMatchObject({ title: "B title 8", expand: { parent: { title: "a title 7", body: "Head", score: 1 } } });
  });

  it("cuts texts to an excerpt [api:query.fields.excerpt] [api:query.fields.excerpt-ellipsis]", async () => {
    const cut = await sameFields("title,body:excerpt(16)", (records) => records.select(ITEMS.title, excerpt(ITEMS.body, 16)).from(ITEMS).orderBy(newest));
    expect(cut.superuser).toEqual({ title: "B title 8", body: "Head 8 Some bold" });
    const marked = await sameFields("title,body:excerpt(16,true)", (records) => records.select(ITEMS.title, excerpt(ITEMS.body, 16, true)).from(ITEMS).orderBy(newest));
    expect(marked.superuser).toEqual({ title: "B title 8", body: "Head 8 Some bold..." });
    const whole = await sameFields("title,body:excerpt(500,true)", (records) => records.select(ITEMS.title, excerpt(ITEMS.body, 500, true)).from(ITEMS).orderBy(newest));
    expect(whole.superuser).toEqual({ title: "B title 8", body: "Head 8 Some bold text & more 한글" });
  });

  it("refuses the modifiers native refuses before a request [api:query.fields.refused-excerpt] [api:query.fields.refused-modifier]", async () => {
    for (const fields of ["body:excerpt(0)", "body:excerpt(-1)", "body:unknown()", "body:lower"]) expect(await nativeList(superuser, { fields }), fields).toMatch(/^400/);
    for (const max of [0, -1]) expect(() => excerpt(ITEMS.body, max)).toThrow(PbQueryError);
    const { result, requests } = await requestsOf(superuser, async () => {
      expect(() => createRecords(superuser).select(lower(ITEMS.body) as never).from(ITEMS).fetchAll()).toThrow(PbQueryError);
      return "refused";
    });
    expect({ result, requests }).toEqual({ result: "refused", requests: [] });
  });

  /** What both runtimes expand, which is the same as native on each. */
  const expandOf = async (name: string): Promise<Tree[]> => {
    const { native, relations } = EXPANDS[name] as (typeof EXPANDS)[string];
    let query = createRecords(superuser).from(ITEMS).orderBy(ITEMS.slug.asc());
    for (const relation of relations) query = query.expand(relation as never) as typeof query;
    const typed = await query.fetchAll();
    const hand = await superuser.collection("items").getFullList({ sort: "slug", expand: native });
    if (name !== "legacy") expect(typed, name).toEqual(hand);
    const trees = (typed as unknown as Record<string, unknown>[]).map(tree);
    expect(trees, name).toEqual(hand.map(tree));
    expect(JSON.stringify(trees), name).toContain('"expand"');
    for (const results of jsvm) {
      const result = results.expands[name] as Sides<Tree[]>;
      expect(rowsOf(result.pbq), name).toEqual(rowsOf(result.native));
      expect(rowsOf(result.pbq), name).toEqual(trees);
    }
    return trees;
  };

  it("expands relations and paths of them [api:query.expand.single] [api:query.expand.multiple] [api:query.expand.nested]", async () => {
    for (const name of ["single", "many-valued", "multiple", "nested", "nested-merged"]) await expandOf(name);
    const ann = { name: "Ann", expand: { group: { name: "team" } } };
    expect((await expandOf("nested")).find(({ name }) => name === "item-0")).toEqual({ name: "item-0", expand: { owner: ann } });
  });

  it("expands back-relations at any place of a path, also in the old spelling [api:query.expand.back-relation] [api:query.expand.legacy-back-relation]", async () => {
    const remarked = (await expandOf("back")).filter(({ expand }) => expand !== undefined);
    expect(remarked.map(({ expand }) => (expand?.remarks_via_item as Tree[]).length).sort()).toEqual([1, 2]);
    expect(await expandOf("legacy")).toEqual(await expandOf("back"));
    for (const name of ["back-nested", "back-field", "nested-back", "back-relation-back"]) await expandOf(name);
    const unique = (await expandOf("nested-back-unique")).find(({ name }) => name === "item-0");
    expect(unique).toEqual({ name: "item-0", expand: { owner: { name: "Ann", expand: { profiles_via_account: { name: "onward" } } } } });
  });

  it("leaves the depth of expands to native, which ignores a seventh relation [api:query.expand.depth]", async () => {
    const deepest = (nodes: Tree[]): number => Math.max(0, ...nodes.map(({ expand }) => (expand === undefined ? 0 : 1 + deepest(Object.values(expand).flat()))));
    const six = await expandOf("depth-6");
    expect(deepest(six)).toBe(6);
    expect(await expandOf("depth-7")).toEqual(six);
  });

  it("expands with the same requests and app calls as native [api:query.expand.single] [api:query.expand.multiple] [api:query.expand.nested] [api:query.expand.back-relation] [api:query.expand.legacy-back-relation] [api:query.expand.depth]", async () => {
    for (const [name, { native, relations }] of Object.entries(EXPANDS)) {
      let query = createRecords(superuser).from(ITEMS);
      for (const relation of relations) query = query.expand(relation as never) as typeof query;
      const typed = await requestsOf(superuser, () => query.fetchPage(1, 50));
      const hand = await requestsOf(superuser, () => superuser.collection("items").getList(1, 50, { expand: native }));
      expect(typed.requests, name).toEqual(["/api/collections/items/records"]);
      expect(typed.requests, name).toEqual(hand.requests);
      for (const results of jsvm) {
        const { nativeCalls, pbqCalls } = results.expands[name] as Sides<Tree[]>;
        expect(pbqCalls, name).toEqual(["findRecordsByFilter", "expandRecords"]);
        expect(pbqCalls, name).toEqual(nativeCalls);
      }
    }
  });

  it("pages like native, whose limits stay native [api:query.page] [api:query.per-page] [api:query.skip-total]", async () => {
    const query = createRecords(superuser).select(ITEMS.slug).from(ITEMS).orderBy(ITEMS.slug.asc());
    const native = { fields: "slug", sort: "slug" };
    for (const [page, perPage] of [[1, 3], [4, 3], [9, 3], [0, 3], [1, 0], [1, 1001]] as const) {
      expect(await query.fetchPage(page, perPage), `${page}/${perPage}`).toEqual(await superuser.collection("items").getList(page, perPage, native));
    }
    expect(await query.fetchPage(4, 3)).toMatchObject({ page: 4, perPage: 3, totalItems: TOTAL, totalPages: 4, items: [{ slug: expect.any(String) }] });
    expect((await query.fetchPage(1, 1001)).perPage).toBe(1000);
    const uncounted = await query.fetchPage(2, 3, { skipTotal: true });
    expect(uncounted).toEqual(await superuser.collection("items").getList(2, 3, { ...native, skipTotal: true }));
    expect(uncounted).toMatchObject({ totalItems: -1, totalPages: -1 });
    expect(uncounted.items).toHaveLength(3);
  });

  it("takes limit and offset in the JSVM like native", () => {
    for (const { pages } of jsvm) {
      expect(pages).toHaveLength(PAGES.length);
      expect(pages.map(({ pbq }) => rowsOf(pbq).length)).toEqual([3, 6, 2, 3, 0]);
      for (const { native, pbq, nativeCalls, pbqCalls } of pages) {
        expect(pbq).toEqual(native);
        expect(pbqCalls).toEqual(nativeCalls);
      }
    }
  });

  it("selects the fields of a relation under its expand", async () => {
    const [row] = await createRecords(superuser).select(ITEMS.slug).from(ITEMS).expand(path(ITEMS.owner, ACCOUNTS.group)).orderBy(ITEMS.slug.asc()).where(ITEMS.slug.eq("item-0")).fetchAll();
    expect(row).toMatchObject({ slug: "item-0", expand: { owner: { name: "Ann", expand: { group: { name: "team" } } } } });
  });
});
