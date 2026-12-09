// Server-side PocketBase hook code. Bundle it to CommonJS (for example with esbuild --format=cjs --target=es2015)
// and call run(e.app, $dbx) from a pb_hooks route handler.
import { NoRowsError } from "pb-query";
import { createDbx, createRecords, type JsvmApp, type JsvmDbx } from "pb-query/jsvm";
import { count, sql } from "pb-query/sql";
import { MEMBERS, POSTS, TEAMS } from "../generated/schema.js";

export function run(app: JsvmApp, dbx: JsvmDbx, minLevel: number) {
  const db = createDbx(app, dbx);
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

export function addTeams(app: JsvmApp, dbx: JsvmDbx, titles: string[]): void {
  // SQL writes bypass Record validation, hooks and API rules; prefer createRecords(app).create for records.
  createDbx(app, dbx)
    .insertInto(TEAMS)
    .values(titles.map((title) => ({ title })))
    .execute();
}
