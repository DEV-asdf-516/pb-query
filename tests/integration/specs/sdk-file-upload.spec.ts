import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import PocketBase, { ClientResponseError } from "pocketbase";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { collection, f } from "../../../packages/pb-query/src/index.js";
import { createRecords, type SdkCreateOf, type SdkUpdateOf } from "../../../packages/pb-query/src/sdk.js";
import pinned from "../pocketbase.json" with { type: "json" };
import { SUPERUSER, startPocketBase } from "../support/server.js";

function installedVersion(name: string): string {
  let dir = dirname(createRequire(import.meta.url).resolve(name));
  for (;;) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      const { name: found, version } = JSON.parse(readFileSync(manifest, "utf8")) as { name?: string; version: string };
      if (found === name) return version;
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`no package.json for ${name}`);
    dir = parent;
  }
}
const SDK_VERSION = installedVersion("pocketbase");

const PNG_1X1 = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const EVERY_BYTE = Uint8Array.from({ length: 256 }, (_, i) => i);

const NAME = "sdk_uploads";
const UPLOADS = collection(NAME, "base", {
  id: f.text({ required: true }),
  label: f.text(),
  flag: f.bool(),
  data: f.json(),
  cover: f.file(),
  gallery: f.file({ multi: true }),
  proof: f.file({ required: true }),
});

type Create = SdkCreateOf<typeof UPLOADS>;
type Update = SdkUpdateOf<typeof UPLOADS>;
interface Saved {
  id: string;
  label: string;
  flag: boolean;
  data: unknown;
  cover: string;
  gallery: string[];
  proof: string;
}
interface Way {
  create(data: Create): Promise<Saved>;
  update(id: string, data: Update): Promise<Saved>;
}

// PocketBase stores an upload as <base>_<10 random chars><ext>; dropping the suffix gives the original name. A nameless
// Blob arrives as "blob" and gets the extension of its detected content type ("blob.txt" for these text payloads).
const original = (stored: string) => stored.replace(/_[a-zA-Z0-9]{10}(\.[^.]*)?$/, "$1");
const text = (name: string, content: string) => new File([content], name, { type: "text/plain" });

describe(`SDK file uploads through pb-query and the native SDK on PocketBase ${pinned.version} with JS SDK ${SDK_VERSION}`, () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let superuser: PocketBase;
  let ways: { pbQuery: Way; native: Way };
  const created: string[] = [];

  const track = async (saved: Promise<Saved>) => {
    const record = await saved;
    created.push(record.id);
    return record;
  };
  const url = (id: string, name: string) => superuser.files.getURL({ collectionName: NAME, id }, name);
  const download = async (id: string, name: string) => {
    const response = await fetch(url(id, name));
    expect(response.status, `${name} is served`).toBe(200);
    return new Uint8Array(await response.arrayBuffer());
  };
  const served = async (id: string, name: string) => (await fetch(url(id, name))).status;
  // What a record holds: non-file values, original file names and the bytes each stored name downloads to.
  const view = async (record: Saved) => ({
    label: record.label,
    flag: record.flag,
    data: record.data,
    cover: record.cover === "" ? "" : original(record.cover),
    gallery: record.gallery.map(original),
    proof: record.proof === "" ? "" : original(record.proof),
    bytes: await Promise.all(
      [record.cover, ...record.gallery, record.proof].filter((name) => name !== "").map(async (name) => new TextDecoder().decode(await download(record.id, name))),
    ),
  });
  const reread = async (id: string) => view(await superuser.collection(NAME).getOne<Saved>(id));

  // Runs the same steps through pb-query and the native SDK, checks that response and re-read agree, and returns both views.
  async function compare(steps: (way: Way) => Promise<Saved>) {
    const views = [];
    for (const way of [ways.pbQuery, ways.native]) {
      const record = await steps(way);
      const shown = await view(record);
      expect(await reread(record.id)).toEqual(shown);
      views.push(shown);
    }
    const [pbQuery, native] = views;
    expect(pbQuery).toEqual(native);
    return pbQuery!;
  }

  async function rejection(promise: Promise<unknown>) {
    const error = await promise.then(
      () => undefined,
      (reason: unknown) => reason,
    );
    if (!(error instanceof ClientResponseError)) throw new Error(`expected a ClientResponseError, got ${String(error)}`);
    return { status: error.status, response: error.response };
  }

  beforeAll(async () => {
    server = await startPocketBase();
    superuser = new PocketBase(server.url);
    superuser.autoCancellation(false);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: NAME,
      type: "base",
      fields: [
        { name: "label", type: "text" },
        { name: "flag", type: "bool" },
        { name: "data", type: "json" },
        { name: "cover", type: "file", maxSelect: 1 },
        { name: "gallery", type: "file", maxSelect: 3 },
        { name: "proof", type: "file", maxSelect: 1, required: true },
      ],
    });
    const records = createRecords(superuser);
    ways = {
      pbQuery: { create: (data) => track(records.create(UPLOADS, data)), update: (id, data) => records.update(UPLOADS, id, data) },
      native: {
        create: (data) => track(superuser.collection(NAME).create<Saved>(data)),
        update: (id, data) => superuser.collection(NAME).update<Saved>(id, data),
      },
    };
  });

  afterEach(async () => {
    for (const id of created.splice(0)) await superuser.collection(NAME).delete(id);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("runs on the recorded PocketBase and JS SDK versions", () => {
    expect(pinned.version).toBe("0.40.6");
    expect(SDK_VERSION).toBe("0.29.0");
  });

  it("uploads a single File or Blob on create and replaces it on update", async () => {
    const createdView = await compare((way) => way.create({ cover: text("cover.txt", "cover one"), proof: new Blob(["proof one"]) }));
    expect(createdView).toMatchObject({ cover: "cover.txt", gallery: [], proof: "blob.txt", bytes: ["cover one", "proof one"] });

    const replaced: Saved[] = [];
    const updatedView = await compare(async (way) => {
      const record = await way.create({ cover: text("cover.txt", "cover one"), proof: text("proof.txt", "proof one") });
      replaced.push(record);
      return way.update(record.id, { cover: new Blob(["cover two"]), proof: text("proof.txt", "proof two") });
    });
    expect(updatedView).toMatchObject({ cover: "blob.txt", proof: "proof.txt", bytes: ["cover two", "proof two"] });
    for (const old of replaced) {
      const fresh = await superuser.collection(NAME).getOne<Saved>(old.id);
      expect(fresh.cover.startsWith("blob_")).toBe(true);
      expect(await served(old.id, old.cover)).toBe(404);
      expect(await served(old.id, old.proof)).toBe(404);
    }
  });

  it("uploads several files to a multi field on create and replaces them on update", async () => {
    const createdView = await compare((way) =>
      way.create({ gallery: [text("one.txt", "1"), new Blob(["2"]), text("three.txt", "3")], proof: text("proof.txt", "p") }),
    );
    expect(createdView).toMatchObject({ gallery: ["one.txt", "blob.txt", "three.txt"], bytes: ["1", "2", "3", "p"] });

    const replaced: Saved[] = [];
    const updatedView = await compare(async (way) => {
      const record = await way.create({ gallery: [text("one.txt", "1"), text("two.txt", "2")], proof: text("proof.txt", "p") });
      replaced.push(record);
      return way.update(record.id, { gallery: [text("four.txt", "4"), new Blob(["5"])] });
    });
    expect(updatedView).toMatchObject({ gallery: ["four.txt", "blob.txt"], bytes: ["4", "5", "p"] });
    for (const old of replaced) for (const name of old.gallery) expect(await served(old.id, name)).toBe(404);
  });

  it("keeps exactly the listed names on a names-only update", async () => {
    const kept: { record: Saved; result: Saved }[] = [];
    const updatedView = await compare(async (way) => {
      const record = await way.create({ gallery: [text("one.txt", "1"), text("two.txt", "2"), text("three.txt", "3")], proof: text("proof.txt", "p") });
      const result = await way.update(record.id, { gallery: [record.gallery[2]!, record.gallery[0]!] });
      kept.push({ record, result });
      return result;
    });
    expect(updatedView.gallery).toEqual(["three.txt", "one.txt"]);
    for (const { record, result } of kept) {
      expect(result.gallery).toEqual([record.gallery[2], record.gallery[0]]);
      expect(await served(record.id, record.gallery[1]!)).toBe(404);
    }
  });

  it("keeps listed existing names before new uploads in a mixed array", async () => {
    const kept: { record: Saved; result: Saved }[] = [];
    const updatedView = await compare(async (way) => {
      const record = await way.create({ gallery: [text("one.txt", "1"), text("two.txt", "2")], proof: text("proof.txt", "p") });
      const result = await way.update(record.id, { gallery: [text("new.txt", "n"), record.gallery[1]!, new Blob(["b"])] });
      kept.push({ record, result });
      return result;
    });
    expect(updatedView).toMatchObject({ gallery: ["two.txt", "new.txt", "blob.txt"], bytes: ["2", "n", "b", "p"] });
    for (const { record, result } of kept) {
      expect(result.gallery[0]).toBe(record.gallery[1]);
      expect(await served(record.id, record.gallery[0]!)).toBe(404);
    }
  });

  it('clears files with "" and [], and keeps them when the update omits the field', async () => {
    const cleared: Saved[] = [];
    const clearedView = await compare(async (way) => {
      const record = await way.create({ cover: text("cover.txt", "c"), gallery: [text("one.txt", "1")], proof: text("proof.txt", "p") });
      cleared.push(record);
      return way.update(record.id, { cover: "", gallery: [] });
    });
    expect(clearedView).toMatchObject({ cover: "", gallery: [], proof: "proof.txt", bytes: ["p"] });
    for (const old of cleared) {
      expect(await served(old.id, old.cover)).toBe(404);
      expect(await served(old.id, old.gallery[0]!)).toBe(404);
    }

    const keptNames: { record: Saved; result: Saved }[] = [];
    const omittedView = await compare(async (way) => {
      const record = await way.create({ cover: text("cover.txt", "c"), gallery: [text("one.txt", "1")], proof: text("proof.txt", "p") });
      const result = await way.update(record.id, { label: "renamed" });
      keptNames.push({ record, result });
      return result;
    });
    expect(omittedView).toMatchObject({ label: "renamed", cover: "cover.txt", gallery: ["one.txt"], bytes: ["c", "1", "p"] });
    for (const { record, result } of keptNames) expect([result.cover, result.gallery, result.proof]).toEqual([record.cover, record.gallery, record.proof]);
  });

  it("sends text, bool and JSON values unchanged together with files", async () => {
    const object = { views: 3, tags: ["a", "b"], nested: { ok: true, none: null } };
    const array = [1, "two", { three: 3 }, [4]];
    const createdView = await compare((way) => way.create({ label: "héllo, 世界", flag: true, data: object, cover: text("cover.txt", "c"), proof: text("proof.txt", "p") }));
    expect(createdView).toMatchObject({ label: "héllo, 世界", flag: true, data: object });

    const updatedView = await compare(async (way) => {
      const record = await way.create({ label: "before", flag: true, data: object, proof: text("proof.txt", "p") });
      return way.update(record.id, { label: "after", flag: false, data: array, gallery: [new Blob(["g"])] });
    });
    expect(updatedView).toMatchObject({ label: "after", flag: false, data: array, gallery: ["blob.txt"], bytes: ["g", "p"] });
  });

  it("stores binary File and Blob uploads byte for byte", async () => {
    const records: Saved[] = [];
    const createdView = await compare(async (way) => {
      const record = await way.create({
        cover: new File([PNG_1X1], "jacket.png", { type: "image/png" }),
        gallery: [new File([EVERY_BYTE], "bytes.bin", { type: "application/octet-stream" })],
        proof: new Blob([EVERY_BYTE]),
      });
      records.push(record);
      return record;
    });
    expect(createdView).toMatchObject({ cover: "jacket.png", gallery: ["bytes.bin"] });
    for (const record of records) {
      expect(await download(record.id, record.cover)).toEqual(PNG_1X1);
      expect(await download(record.id, record.gallery[0]!)).toEqual(EVERY_BYTE);
      expect(await download(record.id, record.proof)).toEqual(EVERY_BYTE);
    }
  });

  it("rejects a missing required file and too many files with the same error as the native SDK", async () => {
    const withoutProof = { label: "no proof", cover: text("cover.txt", "c") };
    // @ts-expect-error proof is a required file field
    const missingPbQuery = await rejection(createRecords(superuser).create(UPLOADS, withoutProof));
    const missingNative = await rejection(superuser.collection(NAME).create(withoutProof));
    expect(missingPbQuery).toEqual(missingNative);
    expect(missingPbQuery.status).toBe(400);
    expect(missingPbQuery.response).toMatchObject({ data: { proof: { code: "validation_required" } } });

    const tooMany: Create = { gallery: ["1", "2", "3", "4"].map((n) => text(`file${n}.txt`, n)), proof: text("proof.txt", "p") };
    const tooManyPbQuery = await rejection(createRecords(superuser).create(UPLOADS, tooMany));
    const tooManyNative = await rejection(superuser.collection(NAME).create(tooMany));
    expect(tooManyPbQuery).toEqual(tooManyNative);
    expect(tooManyPbQuery.status).toBe(400);
    expect(tooManyPbQuery.response).toMatchObject({ data: { gallery: { code: "validation_too_many_files" } } });
    expect(await superuser.collection(NAME).getFullList()).toEqual([]);
  });
});
