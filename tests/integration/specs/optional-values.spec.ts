import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase, { ClientResponseError } from "pocketbase";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { collection, f } from "../../../packages/pb-query/src/index.js";
import { createRecords, type SdkUpdateOf } from "../../../packages/pb-query/src/sdk.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;

const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  state: f.select(["draft", "review", "live"], { required: true }),
  slug: f.text({ autogeneratePattern: "[a-z0-9]{12}" }),
  body: f.editor(),
  contact: f.email(),
  link: f.url(),
  score: f.number(),
  active: f.bool(),
  starts: f.date(),
  category: f.select(["news", "guide", "event"]),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  owner: f.relation("accounts"),
  labels: f.relation("labels", { multi: true }),
  cover: f.file(),
  documents: f.file({ multi: true }),
  meta: f.json<{ n: number }>(),
  place: f.geoPoint(),
});
type Update = SdkUpdateOf<typeof ITEMS>;
type Values = Record<string, unknown>;

const VALUES = {
  slug: "a-slug",
  body: "<p>text</p>",
  contact: "a@example.test",
  link: "https://example.com/a",
  score: 7,
  active: true,
  starts: "2026-01-02 03:04:05.000Z",
  category: "news",
  marks: ["a", "c"],
  meta: { n: 1 },
  place: { lon: 12.5, lat: 41.9 },
} satisfies Update;
const EMPTY = {
  slug: "",
  body: "",
  contact: "",
  link: "",
  score: 0,
  active: false,
  starts: "",
  category: "",
  marks: [],
  owner: "",
  labels: [],
  meta: null,
  place: { lon: 0, lat: 0 },
} satisfies Update;
const EMPTY_FILES = { cover: "", documents: [] } satisfies Update;

interface Step {
  error: string;
  returned: Values | null;
  read: Values;
  stored: Values;
}

describe("optional values: set, keep, clear and set again on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let superuser: PocketBase;
  let owner: string;
  let label: string;

  const newItem = async () => (await superuser.collection("items").create({ title: "item", state: "draft" })).id;

  /** A hook action's result and the write statements it logged, IDs and times replaced. */
  const run = async <T>(bundler: string, action: string, side: string, id = ""): Promise<{ body: T; statements: string[] }> => {
    const start = server.output().length;
    const response = await fetch(`${server.url}/api/pb-query-test/optional-values/${bundler}/${action}/${side}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, owner, label }),
    });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    await vi.waitFor(() => expect(server.output().slice(start)).toMatch(/ov_done.*\n/), { timeout: 10_000 });
    const lines = server.output().slice(start).split("\n");
    const logged = lines.map((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1] ?? "").filter((sql) => sql !== "");
    const at = (marker: string) => logged.findIndex((sql) => sql.includes(marker));
    return { body: JSON.parse(text) as T, statements: logged.slice(at("ov_start") + 1, at("ov_done")) };
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-optional-values-hooks-"));
    for (const bundler of BUNDLERS) await bundleHooks(join(hooksSource, "optional-values.ts"), bundler, join(bundleDir, `optional-values-${bundler}.js`));
    await copyFile(join(hooksSource, "optional-values-routes.pb.js"), join(bundleDir, "optional-values-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir, dev: true });
    superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    owner = (await superuser.collection("accounts").create({ email: "ann@example.test", password: "password123", passwordConfirm: "password123" })).id;
    label = (await superuser.collection("labels").create({ title: "label" })).id;
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  describe.each(BUNDLERS)("JSVM (%s)", (bundler) => {
    it.each([
      ["a loaded Record", "loaded"],
      ["an ID", "id"],
    ])(
      "update() of %s equals record.set() and app.save() at every step [api:field.omitted-key] [api:field.select-single.read] [api:field.select-single.set] [api:field.select-single.clear] [api:field.select-single.refused-empty]",
      async (_, target) => {
        const ids = { native: await newItem(), pbq: await newItem() };
        const step = async (name: string): Promise<Step> => {
          const native = await run<Step>(bundler, `${target}~${name}`, "native", ids.native);
          const pbq = await run<Step>(bundler, `${target}~${name}`, "pbq", ids.pbq);
          expect(pbq.body, name).toEqual(native.body);
          expect(pbq.statements.length, name).toBe(native.statements.length);
          if (pbq.body.error === "") expect(pbq.body.returned, name).toEqual(pbq.body.read);
          return pbq.body;
        };
        const full = { ...VALUES, owner, labels: [label] };

        expect((await step("set")).read).toEqual({ title: "item", state: "draft", ...full });
        expect((await step("omitted")).read).toEqual({ title: "omitted", state: "draft", ...full });
        expect((await step("undefined")).read).toEqual({ title: "undefined", state: "draft", ...full });
        expect((await step("only-undefined")).read).toEqual({ title: "undefined", state: "draft", ...full });
        const cleared = await step("clear");
        expect(cleared.read).toEqual({ title: "undefined", state: "draft", ...EMPTY });
        expect(cleared.stored).toMatchObject({ category: "", owner: "", starts: "", score: 0, title: "undefined" });
        const again = { title: "undefined", state: "draft", ...full, category: "event" };
        expect((await step("again")).read).toEqual(again);

        const empty = await step("required-empty");
        expect(empty.error).toContain("state: cannot be blank");
        expect(empty.read).toEqual(again);
        const unlisted = await step("unlisted");
        expect(unlisted.error).toContain("category: ");
        expect(unlisted.read).toEqual(again);
      },
    );

    it("create() with omitted, undefined and empty optional fields stores what native stores", async () => {
      interface Created {
        error: string;
        slugLength: number;
        stored: Values;
      }
      for (const how of ["omitted", "undefined", "empty"]) {
        const native = await run<Created>(bundler, `create~${how}`, "native");
        const pbq = await run<Created>(bundler, `create~${how}`, "pbq");
        expect(pbq.body, how).toEqual(native.body);
        expect(pbq.statements.length, how).toBe(native.statements.length);
        expect(pbq.body, how).toMatchObject({ error: "", stored: { category: "", state: "draft" } });
      }
    });

    it("keeps a key without a field as custom data of the Record, as native does [api:field.unknown-key]", async () => {
      interface Custom {
        error: string;
        custom: Values;
        again: Values;
        stored: Values;
      }
      const native = await run<Custom>(bundler, "unknown~key", "native", await newItem());
      const pbq = await run<Custom>(bundler, "unknown~key", "pbq", await newItem());
      const { slug: nativeSlug, ...nativeStored } = native.body.stored;
      const { slug, ...stored } = pbq.body.stored;
      expect([typeof slug, typeof nativeSlug]).toEqual(["string", "string"]);
      expect({ ...pbq.body, stored }).toEqual({ ...native.body, stored: nativeStored });
      expect(pbq.body).toMatchObject({ error: "", custom: { nickname: "n" }, again: {}, stored: { title: "custom" } });
      expect(Object.keys(pbq.body.custom)).toEqual(["nickname"]);
    });
  });

  it("SDK update() equals the native service at every step, files included [api:field.omitted-key] [api:field.select-single.read] [api:field.select-single.set] [api:field.select-single.clear]", async () => {
    const ids = { native: await newItem(), pbq: await newItem() };
    const records = createRecords(superuser);
    const picked = (record: object): Values => {
      const all = record as Values;
      const named = Object.fromEntries(["title", "state", ...Object.keys(EMPTY)].map((key) => [key, all[key]]));
      return { ...named, cover: all.cover === "" ? "" : "stored", documents: (all.documents as string[]).length };
    };
    const step = async (data: Update): Promise<Values> => {
      const native = await superuser.collection("items").update(ids.native, { ...data });
      const pbq = await records.update(ITEMS, ids.pbq, data);
      const read = await records.from(ITEMS).getOne(ids.pbq);
      expect(picked(pbq)).toEqual(picked(native));
      expect(picked(read)).toEqual(picked(pbq));
      expect(picked(await superuser.collection("items").getOne(ids.pbq))).toEqual(picked(pbq));
      return picked(pbq);
    };
    const file = () => new File(["text"], "a.txt", { type: "text/plain" });
    const full = { ...VALUES, owner, labels: [label] };
    const unset = Object.fromEntries([...Object.keys(EMPTY), ...Object.keys(EMPTY_FILES)].map((key) => [key, undefined])) as Update;

    expect(await step({ ...full, cover: file(), documents: [file(), file()] })).toEqual({ title: "item", state: "draft", ...full, cover: "stored", documents: 2 });
    const kept = { title: "kept", state: "draft", ...full, cover: "stored", documents: 2 };
    expect(await step({ title: "kept" })).toEqual(kept);
    expect(await step(unset)).toEqual(kept);
    expect(await step({ ...EMPTY, ...EMPTY_FILES })).toEqual({ title: "kept", state: "draft", ...EMPTY, cover: "", documents: 0 });
    expect(await step({ category: "guide" })).toMatchObject({ category: "guide", marks: [] });
  });

  it("SDK create() and update() reject an empty required select with the native error [api:field.select-single.refused-empty]", async () => {
    const errorOf = async (run: () => Promise<unknown>) => {
      const error: unknown = await run().then(() => null, (thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(ClientResponseError);
      const { status, response } = error as ClientResponseError;
      return { status, response };
    };
    const id = await newItem();
    const records = createRecords(superuser);
    const empty = "" as "draft";
    const native = await errorOf(() => superuser.collection("items").update(id, { state: "" }));
    expect(native.response).toMatchObject({ data: { state: { code: "validation_required" } } });
    expect(await errorOf(() => records.update(ITEMS, id, { state: empty }))).toEqual(native);
    expect(await errorOf(() => records.create(ITEMS, { title: "t", state: empty }))).toEqual(await errorOf(() => superuser.collection("items").create({ title: "t", state: "" })));
    expect((await superuser.collection("items").getOne(id)).state).toBe("draft");
  });
});
