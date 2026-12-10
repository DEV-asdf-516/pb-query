import { collection, f } from "pb-query";
import { createDbx, type JsvmApp, type JsvmDbx } from "pb-query/jsvm";
import { count, jsonRows, max, select, sql } from "pb-query/sql";

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;

const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  meta: f.json(),
});

/** What a plain DynamicModel scan returns under the requested key: the PocketBase behaviour the adapter works around. */
export function native(app: JsvmApp, key: string): unknown {
  const rows = arrayOf(new DynamicModel({ [key]: "" }));
  app.db().newQuery(`SELECT 'v' AS [[${key}]]`).bind({}).all(rows);
  const row = rows[0] as Record<string, unknown>;
  return { keys: Object.keys(row), value: row[key] ?? null };
}

const describeRow = (row: object) => ({ keys: Object.keys(row), values: Object.keys(row).map((key) => Object.getOwnPropertyDescriptor(row, key)?.value as unknown) });

/** Reads the single output key through createDbx. */
export function adapter(app: JsvmApp, dbx: JsvmDbx, key: string): unknown {
  return describeRow(createDbx(app, dbx).select(POSTS.title.as(key)).from(POSTS).where(POSTS.title.eq("alias-a")).fetchOne());
}

export function shapes(app: JsvmApp, dbx: JsvmDbx): unknown {
  const db = createDbx(app, dbx);
  const base = db
    .select(POSTS.title.as("sF"), POSTS.score.as("bT"), POSTS.meta.as("_m"), POSTS.id.as("plain"))
    .from(POSTS)
    .where(POSTS.title.startsWith("alias-"))
    .orderBy(POSTS.title.asc());
  const rows = base.fetch();
  const derived = select(POSTS.title.as("sF"), POSTS.score.as("bT")).from(POSTS).where(POSTS.title.startsWith("alias-")).as("inner_rows");
  const source = jsonRows("src", [{ aB: "x" }], { aB: "text" });
  const one = POSTS.title.eq("alias-a");
  return {
    fetch: rows.map(({ sF, bT, _m }) => ({ sF, bT, _m })),
    types: rows.map(({ sF, bT, _m }) => [typeof sF, typeof bT, _m === null ? "null" : typeof _m]),
    first: base.fetchFirst()?.sF,
    paged: base.limit(1).offset(1).fetchOne().sF,
    collisions: describeRow(db.select(POSTS.title.as("sF"), POSTS.score.as("sf"), POSTS.title.as("foo"), POSTS.score.as("Foo")).from(POSTS).where(one).fetchOne()),
    aggregate: describeRow(db.select(count().as("nN"), max(POSTS.score).as("tS")).from(POSTS).where(POSTS.title.startsWith("alias-")).fetchOne()),
    raw: describeRow(db.select(sql.int`${7}`.as("iN"), sql.bool`${1} = ${1}`.as("bO"), sql.real`NULL`.as("rN")).from(POSTS).where(one).fetchOne()),
    union: db
      .select(POSTS.title.as("sF"))
      .from(POSTS)
      .where(one)
      .union(select(POSTS.title.as("sF")).from(POSTS).where(POSTS.title.eq("alias-b")))
      .fetch()
      .map((row) => row.sF)
      .sort(),
    derived: db
      .select(derived.sF, derived.bT)
      .from(derived)
      .orderBy(derived.sF.asc())
      .fetch()
      .map((row) => [row.sF, row.bT]),
    json: db
      .select(source.aB.as("aB"))
      .from(source)
      .fetch()
      .map((row) => row.aB),
  };
}
