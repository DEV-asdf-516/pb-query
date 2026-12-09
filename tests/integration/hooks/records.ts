import { collection, f } from "pb-query";
import { path } from "pb-query/filter";
import { createRecords, type JsvmApp } from "pb-query/jsvm";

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

export function run(app: JsvmApp, name: string): unknown {
  const records = createRecords(app);
  try {
    switch (name) {
      case "page":
        return records
          .select(POSTS.id, POSTS.title, POSTS.tags, POSTS.editors, POSTS.meta, POSTS.location)
          .from(POSTS)
          .where(POSTS.title.contains("50%_off"))
          .expand(POSTS.author)
          .orderBy(POSTS.created.desc(), POSTS.id.asc())
          .fetchPage(1, 20);
      case "page2":
        return records.select(POSTS.id, POSTS.title).from(POSTS).orderBy(POSTS.title.asc()).fetchPage(2, 2);
      case "all":
        return records
          .select(POSTS.id, POSTS.title, POSTS.score, POSTS.published, POSTS.tags, POSTS.editors)
          .from(POSTS)
          .expand(POSTS.editors, { select: [MEMBERS.nickname] })
          .orderBy(POSTS.title.asc())
          .fetchAll();
      case "teams":
        return records.from(TEAMS).fetchAll();
      case "nested":
        return records.select(COMMENTS.id, COMMENTS.message).from(COMMENTS).expand(path(COMMENTS.post, POSTS.author)).fetchAll();
      case "first-none":
        return { first: records.from(POSTS).where(POSTS.title.eq("none")).fetchFirst() };
      case "one-none":
        return records.from(POSTS).where(POSTS.title.eq("none")).fetchOne();
      case "one-many":
        return records.from(POSTS).fetchOne();
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: (error as Error).name };
  }
}
