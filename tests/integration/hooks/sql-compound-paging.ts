import { collection, f, table } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { add, count, fn, scalar, select, star, starOf, values } from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

declare const nullFloat: () => unknown;

type App = JsvmApp & RawApp;

const A = collection("cp_a", "base", { title: f.text({ required: true }), rank: f.number() });
const B = collection("cp_b", "base", { title: f.text({ required: true }), rank: f.number() });

const pair = (pbq: () => unknown, hand: () => unknown) => ({ pbq: attempt(pbq), hand: attempt(hand) });

function cases(app: App) {
  const db = createDbx(app);
  // A rank of 0 reads as NULL, so the sort keys hold NULLs.
  const rankA = () => fn.nullif(A.rank, 0);
  const titles = { title: "" };
  return {
    nullsLast: pair(
      () => db.select(A.title, rankA().as("r")).from(A).orderBy(rankA().asc().nullsLast(), A.title.asc()).fetch(),
      () => rawRows(app, "SELECT title, NULLIF(rank, {:a}) AS r FROM cp_a ORDER BY NULLIF(rank, {:b}) ASC NULLS LAST, title ASC", { a: 0, b: 0 }, { title: "", r: nullFloat() }),
    ),
    nullsFirst: pair(
      () => db.select(A.title, rankA().as("r")).from(A).orderBy(rankA().desc().nullsFirst(), A.title.asc()).fetch(),
      () => rawRows(app, "SELECT title, NULLIF(rank, {:a}) AS r FROM cp_a ORDER BY NULLIF(rank, {:b}) DESC NULLS FIRST, title ASC", { a: 0, b: 0 }, { title: "", r: nullFloat() }),
    ),
    intersectBranch: pair(
      () => db.select(A.title).from(A).orderBy(A.title.asc()).limit(2).intersect(select(B.title).from(B)).fetch(),
      () => rawRows(app, "SELECT * FROM (SELECT title FROM cp_a ORDER BY title LIMIT 2) INTERSECT SELECT title FROM cp_b", {}, titles),
    ),
    exceptOrdered: pair(
      () => db.select(A.title).from(A).except(select(B.title).from(B)).orderBy("title").limit(3).fetch(),
      () => rawRows(app, "SELECT title FROM cp_a EXCEPT SELECT title FROM cp_b ORDER BY title LIMIT 3", {}, titles),
    ),
    exceptDesc: pair(
      () => db.select(A.title).from(A).except(select(B.title).from(B)).orderBy({ key: "title", direction: "desc" }).fetch(),
      () => rawRows(app, "SELECT title FROM cp_a EXCEPT SELECT title FROM cp_b ORDER BY title DESC", {}, titles),
    ),
    compoundPage: pair(
      () => db.select(A.title).from(A).unionAll(select(B.title).from(B)).orderBy("title").limit(3).offset(add(0, 1)).fetch(),
      () => rawRows(app, "SELECT title FROM cp_a UNION ALL SELECT title FROM cp_b ORDER BY title LIMIT 3 OFFSET ({:a} + {:b})", { a: 0, b: 1 }, titles),
    ),
    compoundNulls: pair(
      () =>
        db
          .select(A.title, rankA().as("r"))
          .from(A)
          .union(select(B.title, fn.nullif(B.rank, 0).as("r")).from(B))
          .orderBy({ key: "r", nulls: "first" }, "title")
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT title, NULLIF(rank, {:a}) AS r FROM cp_a UNION SELECT title, NULLIF(rank, {:b}) FROM cp_b ORDER BY r ASC NULLS FIRST, title ASC",
          { a: 0, b: 0 },
          { title: "", r: nullFloat() },
        ),
    ),
    limitExpr: pair(
      () => db.select(A.title).from(A).orderBy(A.title.asc()).limit(add(1, 1)).fetch(),
      () => rawRows(app, "SELECT title FROM cp_a ORDER BY title LIMIT ({:a} + {:b})", { a: 1, b: 1 }, titles),
    ),
    offsetExpr: pair(
      () => db.select(A.title).from(A).orderBy(A.title.asc()).limit(add(1, 1)).offset(scalar(select(count().as("n")).from(B))).fetch(),
      () => rawRows(app, "SELECT title FROM cp_a ORDER BY title LIMIT ({:a} + {:b}) OFFSET (SELECT COUNT(*) FROM cp_b)", { a: 1, b: 1 }, titles),
    ),
    fetchFirstExpr: pair(
      () => db.select(A.title).from(A).orderBy(A.title.desc()).limit(add(1, 1)).fetchFirst(),
      () => rawRows(app, "SELECT title FROM cp_a ORDER BY title DESC LIMIT ({:a} + {:b})", { a: 1, b: 1 }, titles)[0] ?? null,
    ),
    valuesBranch: pair(
      () => db.select(A.title, A.rank).from(A).unionAll(db.values(["z", 9], ["a", 1])).orderBy("title", "rank").fetch(),
      () =>
        rawRows(app, "SELECT title, rank FROM cp_a UNION ALL SELECT * FROM (VALUES ({:a}, {:b}), ({:c}, {:d})) ORDER BY title, rank", { a: "z", b: 9, c: "a", d: 1 }, {
          title: "",
          rank: -0,
        }),
    ),
    valuesExcept: pair(
      () => db.select(A.title).from(A).except(values(["a"], ["c"])).orderBy("title").fetch(),
      () => rawRows(app, "SELECT title FROM cp_a EXCEPT SELECT * FROM (VALUES ({:a}), ({:b})) ORDER BY title", { a: "a", b: "c" }, titles),
    ),
    valuesPlain: pair(
      () => db.select(A.title).from(A).where(A.title.eq("a")).unionAll(values(["z"])).fetch(),
      () => rawRows(app, "SELECT title FROM cp_a WHERE title = {:a} UNION ALL VALUES ({:b})", { a: "a", b: "z" }, titles),
    ),
    valuesChained: pair(
      () => db.select(A.title).from(A).union(select(B.title).from(B)).except(db.values(["b"], ["e"])).orderBy("title").fetch(),
      () => rawRows(app, "SELECT title FROM cp_a UNION SELECT title FROM cp_b EXCEPT SELECT * FROM (VALUES ({:a}), ({:b})) ORDER BY title", { a: "b", b: "e" }, titles),
    ),
    valuesMismatch: attempt(() => db.select(A.title).from(A).union(values([1]) as never).fetch()),
    negativeLimit: attempt(() => db.select(A.title).from(A).limit(-1).fetch()),
  };
}

function wildcardPositions(app: App) {
  const left = table("projection_left", { id: f.text(), name: f.text() });
  const right = table("projection_right", { id: f.text(), name: f.text() });
  const dest = table("projection_dest", { id: f.text(), name: f.text() });
  const scan = { id: "", name: "" };
  for (const sql of [
    "CREATE TABLE projection_left (name TEXT, id TEXT PRIMARY KEY)",
    "CREATE TABLE projection_right (name TEXT, id TEXT PRIMARY KEY)",
    "CREATE TABLE projection_dest (name TEXT, id TEXT PRIMARY KEY)",
    "INSERT INTO projection_left (id, name) VALUES ('A1', 'Ann')",
    "INSERT INTO projection_right (id, name) VALUES ('B1', 'Bob')",
  ]) app.db().newQuery(sql).execute();
  const db = createDbx(app);
  const leftSelect = select(star()).from(left);
  const rightSelect = select(starOf(right)).from(right);
  return {
    compound: pair(
      () => db.select(star()).from(left).unionAll(rightSelect).orderBy("id").fetch(),
      () => rawRows(app, "SELECT id, name FROM projection_left UNION ALL SELECT id, name FROM projection_right ORDER BY id", {}, scan),
    ),
    insert: attempt(() => {
      db.insertInto(dest).select(leftSelect).execute();
      db.insertInto(dest).select(rightSelect).onConflict("id").doNothing().execute();
      return db.select(dest.id, dest.name).from(dest).orderBy(dest.id.asc()).fetch();
    }),
  };
}

export function run(app: App, name: string): unknown {
  try {
    if (name === "cases") return cases(app);
    if (name === "wildcardPositions") return wildcardPositions(app);
    return { error: `unknown case ${name}` };
  } catch (error) {
    return { error: String(error) };
  }
}
