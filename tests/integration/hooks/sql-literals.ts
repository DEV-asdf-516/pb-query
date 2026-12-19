import { alias, collection, f, table } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { cast, literal, select } from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

declare const nullString: () => unknown;

type App = JsvmApp & RawApp;
type Row = Record<string, unknown>;

const ITEMS = collection("lit_items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
});
/** A plain table outside the collections whose data column holds BLOBs. */
const BLOBS = table("lit_blobs", { id: f.text(), data: f.text() });
const B2 = alias(BLOBS, "b2");

const SETUP = [
  "CREATE TABLE IF NOT EXISTS lit_blobs (id TEXT PRIMARY KEY, data BLOB)",
  "DELETE FROM lit_blobs",
  "INSERT INTO lit_blobs (id, data) VALUES ('a', X'00FF41'), ('e', X'')",
];

const BYTES = [0, 255, 65];

/** A DSL row as JSON: a Uint8Array becomes { bytes } after the hook checked its type, so the spec sees it was one. */
function bytesJson(rows: unknown): unknown {
  return (rows as Row[]).map((row) => {
    const out: Row = {};
    for (const key of Object.keys(row)) {
      const value = row[key];
      out[key] = value instanceof Uint8Array ? { bytes: Array.from(value) } : value;
    }
    return out;
  });
}

/** Hand-written hex() text as the same { bytes } form; null stays null. */
function hexJson(hex: unknown): unknown {
  if (hex === null) return null;
  const bytes: number[] = [];
  for (let i = 0; i < (hex as string).length; i += 2) bytes.push(parseInt((hex as string).slice(i, i + 2), 16));
  return { bytes };
}

const pair = (pbq: () => unknown, hand: () => unknown) => ({ pbq: attempt(() => bytesJson(pbq())), hand: attempt(hand) });

function literalCases(app: App) {
  const db = createDbx(app);
  return {
    values: pair(
      () =>
        db
          .select(
            literal("it's; DROP TABLE lit_items; --").as("s"),
            literal(-1.5).as("n"),
            literal(9007199254740991).as("i"),
            literal(true).as("t"),
            literal(null).as("z"),
            literal(new Uint8Array(BYTES)).as("b"),
          )
          .from(ITEMS)
          .where(ITEMS.title.eq("small"))
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT 'it''s; DROP TABLE lit_items; --' AS s, -1.5 AS n, 9007199254740991 AS i, 1 AS t, NULL AS z, hex(X'00FF41') AS b FROM lit_items WHERE title = {:t}",
          { t: "small" },
          { s: "", n: -0, i: -0, t: false, z: nullString(), b: "" },
        ).map((row) => Object.assign({}, row, { b: hexJson(row["b"]) })),
    ),
    compare: pair(
      () => db.select(ITEMS.title).from(ITEMS).where(literal("small").eq(ITEMS.title)).fetch(),
      () => rawRows(app, "SELECT title FROM lit_items WHERE 'small' = title", {}, { title: "" }),
    ),
    invalidAlias: attempt(() => literal(1).as("x'; --")),
    invalidLiteral: attempt(() => literal(new ArrayBuffer(2) as never)),
    tokenLiteral: attempt(() => literal("{:p0} [[x]] {{x}}")),
  };
}

const blobRows = (app: RawApp, sql: string, params: Row, keys: readonly string[]) =>
  rawRows(app, sql, params, Object.fromEntries([["id", ""], ...keys.flatMap((key) => [[`${key}T`, ""], [`${key}H`, ""]])])).map((row) => {
    const out: Row = { id: row["id"] };
    for (const key of keys) out[key] = row[`${key}T`] === "null" ? null : hexJson(row[`${key}H`]);
    return out;
  });

function blobCases(app: App) {
  const db = createDbx(app);
  const bytes = new Uint8Array(BYTES);
  app.db().newQuery("INSERT OR REPLACE INTO lit_blobs (id, data) VALUES ('w', {:b})").bind({ b: bytes }).execute();
  return {
    stored: rawRows(app, "SELECT typeof(data) AS t, hex(data) AS h FROM lit_blobs WHERE id = 'w'", {}, { t: "", h: "" })[0],
    instance: attempt(() => db.select(cast(bytes, "BLOB").as("b")).from(BLOBS).where(BLOBS.id.eq("a")).fetchOne()["b"] instanceof Uint8Array),
    roundTrip: pair(
      () =>
        db
          .select(BLOBS.id, cast(bytes, "BLOB").as("bound"), cast(BLOBS.data, "BLOB").as("stored"), literal(bytes).as("lit"))
          .from(BLOBS)
          .orderBy(BLOBS.id.asc())
          .fetch(),
      () =>
        blobRows(
          app,
          "SELECT id, typeof({:b}) AS boundT, hex({:b}) AS boundH, typeof(data) AS storedT, hex(data) AS storedH, typeof(X'00FF41') AS litT, hex(X'00FF41') AS litH FROM lit_blobs ORDER BY id",
          { b: bytes },
          ["bound", "stored", "lit"],
        ),
    ),
    nulls: pair(
      () =>
        db
          .select(BLOBS.id, cast(literal(null), "BLOB").as("none"), cast(B2.data, "BLOB").as("other"))
          .from(BLOBS)
          .leftJoin(B2)
          .on(B2.id.eq(BLOBS.id).and(B2.id.eq("e")))
          .orderBy(BLOBS.id.asc())
          .fetch(),
      () =>
        blobRows(
          app,
          "SELECT b.id AS id, typeof(CAST(NULL AS BLOB)) AS noneT, '' AS noneH, typeof(b2.data) AS otherT, hex(b2.data) AS otherH FROM lit_blobs b LEFT JOIN lit_blobs b2 ON b2.id = b.id AND b2.id = 'e' ORDER BY b.id",
          {},
          ["none", "other"],
        ),
    ),
    derived: pair(
      () => {
        const d = select(BLOBS.id, cast(BLOBS.data, "BLOB").as("bytes")).from(BLOBS).where(BLOBS.id.ne("w")).as("d");
        return db.select(BLOBS.id, d.bytes).from(BLOBS).leftJoin(d).on(d.id.eq(BLOBS.id)).orderBy(BLOBS.id.asc()).fetch();
      },
      () =>
        blobRows(
          app,
          "SELECT x.id AS id, typeof(d.bytes) AS bytesT, hex(d.bytes) AS bytesH FROM lit_blobs x LEFT JOIN (SELECT id, data AS bytes FROM lit_blobs WHERE id <> 'w') d ON d.id = x.id ORDER BY x.id",
          {},
          ["bytes"],
        ),
    ),
    emptyBound: attempt(() => db.select(cast(new Uint8Array(0), "BLOB").as("b")).from(BLOBS).fetch()),
  };
}

function integerCases(app: App) {
  const db = createDbx(app);
  db.update(ITEMS).set({ score: cast("9007199254740993", "INTEGER") }).where(ITEMS.title.eq("big")).execute();
  return {
    stored: rawRows(app, "SELECT typeof(score) AS t, score = 9007199254740993 AS exact FROM lit_items WHERE title = 'big'", {}, { t: "", exact: false })[0],
    plain: pair(
      () => db.select(ITEMS.score).from(ITEMS).where(ITEMS.title.eq("big")).fetch(),
      () => rawRows(app, "SELECT score FROM lit_items WHERE title = 'big'", {}, { score: -0 }),
    ),
    text: pair(
      () => db.select(cast(ITEMS.score, "TEXT").as("score")).from(ITEMS).where(ITEMS.title.eq("big")).fetch(),
      () => rawRows(app, "SELECT CAST(score AS TEXT) AS score FROM lit_items WHERE title = 'big'", {}, { score: "" }),
    ),
    filter: pair(
      () => db.select(ITEMS.title).from(ITEMS).where(ITEMS.score.eq(cast("9007199254740993", "INTEGER"))).fetch(),
      () => rawRows(app, "SELECT title FROM lit_items WHERE score = CAST({:v} AS INTEGER)", { v: "9007199254740993" }, { title: "" }),
    ),
  };
}

export function run(app: App, name: string): unknown {
  try {
    switch (name) {
      case "setup":
        for (const sql of SETUP) app.db().newQuery(sql).bind({}).execute();
        return rawRows(app, "SELECT COUNT(*) AS n FROM lit_blobs", {}, { n: 0 })[0];
      case "literals":
        return literalCases(app);
      case "blobs":
        return blobCases(app);
      case "integers":
        return integerCases(app);
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: String(error) };
  }
}
