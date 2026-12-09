import { alias, and, collection, f, table } from "pb-query";
import { createDbx, type JsvmApp, type JsvmDbx } from "pb-query/jsvm";
import { select } from "pb-query/sql";

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;
declare const nullString: () => unknown;

interface RawApp {
  db(): { newQuery(sql: string): { bind(params: Record<string, unknown>): { all(rows: unknown): void } } };
}

const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }), level: f.number() });
const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  published: f.bool(),
  tags: f.select(["news", "guide", "release", "misc"], { multi: true }),
  author: f.relation("members"),
  meta: f.json(),
});
const MISSING = table("pb_query_missing_table", { id: f.text() });

const TRICKY = `it's "q" ]] {{x}} {:p0} 50%_off \\`;

const example = () =>
  select(MEMBERS.id.as("userId"), MEMBERS.nickname.as("name"), POSTS.title)
    .from(MEMBERS)
    .leftJoin(POSTS)
    .on(POSTS.author.eq(MEMBERS.id))
    .where(MEMBERS.level.gte(18).and(MEMBERS.nickname.ne("")))
    .orderBy(MEMBERS.nickname.asc(), POSTS.title.asc());

function rawRows(app: JsvmApp, query: { compile(): { sql: string; params: Record<string, unknown> } }, shape: Record<string, unknown>) {
  const { sql, params } = query.compile();
  const rows = arrayOf(new DynamicModel(shape));
  (app as unknown as RawApp).db().newQuery(sql).bind(params).all(rows);
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row: Record<string, unknown> = {};
    for (const key of Object.keys(shape)) row[key] = (rows[i] as Record<string, unknown>)[key];
    out.push(row);
  }
  return out;
}

export function run(app: JsvmApp, dbx: JsvmDbx, name: string): unknown {
  const db = createDbx(app, dbx);
  try {
    switch (name) {
      case "example":
        return {
          compiled: example().compile(),
          rows: db
            .select(MEMBERS.id.as("userId"), MEMBERS.nickname.as("name"), POSTS.title)
            .from(MEMBERS)
            .leftJoin(POSTS)
            .on(POSTS.author.eq(MEMBERS.id))
            .where(MEMBERS.level.gte(18).and(MEMBERS.nickname.ne("")))
            .orderBy(MEMBERS.nickname.asc(), POSTS.title.asc())
            .fetch(),
          raw: rawRows(app, example(), { userId: "", name: "", title: nullString() }),
        };
      case "stored": {
        const query = select(POSTS.title, POSTS.score, POSTS.published, POSTS.tags, POSTS.meta).from(POSTS).orderBy(POSTS.title.asc());
        return {
          rows: db.select(POSTS.title, POSTS.score, POSTS.published, POSTS.tags, POSTS.meta).from(POSTS).orderBy(POSTS.title.asc()).fetch(),
          raw: rawRows(app, query, { title: "", score: -0, published: false, tags: "", meta: nullString() }),
        };
      }
      case "alias": {
        const author = alias(MEMBERS, "author");
        return db
          .selectDistinct(author.nickname.as("authorName"), author.level.as("authorLevel"))
          .from(POSTS)
          .innerJoin(author)
          .on(POSTS.author.eq(author.id))
          .where(POSTS.score.gt(1))
          .orderBy(author.nickname.desc())
          .fetch();
      }
      case "left-nullable":
        return db
          .select(MEMBERS.nickname, POSTS.score, POSTS.published)
          .from(MEMBERS)
          .leftJoin(POSTS)
          .on(POSTS.author.eq(MEMBERS.id))
          .where(MEMBERS.nickname.eq("cat"))
          .fetch();
      case "page":
        return db.select(POSTS.title).from(POSTS).orderBy(POSTS.title.asc()).limit(2).offset(1).fetch();
      case "special":
        return db.select(POSTS.title).from(POSTS).where(POSTS.title.eq(TRICKY).or(POSTS.title.contains("50%_"))).fetch();
      case "null-check":
        return db
          .select(MEMBERS.nickname)
          .from(MEMBERS)
          .leftJoin(POSTS)
          .on(POSTS.author.eq(MEMBERS.id))
          .where(POSTS.id.isNull())
          .orderBy(MEMBERS.nickname.asc())
          .fetch();
      case "empty-and":
        return db.select(POSTS.id).from(POSTS).where(and(undefined)).fetch().length;
      case "in-empty":
        return db.select(POSTS.id).from(POSTS).where(POSTS.id.in([])).fetch();
      case "notin-empty":
        return db.select(POSTS.id).from(POSTS).where(POSTS.id.notIn([])).fetch().length;
      case "first":
        return { first: db.select(MEMBERS.nickname).from(MEMBERS).orderBy(MEMBERS.nickname.asc()).fetchFirst() };
      case "first-none":
        return { first: db.select(MEMBERS.nickname).from(MEMBERS).where(MEMBERS.nickname.eq("nobody")).fetchFirst() };
      case "one":
        return db.select(MEMBERS.nickname, MEMBERS.level).from(MEMBERS).where(MEMBERS.nickname.eq("cat")).fetchOne();
      case "one-none":
        return db.select(MEMBERS.nickname).from(MEMBERS).where(MEMBERS.nickname.eq("nobody")).fetchOne();
      case "one-many":
        return db.select(MEMBERS.nickname).from(MEMBERS).fetchOne();
      case "native-error":
        return db.select(MISSING.id).from(MISSING).fetch();
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: (error as Error).name, message: String((error as Error).message) };
  }
}
