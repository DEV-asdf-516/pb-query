import { collection, f } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { select, star } from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

declare const nullString: () => unknown;
declare const nullFloat: () => unknown;

type App = JsvmApp & RawApp;

const LEFT = collection("jn_left", "base", { k: f.text({ required: true }), lv: f.number() });
const RIGHT = collection("jn_right", "base", { k: f.text({ required: true }), rv: f.number() });
const NUM = collection("jn_num", "base", { k: f.number(), nv: f.number() });
const OTHER = collection("jn_other", "base", { o: f.text({ required: true }) });

// star() reads the declared columns; the derived tables declare every column they have, as NATURAL needs.
const DL = select(LEFT.k, LEFT.lv).from(LEFT).as("dl");
const DR = select(RIGHT.k, RIGHT.rv).from(RIGHT).as("dr");
const DN = select(NUM.k, NUM.nv).from(NUM).as("dn");
const DL_SQL = "(SELECT k, lv FROM jn_left) dl";
const DR_SQL = "(SELECT k, rv FROM jn_right) dr";

const pair = (pbq: () => unknown, hand: () => unknown) => ({ pbq: attempt(pbq), hand: attempt(hand) });

function cases(app: App) {
  const db = createDbx(app);
  const qualified = { lk: nullString(), lv: nullFloat(), rk: nullString(), rv: nullFloat() };
  const merged = (kind: string, lv: unknown, rv: unknown) => () =>
    rawRows(app, `SELECT * FROM ${DL_SQL} ${kind} ${DR_SQL} USING (k) ORDER BY k`, {}, { k: "", lv, rv });
  const natural = (kind: string, lv: unknown, rv: unknown) => () => rawRows(app, `SELECT * FROM ${DL_SQL} ${kind} ${DR_SQL} ORDER BY k`, {}, { k: "", lv, rv });
  return {
    rightOn: pair(
      () =>
        db.select(LEFT.k.as("lk"), LEFT.lv, RIGHT.k.as("rk"), RIGHT.rv).from(LEFT).rightJoin(RIGHT).on(RIGHT.k.eq(LEFT.k)).orderBy(RIGHT.k.asc()).fetch(),
      () =>
        rawRows(
          app,
          "SELECT jn_left.k AS lk, jn_left.lv AS lv, jn_right.k AS rk, jn_right.rv AS rv FROM jn_left RIGHT JOIN jn_right ON jn_right.k = jn_left.k ORDER BY jn_right.k",
          {},
          { ...qualified, rk: "", rv: -0 },
        ),
    ),
    fullOn: pair(
      () =>
        db
          .select(LEFT.k.as("lk"), LEFT.lv, RIGHT.k.as("rk"), RIGHT.rv)
          .from(LEFT)
          .fullJoin(RIGHT)
          .on(RIGHT.k.eq(LEFT.k))
          .orderBy(LEFT.k.asc(), RIGHT.k.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT jn_left.k AS lk, jn_left.lv AS lv, jn_right.k AS rk, jn_right.rv AS rv FROM jn_left FULL JOIN jn_right ON jn_right.k = jn_left.k ORDER BY jn_left.k, jn_right.k",
          {},
          qualified,
        ),
    ),
    usingInner: pair(() => db.select(star()).from(DL).innerJoin(DR).using("k").orderBy(DL.k.asc()).fetch(), merged("INNER JOIN", -0, -0)),
    usingLeft: pair(() => db.select(star()).from(DL).leftJoin(DR).using("k").orderBy(DL.k.asc()).fetch(), merged("LEFT JOIN", -0, nullFloat())),
    usingRight: pair(() => db.select(star()).from(DL).rightJoin(DR).using("k").orderBy(DR.k.asc()).fetch(), merged("RIGHT JOIN", nullFloat(), -0)),
    usingFull: pair(
      () => db.select(star()).from(DL).fullJoin(DR).using("k").orderBy(DL.k.asc(), DR.k.asc()).fetch(),
      () => rawRows(app, `SELECT * FROM ${DL_SQL} FULL JOIN ${DR_SQL} USING (k) ORDER BY dl.k, dr.k`, {}, { k: "", lv: nullFloat(), rv: nullFloat() }),
    ),
    natural: pair(() => db.select(star()).from(DL).naturalJoin(DR).orderBy(DL.k.asc()).fetch(), natural("NATURAL JOIN", -0, -0)),
    naturalLeft: pair(() => db.select(star()).from(DL).naturalLeftJoin(DR).orderBy(DL.k.asc()).fetch(), natural("NATURAL LEFT JOIN", -0, nullFloat())),
    naturalRight: pair(() => db.select(star()).from(DL).naturalRightJoin(DR).orderBy(DR.k.asc()).fetch(), natural("NATURAL RIGHT JOIN", nullFloat(), -0)),
    naturalFull: pair(
      () => db.select(star()).from(DL).naturalFullJoin(DR).orderBy(DL.k.asc(), DR.k.asc()).fetch(),
      () => rawRows(app, `SELECT * FROM ${DL_SQL} NATURAL FULL JOIN ${DR_SQL} ORDER BY dl.k, dr.k`, {}, { k: "", lv: nullFloat(), rv: nullFloat() }),
    ),
    withoutOn: pair(
      () =>
        db
          .select(LEFT.k.as("lk"), RIGHT.k.as("rk"), OTHER.o)
          .from(LEFT)
          .innerJoin(RIGHT)
          .withoutOn()
          .leftJoin(OTHER)
          .withoutOn()
          .orderBy(LEFT.k.asc(), RIGHT.k.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT jn_left.k AS lk, jn_right.k AS rk, jn_other.o AS o FROM jn_left INNER JOIN jn_right LEFT JOIN jn_other ORDER BY jn_left.k, jn_right.k",
          {},
          { lk: "", rk: "", o: nullString() },
        ),
    ),
    rightWithoutOn: pair(
      () => db.select(LEFT.k.as("lk"), OTHER.o).from(OTHER).rightJoin(LEFT).withoutOn().orderBy(LEFT.k.asc()).fetch(),
      () => rawRows(app, "SELECT jn_left.k AS lk, jn_other.o AS o FROM jn_other RIGHT JOIN jn_left ORDER BY jn_left.k", {}, { lk: "", o: nullString() }),
    ),
    mixedQualified: pair(
      () => db.select(LEFT.k.as("lk"), NUM.k.as("nk"), NUM.nv).from(LEFT).fullJoin(NUM).using("k").orderBy(LEFT.k.asc()).fetch(),
      () =>
        rawRows(app, "SELECT jn_left.k AS lk, jn_num.k AS nk, jn_num.nv AS nv FROM jn_left FULL JOIN jn_num USING (k) ORDER BY jn_left.k", {}, {
          lk: nullString(),
          nk: nullFloat(),
          nv: nullFloat(),
        }),
    ),
    mixedStar: attempt(() => db.select(star()).from(DL).rightJoin(DN).using("k").fetch()),
    unknownUsing: attempt(() => db.select(LEFT.lv).from(LEFT).innerJoin(RIGHT).using("lv" as never).fetch()),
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
