// Server-side PocketBase hook code. Bundle it to CommonJS (for example with esbuild --format=cjs --target=es2015)
// and call run(e.app, minLevel) from a pb_hooks route handler.
import { NoRowsError, and } from "pb-query";
import { eq, path, request, via } from "pb-query/filter";
import {
  createAuthRecords,
  createCollections,
  createDbx,
  createRecords,
  createUnsafeRecords,
  getField,
  setField,
  type JsvmApp,
  type JsvmRequestInfo,
  type JsvmWritableRecord,
} from "pb-query/jsvm";
import { count, sql } from "pb-query/sql";
import { COMMENTS, MEMBERS, POSTS, TEAMS, USERS } from "../generated/schema.js";

export function run(app: JsvmApp, minLevel: number) {
  const db = createDbx(app);
  const rows: { userId: string; name: string; title: string | null }[] = db
    .select(MEMBERS.id.as("userId"), MEMBERS.nickname.as("name"), POSTS.title)
    .from(MEMBERS)
    .leftJoin(POSTS)
    .on(POSTS.author.eq(MEMBERS.id))
    .where(MEMBERS.level.gte(minLevel))
    .orderBy(MEMBERS.nickname.asc())
    .limit(20)
    .fetch();

  const perAuthor = db.select(POSTS.author, count().as("posts")).from(POSTS).groupBy(POSTS.author).fetch();
  // The raw escape hatch binds plain values as parameters; fields render as quoted identifiers.
  const loud = db.select(sql.text`upper(${POSTS.title})`.as("loud")).from(POSTS).where(sql`${POSTS.score} > ${10}`).fetch();

  let newest: string | null;
  try {
    newest = createRecords(app).select(POSTS.title).from(POSTS).orderBy(POSTS.created.desc()).fetchFirst()?.title ?? null;
  } catch (error) {
    if (error instanceof NoRowsError) newest = null;
    else throw error;
  }
  return { rows, perAuthor, loud, newest };
}

export function addTeams(app: JsvmApp, titles: string[]): void {
  // SQL writes bypass Record validation, hooks and API rules; prefer createRecords(app).create for records.
  createDbx(app)
    .insertInto(TEAMS)
    .values(titles.map((title) => ({ title })))
    .execute();
}

// null: superusers only, "": everyone, any other text: the stored condition. This reads the rule, it decides no access.
export function postsArePublic(app: JsvmApp): boolean {
  return createCollections(app).rules(POSTS).viewRule === "";
}

// One native Record is read, judged and saved. Only the columns that changed are written, and it is not read again.
export function publish(app: JsvmApp, id: string): boolean {
  const records = createRecords(app);
  const post = records.findById(POSTS, id);
  if (getField(post, POSTS.status) !== "review") return false;
  setField(post, POSTS.status, "live");
  setField(post, POSTS.tags, "news", "append");
  records.save(POSTS, post);
  return true;
}

export function finders(app: JsvmApp, slug: string) {
  const records = createRecords(app);
  const newest = records.findByFilter(POSTS, and(POSTS.published.eq(true), path(POSTS.author, MEMBERS.nickname).eq("Ann")), { orderBy: [POSTS.created.desc()], limit: 5 });
  const total = records.count(POSTS, POSTS.published.eq(true));
  const team = records.findFirstByData(TEAMS, TEAMS.title, slug);
  // Reads two columns only. The result is a frozen plain object that update(), save() and delete() refuse.
  const partial = records.select(POSTS.id, POSTS.title).findByIds(POSTS, newest.map((post) => post.id));
  return { total, team: team.id, titles: partial.map(({ title }) => title) };
}

export function createTeam(app: JsvmApp, title: string): string {
  const records = createRecords(app);
  const team = records.build(TEAMS, { title });
  records.validate(TEAMS, team);
  records.save(TEAMS, team);
  return team.id;
}

// The loaded Record itself is deleted, without a findRecordById. Adapters inside the transaction come from txApp.
export function removeUser(app: JsvmApp, email: string): void {
  app.runInTransaction((txApp) => {
    const records = createRecords(txApp);
    const user = records.findByEmail(USERS, email);
    createAuthRecords(txApp).deleteAllMFAsByRecord(USERS, user);
    records.delete(USERS, user);
  });
}

// expand() returns the paths that failed and no others, so read an entry with ?.
export function expandPost(app: JsvmApp, post: JsvmWritableRecord): string | undefined {
  const failed = createRecords(app).expand(POSTS, post, [POSTS.author, via(COMMENTS.post)]);
  return failed.author?.error();
}

export function maySee(app: JsvmApp, post: JsvmWritableRecord, info: JsvmRequestInfo): boolean {
  const records = createRecords(app);
  return records.canAccess(post, info, createCollections(app).rules(POSTS).viewRule) || records.canAccess(post, info, eq(POSTS.author, request.auth.id));
}

// What skips validation or gives secrets is in createUnsafeRecords() only. This ends every session of the user.
export function signOutEverywhere(app: JsvmApp, email: string): void {
  const user = createRecords(app).findByEmail(USERS, email);
  createUnsafeRecords(app).refreshTokenKey(USERS, user);
  createRecords(app).save(USERS, user);
}
