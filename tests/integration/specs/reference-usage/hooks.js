// Server-side reference query shapes rebuilt on the virtual schema with the published pb-query API only.
// Plain JS so the root typecheck (which runs before pb-query is built) does not resolve the built package.
import { collection, f } from "pb-query";
import { createDbx } from "pb-query/jsvm";
import { count, select, sql } from "pb-query/sql";

const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }), level: f.number() });
const TEAMS = collection("teams", "base", { id: f.text({ required: true }), title: f.text({ required: true }) });
const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  published: f.bool(),
  author: f.relation("members"),
});

export function run(app, dbx, name, arg) {
  const db = createDbx(app, dbx);
  switch (name) {
    case "joined-page":
      return db
        .select(MEMBERS.nickname.as("name"), POSTS.title)
        .from(MEMBERS)
        .leftJoin(POSTS)
        .on(POSTS.author.eq(MEMBERS.id))
        .orderBy(MEMBERS.nickname.asc(), POSTS.title.asc())
        .limit(2)
        .offset(1)
        .fetch();
    case "union-limit":
      return db
        .select(POSTS.title.as("label"))
        .from(POSTS)
        .where(POSTS.published.eq(true))
        .union(select(MEMBERS.nickname.as("label")).from(MEMBERS))
        .limit(3)
        .fetch();
    case "fts": {
      // Test setup only: an FTS5 index over post titles, maintained by hand.
      const native = app.db();
      native.newQuery("CREATE VIRTUAL TABLE IF NOT EXISTS ref_posts_fts USING fts5(title)").execute();
      native.newQuery("DELETE FROM ref_posts_fts").execute();
      native.newQuery("INSERT INTO ref_posts_fts(title) SELECT title FROM posts").execute();
      return db
        .select(POSTS.title)
        .from(POSTS)
        .where(sql`${POSTS.title} IN (SELECT title FROM ref_posts_fts WHERE ref_posts_fts MATCH ${arg})`)
        .orderBy(POSTS.title.asc())
        .fetch();
    }
    case "bulk-insert":
      db.insertInto(TEAMS)
        .values([{ title: `${arg}-1` }, { title: `${arg}-2` }, { title: `${arg}-3` }])
        .execute();
      return db.select(TEAMS.title).from(TEAMS).where(TEAMS.title.startsWith(arg)).orderBy(TEAMS.title.asc()).fetch();
    case "total":
      return db.select(count().as("n")).from(POSTS).fetchOne();
    default:
      throw new Error(`unknown case ${name}`);
  }
}
