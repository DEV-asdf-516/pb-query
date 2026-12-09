// Record API queries from a browser or Node client. `pb` is your PocketBase JS SDK instance (new PocketBase(url)).
import { and } from "pb-query";
import { via } from "pb-query/filter";
import { createRecords, type SdkClient } from "pb-query/sdk";
import { COMMENTS, MEMBERS, POSTS } from "../generated/schema.js";

export async function latestPosts(pb: SdkClient, keyword: string | undefined, page: number) {
  const records = createRecords(pb);
  // `undefined` operands are dropped, so an absent keyword means no filter on the title.
  const page1 = await records
    .select(POSTS.id, POSTS.title, POSTS.tags)
    .from(POSTS)
    .where(and(POSTS.published.eq(true), keyword === undefined ? undefined : POSTS.title.contains(keyword)))
    .expand(POSTS.author, { select: [MEMBERS.nickname] })
    .orderBy(POSTS.created.desc())
    .fetchPage(page, 20);
  const firstAuthor: string | undefined = page1.items[0]?.expand?.author?.nickname;
  return { page1, firstAuthor };
}

export async function postsCommentedWith(pb: SdkClient, message: string) {
  return createRecords(pb).select(POSTS.id, POSTS.title).from(POSTS).where(via(COMMENTS.post, COMMENTS.message).any().eq(message)).fetchAll();
}

export async function renamePost(pb: SdkClient, id: string, title: string) {
  // Record writes go through the Record API, so validation, hooks and API rules apply.
  return createRecords(pb).update(POSTS, id, { title });
}
