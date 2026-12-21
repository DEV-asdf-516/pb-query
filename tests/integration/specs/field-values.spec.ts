import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase, { ClientResponseError } from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collection, f } from "../../../packages/pb-query/src/index.js";
import { createRecords, type SdkUpdateOf } from "../../../packages/pb-query/src/sdk.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;

const ACCOUNTS = collection("accounts", "auth", {
  id: f.text({ required: true }),
  email: f.email(),
  emailVisibility: f.bool(),
  password: f.password({ required: true, hidden: true }),
  name: f.text(),
  private_note: f.text({ hidden: true }),
});
const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  slug: f.text({ autogeneratePattern: "[a-z0-9]{12}" }),
  body: f.editor(),
  contact: f.email(),
  link: f.url(),
  score: f.number(),
  active: f.bool(),
  starts: f.date(),
  category: f.select(["news", "guide", "event"]),
  state: f.select(["draft", "review", "live"], { required: true }),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  owner: f.relation<{ id: string; name: string }, "accounts">("accounts"),
  labels: f.relation("labels", { multi: true }),
  cover: f.file(),
  documents: f.file({ multi: true }),
  meta: f.json<{ n: number }>(),
  place: f.geoPoint(),
  internal: f.text({ hidden: true }),
  created: f.autodate(),
});
const STRICT = collection("strict_items", "base", {
  id: f.text({ required: true }),
  text: f.text({ required: true }),
  editor: f.editor({ required: true }),
  email: f.email({ required: true }),
  url: f.url({ required: true }),
  number: f.number({ required: true }),
  bool: f.bool({ required: true }),
  date: f.date({ required: true }),
  select_many: f.select(["a", "b", "c"], { multi: true, required: true }),
  relation_one: f.relation("labels", { required: true }),
  relation_many: f.relation("labels", { multi: true, required: true }),
  file_one: f.file({ required: true }),
  file_many: f.file({ multi: true, required: true }),
  json: f.json({ required: true }),
  geo_point: f.geoPoint({ required: true }),
});
type Update = SdkUpdateOf<typeof ITEMS>;
type Values = Record<string, unknown>;

const VALUES = {
  title: "values",
  body: "<p>text</p>",
  contact: "a@example.test",
  link: "https://example.com/a",
  score: 7.5,
  active: true,
  starts: "2026-01-02 03:04:05.000Z",
  category: "news" as const,
  marks: ["a" as const, "c" as const],
  meta: { n: 1 },
  place: { lon: 12.5, lat: 41.9 },
} satisfies Update;
const EMPTY = { body: "", contact: "", link: "", score: 0, active: false, starts: "", category: "" as const, marks: [], owner: "", labels: [], meta: null, place: { lon: 0, lat: 0 } } satisfies Update;
const STRICT_EMPTY = {
  text: "",
  editor: "",
  email: "",
  url: "",
  number: 0,
  bool: false,
  date: "",
  select_many: [],
  relation_one: "",
  relation_many: [],
  file_one: "",
  file_many: [],
  json: null,
  geo_point: { lon: 0, lat: 0 },
} satisfies SdkUpdateOf<typeof STRICT>;

/** Payloads with modifiers: the values before, the payload and what is stored after it. Labels are given by index. */
const MODIFIED: { name: string; before: Update; data: Update; after: Values }[] = [
  { name: "select append", before: { marks: ["a"] }, data: { "marks+": "b" }, after: { marks: ["a", "b"] } },
  { name: "select append of a stored value", before: { marks: ["a", "b"] }, data: { "marks+": ["a", "c"] }, after: { marks: ["a", "b", "c"] } },
  { name: "select prepend", before: { marks: ["a"] }, data: { "+marks": ["b", "c"] }, after: { marks: ["b", "c", "a"] } },
  { name: "select remove", before: { marks: ["a", "b", "c"] }, data: { "marks-": ["a", "c"] }, after: { marks: ["b"] } },
  { name: "single select append", before: { category: "news" }, data: { "category+": "guide" }, after: { category: "guide" } },
  { name: "single select prepend", before: { category: "news" }, data: { "+category": "guide" }, after: { category: "news" } },
  { name: "single select prepend to an empty one", before: {}, data: { "+category": "guide" }, after: { category: "guide" } },
  { name: "single select remove", before: { category: "news" }, data: { "category-": "news" }, after: { category: "" } },
  { name: "single select remove of another value", before: { category: "news" }, data: { "category-": "guide" }, after: { category: "news" } },
  { name: "relation append", before: { labels: ["0"] }, data: { "labels+": "1" }, after: { labels: ["0", "1"] } },
  { name: "relation prepend", before: { labels: ["0"] }, data: { "+labels": ["1", "2"] }, after: { labels: ["1", "2", "0"] } },
  { name: "relation remove", before: { labels: ["0", "1"] }, data: { "labels-": "0" }, after: { labels: ["1"] } },
  { name: "number add", before: { score: 10 }, data: { "score+": 2.5 }, after: { score: 12.5 } },
  { name: "number subtract", before: { score: 10 }, data: { "score-": 3 }, after: { score: 7 } },
  // The combinations of DEC-022.
  { name: "base and append", before: { marks: ["a"] }, data: { marks: ["b"], "marks+": "c" }, after: { marks: ["b", "c"] } },
  { name: "append and base", before: { marks: ["a"] }, data: { "marks+": "c", marks: ["b"] }, after: { marks: ["b", "c"] } },
  { name: "base and every modifier", before: { marks: ["a"] }, data: { marks: ["b"], "+marks": "d", "marks+": "c", "marks-": "b" }, after: { marks: ["d", "c"] } },
  { name: "number base, add and subtract", before: { score: 10 }, data: { "score-": 1, "score+": 2, score: 5 }, after: { score: 6 } },
  { name: "modifiers without a base", before: { marks: ["a"] }, data: { "marks+": "b", "+marks": "c", "marks-": "a" }, after: { marks: ["c", "b"] } },
  { name: "modifiers of several fields", before: { marks: ["a"], score: 1, labels: ["2"] }, data: { "labels+": "0", "score+": 1, "marks-": "a", title: "several" }, after: { marks: [], score: 2, labels: ["2", "0"], title: "several" } },
];

describe("field values against native on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let superuser: PocketBase;
  let records: ReturnType<typeof createRecords>;
  let owner: string;
  let labels: string[];

  const text = (name: string) => new File([`bytes of ${name}`], name, { type: "text/plain" });
  const newItem = async (data: Values = {}) => (await superuser.collection("items").create({ title: "item", state: "draft", ...data })).id;
  const fullItem = () => newItem({ ...VALUES, owner, labels, cover: text("cover.txt"), documents: [text("one.txt"), text("two.txt")], internal: "hidden text" });
  const newAccount = async (data: Values = {}) =>
    (await superuser.collection("accounts").create({ email: `${crypto.randomUUID()}@example.test`, password: "password123", passwordConfirm: "password123", name: "ann", private_note: "p", ...data })).id;

  const run = async <T>(bundler: string, action: string, side: string, body: Values = {}): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/field-values/${bundler}/${action}/${side}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const answer = await response.text();
    expect(response.status, `${answer}\n${server.output().slice(-2000)}`).toBe(200);
    return JSON.parse(answer) as T;
  };
  /** Runs an action on both sides, expects equal results and returns the pb-query one. */
  const equal = async <T>(bundler: string, action: string, body: Values | (() => Promise<Values>) = {}): Promise<T> => {
    const bodyOf = async () => (typeof body === "function" ? await body() : body);
    const native = await run<T>(bundler, action, "native", await bodyOf());
    const pbq = await run<T>(bundler, action, "pbq", await bodyOf());
    expect(pbq).toEqual(native);
    return pbq;
  };
  /** Replaces label indexes by their IDs. */
  const withLabels = <T extends object>(data: T): T => {
    const idOf = (index: unknown) => labels[Number(index)];
    const entries = Object.entries(data).map(([key, value]) => [key, !key.includes("labels") ? value : Array.isArray(value) ? value.map(idOf) : idOf(value)]);
    return Object.fromEntries(entries) as T;
  };
  const picked = (record: object, names: readonly string[]) => Object.fromEntries(names.map((name) => [name, (record as Values)[name]]));
  const original = (stored: string) => stored.replace(/_[a-zA-Z0-9]{10}(\.[^.]*)?$/, "$1");
  const served = async (id: string, name: string) => {
    const response = await fetch(superuser.files.getURL({ collectionName: "items", id }, name));
    return response.ok ? response.text() : response.status;
  };
  const refusal = async (send: () => Promise<unknown>) => {
    const error: unknown = await send().then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ClientResponseError);
    return { status: (error as ClientResponseError).status, response: (error as ClientResponseError).response };
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-field-values-hooks-"));
    for (const bundler of BUNDLERS) await bundleHooks(join(hooksSource, "field-values.ts"), bundler, join(bundleDir, `field-values-${bundler}.js`));
    await copyFile(join(hooksSource, "field-values-routes.pb.js"), join(bundleDir, "field-values-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir });
    superuser = new PocketBase(server.url);
    superuser.autoCancellation(false);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    records = createRecords(superuser);
    owner = await newAccount();
    labels = [];
    for (const title of ["zero", "one", "two"]) labels.push((await superuser.collection("labels").create({ title })).id);
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  describe("SDK", () => {
    it("create, update and clear store and return what the native service does [api:field.text.read] [api:field.editor.read] [api:field.email.read] [api:field.url.read] [api:field.number.read] [api:field.bool.read] [api:field.date.read] [api:field.json.read] [api:field.geo-point.read] [api:field.select-multiple.read] [api:field.relation-single.read] [api:field.relation-multiple.read] [api:field.file-single.read] [api:field.file-multiple.read] [api:field.autodate.read] [api:field.text.set] [api:field.editor.set] [api:field.email.set] [api:field.url.set] [api:field.number.set] [api:field.bool.set] [api:field.date.set] [api:field.json.set] [api:field.geo-point.set] [api:field.select-multiple.set] [api:field.relation-single.set] [api:field.relation-multiple.set] [api:field.file-single.set] [api:field.file-multiple.set] [api:field.text.clear] [api:field.editor.clear] [api:field.email.clear] [api:field.url.clear] [api:field.number.clear] [api:field.bool.clear] [api:field.date.clear] [api:field.json.clear] [api:field.geo-point.clear] [api:field.select-multiple.clear] [api:field.relation-single.clear] [api:field.relation-multiple.clear] [api:field.file-single.clear] [api:field.file-multiple.clear]", async () => {
      const names = [...Object.keys(VALUES), "owner", "labels"];
      const viewed = (record: object) => {
        const { cover, documents, created } = record as { cover: string; documents: string[]; created: string };
        return { ...picked(record, names), cover: original(cover), documents: documents.map(original), created: typeof created };
      };
      const data = () => ({ ...VALUES, state: "draft" as const, owner, labels, cover: text("cover.txt"), documents: [text("one.txt"), text("two.txt")] });
      const native = await superuser.collection("items").create(data());
      const created = await records.create(ITEMS, data());
      expect(viewed(created)).toEqual(viewed(native));
      expect(viewed(created)).toEqual({ ...VALUES, owner, labels, cover: "cover.txt", documents: ["one.txt", "two.txt"], created: "string" });
      expect(await records.from(ITEMS).getOne(created.id)).toEqual(await superuser.collection("items").getOne(created.id));

      const changed = { body: "b", score: -1, marks: ["d" as const], labels: [labels[1] as string], starts: "2027-01-01 00:00:00.000Z", meta: { n: 2 }, place: { lon: 1, lat: 2 } } satisfies Update;
      expect(viewed(await records.update(ITEMS, created.id, changed))).toEqual(viewed(await superuser.collection("items").update(native.id, changed)));
      const cleared = await records.update(ITEMS, created.id, { ...EMPTY, cover: "", documents: [] });
      expect(viewed(cleared)).toEqual(viewed(await superuser.collection("items").update(native.id, { ...EMPTY, cover: "", documents: [] })));
      expect(cleared).toMatchObject({ ...EMPTY, cover: "", documents: [] });
      expect(await served(created.id, created.cover)).toBe(404);
    });

    it.each(MODIFIED)("$name equals the native request [api:field.select.append] [api:field.select.prepend] [api:field.select.remove] [api:field.relation.append] [api:field.relation.prepend] [api:field.relation.remove] [api:field.number.add] [api:field.number.subtract] [api:field.modifiers-combined]", async ({ before, data, after }) => {
      const ids = [await newItem(withLabels(before)), await newItem(withLabels(before))] as const;
      const names = [...Object.keys(before), ...Object.keys(after)];
      const native = await superuser.collection("items").update(ids[0], withLabels({ ...data }));
      const pbq = await records.update(ITEMS, ids[1], withLabels(data));
      expect(picked(pbq, names)).toEqual(picked(native, names));
      expect(pbq).toMatchObject(withLabels(after));
    });

    it("file modifiers keep, order and remove the files native does [api:field.file.append] [api:field.file.prepend] [api:field.file.remove]", async () => {
      const ways = [
        (id: string, data: Update): Promise<unknown> => superuser.collection("items").update(id, { ...data }),
        (id: string, data: Update): Promise<unknown> => records.update(ITEMS, id, data),
      ];
      const views: unknown[][] = [];
      for (const way of ways) {
        const id = await newItem({ cover: text("cover.txt"), documents: [text("one.txt")] });
        const view: unknown[] = [];
        const step = async (data: Update) => {
          const { cover, documents } = (await way(id, data)) as { cover: string; documents: string[] };
          view.push([original(cover), documents.map(original), await Promise.all(documents.map((name) => served(id, name)))]);
          return { cover, documents };
        };
        const added = await step({ "documents+": [text("two.txt")], "+documents": text("zero.txt") });
        const removed = added.documents[1] as string;
        const left = await step({ "documents-": removed });
        expect(await served(id, removed)).toBe(404);
        await step({ documents: [left.documents[1] as string], "documents+": text("three.txt") });
        const { cover } = await step({ "cover+": text("other.txt") });
        await step({ "cover-": cover });
        views.push(view);
      }
      expect(views[1]).toEqual(views[0]);
      expect(views[1]).toEqual([
        ["cover.txt", ["zero.txt", "one.txt", "two.txt"], ["bytes of zero.txt", "bytes of one.txt", "bytes of two.txt"]],
        ["cover.txt", ["zero.txt", "two.txt"], ["bytes of zero.txt", "bytes of two.txt"]],
        ["cover.txt", ["two.txt", "three.txt"], ["bytes of two.txt", "bytes of three.txt"]],
        ["other.txt", ["two.txt", "three.txt"], ["bytes of two.txt", "bytes of three.txt"]],
        ["", ["two.txt", "three.txt"], ["bytes of two.txt", "bytes of three.txt"]],
      ]);
    });

    it("autogenerate appends a generated part to the text [api:field.text.autogenerate]", async () => {
      const id = await newItem({ slug: "old" });
      expect((await superuser.collection("items").update(id, { "slug:autogenerate": "native-" })).slug).toMatch(/^native-[a-z0-9]{12}$/);
      expect((await records.update(ITEMS, id, { "slug:autogenerate": "pbq-" })).slug).toMatch(/^pbq-[a-z0-9]{12}$/);
      expect((await records.create(ITEMS, { title: "t", state: "draft", "slug:autogenerate": "" })).slug).toMatch(/^[a-z0-9]{12}$/);
    });

    it("a changed password signs in [api:field.password.set]", async () => {
      const id = await newAccount({ email: "password@example.test" });
      await records.update(ACCOUNTS, id, { password: "changed-password" }, { extra: { passwordConfirm: "changed-password" } });
      const signIn = (password: string) => new PocketBase(server.url).collection("accounts").authWithPassword("password@example.test", password);
      expect((await signIn("changed-password")).record.id).toBe(id);
      expect((await refusal(() => signIn("password123"))).status).toBe(400);
    });

    it("responses leave out hidden fields and an invisible email, and have ID, name and expand as native [api:record.shape.collection-id] [api:record.shape.collection-name] [api:record.shape.expand] [api:record.shape.hidden] [api:record.shape.email-visibility]", async () => {
      const [shy, open] = [await newAccount(), await newAccount({ emailVisibility: true })];
      const id = await newItem({ active: true, owner: shy, internal: "secret" });
      const viewer = new PocketBase(server.url);
      viewer.autoCancellation(false);
      await newAccount({ email: "viewer@example.test" });
      await viewer.collection("accounts").authWithPassword("viewer@example.test", "password123");
      const own = createRecords(viewer);
      for (const [account, visible] of [[shy, false], [open, true]] as const) {
        const response = await own.from(ACCOUNTS).getOne(account);
        expect(response).toEqual(await viewer.collection("accounts").getOne(account));
        expect(["email" in response, "private_note" in response]).toEqual([visible, false]);
      }
      const item = await own.from(ITEMS).expand(ITEMS.owner).getOne(id);
      expect(item).toEqual(await viewer.collection("items").getOne(id, { expand: "owner" }));
      expect(item).toMatchObject({ collectionName: "items", collectionId: expect.stringMatching(/^pbc_/), expand: { owner: { id: shy, collectionName: "accounts" } } });
      expect("internal" in item).toBe(false);
      expect("internal" in (await records.from(ITEMS).getOne(id))).toBe(true);
      expect(await own.select(ITEMS.title).from(ITEMS).getOne(id)).toEqual({ title: "item" });
    });
  });

  describe.each(BUNDLERS)("JSVM (%s)", (bundler) => {
    interface Written {
      error: string;
      returned: Values | null;
      stored: Values;
    }
    const written = async (id: string, side: string, data: Values) => run<Written>(bundler, "update", side, { collection: "items", id, data: JSON.stringify(data) });

    it("update() stores and returns what record.set() and app.save() do [api:field.text.read] [api:field.editor.read] [api:field.email.read] [api:field.url.read] [api:field.number.read] [api:field.bool.read] [api:field.date.read] [api:field.json.read] [api:field.geo-point.read] [api:field.select-multiple.read] [api:field.relation-single.read] [api:field.relation-multiple.read] [api:field.file-single.read] [api:field.file-multiple.read] [api:field.autodate.read] [api:field.text.set] [api:field.editor.set] [api:field.email.set] [api:field.url.set] [api:field.number.set] [api:field.bool.set] [api:field.date.set] [api:field.json.set] [api:field.geo-point.set] [api:field.select-multiple.set] [api:field.relation-single.set] [api:field.relation-multiple.set] [api:field.file-single.set] [api:field.file-multiple.set] [api:field.text.clear] [api:field.editor.clear] [api:field.email.clear] [api:field.url.clear] [api:field.number.clear] [api:field.bool.clear] [api:field.date.clear] [api:field.json.clear] [api:field.geo-point.clear] [api:field.select-multiple.clear] [api:field.relation-single.clear] [api:field.relation-multiple.clear] [api:field.file-single.clear] [api:field.file-multiple.clear]", async () => {
      const ids = { native: await fullItem(), pbq: await fullItem() };
      const full = { ...VALUES, owner, labels };
      const changed = { ...full, body: "b", score: -1, marks: ["d"], labels: [labels[1]], meta: { n: 2 }, starts: "2027-01-01 00:00:00.000Z" };
      for (const data of [full, changed, { ...EMPTY, cover: "", documents: [] }]) {
        const native = await written(ids.native, "native", data);
        const pbq = await written(ids.pbq, "pbq", data);
        const names = Object.keys(data);
        expect(pbq.error).toBe("");
        expect(picked(pbq.stored, names)).toEqual(picked(native.stored, names));
        expect(picked(pbq.returned ?? {}, names)).toEqual(data);
        expect(picked(pbq.stored, names)).toEqual(data);
      }
    });

    it.each(MODIFIED)("$name stores what the server stores for the request [api:field.select.append] [api:field.select.prepend] [api:field.select.remove] [api:field.relation.append] [api:field.relation.prepend] [api:field.relation.remove] [api:field.number.add] [api:field.number.subtract] [api:field.modifiers-combined]", async ({ before, data, after }) => {
      const create = () => newItem(withLabels(before));
      const names = [...Object.keys(before), ...Object.keys(after)];
      const request = await superuser.collection("items").update(await create(), withLabels({ ...data }));
      const native = await written(await create(), "native", withLabels({ ...data }));
      const pbq = await written(await create(), "pbq", withLabels({ ...data }));
      expect(picked(pbq.stored, names)).toEqual(picked(request, names));
      expect(picked(pbq.stored, names)).toEqual(picked(native.stored, names));
      expect(picked(pbq.returned ?? {}, names)).toEqual(picked(pbq.stored, names));
      expect(pbq.stored).toMatchObject(withLabels(after));
    });

    it("sets modifiers of one length in the order given, where the server's order is not fixed", async () => {
      const added = { "marks-": "c", "marks+": "c" };
      expect((await written(await newItem({ marks: ["a"] }), "pbq", { "marks+": "c", "marks-": "c" })).stored.marks).toEqual(["a"]);
      expect((await written(await newItem({ marks: ["a"] }), "pbq", added)).stored.marks).toEqual(["a", "c"]);
      expect([["a"], ["a", "c"]]).toContainEqual((await superuser.collection("items").update(await newItem({ marks: ["a"] }), added)).marks);
    });

    it("native files are stored, appended, ordered, replaced and removed as with native code [api:field.file-single.set] [api:field.file-single.clear] [api:field.file-multiple.set] [api:field.file-multiple.clear] [api:field.file.append] [api:field.file.prepend] [api:field.file.remove] [api:field.modifiers-combined]", async () => {
      interface Files {
        seen: Values;
        replaced: { id: string; names: string[] };
        kept: string;
      }
      const native = await run<Files>(bundler, "files", "native");
      const { seen, replaced, kept } = await run<Files>(bundler, "files", "pbq");
      expect(seen).toEqual(native.seen);
      expect(seen).toEqual({
        create: { cover: "first.txt", documents: ["one.txt", "two.txt"] },
        append: { cover: "first.txt", documents: ["zero.txt", "one.txt", "two.txt", "three.txt"] },
        "take-out": { cover: "first.txt", documents: ["two.txt", "three.txt"] },
        reorder: { cover: "first.txt", documents: ["three.txt", "two.txt", "four.txt"] },
        combined: { cover: "first.txt", documents: ["three.txt", "five.txt"] },
        cover: { cover: "second.txt", documents: ["three.txt", "five.txt"] },
        "cover-append": { cover: "third.txt", documents: ["three.txt", "five.txt"] },
        "cover-take-out": { cover: "", documents: ["three.txt", "five.txt"] },
        clear: { cover: "", documents: [] },
      });
      for (const name of replaced.names) expect(await served(replaced.id, name)).toBe(404);
      expect(await served(kept, (await superuser.collection("items").getOne(kept)).cover)).toBe("bytes of kept.txt");
    });

    it("autogenerates text after the given part [api:field.text.autogenerate]", async () => {
      for (const side of ["native", "pbq"]) {
        const { stored } = await written(await newItem({ slug: "old" }), side, { "slug:autogenerate": "pre-" });
        expect(stored.slug).toMatch(/^pre-[a-z0-9]{12}$/);
      }
    });

    it("unsaved files are the same through the accessor and native members [api:field.file.unsaved] [api:field.file.uploaded] [api:jsvm.Record.getUnsavedFiles] [api:jsvm.Record.getUploadedFiles]", async () => {
      expect(await equal(bundler, "unsaved")).toMatchObject({ documents: [["one.txt", 16], ["two.txt", 16]], cover: [["one.txt", 16]] });
    });

    it("setField() equals record.set() for values and modifiers [api:field.select.append] [api:field.select.prepend] [api:field.select.remove] [api:field.relation.append] [api:field.relation.prepend] [api:field.relation.remove] [api:field.number.add] [api:field.number.subtract] [api:field.text.autogenerate]", async () => {
      const result = await equal<{ seen: unknown[] }>(bundler, "accessors", async () => ({ id: await newItem(), labels: labels.slice(0, 2) }));
      expect(result).toEqual({
        seen: [
          ["", ["c", "b", "d"], [], 0, 12],
          ["guide", ["c", "b", "d"], [labels[1], labels[0]], 11.5, 16],
          ["", ["c", "b", "d"], [], 11.5, 16],
        ],
        saved: { title: "accessors", meta: { n: 5 }, place: { lon: 3, lat: 4 }, sameTime: true },
        autogenerated: "pre-",
      });
    });

    it("getField() equals the native getter of each kind [api:field.text.read] [api:field.editor.read] [api:field.email.read] [api:field.url.read] [api:field.number.read] [api:field.bool.read] [api:field.date.read] [api:field.json.read] [api:field.geo-point.read] [api:field.select-multiple.read] [api:field.relation-single.read] [api:field.relation-multiple.read] [api:field.file-single.read] [api:field.file-multiple.read] [api:field.autodate.read]", async () => {
      const id = await fullItem();
      const { created, cover, documents } = await superuser.collection("items").getOne(id);
      expect(await equal(bundler, "read", { id })).toEqual({
        texts: [VALUES.title, VALUES.body, VALUES.contact, VALUES.link, VALUES.starts, VALUES.category, owner, cover, "hidden text", created],
        lists: [VALUES.marks, labels, documents],
        score: VALUES.score,
        active: true,
        meta: VALUES.meta,
        place: VALUES.place,
      });
    });

    it("the members of a Record from pb-query give what those of a found Record give [api:jsvm.Record.id] [api:jsvm.Record.pk] [api:jsvm.Record.lastSavedPK] [api:jsvm.Record.isNew] [api:jsvm.Record.markAsNew] [api:jsvm.Record.markAsNotNew] [api:jsvm.Record.original] [api:jsvm.Record.fresh] [api:jsvm.Record.clone] [api:jsvm.Record.ignoreUnchangedFields] [api:jsvm.Record.collection] [api:jsvm.Record.tableName] [api:jsvm.Record.hookTags] [api:jsvm.Record.baseFilesPath] [api:jsvm.Record.get] [api:jsvm.Record.getBool] [api:jsvm.Record.getString] [api:jsvm.Record.getInt] [api:jsvm.Record.getInt64] [api:jsvm.Record.getFloat] [api:jsvm.Record.getDateTime] [api:jsvm.Record.getGeoPoint] [api:jsvm.Record.getStringSlice] [api:jsvm.Record.unmarshalJSONField] [api:jsvm.Record.findFileFieldByFile] [api:jsvm.Record.set] [api:jsvm.Record.setIfFieldExists] [api:jsvm.Record.load] [api:jsvm.Record.replaceModifiers] [api:jsvm.Record.unmarshalJSON] [api:jsvm.Record.expand] [api:jsvm.Record.setExpand] [api:jsvm.Record.mergeExpand] [api:jsvm.Record.expandedOne] [api:jsvm.Record.expandedAll] [api:jsvm.Record.fieldsData] [api:jsvm.Record.customData] [api:jsvm.Record.publicExport] [api:jsvm.Record.marshalJSON] [api:field.autodate.set]", async () => {
      const id = await fullItem();
      await superuser.collection("remarks").create({ item: id, message: "first" });
      // An empty update() writes updated, so the native side runs second on the same row.
      const pbq = await run<Record<"getters" | "data" | "setters" | "copies" | "state" | "expanded" | "arrays", unknown[]>>(bundler, "members", "pbq", { id, owner });
      expect(pbq).toEqual(await run(bundler, "members", "native", { id, owner }));
      expect(pbq.getters.slice(0, 8)).toEqual([id, id, id, false, "items", "items", ["items", expect.stringMatching(/^pbc_/)], true]);
      expect(pbq.getters.slice(8)).toEqual(["values", "values", true, 7, 7, 7.5, 12.5, VALUES.starts, false, 1767323045, true, true, 0, ["a", "c"], 1, "cover", null]);
      expect(pbq.data[1]).toBe("hidden text");
      expect(pbq.data[2]).not.toHaveProperty("internal");
      expect(pbq.data[2]).toMatchObject({ id, title: "values", collectionName: "items" });
      expect(Object.keys(pbq.data[3] as Values).sort()).toEqual(Object.keys(pbq.data[2] as Values).sort());
      expect(pbq.data[3]).toMatchObject({ meta: VALUES.meta });
      expect(pbq.setters).toEqual(["loaded", "score", null, { nickname: "n" }, true, 5, ["b", "c"], 3]);
      expect(pbq.copies).toEqual(["from JSON", "values", "from JSON", { nickname: "n" }, {}]);
      expect(pbq.state).toEqual([true, "", false, true]);
      // Native lists are arrays: the tags, one mark, no unsaved files and one remark.
      expect(pbq.arrays).toEqual([[true, "1,1"], [true, "1"], [true, ""], [true, ""], [true, "1"]]);
      expect(pbq.expanded).toEqual([["owner", "remarks_via_item"], "ann", "first", null, null, true]);
    });

    it("the auth members and passwords too [api:jsvm.Record.email] [api:jsvm.Record.setEmail] [api:jsvm.Record.emailVisibility] [api:jsvm.Record.setEmailVisibility] [api:jsvm.Record.verified] [api:jsvm.Record.setVerified] [api:jsvm.Record.setPassword] [api:jsvm.Record.validatePassword] [api:jsvm.Record.isSuperuser] [api:field.password.set]", async () => {
      expect(await equal(bundler, "auth", { owner })).toEqual([[[false, false, false], [true, true, false]], "members@example.test", true, false, true, false]);
      expect(await equal(bundler, "password", async () => ({ owner: await newAccount() }))).toEqual([true, false]);
    });

    it("a Record of the native constructor is filled and read without a save, and create() builds an equal one [api:jsvm.Record.new]", async () => {
      expect(await equal(bundler, "constructed")).toEqual({ isNew: true, read: ["new", ["a"]], saved: { title: "new", state: "draft", marks: ["a"], score: 2 } });
    });

    it("plain results have ID, name and expand as publicExport(), no hidden field, and the email optional [api:record.shape.collection-id] [api:record.shape.collection-name] [api:record.shape.expand] [api:record.shape.hidden] [api:record.shape.email-visibility]", async () => {
      const id = await fullItem();
      const native = await run<{ full: Values; account: Values }>(bundler, "shapes", "native", { id });
      const pbq = await run<{ full: Values; account: Values }>(bundler, "shapes", "pbq", { id });
      expect(pbq.full).toEqual(native.full);
      expect(pbq.full).toMatchObject({ collectionName: "items", expand: { owner: { id: owner, name: "ann" } } });
      // Inside the server a plain result holds the email; only a response judges emailVisibility.
      const { email, ...account } = pbq.account;
      expect(account).toEqual(native.account);
      expect([typeof email, "email" in native.account, "private_note" in pbq.account, "internal" in pbq.full]).toEqual(["string", false, false, false]);
    });
  });

  it("an empty value in a required field is refused with the native error on both runtimes [api:field.text.refused-empty] [api:field.editor.refused-empty] [api:field.email.refused-empty] [api:field.url.refused-empty] [api:field.number.refused-empty] [api:field.bool.refused-empty] [api:field.date.refused-empty] [api:field.json.refused-empty] [api:field.geo-point.refused-empty] [api:field.select-multiple.refused-empty] [api:field.relation-single.refused-empty] [api:field.relation-multiple.refused-empty] [api:field.file-single.refused-empty] [api:field.file-multiple.refused-empty]", async () => {
    const strict = {
      text: "t",
      editor: "e",
      email: "a@example.test",
      url: "https://example.com",
      number: 1,
      bool: true,
      date: "2026-01-01 00:00:00.000Z",
      select_one: "a",
      select_many: ["a"],
      relation_one: labels[0],
      relation_many: [labels[0]],
      json: { n: 1 },
      geo_point: { lon: 1, lat: 1 },
      password: "password123",
    };
    const { id } = await superuser.collection("strict_items").create({ ...strict, file_one: text("one.txt"), file_many: [text("many.txt")] });
    const before = await superuser.collection("strict_items").getOne(id);
    for (const [name, value] of Object.entries(STRICT_EMPTY)) {
      const native = await refusal(() => superuser.collection("strict_items").update(id, { [name]: value }));
      expect(native.response, name).toMatchObject({ data: { [name]: { code: "validation_required" } } });
      expect(await refusal(() => records.update(STRICT, id, { [name]: value })), name).toEqual(native);
      for (const bundler of BUNDLERS) {
        const { error } = await equal<{ error: string }>(bundler, "update", { collection: "strict_items", id, data: JSON.stringify({ [name]: value }) });
        expect(error).toContain(`${name}: `);
      }
    }
    expect(await superuser.collection("strict_items").getOne(id)).toEqual(before);
  });
});
