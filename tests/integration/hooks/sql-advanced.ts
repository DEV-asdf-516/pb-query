import { collection, f } from "pb-query";
import { createDbx, type JsvmApp, type JsvmDbx } from "pb-query/jsvm";
import { avg, count, exists, fn, keyset, max, min, notExists, scalar, select, sql, sum, type CompiledSql } from "pb-query/sql";

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;

interface NativeQuery {
  from(...tables: string[]): NativeQuery;
  leftJoin(table: string, on: unknown): NativeQuery;
  where(condition: unknown): NativeQuery;
  groupBy(...columns: string[]): NativeQuery;
  having(condition: unknown): NativeQuery;
  orderBy(...columns: string[]): NativeQuery;
  build(): { sql(): string; params(): Record<string, unknown> };
}

interface NativeApp {
  db(): {
    select(...columns: string[]): NativeQuery;
    newQuery(sql: string): { bind(params: Record<string, unknown>): { all(rows: unknown): void } };
  };
}

const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }), level: f.number() });
const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  published: f.bool(),
  publish_at: f.date(),
  author: f.relation("members"),
  created: f.autodate(),
});

const ATTACK = "alpha'; DELETE FROM posts; --";

function plan(app: JsvmApp, query: string, params: Record<string, unknown>): string[] {
  const rows = arrayOf(new DynamicModel({ id: 0, parent: 0, notused: 0, detail: "" }));
  (app as unknown as NativeApp).db().newQuery(`EXPLAIN QUERY PLAN ${query}`).bind(params).all(rows);
  const details: string[] = [];
  for (let i = 0; i < rows.length; i++) details.push(String((rows[i] as Record<string, unknown>).detail));
  return details;
}

function comparePlans(app: JsvmApp, library: CompiledSql, native: NativeQuery) {
  const built = native.build();
  return { library: plan(app, library.sql, library.params), native: plan(app, built.sql(), built.params()) };
}

export function run(app: JsvmApp, dbx: JsvmDbx, name: string): unknown {
  const db = createDbx(app, dbx);
  const nativeDb = () => (app as unknown as NativeApp).db();
  try {
    switch (name) {
      case "group":
        return db
          .select(
            MEMBERS.nickname,
            count(POSTS.id).as("posts"),
            sum(POSTS.score).as("total"),
            min(POSTS.score).as("low"),
            max(POSTS.title).as("lastTitle"),
            avg(POSTS.score).as("mean"),
          )
          .from(MEMBERS)
          .leftJoin(POSTS)
          .on(POSTS.author.eq(MEMBERS.id))
          .groupBy(MEMBERS.nickname)
          .orderBy(MEMBERS.nickname.asc())
          .fetch();
      case "having":
        return db
          .select(MEMBERS.nickname, count(POSTS.id).as("posts"))
          .from(MEMBERS)
          .innerJoin(POSTS)
          .on(POSTS.author.eq(MEMBERS.id))
          .groupBy(MEMBERS.nickname)
          .having(count(POSTS.id).gte(2).and(sum(POSTS.score).gt(12.2)))
          .fetch();
      case "empty-aggregates":
        return db
          .select(count().as("n"), sum(POSTS.score).as("s"), min(POSTS.score).as("low"), max(POSTS.title).as("high"), avg(POSTS.score).as("mean"))
          .from(POSTS)
          .where(POSTS.score.gt(100))
          .fetchOne();
      case "exists": {
        const published = select(POSTS.id).from(POSTS).where(POSTS.author.eq(MEMBERS.id).and(POSTS.published.eq(true)));
        return {
          exists: db.select(MEMBERS.nickname).from(MEMBERS).where(exists(published)).orderBy(MEMBERS.nickname.asc()).fetch(),
          notExists: db.select(MEMBERS.nickname).from(MEMBERS).where(notExists(published)).orderBy(MEMBERS.nickname.asc()).fetch(),
        };
      }
      case "in-subquery": {
        const authors = select(POSTS.author).from(POSTS).where(POSTS.score.gt(6));
        return {
          in: db.select(MEMBERS.nickname).from(MEMBERS).where(MEMBERS.id.in(authors)).orderBy(MEMBERS.nickname.asc()).fetch(),
          notIn: db.select(MEMBERS.nickname).from(MEMBERS).where(MEMBERS.id.notIn(authors)).orderBy(MEMBERS.nickname.asc()).fetch(),
        };
      }
      case "scalar":
        return db
          .select(MEMBERS.nickname, scalar(select(max(POSTS.score).as("m")).from(POSTS).where(POSTS.author.eq(MEMBERS.id))).as("best"))
          .from(MEMBERS)
          .orderBy(MEMBERS.nickname.asc())
          .fetch();
      case "union":
        return {
          union: db
            .select(POSTS.title)
            .from(POSTS)
            .where(POSTS.published.eq(false))
            .union(select(MEMBERS.nickname.as("title")).from(MEMBERS).where(MEMBERS.level.gt(25)))
            .fetch(),
          unionAll: db
            .select(MEMBERS.nickname)
            .from(MEMBERS)
            .where(MEMBERS.nickname.eq("ann"))
            .unionAll(select(MEMBERS.nickname).from(MEMBERS).where(MEMBERS.nickname.eq("ann")))
            .fetch(),
          limited: db.select(POSTS.title).from(POSTS).orderBy(POSTS.score.desc()).limit(1).union(select(POSTS.title).from(POSTS).where(POSTS.title.eq("beta"))).fetch(),
          first: db.select(POSTS.title).from(POSTS).where(POSTS.title.eq("alpha")).union(select(POSTS.title).from(POSTS).where(POSTS.title.eq("zzz"))).fetchOne(),
        };
      case "union-many":
        return db.select(POSTS.title).from(POSTS).union(select(POSTS.title).from(POSTS)).fetchOne();
      case "functions":
        return db
          .select(
            fn.upper(POSTS.title).as("upper"),
            fn.lower(fn.upper(POSTS.title)).as("lower"),
            fn.trim(fn.replace(POSTS.title, "alpha", "  x  ")).as("trimmed"),
            fn.length(POSTS.title).as("length"),
            fn.substr(POSTS.title, 2, 3).as("sub"),
            fn.replace(POSTS.title, "a", "A").as("replaced"),
            fn.abs(POSTS.score).as("abs"),
            fn.round(POSTS.score).as("rounded"),
            fn.nullif(POSTS.title, "alpha").as("nulled"),
            fn.date(POSTS.created).as("day"),
            fn.datetime(POSTS.created, "+1 day").as("tomorrow"),
            fn.strftime("%Y", POSTS.created).as("year"),
          )
          .from(POSTS)
          .where(fn.lower(POSTS.title).eq("alpha"))
          .fetchOne();
      case "coalesce":
        return db
          .select(MEMBERS.nickname, fn.coalesce(POSTS.title, "none").as("title"))
          .from(MEMBERS)
          .leftJoin(POSTS)
          .on(POSTS.author.eq(MEMBERS.id))
          .where(MEMBERS.nickname.eq("cat"))
          .fetch();
      case "keyset": {
        const order = [POSTS.score.desc(), POSTS.id.asc()] as const;
        const first = db.select(POSTS.id, POSTS.title, POSTS.score).from(POSTS).orderBy(...order).limit(2).fetch();
        const last = first[first.length - 1] as { id: string; score: number };
        const second = db
          .select(POSTS.id, POSTS.title, POSTS.score)
          .from(POSTS)
          .where(keyset(order, { score: last.score, id: last.id }))
          .orderBy(...order)
          .limit(2)
          .fetch();
        return { first: first.map((row) => row.title), second: second.map((row) => row.title) };
      }
      case "raw":
        return {
          attack: db.select(POSTS.title).from(POSTS).where(sql`${POSTS.title} = ${ATTACK}`).fetch(),
          match: db.select(POSTS.title).from(POSTS).where(sql`${POSTS.title} = ${"alpha"}`).fetch(),
          column: db.select(sql.text`upper(${POSTS.title}) || ${"!"}`.as("loud")).from(POSTS).where(POSTS.title.eq("alpha")).fetch(),
          total: db.select(count().as("n")).from(POSTS).fetchOne(),
          typed: db
            .select(
              sql.int`length(${POSTS.title})`.as("len"),
              sql.real`${POSTS.score} * ${2}`.as("double"),
              sql.bool`${POSTS.score} > ${5}`.as("high"),
              sql.text`upper(${POSTS.title})`.as("upper"),
              sql.int`NULL`.as("none"),
            )
            .from(POSTS)
            .where(POSTS.title.eq("alpha"))
            .fetchOne(),
        };
      case "explain":
        return {
          select: comparePlans(
            app,
            select(POSTS.id, POSTS.title).from(POSTS).where(POSTS.score.gt(3)).orderBy(POSTS.score.desc()).compile(),
            nativeDb().select("id", "title").from("posts").where(dbx.exp("score > {:s}", { s: 3 })).orderBy("score DESC"),
          ),
          join: comparePlans(
            app,
            select(MEMBERS.nickname, POSTS.title).from(MEMBERS).leftJoin(POSTS).on(POSTS.author.eq(MEMBERS.id)).where(MEMBERS.level.gte(18)).compile(),
            nativeDb()
              .select("members.nickname", "posts.title")
              .from("members")
              .leftJoin("posts", dbx.exp("posts.author = members.id"))
              .where(dbx.exp("members.level >= {:l}", { l: 18 })),
          ),
          aggregate: comparePlans(
            app,
            select(POSTS.author, count().as("n")).from(POSTS).groupBy(POSTS.author).having(count().gt(1)).compile(),
            nativeDb().select("author", "COUNT(*) AS n").from("posts").groupBy("author").having(dbx.exp("COUNT(*) > {:c}", { c: 1 })),
          ),
          subquery: comparePlans(
            app,
            select(MEMBERS.nickname)
              .from(MEMBERS)
              .where(MEMBERS.id.in(select(POSTS.author).from(POSTS).where(POSTS.published.eq(true))))
              .compile(),
            nativeDb()
              .select("nickname")
              .from("members")
              .where(dbx.exp("id IN (SELECT author FROM posts WHERE published = {:p})", { p: true })),
          ),
        };
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: (error as Error).name, message: String((error as Error).message) };
  }
}
