import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";
import { collection, f } from "../../../packages/pb-query/src/index.js";
import { via } from "../../../packages/pb-query/src/filter.js";
import { createRecords } from "../../../packages/pb-query/src/sdk.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

const AUTHORS = collection("br_authors", "base", { id: f.text({ required: true }), name: f.text({ required: true }) });
const BOOKS = collection("br_books", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  author: f.relation<{ id: string; name: string }, "br_authors">("br_authors"),
});
const PROFILES = collection("br_profiles", "base", {
  id: f.text({ required: true }),
  bio: f.text(),
  author: f.relation<{ id: string; name: string }, "br_authors", { readonly unique: true }>("br_authors", { unique: true }),
});

type Row = { name: string; expand?: { br_books_via_author?: { title: string }[]; br_profiles_via_author?: { bio: string } } };

describe("D11: back-relation expand via(relation) on PocketBase 0.40.6 (SDK and JSVM)", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let superuser: PocketBase;
  let guest: PocketBase;

  const query = (client: PocketBase) =>
    createRecords(client)
      .select(AUTHORS.name)
      .from(AUTHORS)
      .expand(via(BOOKS.author), { select: [BOOKS.title] })
      .expand(via(PROFILES.author), { select: [PROFILES.bio] })
      .orderBy(AUTHORS.name.asc());

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-back-relation-hooks-"));
    await bundleHooks(join(hooksSource, "back-relation-expand.ts"), "esbuild", join(bundleDir, "back-relation-expand.js"));
    await copyFile(join(hooksSource, "back-relation-expand-routes.pb.js"), join(bundleDir, "back-relation-expand-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });
    superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    guest = new PocketBase(server.url);

    const authors = await superuser.collections.create({
      name: "br_authors",
      type: "base",
      listRule: "",
      viewRule: "",
      fields: [{ name: "name", type: "text", required: true }],
    });
    await superuser.collections.create({
      name: "br_books",
      type: "base",
      listRule: "",
      viewRule: "",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "author", type: "relation", collectionId: authors.id, maxSelect: 1 },
      ],
    });
    // Superuser-only list rule: guests never see profiles, so their back-relation key is absent.
    await superuser.collections.create({
      name: "br_profiles",
      type: "base",
      fields: [
        { name: "bio", type: "text" },
        { name: "author", type: "relation", collectionId: authors.id, maxSelect: 1 },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_br_profiles_author ON br_profiles (author)"],
    });
    const ann = await superuser.collection("br_authors").create({ name: "ann" });
    await superuser.collection("br_authors").create({ name: "bob" });
    for (const title of ["a1", "a2"]) await superuser.collection("br_books").create({ title, author: ann.id });
    await superuser.collection("br_profiles").create({ bio: "ann's bio", author: ann.id });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("types the non-unique key as an optional array and the unique key as an optional record", async () => {
    const rows = await query(superuser).fetchAll();
    expectTypeOf(rows).toEqualTypeOf<
      { name: string; expand?: { br_books_via_author?: { title: string }[]; br_profiles_via_author?: { bio: string } } }[]
    >();
  });

  it("SDK superuser: array for the non-unique back-relation, a record for the unique one, absent when empty", async () => {
    const rows = (await query(superuser).fetchAll()) as Row[];
    expect(rows[0]).toEqual({
      name: "ann",
      expand: { br_books_via_author: [{ title: "a1" }, { title: "a2" }], br_profiles_via_author: { bio: "ann's bio" } },
    });
    expect(rows[1]?.expand?.br_books_via_author).toBeUndefined();
    expect(rows[1]?.expand?.br_profiles_via_author).toBeUndefined();
  });

  it("SDK guest: the back-relation hidden by the source list rule is absent", async () => {
    const rows = (await query(guest).fetchAll()) as Row[];
    expect(rows[0]?.expand?.br_books_via_author).toEqual([{ title: "a1" }, { title: "a2" }]);
    expect(rows[0]?.expand).not.toHaveProperty("br_profiles_via_author");
  });

  it("JSVM: the plain conversion keeps the array, the single record and the absent key", async () => {
    const response = await fetch(`${server.url}/api/pb-query-test/back-relation`);
    expect(response.status).toBe(200);
    const rows = (await response.json()) as Row[];
    expect(rows).toEqual([
      { name: "ann", expand: { br_books_via_author: [{ title: "a1" }, { title: "a2" }], br_profiles_via_author: { bio: "ann's bio" } } },
      { name: "bob", expand: {} },
    ]);
  });
});
