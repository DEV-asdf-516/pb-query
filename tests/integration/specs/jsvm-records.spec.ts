import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collection, f } from "../../../packages/pb-query/src/index.js";
import { path } from "../../../packages/pb-query/src/filter.js";
import { createRecords } from "../../../packages/pb-query/src/sdk.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

interface MemberRecord {
  id: string;
  nickname: string;
}

const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }) });
const TEAMS = collection("teams", "base", { id: f.text({ required: true }), title: f.text({ required: true }) });
const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  published: f.bool(),
  tags: f.select(["news", "guide", "release", "misc"], { multi: true }),
  author: f.relation<MemberRecord, "members">("members"),
  editors: f.relation<MemberRecord, "members">("members", { multi: true }),
  meta: f.json(),
  location: f.geoPoint(),
  created: f.autodate(),
});
const COMMENTS = collection("comments", "base", {
  id: f.text({ required: true }),
  post: f.relation<{ id: string }, "posts">("posts", { required: true }),
  message: f.text({ required: true }),
});

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;

describe("Record queries through pb-query/jsvm bundles on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let superuser: PocketBase;
  let guest: PocketBase;
  let bundleDir: string;

  const route = async (bundler: string, name: string): Promise<unknown> => {
    const response = await fetch(`${server.url}/api/pb-query-test/jsvm-records/${bundler}/${name}`);
    expect(response.status).toBe(200);
    return response.json();
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-hooks-"));
    for (const bundler of BUNDLERS) {
      await bundleHooks(join(hooksSource, "records.ts"), bundler, join(bundleDir, `records-${bundler}.js`));
    }
    await copyFile(join(hooksSource, "records-routes.pb.js"), join(bundleDir, "records-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });

    superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    guest = new PocketBase(server.url);
    const ids: Record<string, string> = {};
    for (const nickname of ["ann", "bob"]) {
      const member = await superuser
        .collection("members")
        .create({ email: `${nickname}@example.test`, password: "password123", passwordConfirm: "password123", nickname });
      ids[nickname] = member.id;
    }
    await superuser.collection("teams").create({ title: "core", members: [ids.ann, ids.bob] });
    const posts = [
      {
        title: `it's "quoted" && 50%_off \\ path`,
        published: true,
        author: ids.ann,
        editors: [ids.ann, ids.bob],
        tags: ["news"],
        score: 10.5,
        meta: { views: 3 },
        location: { lon: 1.5, lat: 2.5 },
      },
      { title: "a 50xxoff plain", published: true, author: ids.bob, score: 5 },
      { title: "draft by ann", published: false, author: ids.ann, score: 1 },
      { title: "draft by bob", published: false, author: ids.bob, score: 2, tags: ["guide", "misc"], editors: [ids.bob] },
    ];
    const created: string[] = [];
    for (const post of posts) created.push((await superuser.collection("posts").create(post)).id);
    await superuser.collection("comments").create({ post: created[0], message: "hello" });
    await superuser.collection("comments").create({ post: created[2], message: "draft note" });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("bundles contain no Node built-in, codegen or ESLint module", async () => {
    for (const bundler of BUNDLERS) {
      const code = await readFile(join(bundleDir, `records-${bundler}.js`), "utf8");
      expect(code).not.toMatch(/require\(["']node:|from ["']node:/);
      expect(code).not.toMatch(/codegen|generateSchemaModule|eslint/);
    }
  });

  describe.each(BUNDLERS)("%s bundle", (bundler) => {
    it("fetchPage returns the superuser SDK items with expand and -1 totals", async () => {
      const sdk = await createRecords(superuser)
        .select(POSTS.id, POSTS.title, POSTS.tags, POSTS.editors, POSTS.meta, POSTS.location)
        .from(POSTS)
        .where(POSTS.title.contains("50%_off"))
        .expand(POSTS.author)
        .orderBy(POSTS.created.desc(), POSTS.id.asc())
        .fetchPage(1, 20);
      expect(sdk.items).toHaveLength(1);
      expect(await route(bundler, "page")).toEqual({ page: 1, perPage: 20, totalItems: -1, totalPages: -1, items: sdk.items });

      const second = await createRecords(superuser).select(POSTS.id, POSTS.title).from(POSTS).orderBy(POSTS.title.asc()).fetchPage(2, 2);
      expect(await route(bundler, "page2")).toEqual({ page: 2, perPage: 2, totalItems: -1, totalPages: -1, items: second.items });
    });

    it("fetchAll ignores API rules and matches superuser SDK rows including multi values and narrowed expand", async () => {
      const query = (client: PocketBase) =>
        createRecords(client)
          .select(POSTS.id, POSTS.title, POSTS.score, POSTS.published, POSTS.tags, POSTS.editors)
          .from(POSTS)
          .expand(POSTS.editors, { select: [MEMBERS.nickname] })
          .orderBy(POSTS.title.asc())
          .fetchAll();
      const rows = await route(bundler, "all");
      expect(rows).toEqual(await query(superuser));
      expect(rows).toHaveLength(4);
      expect(await query(guest)).toHaveLength(2);
    });

    it("builds full records and nested expands like the SDK", async () => {
      expect(await route(bundler, "teams")).toEqual(await createRecords(superuser).from(TEAMS).fetchAll());
      const nested = await createRecords(superuser)
        .select(COMMENTS.id, COMMENTS.message)
        .from(COMMENTS)
        .expand(path(COMMENTS.post, POSTS.author))
        .fetchAll();
      expect(await route(bundler, "nested")).toEqual(nested);
    });

    it("keeps the fetchFirst and fetchOne contracts", async () => {
      expect(await route(bundler, "first-none")).toEqual({ first: null });
      expect(await route(bundler, "one-none")).toEqual({ error: "NoRowsError" });
      expect(await route(bundler, "one-many")).toEqual({ error: "TooManyRowsError" });
    });
  });
});
