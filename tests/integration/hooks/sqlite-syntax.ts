import { EMPTY_CONDITION, alias, and, collection, f, not, or, table } from "pb-query";
import { createDbx, dbxExp, prepareDbxExp, type JsvmApp, type JsvmDbx, type JsvmWritableRecord } from "pb-query/jsvm";
import { collate, count, exists, glob, match, notGlob, param, select, unaryPlus, type CompiledSql } from "pb-query/sql";
import { attempt, rawRows } from "./raw-sql.js";

declare const arrayOf: <T>(model: T) => ArrayLike<T>;
declare const nullString: () => unknown;
declare const nullFloat: () => unknown;
declare const Record: new () => JsvmWritableRecord;

interface RawQuery {
  bind(params: Record<string, unknown>): { all(rows: unknown): void; execute(): unknown };
}

/** The native app.recordQuery() select builder, with the join and build methods the consumer's FTS path uses. */
interface NativeRecordQuery {
  innerJoin(table: string, on: unknown): NativeRecordQuery;
  andWhere(expression: unknown): NativeRecordQuery;
  orderBy(...columns: string[]): NativeRecordQuery;
  limit(count: number): NativeRecordQuery;
  all(records: unknown): void;
  build(): { sql(): string; params(): Record<string, unknown> };
}

interface RawApp {
  db(): { newQuery(sql: string): RawQuery };
  runInTransaction(fn: (txApp: JsvmApp & RawApp) => void): void;
}

type App = JsvmApp & RawApp;

/** app.recordQuery() typed with the dbx select methods pb-query's JsvmRecordQuery leaves out. */
const recordQuery = (app: App, collection: string) => (app as unknown as { recordQuery(name: string): NativeRecordQuery }).recordQuery(collection);

const HANDLES = collection("sx_handles", "base", {
  id: f.text({ required: true }),
  handle: f.text({ required: true }),
});
const ENTRIES = collection("sx_entries", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  kind: f.select(["a", "b", "c"]),
  released: f.date(),
  score: f.number(),
  owner: f.relation("sx_handles"),
});
/** The same stored score column declared as text, so a text value can be compared with it in the affinity case. */
const ENTRIES_TEXT_SCORE = collection("sx_entries", "base", { id: f.text({ required: true }), score: f.text() });
const PARTS = collection("sx_parts", "base", {
  id: f.text({ required: true }),
  entry: f.relation("sx_entries"),
  lanes: f.number(),
  level: f.number(),
});
const FTS = table("sx_entries_fts", { title: f.text(), entryId: f.text() });
const FA = alias(FTS, "fa");
const FB = alias(FTS, "fb");

const FTS_SETUP = [
  "CREATE VIRTUAL TABLE IF NOT EXISTS sx_entries_fts USING fts5(title, entryId UNINDEXED, tokenize = 'trigram')",
  "DELETE FROM sx_entries_fts",
  "INSERT INTO sx_entries_fts (title, entryId) SELECT title, id FROM sx_entries",
];

const pair = (pbq: () => unknown, hand: () => unknown) => ({ pbq: attempt(pbq), hand: attempt(hand) });

const plan = (app: RawApp, query: { sql: string; params: Record<string, unknown> }) =>
  rawRows(app, `EXPLAIN QUERY PLAN ${query.sql}`, query.params, { id: 0, parent: 0, notused: 0, detail: "" }).map((row) => row.detail as string);

const nativePlan = (app: RawApp, query: NativeRecordQuery) => {
  const built = query.build();
  return plan(app, { sql: built.sql(), params: built.params() });
};

const idOf = (app: RawApp, handle: string) => rawRows(app, "SELECT id FROM sx_handles WHERE handle = {:handle}", { handle }, { id: "" })[0]?.id as string;

function collateCases(app: App) {
  const db = createDbx(app);
  const bob = idOf(app, "bob");
  const handles = (sql: string, params: Record<string, unknown>) => () => rawRows(app, sql, params, { handle: "" });
  return {
    eq: pair(
      () => db.select(HANDLES.handle).from(HANDLES).where(collate(HANDLES.handle, "NOCASE").eq("ANN").and(HANDLES.id.ne(bob))).fetch(),
      handles("SELECT handle FROM sx_handles WHERE handle COLLATE NOCASE = {:h} AND id <> {:x}", { h: "ANN", x: bob }),
    ),
    nonAscii: pair(
      () => db.select(HANDLES.handle).from(HANDLES).where(collate(HANDLES.handle, "NOCASE").eq("ÉMILE")).fetch(),
      handles("SELECT handle FROM sx_handles WHERE handle COLLATE NOCASE = {:h}", { h: "ÉMILE" }),
    ),
    in: pair(
      () =>
        db
          .select(HANDLES.handle)
          .from(HANDLES)
          .where(collate(HANDLES.handle, "NOCASE").in(["ANN", "BOB", "émile", "USER22"]))
          .orderBy(HANDLES.handle.asc())
          .fetch(),
      handles("SELECT handle FROM sx_handles WHERE handle COLLATE NOCASE IN ({:a}, {:b}, {:c}, {:d}) ORDER BY handle", { a: "ANN", b: "BOB", c: "émile", d: "USER22" }),
    ),
    notIn: pair(
      () => db.select(HANDLES.handle).from(HANDLES).where(collate(HANDLES.handle, "NOCASE").notIn(["ANN", "USER1"])).orderBy(HANDLES.handle.asc()).fetch(),
      handles("SELECT handle FROM sx_handles WHERE handle COLLATE NOCASE NOT IN ({:a}, {:b}) ORDER BY handle", { a: "ANN", b: "USER1" }),
    ),
    between: pair(
      () =>
        db
          .select(HANDLES.handle)
          .from(HANDLES)
          .where(collate(HANDLES.handle, "NOCASE").between("B", "D"))
          .orderBy(collate(HANDLES.handle, "NOCASE").asc())
          .fetch(),
      handles("SELECT handle FROM sx_handles WHERE handle COLLATE NOCASE BETWEEN {:lo} AND {:hi} ORDER BY handle COLLATE NOCASE", { lo: "B", hi: "D" }),
    ),
    notBetween: pair(
      () => db.select(HANDLES.handle).from(HANDLES).where(collate(HANDLES.handle, "NOCASE").notBetween("b", "u")).orderBy(HANDLES.handle.asc()).fetch(),
      handles("SELECT handle FROM sx_handles WHERE handle COLLATE NOCASE NOT BETWEEN {:lo} AND {:hi} ORDER BY handle", { lo: "b", hi: "u" }),
    ),
    binary: pair(
      () => db.select(HANDLES.handle).from(HANDLES).where(collate(HANDLES.handle, "BINARY").in(["ann", "Ann"])).fetch(),
      handles("SELECT handle FROM sx_handles WHERE handle COLLATE BINARY IN ({:a}, {:b})", { a: "ann", b: "Ann" }),
    ),
    rtrim: pair(
      () => db.select(HANDLES.handle).from(HANDLES).where(collate(HANDLES.handle, "RTRIM").eq("Dan")).fetch(),
      handles("SELECT handle FROM sx_handles WHERE handle COLLATE RTRIM = {:h}", { h: "Dan" }),
    ),
    leftJoin: pair(
      () =>
        db
          .select(ENTRIES.title, collate(HANDLES.handle, "NOCASE").as("owner"))
          .from(ENTRIES)
          .leftJoin(HANDLES)
          .on(HANDLES.id.eq(ENTRIES.owner))
          .orderBy(ENTRIES.title.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT sx_entries.title AS title, sx_handles.handle COLLATE NOCASE AS owner FROM sx_entries LEFT JOIN sx_handles ON sx_handles.id = sx_entries.owner ORDER BY sx_entries.title",
          {},
          { title: "", owner: nullString() },
        ),
    ),
    orderBy: pair(
      () => db.select(HANDLES.handle).from(HANDLES).orderBy(collate(HANDLES.handle, "NOCASE").desc(), HANDLES.id.asc()).fetch(),
      handles("SELECT handle FROM sx_handles ORDER BY handle COLLATE NOCASE DESC, id ASC", {}),
    ),
    groupBy: pair(
      () =>
        db
          .select(collate(ENTRIES.title, "NOCASE").as("title"), count().as("n"))
          .from(ENTRIES)
          .groupBy(collate(ENTRIES.title, "NOCASE"))
          .orderBy(collate(ENTRIES.title, "NOCASE").asc())
          .fetch(),
      () =>
        rawRows(app, "SELECT title COLLATE NOCASE AS title, COUNT(*) AS n FROM sx_entries GROUP BY title COLLATE NOCASE ORDER BY title COLLATE NOCASE", {}, { title: "", n: 0 }),
    ),
  };
}

const GLOB_PATTERNS = ["user[0-9]", "user[0-9][0-9][0-9]", "*[0-9]*", "?nn", "[A-Z]*", "[^a-z]*", "ann", "Ann", "*' OR '1'='1"];

function globCases(app: App) {
  const db = createDbx(app);
  const handles = (sql: string, params: Record<string, unknown>) => () => rawRows(app, sql, params, { handle: "" });
  return {
    patterns: GLOB_PATTERNS.map((pattern) => ({
      pattern,
      glob: pair(
        () => db.select(HANDLES.handle).from(HANDLES).where(glob(HANDLES.handle, pattern)).orderBy(HANDLES.handle.asc()).fetch(),
        handles("SELECT handle FROM sx_handles WHERE handle GLOB {:p} ORDER BY handle", { p: pattern }),
      ),
      notGlob: pair(
        () => db.select(HANDLES.handle).from(HANDLES).where(notGlob(HANDLES.handle, pattern)).orderBy(HANDLES.handle.asc()).fetch(),
        handles("SELECT handle FROM sx_handles WHERE handle NOT GLOB {:p} ORDER BY handle", { p: pattern }),
      ),
    })),
    nullOwner: pair(
      () =>
        db
          .select(ENTRIES.title)
          .from(ENTRIES)
          .leftJoin(HANDLES)
          .on(HANDLES.id.eq(ENTRIES.owner))
          .where(or(glob(HANDLES.handle, "*"), notGlob(HANDLES.handle, "*")))
          .orderBy(ENTRIES.title.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT sx_entries.title AS title FROM sx_entries LEFT JOIN sx_handles ON sx_handles.id = sx_entries.owner WHERE sx_handles.handle GLOB {:a} OR sx_handles.handle NOT GLOB {:b} ORDER BY sx_entries.title",
          { a: "*", b: "*" },
          { title: "" },
        ),
    ),
    withRange: pair(
      () =>
        db
          .select(HANDLES.handle)
          .from(HANDLES)
          .where(glob(HANDLES.handle, "*[0-9]").and(collate(HANDLES.handle, "NOCASE").between("u", "uz")))
          .orderBy(collate(HANDLES.handle, "NOCASE").asc())
          .fetch(),
      handles("SELECT handle FROM sx_handles WHERE handle GLOB {:p} AND handle COLLATE NOCASE BETWEEN {:lo} AND {:hi} ORDER BY handle COLLATE NOCASE", {
        p: "*[0-9]",
        lo: "u",
        hi: "uz",
      }),
    ),
  };
}

const FTS_QUERIES = ["alpha", '"alpha song"', "alp*", '"zeta\'s"', "alpha OR beta", "", "alpha AND", 'x\'; DROP TABLE sx_entries; --'];

function ftsCases(app: App, dbx: JsvmDbx) {
  const db = createDbx(app);
  const ftsRows = (sql: string, params: Record<string, unknown>) => () => rawRows(app, sql, params, { entryId: "", title: "" });
  const titles = (sql: string, params: Record<string, unknown>) => () => rawRows(app, sql, params, { title: "" });
  const nativeIds = (query: NativeRecordQuery) => {
    const records = arrayOf(new Record());
    query.all(records);
    return records;
  };
  return {
    queries: FTS_QUERIES.map((q) => ({
      q,
      table: pair(
        () => db.select(FTS.entryId, FTS.title).from(FTS).where(match(FTS, q)).orderBy(FTS.title.asc()).fetch(),
        ftsRows("SELECT entryId, title FROM sx_entries_fts WHERE sx_entries_fts MATCH {:q} ORDER BY title", { q }),
      ),
      column: pair(
        () => db.select(FTS.entryId, FTS.title).from(FTS).where(match(FTS.title, q)).orderBy(FTS.title.asc()).fetch(),
        ftsRows("SELECT entryId, title FROM sx_entries_fts WHERE title MATCH {:q} ORDER BY title", { q }),
      ),
    })),
    join: pair(
      () =>
        db
          .select(ENTRIES.title)
          .from(ENTRIES)
          .innerJoin(FTS)
          .on(FTS.entryId.eq(ENTRIES.id))
          .where(match(FTS, "alpha"))
          .orderBy(ENTRIES.title.asc())
          .fetch(),
      titles(
        "SELECT sx_entries.title AS title FROM sx_entries JOIN sx_entries_fts ON sx_entries_fts.entryId = sx_entries.id WHERE sx_entries_fts MATCH {:q} ORDER BY sx_entries.title",
        { q: "alpha" },
      ),
    ),
    alias: pair(
      () => db.select(FA.entryId, FA.title).from(FA).where(match(FA, "alpha")).orderBy(FA.title.asc()).fetch(),
      ftsRows("SELECT fa.entryId AS entryId, fa.title AS title FROM sx_entries_fts fa WHERE fa.sx_entries_fts MATCH {:q} ORDER BY fa.title", { q: "alpha" }),
    ),
    nested: pair(
      () =>
        db
          .select(ENTRIES.title)
          .from(ENTRIES)
          .where(exists(select(FA.entryId).from(FA).where(match(FA, "eta").and(FA.entryId.eq(ENTRIES.id)))))
          .orderBy(ENTRIES.title.asc())
          .fetch(),
      titles(
        "SELECT title FROM sx_entries WHERE EXISTS (SELECT fa.entryId FROM sx_entries_fts fa WHERE fa.sx_entries_fts MATCH {:q} AND fa.entryId = sx_entries.id) ORDER BY title",
        { q: "eta" },
      ),
    ),
    selfJoin: pair(
      () =>
        db
          .select(FA.title)
          .from(FA)
          .innerJoin(FB)
          .on(FB.entryId.eq(FA.entryId))
          .where(match(FA, "alpha").and(match(FB.title, "song")))
          .fetch(),
      titles(
        "SELECT fa.title AS title FROM sx_entries_fts fa JOIN sx_entries_fts fb ON fb.entryId = fa.entryId WHERE fa.sx_entries_fts MATCH {:a} AND fb.title MATCH {:b}",
        { a: "alpha", b: "song" },
      ),
    ),
    underNot: pair(
      () => db.select(FTS.title).from(FTS).where(not(match(FTS, "alpha"))).fetch(),
      titles("SELECT title FROM sx_entries_fts WHERE NOT (sx_entries_fts MATCH {:q})", { q: "alpha" }),
    ),
    underOr: pair(
      () => db.select(FTS.title).from(FTS).where(or(match(FTS, "alpha"), FTS.entryId.eq("none"))).fetch(),
      titles("SELECT title FROM sx_entries_fts WHERE sx_entries_fts MATCH {:q} OR entryId = {:id}", { q: "alpha", id: "none" }),
    ),
    records: {
      pbq: nativeIds(
        recordQuery(app, "sx_entries")
          .innerJoin("sx_entries_fts", dbxExp(dbx, [ENTRIES, FTS], FTS.entryId.eq(ENTRIES.id), "j"))
          .andWhere(dbxExp(dbx, [ENTRIES, FTS], match(FTS, "alpha"), "m"))
          .andWhere(dbxExp(dbx, [ENTRIES, FTS], unaryPlus(ENTRIES.kind).eq("a"), "k"))
          .orderBy("sx_entries.id ASC"),
      ),
      hand: nativeIds(
        recordQuery(app, "sx_entries")
          .innerJoin("sx_entries_fts", dbx.exp("sx_entries_fts.entryId = sx_entries.id"))
          .andWhere(dbx.exp("sx_entries_fts MATCH {:q}", { q: "alpha" }))
          .andWhere(dbx.exp("+sx_entries.kind = {:kind}", { kind: "a" }))
          .orderBy("sx_entries.id ASC"),
      ),
    },
  };
}

function unaryPlusCases(app: App) {
  const db = createDbx(app);
  const counted = (sql: string, params: Record<string, unknown>) => () => rawRows(app, sql, params, { n: 0 });
  return {
    types: pair(
      () =>
        db
          .select(unaryPlus(ENTRIES.title).as("t"), unaryPlus(ENTRIES.score).as("s"), unaryPlus(HANDLES.handle).as("h"))
          .from(ENTRIES)
          .leftJoin(HANDLES)
          .on(HANDLES.id.eq(ENTRIES.owner))
          .orderBy(ENTRIES.title.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT +sx_entries.title AS t, +sx_entries.score AS s, +sx_handles.handle AS h FROM sx_entries LEFT JOIN sx_handles ON sx_handles.id = sx_entries.owner ORDER BY sx_entries.title",
          {},
          { t: "", s: nullFloat(), h: nullString() },
        ),
    ),
    affinityPlain: pair(
      () => db.select(count().as("n")).from(ENTRIES_TEXT_SCORE).where(ENTRIES_TEXT_SCORE.score.eq("5")).fetch(),
      counted("SELECT COUNT(*) AS n FROM sx_entries WHERE score = {:v}", { v: "5" }),
    ),
    affinityPlus: pair(
      () => db.select(count().as("n")).from(ENTRIES_TEXT_SCORE).where(unaryPlus(ENTRIES_TEXT_SCORE.score).eq("5")).fetch(),
      counted("SELECT COUNT(*) AS n FROM sx_entries WHERE +score = {:v}", { v: "5" }),
    ),
  };
}

/** The consumer shapes: DSL and vanilla plans and rows on the same connection. */
function shapeCases(app: App, dbx: JsvmDbx) {
  const db = createDbx(app);
  const bob = idOf(app, "bob");
  const byPlan = (query: { readonly query: { compile(): CompiledSql }; fetch(): unknown }, hand: CompiledSql, shape: Record<string, unknown>) => ({
    pbq: plan(app, query.query.compile()),
    hand: plan(app, hand),
    rows: pair(() => query.fetch(), () => rawRows(app, hand.sql, hand.params, shape)),
  });
  const kindOrder = [ENTRIES.released.desc(), ENTRIES.id.desc()] as const;
  const kindPlain = db.select(ENTRIES.id).from(ENTRIES).where(ENTRIES.kind.eq("a")).orderBy(...kindOrder);
  const kindPlus = db.select(ENTRIES.id).from(ENTRIES).where(unaryPlus(ENTRIES.kind).eq("a")).orderBy(...kindOrder);
  const titleRange = collate(ENTRIES.title, "NOCASE").between("a", "m");
  const recordJoin = (pbq: boolean) =>
    pbq
      ? recordQuery(app, "sx_entries")
          .innerJoin("sx_entries_fts", dbxExp(dbx, [ENTRIES, FTS], FTS.entryId.eq(ENTRIES.id), "j"))
          .andWhere(dbxExp(dbx, [ENTRIES, FTS], match(FTS, "alpha"), "m"))
      : recordQuery(app, "sx_entries")
          .innerJoin("sx_entries_fts", dbx.exp("sx_entries_fts.entryId = sx_entries.id"))
          .andWhere(dbx.exp("sx_entries_fts MATCH {:q}", { q: "alpha" }));
  return {
    handleEq: byPlan(
      db.select(HANDLES.handle).from(HANDLES).where(collate(HANDLES.handle, "NOCASE").eq("ann").and(HANDLES.id.ne(bob))),
      { sql: "SELECT handle FROM sx_handles WHERE handle COLLATE NOCASE = {:h} AND id <> {:x}", params: { h: "ann", x: bob } },
      { handle: "" },
    ),
    handleIn: byPlan(
      db.select(HANDLES.handle).from(HANDLES).where(collate(HANDLES.handle, "NOCASE").in(["ann", "bob"])),
      { sql: "SELECT handle FROM sx_handles WHERE handle COLLATE NOCASE IN ({:a}, {:b})", params: { a: "ann", b: "bob" } },
      { handle: "" },
    ),
    handleRange: byPlan(
      db
        .select(HANDLES.handle)
        .from(HANDLES)
        .where(collate(HANDLES.handle, "NOCASE").between("u", "uz").and(glob(HANDLES.handle, "*[0-9]")))
        .orderBy(collate(HANDLES.handle, "NOCASE").asc()),
      {
        sql: "SELECT handle FROM sx_handles WHERE handle COLLATE NOCASE BETWEEN {:lo} AND {:hi} AND handle GLOB {:p} ORDER BY handle COLLATE NOCASE",
        params: { lo: "u", hi: "uz", p: "*[0-9]" },
      },
      { handle: "" },
    ),
    ftsJoin: byPlan(
      db.select(ENTRIES.title).from(ENTRIES).innerJoin(FTS).on(FTS.entryId.eq(ENTRIES.id)).where(match(FTS, "alpha")),
      {
        sql: "SELECT sx_entries.title AS title FROM sx_entries JOIN sx_entries_fts ON sx_entries_fts.entryId = sx_entries.id WHERE sx_entries_fts MATCH {:q}",
        params: { q: "alpha" },
      },
      { title: "" },
    ),
    recordJoin: { pbq: nativePlan(app, recordJoin(true)), hand: nativePlan(app, recordJoin(false)) },
    kindPlain: byPlan(
      kindPlain,
      { sql: "SELECT id FROM sx_entries WHERE kind = {:k} ORDER BY released DESC, id DESC", params: { k: "a" } },
      { id: "" },
    ),
    kindPlus: byPlan(
      kindPlus,
      { sql: "SELECT id FROM sx_entries WHERE +kind = {:k} ORDER BY released DESC, id DESC", params: { k: "a" } },
      { id: "" },
    ),
    titleKindPlain: byPlan(
      db.select(ENTRIES.id).from(ENTRIES).where(titleRange.and(ENTRIES.kind.eq("a"))).orderBy(...kindOrder),
      {
        sql: "SELECT id FROM sx_entries WHERE title COLLATE NOCASE BETWEEN {:lo} AND {:hi} AND kind = {:k} ORDER BY released DESC, id DESC",
        params: { lo: "a", hi: "m", k: "a" },
      },
      { id: "" },
    ),
    titleKindPlus: byPlan(
      db.select(ENTRIES.id).from(ENTRIES).where(titleRange.and(unaryPlus(ENTRIES.kind).eq("a"))).orderBy(...kindOrder),
      {
        sql: "SELECT id FROM sx_entries WHERE title COLLATE NOCASE BETWEEN {:lo} AND {:hi} AND +kind = {:k} ORDER BY released DESC, id DESC",
        params: { lo: "a", hi: "m", k: "a" },
      },
      { id: "" },
    ),
    levelBetween: byPlan(
      db
        .select(ENTRIES.id)
        .from(ENTRIES)
        .where(exists(select(PARTS.id).from(PARTS).where(and(PARTS.entry.eq(ENTRIES.id), PARTS.lanes.eq(4), PARTS.level.between(5, 10)))))
        .orderBy(ENTRIES.id.asc()),
      {
        sql: "SELECT id FROM sx_entries WHERE EXISTS (SELECT sx_parts.id FROM sx_parts WHERE sx_parts.entry = sx_entries.id AND sx_parts.lanes = {:lanes} AND sx_parts.level BETWEEN {:lo} AND {:hi}) ORDER BY id",
        params: { lanes: 4, lo: 5, hi: 10 },
      },
      { id: "" },
    ),
  };
}

/** Plans and rows inside a transaction rolled back by throwing, so ANALYZE statistics do not outlive the phase. */
function phase(app: App, dbx: JsvmDbx, analyzed: boolean): unknown {
  let result: unknown;
  try {
    app.runInTransaction((tx) => {
      if (analyzed) tx.db().newQuery("ANALYZE").bind({}).execute();
      result = shapeCases(tx, dbx);
      throw new Error("roll back");
    });
  } catch (error) {
    if (!String(error).includes("roll back")) throw error;
  }
  return result;
}

type Kind = "a" | "b" | "c";
const KINDS: readonly Kind[] = ["a", "b", "c"];

/** Compiled once per JSVM runtime, as a consumer keeps them, and bound per call with that call's dbx. */
const JOIN_PLAN = prepareDbxExp([ENTRIES, FTS], FTS.entryId.eq(ENTRIES.id), "j");
const MATCH_PLAN = prepareDbxExp([ENTRIES, FTS], match(FTS, param.text("query")), "m");
const KIND_PLAN = prepareDbxExp(ENTRIES, unaryPlus(ENTRIES.kind).eq(param.oneOf("kind", ["a", "b", "c"])), "k");
const SEARCH_PLAN = prepareDbxExp(
  [ENTRIES, FTS],
  and(match(FTS, param.text("query")), unaryPlus(ENTRIES.kind).eq(param.oneOf("kind", ["a", "b", "c"]))),
  "m",
);

const FTS_PATHS = ["hand", "dsl3", "dsl2", "prepared3", "prepared2"] as const;
type FtsPath = (typeof FTS_PATHS)[number];

/** The consumer's FTS Record search (JOIN + MATCH + unary plus kind + ORDER BY + LIMIT) through one of the five paths. */
function ftsSearch(app: App, dbx: JsvmDbx, path: FtsPath, query: string, kind: Kind): NativeRecordQuery {
  const base = recordQuery(app, "sx_entries");
  let joined: NativeRecordQuery;
  switch (path) {
    case "hand":
      joined = base
        .innerJoin("sx_entries_fts", dbx.exp("sx_entries_fts.entryId = sx_entries.id"))
        .andWhere(dbx.exp("sx_entries_fts MATCH {:q}", { q: query }))
        .andWhere(dbx.exp("+sx_entries.kind = {:kind}", { kind }));
      break;
    case "dsl3":
      joined = base
        .innerJoin("sx_entries_fts", dbxExp(dbx, [ENTRIES, FTS], FTS.entryId.eq(ENTRIES.id), "j"))
        .andWhere(dbxExp(dbx, [ENTRIES, FTS], match(FTS, query), "m"))
        .andWhere(dbxExp(dbx, ENTRIES, unaryPlus(ENTRIES.kind).eq(kind), "k"));
      break;
    case "dsl2":
      joined = base
        .innerJoin("sx_entries_fts", dbxExp(dbx, [ENTRIES, FTS], FTS.entryId.eq(ENTRIES.id), "j"))
        .andWhere(dbxExp(dbx, [ENTRIES, FTS], and(match(FTS, query), unaryPlus(ENTRIES.kind).eq(kind)), "m"));
      break;
    case "prepared3":
      joined = base
        .innerJoin("sx_entries_fts", JOIN_PLAN.bind(dbx, {}))
        .andWhere(MATCH_PLAN.bind(dbx, { query }))
        .andWhere(KIND_PLAN.bind(dbx, { kind }));
      break;
    case "prepared2":
      joined = base.innerJoin("sx_entries_fts", JOIN_PLAN.bind(dbx, {})).andWhere(SEARCH_PLAN.bind(dbx, { query, kind }));
      break;
  }
  return joined.orderBy("sx_entries.id ASC").limit(10);
}

/** The Records as e.json serializes them, and the hidden field read through get(). */
function recordsOf(query: NativeRecordQuery): { records: ArrayLike<JsvmWritableRecord>; secrets: unknown[] } {
  const records = arrayOf(new Record());
  query.all(records);
  const secrets: unknown[] = [];
  for (let i = 0; i < records.length; i++) secrets.push((records[i] as JsvmWritableRecord).getString("secret"));
  return { records, secrets };
}

/** The search inputs of the perf fixture sx-search-fts-records: a 90-query cycle of song phrases with a/b/c kinds. */
const FTS_CYCLE = Array.from({ length: 90 }, (_, i) => ({ q: `"Song ${10 + (i % 90)}"`, kind: KINDS[i % 3] as Kind }));

/** Runs one path between two marker statements, so the spec counts the statements PocketBase --dev logged for it. */
function marked<T>(app: App, name: string, run: () => T): T {
  const marker = (edge: string) => app.db().newQuery(`SELECT 'pbqfts-${edge}-${name}'`).bind({}).execute();
  marker("begin");
  try {
    return run();
  } finally {
    marker("end");
  }
}

function preparedFtsCases(app: App, dbx: JsvmDbx) {
  const inputs = [...FTS_QUERIES.flatMap((q) => KINDS.map((kind) => ({ q, kind }))), ...FTS_CYCLE];
  const outcomes = inputs.map(({ q, kind }, index) => ({
    q,
    kind,
    paths: Object.fromEntries(FTS_PATHS.map((path) => [path, marked(app, `${index}-${path}`, () => attempt(() => recordsOf(ftsSearch(app, dbx, path, q, kind))))])),
  }));
  const shapes = Object.fromEntries(
    FTS_PATHS.map((path) => {
      const query = ftsSearch(app, dbx, path, "alpha", "a");
      return [path, { sql: query.build().sql(), plan: nativePlan(app, query) }];
    }),
  );
  return { outcomes, shapes };
}

/** Records of sx_handles or sx_entries filtered by one native expression, with the plan of that query. */
function filtered(app: App, collectionName: string, expression: unknown) {
  const query = () => recordQuery(app, collectionName).andWhere(expression).orderBy(`${collectionName}.id ASC`);
  return { rows: attempt(() => recordsOf(query()).records), plan: nativePlan(app, query()) };
}

/** Records of sx_entries joined with the FTS table and filtered by one native expression, with the plan of that query. */
function ftsFiltered(app: App, dbx: JsvmDbx, expression: unknown) {
  const query = () => recordQuery(app, "sx_entries").innerJoin("sx_entries_fts", JOIN_PLAN.bind(dbx, {})).andWhere(expression).orderBy("sx_entries.id ASC");
  return { rows: attempt(() => recordsOf(query()).records), plan: nativePlan(app, query()) };
}

/** A prepared MATCH under an always-true or() next to the dbxExp() of its literal twin, which folds to the empty condition. */
function ftsOrTwin(app: App, dbx: JsvmDbx, build: (query: unknown) => unknown) {
  const prepared = prepareDbxExp([ENTRIES, FTS], build(param.text("q")) as never, "m").bind(dbx, { q: "alpha" } as never);
  return { pbq: ftsFiltered(app, dbx, prepared), hand: ftsFiltered(app, dbx, dbxExp(dbx, [ENTRIES, FTS], build("alpha") as never, "m")) };
}

function preparedShapeCases(app: App, dbx: JsvmDbx) {
  const handles = (slotted: unknown, literal: unknown) => ({ pbq: filtered(app, "sx_handles", slotted), hand: filtered(app, "sx_handles", literal) });
  const entries = (slotted: unknown, literal: unknown) => ({ pbq: filtered(app, "sx_entries", slotted), hand: filtered(app, "sx_entries", literal) });
  const nocase = collate(HANDLES.handle, "NOCASE");
  const level = exists(select(PARTS.id).from(PARTS).where(PARTS.entry.eq(ENTRIES.id).and(PARTS.level.gt(param.int("level")))));
  const literalLevel = exists(select(PARTS.id).from(PARTS).where(PARTS.entry.eq(ENTRIES.id).and(PARTS.level.gt(10))));
  const kindSlot = ENTRIES.kind.eq(param.oneOf("kind", ["a", "b", "c"]));
  return {
    shapes: {
      collateEq: handles(prepareDbxExp(HANDLES, nocase.eq(param.text("h")), "s").bind(dbx, { h: "ANN" }), dbxExp(dbx, HANDLES, nocase.eq("ANN"), "s")),
      collateIn: handles(
        prepareDbxExp(HANDLES, nocase.in([param.text("a"), "BOB"]), "s").bind(dbx, { a: "ANN" }),
        dbxExp(dbx, HANDLES, nocase.in(["ANN", "BOB"]), "s"),
      ),
      collateNotIn: handles(
        prepareDbxExp(HANDLES, nocase.notIn([param.text("a"), "USER1"]), "s").bind(dbx, { a: "ANN" }),
        dbxExp(dbx, HANDLES, nocase.notIn(["ANN", "USER1"]), "s"),
      ),
      glob: handles(prepareDbxExp(HANDLES, glob(HANDLES.handle, param.text("p")), "s").bind(dbx, { p: "user[0-9]*" }), dbxExp(dbx, HANDLES, glob(HANDLES.handle, "user[0-9]*"), "s")),
      notGlob: handles(
        prepareDbxExp(HANDLES, notGlob(HANDLES.handle, param.text("p")), "s").bind(dbx, { p: "user[0-9]*" }),
        dbxExp(dbx, HANDLES, notGlob(HANDLES.handle, "user[0-9]*"), "s"),
      ),
      between: handles(
        prepareDbxExp(HANDLES, nocase.between(param.text("lo"), param.text("hi")), "s").bind(dbx, { lo: "B", hi: "D" }),
        dbxExp(dbx, HANDLES, nocase.between("B", "D"), "s"),
      ),
      notBetween: handles(
        prepareDbxExp(HANDLES, nocase.notBetween(param.text("lo"), "u"), "s").bind(dbx, { lo: "b" }),
        dbxExp(dbx, HANDLES, nocase.notBetween("b", "u"), "s"),
      ),
      scoreBetween: entries(
        prepareDbxExp(ENTRIES, ENTRIES.score.between(param.number("lo"), param.number("hi")), "s").bind(dbx, { lo: 3, hi: 12 }),
        dbxExp(dbx, ENTRIES, ENTRIES.score.between(3, 12), "s"),
      ),
      kindIn: entries(
        prepareDbxExp(ENTRIES, ENTRIES.kind.in([param.oneOf("kind", ["a", "b", "c"]), "c"]), "s").bind(dbx, { kind: "a" }),
        dbxExp(dbx, ENTRIES, ENTRIES.kind.in(["a", "c"]), "s"),
      ),
      kindNotIn: entries(
        prepareDbxExp(ENTRIES, unaryPlus(ENTRIES.kind).notIn([param.oneOf("kind", ["a", "b", "c"])]), "s").bind(dbx, { kind: "a" }),
        dbxExp(dbx, ENTRIES, unaryPlus(ENTRIES.kind).notIn(["a"]), "s"),
      ),
    },
    keptOr: {
      plain: entries(
        prepareDbxExp(ENTRIES, or(ENTRIES.kind.notIn([]), kindSlot), "s").bind(dbx, { kind: "c" }),
        dbxExp(dbx, ENTRIES, or(ENTRIES.kind.notIn([]), ENTRIES.kind.eq("c")), "s"),
      ),
      underAnd: entries(
        prepareDbxExp(ENTRIES, and(ENTRIES.score.gt(4), or(ENTRIES.kind.notIn([]), kindSlot)), "s").bind(dbx, { kind: "c" }),
        dbxExp(dbx, ENTRIES, and(ENTRIES.score.gt(4), or(ENTRIES.kind.notIn([]), ENTRIES.kind.eq("c"))), "s"),
      ),
      underNot: entries(
        prepareDbxExp(ENTRIES, not(or(ENTRIES.kind.notIn([]), kindSlot)), "s").bind(dbx, { kind: "c" }),
        dbxExp(dbx, ENTRIES, not(or(ENTRIES.kind.notIn([]), ENTRIES.kind.eq("c"))), "s"),
      ),
      exists: entries(
        prepareDbxExp(ENTRIES, or(ENTRIES.kind.notIn([]), level), "s").bind(dbx, { level: 10 }),
        dbxExp(dbx, ENTRIES, or(ENTRIES.kind.notIn([]), literalLevel), "s"),
      ),
    },
    keptOrSql: prepareDbxExp(ENTRIES, or(ENTRIES.kind.notIn([]), kindSlot), "s").sql,
    ftsOr: {
      matchFirst: ftsOrTwin(app, dbx, (q) => or(match(FTS, q as never), EMPTY_CONDITION)),
      matchLast: ftsOrTwin(app, dbx, (q) => or(EMPTY_CONDITION, match(FTS, q as never))),
      underAnd: ftsOrTwin(app, dbx, (q) => and(or(match(FTS, q as never), ENTRIES.kind.notIn([])), ENTRIES.kind.eq("a"))),
      underNot: ftsOrTwin(app, dbx, (q) => not(or(match(FTS, q as never), EMPTY_CONDITION))),
    },
  };
}

const NewRecord = Record as unknown as new (collection: unknown) => JsvmWritableRecord;

/** One plan set through txApp inside runInTransaction around a write, then through app after the rollback. */
function preparedTx(app: App, dbx: JsvmDbx): unknown {
  const search = (reader: App) => {
    const query = recordQuery(reader, "sx_entries")
      .innerJoin("sx_entries_fts", JOIN_PLAN.bind(dbx, {}))
      .andWhere(SEARCH_PLAN.bind(dbx, { query: "omega", kind: "c" }))
      .orderBy("sx_entries.id ASC");
    const { records } = recordsOf(query);
    const titles: string[] = [];
    for (let i = 0; i < records.length; i++) titles.push((records[i] as JsvmWritableRecord).getString("title"));
    return titles;
  };
  const before = search(app);
  let inside: string[] = [];
  let rolledBack = false;
  try {
    app.runInTransaction((tx) => {
      const record = new NewRecord(tx.findCollectionByNameOrId("sx_entries"));
      record.set("title", "Omega Transaction");
      record.set("kind", "c");
      tx.save(record);
      tx.db()
        .newQuery("INSERT INTO sx_entries_fts (title, entryId) VALUES ({:title}, {:id})")
        .bind({ title: "Omega Transaction", id: record.getString("id") })
        .execute();
      inside = search(tx);
      throw new Error("roll back");
    });
  } catch (error) {
    rolledBack = String(error).includes("roll back");
  }
  return { before, inside, rolledBack, after: search(app) };
}

/** Plans kept for the life of the JSVM runtime and bound per request; the twin compiles the same condition under another prefix. */
const HANDLE_PLAN = prepareDbxExp(HANDLES, HANDLES.handle.eq(param.text("handle")), "rb");
const HANDLE_TWIN = prepareDbxExp(HANDLES, HANDLES.handle.eq(param.text("handle")), "rc");

function errorText(run: () => unknown): string {
  try {
    run();
    return "none";
  } catch (error) {
    return String((error as Error).message);
  }
}

/**
 * One request's use of the module-level plan: refused bindings first, then the request's own value through the app, two
 * bindings in one query under the same and under different prefixes, and a row written in a transaction read through txApp
 * and through the outer app.
 */
function rebind(app: App, dbx: JsvmDbx, value: string): unknown {
  const handles = (reader: App, ...expressions: unknown[]) => {
    let query = recordQuery(reader, "sx_handles");
    for (const expression of expressions) query = query.andWhere(expression);
    const { records } = recordsOf(query.orderBy("sx_handles.handle ASC"));
    const found: string[] = [];
    for (let i = 0; i < records.length; i++) found.push((records[i] as JsvmWritableRecord).getString("handle"));
    return found;
  };
  const refused = {
    wrongKey: errorText(() => HANDLE_PLAN.bind(dbx, { handle: value, other: value } as never)),
    missingKey: errorText(() => HANDLE_PLAN.bind(dbx, {} as never)),
    wrongType: errorText(() => HANDLE_PLAN.bind(dbx, { handle: 1 } as never)),
  };
  const bound = HANDLE_PLAN.bind(dbx, { handle: value });
  const written = `${value}-tx`;
  let inside: { txApp: string[]; app: string[] } = { txApp: [], app: [] };
  let rolledBack = false;
  try {
    app.runInTransaction((tx) => {
      const record = new NewRecord(tx.findCollectionByNameOrId("sx_handles"));
      record.set("handle", written);
      tx.save(record);
      const own = HANDLE_PLAN.bind(dbx, { handle: written });
      inside = { txApp: handles(tx, own), app: handles(app, own) };
      throw new Error("roll back");
    });
  } catch (error) {
    rolledBack = String(error).includes("roll back");
  }
  return {
    sql: HANDLE_PLAN.sql,
    slots: HANDLE_PLAN.slots,
    refused,
    params: recordQuery(app, "sx_handles").andWhere(bound).build().params(),
    found: handles(app, bound),
    samePrefix: handles(app, bound, HANDLE_PLAN.bind(dbx, { handle: "zed" })),
    twoPrefixes: handles(app, bound, HANDLE_TWIN.bind(dbx, { handle: "zed" })),
    inside,
    rolledBack,
    after: handles(app, HANDLE_PLAN.bind(dbx, { handle: written })),
  };
}

const MEMBERS = collection("members", "auth", { id: f.text({ required: true }), nickname: f.text({ required: true }) });

function protectedWrite(app: App): unknown {
  const nicknames = () => rawRows(app, "SELECT nickname FROM members ORDER BY id", {}, { nickname: "" });
  const before = nicknames();
  let refused: { name: string; message: string } | undefined;
  try {
    createDbx(app)
      .update(MEMBERS)
      .set({ nickname: collate(MEMBERS.nickname, "NOCASE") })
      .where(unaryPlus(MEMBERS.nickname).eq("x' OR 1=1 --"))
      .execute();
  } catch (caught) {
    refused = { name: (caught as Error).name, message: (caught as Error).message };
  }
  return { refused, unchanged: JSON.stringify(nicknames()) === JSON.stringify(before) };
}

export function run(app: App, dbx: JsvmDbx, name: string, arg: string): unknown {
  try {
    switch (name) {
      case "env":
        return rawRows(app, "SELECT sqlite_version() AS version, sqlite_compileoption_used('ENABLE_FTS5') AS fts5", {}, { version: "", fts5: 0 })[0];
      case "setup":
        for (const sql of FTS_SETUP) app.db().newQuery(sql).bind({}).execute();
        return rawRows(app, "SELECT COUNT(*) AS n FROM sx_entries_fts", {}, { n: 0 })[0];
      case "collate":
        return collateCases(app);
      case "glob":
        return globCases(app);
      case "fts":
        return ftsCases(app, dbx);
      case "unary-plus":
        return unaryPlusCases(app);
      case "plans":
        return phase(app, dbx, arg === "analyzed");
      case "protected-write":
        return protectedWrite(app);
      case "prepared-fts":
        return preparedFtsCases(app, dbx);
      case "prepared-shapes":
        return preparedShapeCases(app, dbx);
      case "prepared-tx":
        return preparedTx(app, dbx);
      case "rebind":
        return rebind(app, dbx, arg);
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: String(error) };
  }
}
