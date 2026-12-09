// Representative reference-project query shapes, rebuilt on the virtual schema through the public pb-query API.
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, collection, f } from "../../../packages/pb-query/src/index.js";
import { via } from "../../../packages/pb-query/src/filter.js";
import { createRecords } from "../../../packages/pb-query/src/sdk.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const fixtures = fileURLToPath(new URL("./reference-usage/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;

interface MemberRecord {
  id: string;
  nickname: string;
}

const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }) });
const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  published: f.bool(),
  author: f.relation<MemberRecord, "members">("members"),
  created: f.autodate(),
});
const COMMENTS = collection("comments", "base", {
  id: f.text({ required: true }),
  post: f.relation<{ id: string }, "posts">("posts", { required: true }),
  message: f.text({ required: true }),
});

describe("reference query shapes on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let superuser: PocketBase;

  const route = async (bundler: string, name: string, arg = "-"): Promise<unknown> => {
    const response = await fetch(`${server.url}/api/pb-query-test/reference/${bundler}/${name}/${encodeURIComponent(arg)}`);
    expect(response.status).toBe(200);
    return response.json();
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-reference-hooks-"));
    for (const bundler of BUNDLERS) await bundleHooks(join(fixtures, "hooks.js"), bundler, join(bundleDir, `reference-${bundler}.js`));
    await copyFile(join(fixtures, "routes.pb.js"), join(bundleDir, "reference-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });

    superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const ids: Record<string, string> = {};
    for (const [nickname, level] of [
      ["ann", 30],
      ["bob", 20],
      ["cat", 40],
    ] as const) {
      const member = await superuser
        .collection("members")
        .create({ email: `${nickname}@example.test`, password: "password123", passwordConfirm: "password123", nickname, level });
      ids[nickname] = member.id;
    }
    const posts = [
      { title: "alpha release notes", author: ids.ann, score: 10, published: true },
      { title: "beta guide", author: ids.ann, score: 2, published: false },
      { title: "gamma release", author: ids.bob, score: 5, published: true },
      { title: "delta notes", author: ids.bob, score: 7, published: true },
    ];
    for (const post of posts) {
      const created = await superuser.collection("posts").create(post);
      ids[post.title] = created.id;
    }
    await superuser.collection("comments").create({ post: ids["gamma release"], message: "needs review" });
    await superuser.collection("comments").create({ post: ids["delta notes"], message: "looks good" });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("lists a filtered page with expand through the SDK", async () => {
    const page = await createRecords(superuser)
      .select(POSTS.id, POSTS.title)
      .from(POSTS)
      .where(and(POSTS.published.eq(true), POSTS.score.gte(5)))
      .expand(POSTS.author, { select: [MEMBERS.nickname] })
      .orderBy(POSTS.score.desc())
      .fetchPage(1, 2);
    expect({ page: page.page, perPage: page.perPage, totalItems: page.totalItems, totalPages: page.totalPages }).toEqual({
      page: 1,
      perPage: 2,
      totalItems: 3,
      totalPages: 2,
    });
    expect(page.items.map((item) => [item.title, item.expand?.author?.nickname])).toEqual([
      ["alpha release notes", "ann"],
      ["delta notes", "bob"],
    ]);
  });

  it("looks up records through a back-relation", async () => {
    const rows = await createRecords(superuser)
      .select(POSTS.title)
      .from(POSTS)
      .where(via(COMMENTS.post, COMMENTS.message).any().contains("review"))
      .fetchAll();
    expect(rows).toEqual([{ title: "gamma release" }]);
  });

  describe.each(BUNDLERS)("%s bundle", (bundler) => {
    it("pages a joined dbx list", async () => {
      expect(await route(bundler, "joined-page")).toEqual([
        { name: "ann", title: "beta guide" },
        { name: "bob", title: "delta notes" },
      ]);
    });

    it("limits a union", async () => {
      const rows = (await route(bundler, "union-limit")) as { label: string }[];
      expect(rows).toHaveLength(3);
      const all = ["alpha release notes", "gamma release", "delta notes", "ann", "bob", "cat"];
      for (const row of rows) expect(all).toContain(row.label);
    });

    it("filters with an FTS-style raw condition whose search text is bound", async () => {
      expect(await route(bundler, "fts", "release")).toEqual([{ title: "alpha release notes" }, { title: "gamma release" }]);
      expect(await route(bundler, "fts", "notes")).toEqual([{ title: "alpha release notes" }, { title: "delta notes" }]);
    });

    it("inserts many rows with one guarded insert", async () => {
      expect(await route(bundler, "bulk-insert", `bulk-${bundler}`)).toEqual([
        { title: `bulk-${bundler}-1` },
        { title: `bulk-${bundler}-2` },
        { title: `bulk-${bundler}-3` },
      ]);
      expect(await route(bundler, "total")).toEqual({ n: 4 });
    });
  });
});
