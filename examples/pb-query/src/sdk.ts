// Record API queries from a browser or Node client. `pb` is your PocketBase JS SDK instance (new PocketBase(url)).
import { and } from "pb-query";
import { via } from "pb-query/filter";
import { createRecords, type SdkClient, type SdkCreateOf, type SdkUpdateOf } from "pb-query/sdk";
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

// File fields take File or Blob uploads; the PocketBase JS SDK sends the body as multipart. A string names a stored file.
export async function createPostWithFiles(pb: SdkClient, title: string, cover: File, attachments: Blob[]) {
  const data: SdkCreateOf<typeof POSTS> = { title, cover, attachments };
  const created = await createRecords(pb).create(POSTS, data);
  const storedCover: string = created.cover;
  const storedAttachments: string[] = created.attachments;
  return { storedCover, storedAttachments };
}

export async function replacePostFiles(pb: SdkClient, id: string, cover: Blob, kept: string, added: File) {
  const data: SdkUpdateOf<typeof POSTS> = { cover, attachments: [kept, added] };
  return createRecords(pb).update(POSTS, id, data);
}
