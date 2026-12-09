import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collection, f, not, type RecordCondition } from "../../../packages/pb-query/src/index.js";
import { compileRecordQuery, path, via } from "../../../packages/pb-query/src/filter.js";
import { createRecords } from "../../../packages/pb-query/src/sdk.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

interface MemberRecord {
  id: string;
  nickname: string;
}

const TEAMS = collection("teams", "base", { id: f.text({ required: true }), title: f.text({ required: true }) });
const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }) });
const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  published: f.bool(),
  tags: f.select(["news", "guide", "release", "misc"], { multi: true }),
  author: f.relation<MemberRecord, "members">("members"),
  team: f.relation<{ id: string; title: string }, "teams">("teams"),
  editors: f.relation<MemberRecord, "members">("members", { multi: true }),
  created: f.autodate(),
});
const COMMENTS = collection("comments", "base", {
  id: f.text({ required: true }),
  post: f.relation<{ id: string }, "posts">("posts", { required: true }),
  message: f.text({ required: true }),
});

const KEYWORD_TITLE = `it's "quoted" && 50%_off \\ path || id != ''`;

describe("Record queries through the JS SDK on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let superuser: PocketBase;
  let guest: PocketBase;
  let ann: PocketBase;
  const ids: Record<string, string> = {};

  const idsOf = async (client: PocketBase, condition?: RecordCondition<"posts">): Promise<string[]> => {
    const base = createRecords(client).select(POSTS.id, POSTS.title).from(POSTS);
    const rows = await (condition ? base.where(condition) : base).fetchAll();
    return rows.map((row) => row.title).sort();
  };

  beforeAll(async () => {
    server = await startPocketBase();
    superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const team = await superuser.collection("teams").create({ title: "core" });
    for (const nickname of ["ann", "bob"]) {
      const member = await superuser
        .collection("members")
        .create({ email: `${nickname}@example.test`, password: "password123", passwordConfirm: "password123", nickname });
      ids[nickname] = member.id;
    }
    const posts = [
      { title: KEYWORD_TITLE, published: true, author: ids.ann, editors: [ids.ann, ids.bob], tags: ["news"], score: 10, team: team.id },
      { title: "a 50xxoff plain", published: true, author: ids.bob, score: 5 },
      { title: "draft by ann", published: false, author: ids.ann, score: 1 },
      { title: "draft by bob", published: false, author: ids.bob, score: 2, tags: ["guide", "misc"] },
    ];
    for (const post of posts) {
      const created = await superuser.collection("posts").create(post);
      ids[post.title] = created.id;
    }
    await superuser.collection("comments").create({ post: ids[KEYWORD_TITLE], message: "hello" });
    guest = new PocketBase(server.url);
    ann = new PocketBase(server.url);
    await ann.collection("members").authWithPassword("ann@example.test", "password123");
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("returns only the selected fields plus expand with native page info and a literal keyword match", async () => {
    const query = createRecords(superuser)
      .select(POSTS.id, POSTS.title)
      .from(POSTS)
      .where(POSTS.title.contains(`"quoted" && 50%_off \\ path || id != ''`))
      .expand(POSTS.author)
      .orderBy(POSTS.created.desc(), POSTS.id.asc());
    const page = await query.fetchPage(1, 20);
    expect(page.items).toHaveLength(1);
    expect(Object.keys(page.items[0]!).sort()).toEqual(["expand", "id", "title"]);
    expect(page.items[0]!.title).toBe(KEYWORD_TITLE);
    expect(page.items[0]!.expand?.author?.nickname).toBe("ann");

    const compiled = compileRecordQuery(query.query);
    const native = await superuser.collection("posts").getList(1, 20, {
      filter: superuser.filter(compiled.filter, compiled.params),
      sort: compiled.sort,
      fields: compiled.fields,
      expand: compiled.expand,
    });
    expect(page).toEqual(native);
  });

  it("treats LIKE wildcards and backslashes in keywords literally", async () => {
    expect(await idsOf(superuser, POSTS.title.contains("50%_off"))).toEqual([KEYWORD_TITLE]);
    expect(await idsOf(superuser, POSTS.title.contains("50_"))).toEqual([]);
    expect(await idsOf(superuser, POSTS.title.contains("\\"))).toEqual([KEYWORD_TITLE]);
    expect(await idsOf(superuser, POSTS.title.startsWith("draft"))).toEqual(["draft by ann", "draft by bob"]);
    expect(await idsOf(superuser, POSTS.title.endsWith("plain"))).toEqual(["a 50xxoff plain"]);
  });

  it("shows each role the rows its API rules allow", async () => {
    expect(await idsOf(guest)).toEqual([KEYWORD_TITLE, "a 50xxoff plain"].sort());
    expect(await idsOf(ann)).toEqual([KEYWORD_TITLE, "a 50xxoff plain", "draft by ann"].sort());
    expect(await idsOf(superuser)).toEqual([KEYWORD_TITLE, "a 50xxoff plain", "draft by ann", "draft by bob"].sort());
  });

  it("omits expanded relations the API rules hide", async () => {
    const rows = await createRecords(guest).select(POSTS.id).from(POSTS).where(POSTS.title.eq(KEYWORD_TITLE)).expand(POSTS.author).fetchAll();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.expand?.author).toBeUndefined();
  });

  it("matches no rows for in([]) and all rows for notIn([])", async () => {
    expect(await idsOf(superuser, POSTS.title.in([]))).toEqual([]);
    expect(await idsOf(superuser, POSTS.title.notIn([]))).toHaveLength(4);
    expect(await idsOf(superuser, not(POSTS.title.in([])))).toHaveLength(4);
    expect(await idsOf(superuser, POSTS.title.in(["draft by ann", "draft by bob"]))).toEqual(["draft by ann", "draft by bob"]);
  });

  it("returns the complement set for not()", async () => {
    const all = await idsOf(superuser);
    const conditions: RecordCondition<"posts">[] = [
      POSTS.score.gte(5).and(POSTS.published.eq(true)),
      POSTS.tags.any().eq("misc").or(POSTS.title.contains("ann")),
      POSTS.editors.all().ne(ids.bob!),
      POSTS.editors.any().eq(ids.ann!),
      POSTS.tags.isEmpty(),
    ];
    for (const condition of conditions) {
      const matched = await idsOf(superuser, condition);
      const rest = await idsOf(superuser, not(condition));
      expect([...matched, ...rest].sort()).toEqual(all);
    }
  });

  it("asserts emptiness, multi-value, relation path and back-relation semantics", async () => {
    expect(await idsOf(superuser, POSTS.tags.isEmpty())).toEqual(["a 50xxoff plain", "draft by ann"]);
    expect(await idsOf(superuser, POSTS.team.isEmpty())).toEqual(["a 50xxoff plain", "draft by ann", "draft by bob"]);
    expect(await idsOf(superuser, POSTS.tags.any().eq("guide"))).toEqual(["draft by bob"]);
    expect(await idsOf(superuser, POSTS.tags.all().eq("news").and(POSTS.tags.isNotEmpty()))).toEqual([KEYWORD_TITLE]);
    expect(await idsOf(superuser, path(POSTS.author, MEMBERS.nickname).eq("ann"))).toEqual([KEYWORD_TITLE, "draft by ann"].sort());
    expect(await idsOf(superuser, path(POSTS.team, TEAMS.title).eq("core"))).toEqual([KEYWORD_TITLE]);
    expect(await idsOf(superuser, via(COMMENTS.post, COMMENTS.message).any().eq("hello"))).toEqual([KEYWORD_TITLE]);
  });

  it("narrows expanded records with expand select", async () => {
    const row = await createRecords(superuser)
      .select(POSTS.id)
      .from(POSTS)
      .where(POSTS.title.eq(KEYWORD_TITLE))
      .expand(POSTS.editors, { select: [MEMBERS.nickname] })
      .fetchOne();
    expect(row).toEqual({ id: ids[KEYWORD_TITLE], expand: { editors: [{ nickname: "ann" }, { nickname: "bob" }] } });
  });

  it("enforces fetchFirst and fetchOne contracts", async () => {
    expect(await createRecords(superuser).select(POSTS.title).from(POSTS).where(POSTS.title.eq("none")).fetchFirst()).toBeNull();
    await expect(createRecords(superuser).from(POSTS).where(POSTS.title.eq("none")).fetchOne()).rejects.toThrow("no posts record");
    await expect(createRecords(superuser).from(POSTS).fetchOne()).rejects.toThrow("more than one");
  });
});
