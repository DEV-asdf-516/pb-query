import { alias, collection, f, inSchema, table } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { add, collate, count, countDistinct, fn, indexedBy, joinGroup, literal, mod, mul, notIndexed, pragmaTable, select, star, starOf, values } from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

declare const nullString: () => unknown;
declare const nullFloat: () => unknown;

type App = JsvmApp & RawApp;

const ITEMS = collection("ss_items", "base", { id: f.text({ required: true }), ref: f.text({ required: true }), score: f.number() });
const TAGS = collection("ss_tags", "base", { id: f.text({ required: true }), ref: f.text({ required: true }), label: f.text({ required: true }) });
const NOTES = collection("ss_notes", "base", { id: f.text({ required: true }), ref: f.text({ required: true }), body: f.text({ required: true }) });

const I2 = alias(ITEMS, "i2");

const pair = (pbq: () => unknown, hand: () => unknown) => ({ pbq: attempt(pbq), hand: attempt(hand) });

/** A plain one-column table for IN table, filled by the hook. */
const LIST = table("ss_in_list", { v: f.text() });

function fillList(app: App): void {
  for (const sql of ["CREATE TABLE IF NOT EXISTS ss_in_list (v TEXT)", "DELETE FROM ss_in_list", "INSERT INTO ss_in_list (v) VALUES ('A'), ('C')"]) {
    app.db().newQuery(sql).bind({}).execute();
  }
}

function cases(app: App) {
  fillList(app);
  const db = createDbx(app);
  const mainItems = inSchema("main", ITEMS);
  const mainTags = inSchema("main", TAGS);
  const v = values(["a", 10], ["c", 30], ["z", literal(null)]).as("v");
  return {
    noFrom: pair(
      () => db.select(literal(1).as("one"), add(2, 3).as("sum"), literal("it's").as("text")).fetch(),
      () => rawRows(app, "SELECT 1 AS one, {:a} + {:b} AS sum, 'it''s' AS text", { a: 2, b: 3 }, { one: -0, sum: -0, text: "" }),
    ),
    star: pair(
      () => db.select(star()).from(ITEMS).orderBy(ITEMS.ref.asc()).fetch(),
      () => rawRows(app, "SELECT id, ref, score FROM ss_items ORDER BY ref", {}, { id: "", ref: "", score: -0 }),
    ),
    starOf: pair(
      () => db.select(starOf(TAGS), ITEMS.score).from(ITEMS).leftJoin(TAGS).on(TAGS.ref.eq(ITEMS.ref)).orderBy(ITEMS.ref.asc()).fetch(),
      () =>
        rawRows(app, "SELECT t.id AS id, t.ref AS ref, t.label AS label, i.score AS score FROM ss_items i LEFT JOIN ss_tags t ON t.ref = i.ref ORDER BY i.ref", {}, {
          id: nullString(),
          ref: nullString(),
          label: nullString(),
          score: -0,
        }),
    ),
    duplicateStar: attempt(() => db.select(star()).from(ITEMS, TAGS).fetch()),
    values: pair(
      () => db.values(["a", 1], ["b", literal(null)]).fetch(),
      () => rawRows(app, "VALUES ({:a}, {:b}), ({:c}, NULL)", { a: "a", b: 1, c: "b" }, { column1: "", column2: nullFloat() }),
    ),
    valuesDerived: pair(
      () => db.select(v.column1.as("ref"), v.column2.as("n"), ITEMS.score).from(v).innerJoin(ITEMS).on(ITEMS.ref.eq(v.column1)).orderBy(v.column1.asc()).fetch(),
      () =>
        rawRows(
          app,
          "SELECT v.column1 AS ref, v.column2 AS n, i.score AS score FROM (VALUES ({:a}, {:b}), ({:c}, {:d}), ({:e}, NULL)) v INNER JOIN ss_items i ON i.ref = v.column1 ORDER BY v.column1",
          { a: "a", b: 10, c: "c", d: 30, e: "z" },
          { ref: "", n: nullFloat(), score: -0 },
        ),
    ),
    fromMultiple: pair(
      () => db.select(ITEMS.ref, TAGS.label).from(ITEMS, TAGS).where(TAGS.ref.eq(ITEMS.ref)).orderBy(ITEMS.ref.asc()).fetch(),
      () => rawRows(app, "SELECT i.ref AS ref, t.label AS label FROM ss_items i, ss_tags t WHERE t.ref = i.ref ORDER BY i.ref", {}, { ref: "", label: "" }),
    ),
    joinGroup: pair(
      () =>
        db
          .select(ITEMS.ref, NOTES.body, TAGS.label)
          .from(ITEMS)
          .leftJoin(joinGroup(TAGS).innerJoin(NOTES).on(NOTES.ref.eq(TAGS.ref)))
          .on(TAGS.ref.eq(ITEMS.ref))
          .orderBy(ITEMS.ref.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT i.ref AS ref, n.body AS body, t.label AS label FROM ss_items i LEFT JOIN (ss_tags t INNER JOIN ss_notes n ON n.ref = t.ref) ON t.ref = i.ref ORDER BY i.ref",
          {},
          { ref: "", body: nullString(), label: nullString() },
        ),
    ),
    indexedBy: pair(
      () => db.select(ITEMS.ref).from(indexedBy(ITEMS, "idx_ss_items_ref")).where(ITEMS.ref.gte("b")).orderBy(ITEMS.ref.asc()).fetch(),
      () => rawRows(app, "SELECT ref FROM ss_items INDEXED BY idx_ss_items_ref WHERE ref >= {:r} ORDER BY ref", { r: "b" }, { ref: "" }),
    ),
    indexedPlan: rawRows(
      app,
      `EXPLAIN QUERY PLAN ${select(ITEMS.ref).from(indexedBy(ITEMS, "idx_ss_items_ref")).where(ITEMS.ref.gte("b")).compile().sql}`,
      { p0: "b" },
      { id: 0, parent: 0, notused: 0, detail: "" },
    ).map((row) => row["detail"]),
    notIndexed: pair(
      () => db.select(ITEMS.ref).from(notIndexed(ITEMS)).where(ITEMS.ref.eq("a")).fetch(),
      () => rawRows(app, "SELECT ref FROM ss_items NOT INDEXED WHERE ref = {:r}", { r: "a" }, { ref: "" }),
    ),
    unknownIndex: attempt(() => db.select(ITEMS.ref).from(indexedBy(ITEMS, "nope")).fetch()),
    inTable: pair(
      () => db.select(ITEMS.ref).from(ITEMS).where(fn.upper(ITEMS.ref).inTable(LIST)).orderBy(ITEMS.ref.asc()).fetch(),
      () => rawRows(app, "SELECT ref FROM ss_items WHERE upper(ref) IN ss_in_list ORDER BY ref", {}, { ref: "" }),
    ),
    notInTable: pair(
      () => db.select(ITEMS.ref).from(ITEMS).where(fn.upper(ITEMS.ref).notInTable(inSchema("main", LIST))).orderBy(ITEMS.ref.asc()).fetch(),
      () => rawRows(app, "SELECT ref FROM ss_items WHERE upper(ref) NOT IN main.ss_in_list ORDER BY ref", {}, { ref: "" }),
    ),
    inTableFunction: pair(
      () =>
        db
          .select(ITEMS.ref)
          .from(ITEMS)
          .where(fn.upper(literal("enable_fts5")).inTableFunction(pragmaTable.compileOptions().as("o")).and(fn.upper(ITEMS.ref).notInTableFunction(pragmaTable.compileOptions().as("o"))))
          .orderBy(ITEMS.ref.asc())
          .fetch(),
      () =>
        rawRows(app, "SELECT ref FROM ss_items WHERE upper('enable_fts5') IN pragma_compile_options() AND upper(ref) NOT IN pragma_compile_options() ORDER BY ref", {}, { ref: "" }),
    ),
    schemaTables: pair(
      () =>
        db
          .select(mainItems.ref, mainTags.label)
          .from(mainItems)
          .leftJoin(mainTags)
          .on(mainTags.ref.eq(mainItems.ref))
          .where(mainItems.score.gt(1))
          .orderBy(mainItems.ref.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT main.ss_items.ref AS ref, main.ss_tags.label AS label FROM main.ss_items LEFT JOIN main.ss_tags ON main.ss_tags.ref = main.ss_items.ref WHERE main.ss_items.score > {:s} ORDER BY main.ss_items.ref",
          { s: 1 },
          { ref: "", label: nullString() },
        ),
    ),
    badSchema: attempt(() => inSchema("main x", ITEMS)),
    tableRefs: pair(
      () => [
        db.select(ITEMS.ref).from(ITEMS).orderBy(ITEMS.ref.asc()).fetch(),
        db.select(I2.ref).from(I2).where(I2.score.gt(1)).orderBy(I2.ref.asc()).fetch(),
        db.select(ITEMS.ref).from(joinGroup(ITEMS)).orderBy(ITEMS.ref.asc()).fetch(),
        db.select(ITEMS.ref, TAGS.label).from(ITEMS).innerJoin(TAGS).on(TAGS.ref.eq(ITEMS.ref)).orderBy(ITEMS.ref.asc()).fetch(),
        db.select(ITEMS.ref).from(ITEMS).orderBy(ITEMS.ref.desc()).limit(1).union(select(TAGS.ref).from(TAGS)).orderBy("ref").fetch(),
      ],
      () => [
        rawRows(app, "SELECT ref FROM ss_items ORDER BY ref", {}, { ref: "" }),
        rawRows(app, "SELECT i2.ref AS ref FROM ss_items AS i2 WHERE i2.score > {:s} ORDER BY i2.ref", { s: 1 }, { ref: "" }),
        rawRows(app, "SELECT ref FROM (ss_items) ORDER BY ref", {}, { ref: "" }),
        rawRows(app, "SELECT i.ref AS ref, t.label AS label FROM ss_items i JOIN ss_tags t ON t.ref = i.ref ORDER BY i.ref", {}, { ref: "", label: "" }),
        rawRows(app, "SELECT ref FROM (SELECT ref FROM ss_items ORDER BY ref DESC LIMIT 1) UNION SELECT ref FROM ss_tags ORDER BY ref", {}, { ref: "" }),
      ],
    ),
    selectCore: pair(
      () => [
        db.selectDistinct(TAGS.ref).from(TAGS).orderBy(TAGS.ref.asc()).fetch(),
        db.select(mod(ITEMS.score, 2).as("odd"), count().as("n")).from(ITEMS).groupBy(mod(ITEMS.score, 2)).orderBy(mod(ITEMS.score, 2).asc()).fetch(),
        db.select(count().as("n")).from(ITEMS).having(count().gt(2)).fetch(),
        db.select(count().as("n")).from(ITEMS).having(count().gt(3)).fetch(),
        db.select(ITEMS.ref).from(ITEMS).orderBy(mul(ITEMS.score, -1).asc(), collate(ITEMS.ref, "NOCASE").desc()).limit(2).offset(1).fetch(),
        db.select(TAGS.label).from(TAGS).orderBy(collate(TAGS.label, "NOCASE").desc()).fetch(),
        db.select(ITEMS.ref).from(ITEMS).union(select(TAGS.ref).from(TAGS)).orderBy("ref").fetch(),
      ],
      () => [
        rawRows(app, "SELECT DISTINCT ref FROM ss_tags ORDER BY ref", {}, { ref: "" }),
        rawRows(app, "SELECT score % {:m} AS odd, COUNT(*) AS n FROM ss_items GROUP BY score % {:m} ORDER BY score % {:m}", { m: 2 }, { odd: nullFloat(), n: -0 }),
        rawRows(app, "SELECT COUNT(*) AS n FROM ss_items HAVING COUNT(*) > {:n}", { n: 2 }, { n: -0 }),
        rawRows(app, "SELECT COUNT(*) AS n FROM ss_items HAVING COUNT(*) > {:n}", { n: 3 }, { n: -0 }),
        rawRows(app, "SELECT ref FROM ss_items ORDER BY score * -1, ref COLLATE NOCASE DESC LIMIT 2 OFFSET 1", {}, { ref: "" }),
        rawRows(app, "SELECT label FROM ss_tags ORDER BY label COLLATE NOCASE DESC", {}, { label: "" }),
        rawRows(app, "SELECT ref FROM ss_items UNION SELECT ref FROM ss_tags ORDER BY ref", {}, { ref: "" }),
      ],
    ),
    functionArgs: pair(
      () => [
        db.select(ITEMS.ref, fn.upper(ITEMS.ref).as("u"), fn.substr(ITEMS.ref, 1, 1).as("s")).from(ITEMS).orderBy(ITEMS.ref.asc()).fetch(),
        db.select(fn.pi().as("p"), count().as("n"), countDistinct(mod(ITEMS.score, 2)).as("k"), fn.jsonGroupArray(ITEMS.ref, { orderBy: [ITEMS.ref.desc()] }).as("refs")).from(ITEMS).fetch(),
      ],
      () => [
        rawRows(app, "SELECT ref, upper(ref) AS u, substr(ref, {:a}, {:b}) AS s FROM ss_items ORDER BY ref", { a: 1, b: 1 }, { ref: "", u: "", s: "" }),
        rawRows(app, "SELECT pi() AS p, count(*) AS n, count(DISTINCT score % {:m}) AS k, json_group_array(ref ORDER BY ref DESC) AS refs FROM ss_items", { m: 2 }, { p: -0, n: -0, k: -0, refs: "" }),
      ],
    ),
  };
}

export function run(app: App, name: string): unknown {
  try {
    if (name === "cases") return cases(app);
    return { error: `unknown case ${name}` };
  } catch (error) {
    return { error: String(error) };
  }
}
