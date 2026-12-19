import { f, table } from "pb-query";
import { createDbx, createSchemaSql, type JsvmApp, type JsvmSchemaApp } from "pb-query/jsvm";
import { add, count, createView, cte, excluded, fn, literal, select, value, windowSpec } from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

type App = JsvmApp & JsvmSchemaApp & RawApp;
type Params = Record<string, unknown>;

/** Plain tables: cmb_items rows of teams, cmb_teams labels, cmb_totals one total per team (k is the primary key). */
const ITEMS = table("cmb_items", { id: f.number(), team: f.text(), score: f.number() });
const TEAMS = table("cmb_teams", { team: f.text(), label: f.text() });
const TOTALS = table("cmb_totals", { k: f.text(), n: f.number() });
/** The view the DDL case creates through createSchemaSql. */
const RANKED = table("cmb_ranked", { id: f.number(), label: f.text(), rn: f.number() });

const SETUP = [
  "CREATE TABLE IF NOT EXISTS cmb_items (id INTEGER PRIMARY KEY, team TEXT NOT NULL, score INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS cmb_teams (team TEXT PRIMARY KEY NOT NULL, label TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS cmb_totals (k TEXT PRIMARY KEY NOT NULL, n INTEGER NOT NULL)",
];

const RESET = [
  "DELETE FROM cmb_items",
  "DELETE FROM cmb_teams",
  "DELETE FROM cmb_totals",
  "INSERT INTO cmb_items (id, team, score) VALUES (1, 'a', 5), (2, 'a', 9), (3, 'b', 7), (4, 'b', 7), (5, 'b', 2), (6, 'a', 1), (7, 'c', 4)",
  "INSERT INTO cmb_teams (team, label) VALUES ('a', 'Alpha'), ('b', 'Beta'), ('z', 'Zeta')",
  "INSERT INTO cmb_totals (k, n) VALUES ('a', 0)",
];

const exec = (app: RawApp, sql: string, params: Params = {}): void => {
  app.db().newQuery(sql).bind(params).execute();
};
const reset = (app: RawApp) => {
  for (const sql of RESET) exec(app, sql);
};

/** Every table's rows, so DSL and hand-written statements compare by database state. */
function state(app: RawApp) {
  return {
    items: rawRows(app, "SELECT id, team, score FROM cmb_items ORDER BY id", {}, { id: 0, team: "", score: 0 }),
    totals: rawRows(app, "SELECT k, n FROM cmb_totals ORDER BY k", {}, { k: "", n: 0 }),
  };
}

/** The DSL statement and the hand-written one, each from the same reset state: their results (or errors) and the state after. */
function pair(app: RawApp, pbq: () => unknown, hand: () => unknown) {
  const side = (body: () => unknown) => {
    reset(app);
    const outcome = attempt(body);
    return { outcome, state: state(app) };
  };
  return { pbq: side(pbq), hand: side(hand) };
}

function cases(app: App) {
  const db = createDbx(app);
  const top = cte("top", select(ITEMS.id, ITEMS.team, ITEMS.score).from(ITEMS).where(ITEMS.score.gte(2)));
  const totals = cte("src", select(ITEMS.team, count().as("total")).from(ITEMS).groupBy(ITEMS.team));
  const ex = excluded(TOTALS);
  const ranked = { label: "", score: 0, rn: 0 };
  return {
    // CTE + JOIN + window + compound, with the compound's own ORDER BY and LIMIT.
    cteJoinWindowCompound: pair(
      app,
      () =>
        db
          .withCtes(top)
          .select(TEAMS.label, top.score, fn.rowNumber().over(windowSpec().partitionBy(top.team).orderBy(top.score.desc(), top.id.asc())).as("rn"))
          .from(top)
          .innerJoin(TEAMS)
          .on(TEAMS.team.eq(top.team))
          .unionAll(select(TEAMS.label, value(0).as("score"), value(0).as("rn")).from(TEAMS).where(TEAMS.team.eq("z")))
          .orderBy("label", "score", "rn")
          .limit(10)
          .fetch(),
      () =>
        rawRows(
          app,
          "WITH top AS (SELECT id, team, score FROM cmb_items WHERE score >= {:a}) " +
            "SELECT t.label, top.score, ROW_NUMBER() OVER (PARTITION BY top.team ORDER BY top.score DESC, top.id ASC) AS rn FROM top INNER JOIN cmb_teams t ON t.team = top.team " +
            "UNION ALL SELECT label, 0, 0 FROM cmb_teams WHERE team = {:b} ORDER BY label, score, rn LIMIT 10",
          { a: 2, b: "z" },
          ranked,
        ),
    ),
    // DML + subquery + RETURNING.
    updateSubqueryReturning: pair(
      app,
      () =>
        db
          .update(ITEMS)
          .set({ score: add(ITEMS.score, 1) })
          .where(ITEMS.team.in(select(TEAMS.team).from(TEAMS).where(TEAMS.label.eq("Beta"))))
          .returning(ITEMS.id, ITEMS.score)
          .fetch(),
      () =>
        rawRows(app, "UPDATE cmb_items SET score = score + {:a} WHERE team IN (SELECT team FROM cmb_teams WHERE label = {:b}) RETURNING id, score", { a: 1, b: "Beta" }, { id: 0, score: 0 }),
    ),
    deleteExistsReturning: pair(
      app,
      () =>
        db
          .deleteFrom(ITEMS)
          .where(ITEMS.team.notIn(select(TEAMS.team).from(TEAMS)))
          .returning(ITEMS.id, ITEMS.team)
          .fetch(),
      () => rawRows(app, "DELETE FROM cmb_items WHERE team NOT IN (SELECT team FROM cmb_teams) RETURNING id, team", {}, { id: 0, team: "" }),
    ),
    // CTE + INSERT ... SELECT + UPSERT + RETURNING.
    cteUpsertReturning: pair(
      app,
      () =>
        db
          .withCtes(totals)
          .insertInto(TOTALS)
          .select(select(totals.team.as("k"), totals.total.as("n")).from(totals))
          .onConflict("k")
          .doUpdate({ n: ex.n })
          .returning(TOTALS.k, TOTALS.n)
          .fetch(),
      () =>
        rawRows(
          app,
          "WITH src AS (SELECT team, COUNT(*) AS total FROM cmb_items GROUP BY team) INSERT INTO cmb_totals (k, n) SELECT team, total FROM src WHERE true ON CONFLICT (k) DO UPDATE SET n = excluded.n RETURNING k, n",
          {},
          { k: "", n: 0 },
        ),
    ),
  };
}

/** A view with a join and a window created through createSchemaSql, read by the DSL and compared with its SELECT written by hand. */
function ddlCases(app: App) {
  reset(app);
  const created = attempt(() =>
    createSchemaSql(app).execute(
      createView("cmb_ranked")
        .ifNotExists()
        .as(
          select(ITEMS.id, TEAMS.label, fn.rowNumber().over(windowSpec().partitionBy(ITEMS.team).orderBy(ITEMS.score.desc(), ITEMS.id.asc())).as("rn"))
            .from(ITEMS)
            .innerJoin(TEAMS)
            .on(TEAMS.team.eq(ITEMS.team))
            .where(ITEMS.score.gt(literal(1))),
        )
        .allowSchemaChange(),
    ),
  );
  const shape = { id: 0, label: "", rn: 0 };
  return {
    created,
    view: {
      pbq: attempt(() => createDbx(app).select(RANKED.id, RANKED.label, RANKED.rn).from(RANKED).where(RANKED.rn.lte(2)).orderBy(RANKED.id.asc()).fetch()),
      hand: attempt(() =>
        rawRows(
          app,
          "SELECT id, label, rn FROM (SELECT i.id, t.label, ROW_NUMBER() OVER (PARTITION BY i.team ORDER BY i.score DESC, i.id ASC) AS rn FROM cmb_items i INNER JOIN cmb_teams t ON t.team = i.team WHERE i.score > 1) WHERE rn <= {:a} ORDER BY id",
          { a: 2 },
          shape,
        ),
      ),
    },
    stored: rawRows(app, "SELECT type, name FROM sqlite_schema WHERE name = {:a}", { a: "cmb_ranked" }, { type: "", name: "" }),
  };
}

export function run(app: App, name: string): unknown {
  try {
    switch (name) {
      case "setup":
        for (const sql of SETUP) exec(app, sql);
        reset(app);
        return rawRows(app, "SELECT COUNT(*) AS n FROM cmb_items", {}, { n: 0 })[0];
      case "combinations":
        return cases(app);
      case "ddl":
        return ddlCases(app);
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: String(error) };
  }
}
