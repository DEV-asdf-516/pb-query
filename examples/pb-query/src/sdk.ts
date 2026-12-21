// Record API queries from a browser or Node client. `pb` is your PocketBase JS SDK instance (new PocketBase(url)); it fits every
// client type below. With `pb: PocketBase` in your own code the options take the types of the installed SDK.
import { allFields, and, asc, dynamicCollection, excerpt, pick, randomSort, rowidSort } from "pb-query";
import { anyEq, collectionRef, eq, length, recordQuery, superuserFilter, via } from "pb-query/filter";
import {
  createAuth,
  createBatch,
  createCollections,
  createFiles,
  createRealtime,
  createRecords,
  type ReadOf,
  type SdkAuthClient,
  type SdkBatch,
  type SdkBatchClient,
  type SdkBatchResult,
  type SdkClient,
  type SdkCollectionsClient,
  type SdkCreateOf,
  type SdkFilesClient,
  type SdkRealtimeClient,
  type SdkUpdateOf,
} from "pb-query/sdk";
import { COMMENTS, MEMBERS, POSTS, TEAMS, USERS } from "../generated/schema.js";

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

// A write can answer with the selected fields and relations, and a key such as "tags+" changes the stored value.
export async function createAndRead(pb: SdkClient, title: string) {
  const created = await createRecords(pb).select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author).create({ title, "tags+": "news" });
  const author: string | undefined = created.expand?.author?.nickname;
  return { id: created.id, author };
}

export async function postCards(pb: SdkClient) {
  const records = createRecords(pb);
  const cards = await records.select(POSTS.id, excerpt(POSTS.body, 200, true), pick(POSTS.location, "lon")).from(POSTS).orderBy(asc(length(POSTS.tags)), rowidSort.desc()).fetchAll();
  const shuffled = await records.select(allFields(POSTS), excerpt(POSTS.body, 80)).from(POSTS).orderBy(randomSort).fetchPage(1, 5, { skipTotal: true });
  return { lons: cards.map(({ location }) => location.lon), titles: shuffled.items.map(({ title }) => title) };
}

// PocketBase lets only superusers filter by @collection, so the condition says that this client is one.
export async function postsNamedLikeTeams(superuser: SdkClient) {
  const team = collectionRef(TEAMS);
  return createRecords(superuser).from(POSTS).where(superuserFilter(anyEq(team(TEAMS.title), POSTS.title))).fetchAll();
}

export async function signIn(pb: SdkAuthClient, email: string, password: string): Promise<string> {
  const { record } = await createAuth(pb).authWithPassword(USERS, email, password);
  return record.name;
}

export async function publishWithComment(pb: SdkBatchClient, id: string, message: string) {
  const returning = recordQuery().select(POSTS.id, POSTS.title).from(POSTS);
  const [post, comment] = await createBatch(pb).update(POSTS, id, { published: true }, { returning }).create(COMMENTS, { post: id, message }).send();
  return { title: post.body.title, comment: comment.body.id };
}

// Every step of a batch changes its type, so a batch that is filled in a loop is declared with an array of results.
export async function importPosts(pb: SdkBatchClient, titles: string[]): Promise<string[]> {
  let batch: SdkBatch<SdkBatchResult<ReadOf<typeof POSTS>>[]> = createBatch(pb);
  for (const title of titles) batch = batch.create(POSTS, { title });
  return (await batch.send()).map(({ body }) => body.id);
}

export async function coverUrl(pb: SdkFilesClient, post: ReadOf<typeof POSTS>): Promise<string> {
  const files = createFiles(pb);
  return files.url(POSTS, post, POSTS.cover, post.cover, { thumb: "100x100", token: await files.token() });
}

export function watchLivePosts(pb: SdkRealtimeClient, show: (title: string) => void): Promise<() => Promise<void>> {
  const returning = recordQuery().select(POSTS.title).from(POSTS).where(POSTS.status.eq("live"));
  return createRealtime(pb).subscribe(POSTS, "*", ({ action, record }) => action !== "delete" && show(record.title), { returning });
}

export async function postsArePublic(superuser: SdkCollectionsClient): Promise<boolean> {
  return (await createCollections(superuser).rules(POSTS)).listRule === "";
}

// A collection whose name is known at run time only: every value except the ID is unknown.
export async function findAnywhere(pb: SdkClient, collectionName: string, fieldName: string, value: string): Promise<unknown[]> {
  const TARGET = dynamicCollection(collectionName, "base", [fieldName]);
  const field = TARGET[fieldName];
  if (field === undefined) return [];
  return createRecords(pb).from(TARGET).where(eq(field, value)).fetchAll();
}
