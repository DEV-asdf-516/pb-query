import PocketBase, { ClientResponseError } from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PbQueryError, collection, f } from "../../../packages/pb-query/src/index.js";
import { createRecords } from "../../../packages/pb-query/src/sdk.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }) });
const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  author: f.relation<{ id: string; nickname: string }, "members">("members"),
});
const NOTES = collection("sdk_notes", "base", {
  id: f.text({ required: true }),
  body: f.text({ required: true }),
  audit: f.text(),
});

describe("D6/D7: SDK getOne, skipTotal and request-only fields on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let superuser: PocketBase;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    server = await startPocketBase();
    superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "sdk_notes",
      type: "base",
      fields: [
        { name: "body", type: "text", required: true },
        { name: "audit", type: "text" },
      ],
    });
    const ann = await superuser
      .collection("members")
      .create({ email: "ann@example.test", password: "password123", passwordConfirm: "password123", nickname: "ann" });
    ids.ann = ann.id;
    for (const [title, score] of [
      ["first", 1],
      ["second", 2],
      ["third", 3],
    ] as const) {
      ids[title] = (await superuser.collection("posts").create({ title, score, author: ann.id, published: true })).id;
    }
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("getOne returns the selected fields and the expanded relation of one record", async () => {
    const post = await createRecords(superuser).select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author, { select: [MEMBERS.nickname] }).getOne(ids.first as string);
    expect(post).toEqual({ id: ids.first, title: "first", expand: { author: { nickname: "ann" } } });
    const full = await createRecords(superuser).from(POSTS).getOne(ids.second as string);
    expect(full).toMatchObject({ id: ids.second, title: "second", score: 2, collectionName: "posts" });
  });

  it("getOne of a missing id rejects with the SDK's 404 error, and a filtered query is rejected", async () => {
    const error = await createRecords(superuser).from(POSTS).getOne("missing0000000a").catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ClientResponseError);
    expect((error as ClientResponseError).status).toBe(404);
    expect(() => createRecords(superuser).from(POSTS).where(POSTS.score.gt(1)).getOne(ids.first as string)).toThrow(PbQueryError);
  });

  it("fetchPage passes skipTotal and returns the SDK totals as received", async () => {
    const query = createRecords(superuser).select(POSTS.id).from(POSTS).where(POSTS.author.eq(ids.ann as string));
    const skipped = await query.fetchPage(1, 2, { skipTotal: true });
    expect(skipped).toMatchObject({ page: 1, perPage: 2, totalItems: -1, totalPages: -1 });
    expect(skipped.items).toHaveLength(2);
    const counted = await query.fetchPage(1, 2, { skipTotal: false });
    expect(counted).toMatchObject({ totalItems: 3, totalPages: 2 });
    expect(await query.fetchPage(1, 2)).toMatchObject({ totalItems: 3, totalPages: 2 });
  });

  it("sends request-only extra fields that hooks read without storing them as fields, and rejects colliding keys", async () => {
    const records = createRecords(superuser);
    const created = await records.create(NOTES, { body: "hello" }, { extra: { reason: "import" } });
    expect(created).toMatchObject({ body: "hello", audit: "reason:import" });
    expect(created).not.toHaveProperty("reason");
    const updated = await records.update(NOTES, created.id, { body: "edited" }, { extra: { reason: "fix" } });
    expect(updated).toMatchObject({ body: "edited", audit: "reason:fix" });
    const plain = await records.update(NOTES, created.id, { body: "again" });
    expect(plain).toMatchObject({ body: "again", audit: "reason:fix" });
    expect(() => records.update(NOTES, created.id, {}, { extra: { audit: "forged" } as never })).toThrow(PbQueryError);
    expect((await superuser.collection("sdk_notes").getOne(created.id)).audit).toBe("reason:fix");
  });
});
