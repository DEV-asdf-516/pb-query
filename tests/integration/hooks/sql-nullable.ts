import { collection, f } from "pb-query";
import { createDbx, type JsvmApp, type JsvmDbx } from "pb-query/jsvm";
import { max, select, sql } from "pb-query/sql";

declare const $security: { sha256(text: string): string };

const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }) });
const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  author: f.relation("members"),
  meta: f.json(),
});

const JSON_TEXT = '{"a":1}';

const typeOf = (value: unknown) => (value === null ? "null" : typeof value);

/** Reads every nullable slot kind through createDbx and checks the results inside the JSVM, where native wrappers are visible. */
export function run(app: JsvmApp, dbx: JsvmDbx): unknown {
  const db = createDbx(app, dbx);
  try {
    const json = db.select(POSTS.title, POSTS.meta).from(POSTS).where(POSTS.title.startsWith("d1-json-")).orderBy(POSTS.title.asc()).fetch();
    const jsonNull = json.find((row) => row.title === "d1-json-null")?.meta;
    const jsonValue = json.find((row) => row.title === "d1-json-obj")?.meta;

    const joined = db
      .select(MEMBERS.nickname, POSTS.title)
      .from(MEMBERS)
      .leftJoin(POSTS)
      .on(POSTS.author.eq(MEMBERS.id))
      .where(MEMBERS.nickname.startsWith("d1-"))
      .orderBy(MEMBERS.nickname.asc())
      .fetch();
    const joinHit = joined.find((row) => row.nickname === "d1-with")?.title;
    const joinMiss = joined.find((row) => row.nickname === "d1-without")?.title;

    const maxEmpty = db.select(max(POSTS.score).as("top")).from(POSTS).where(POSTS.title.eq("d1-missing")).fetchOne().top;
    const maxValue = db.select(max(POSTS.score).as("top")).from(POSTS).where(POSTS.title.startsWith("d1-json-")).fetchOne().top;

    const raw = db
      .select(
        sql.text`NULL`.as("textNull"),
        sql.text`${""}`.as("textEmpty"),
        sql.text`${"x"}`.as("textX"),
        sql.int`NULL`.as("intNull"),
        sql.int`${0}`.as("intZero"),
        sql.real`${1.5}`.as("realValue"),
        sql.bool`NULL`.as("boolNull"),
        sql.bool`${1} = ${2}`.as("boolFalse"),
        sql.bool`${1} = ${1}`.as("boolTrue"),
      )
      .from(POSTS)
      .where(POSTS.title.eq("d1-json-obj"))
      .fetchOne();

    const compound = db
      .select(POSTS.title, POSTS.meta)
      .from(POSTS)
      .where(POSTS.title.eq("d1-json-null"))
      .unionAll(select(POSTS.title, POSTS.meta).from(POSTS).where(POSTS.title.eq("d1-json-obj")))
      .fetch()
      .sort((a, b) => (a.title < b.title ? -1 : 1));

    const values: Record<string, unknown> = {
      jsonNull,
      jsonValue,
      joinHit,
      joinMiss,
      maxEmpty,
      maxValue,
      ...raw,
      compoundNull: compound[0]?.meta,
      compoundValue: compound[1]?.meta,
    };
    const types: Record<string, string> = {};
    for (const key of Object.keys(values)) types[key] = typeOf(values[key]);
    const distinct = [raw.textEmpty, raw.intZero, raw.boolFalse, raw.textNull];
    const checks = {
      jsonStrictEqual: jsonValue === JSON_TEXT && compound[1]?.meta === JSON_TEXT,
      jsonConcat: `${jsonValue as string}!` === `${JSON_TEXT}!`,
      jsonStringify: JSON.stringify({ v: jsonValue }) === JSON.stringify({ v: JSON_TEXT }) && JSON.stringify(jsonNull) === "null",
      jsonHash: $security.sha256(jsonValue as string) === $security.sha256(JSON_TEXT),
      joinConcat: `${joinHit as string}|${String(joinMiss)}` === "d1-json-null|null",
      maxStrictEqual: maxValue === 2.5 && maxEmpty === null,
      rawStrictEqual:
        raw.textEmpty === "" && raw.textX === "x" && raw.intZero === 0 && raw.realValue === 1.5 && raw.boolFalse === false && raw.boolTrue === true,
      rawNulls: raw.textNull === null && raw.intNull === null && raw.boolNull === null,
      pairwiseDistinct: distinct.every((a, i) => distinct.every((b, j) => i === j || a !== b)),
      falsyStaysFalsy: !raw.boolFalse && !raw.intZero && !raw.textEmpty,
    };
    return { values, types, checks };
  } catch (error) {
    return { error: (error as Error).name, message: String((error as Error).message) };
  }
}
