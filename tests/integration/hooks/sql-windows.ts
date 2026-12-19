import { collection, f } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import {
  avg,
  cast,
  count,
  currentRow,
  fn,
  following,
  max,
  min,
  preceding,
  select,
  sum,
  unboundedFollowing,
  unboundedPreceding,
  windowSpec,
} from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

declare const nullFloat: () => unknown;
declare const nullString: () => unknown;

type App = JsvmApp & RawApp;

const S = collection("w_scores", "base", { player: f.text({ required: true }), team: f.text({ required: true }), score: f.number() });

const pair = (pbq: () => unknown, hand: () => unknown) => ({ pbq: attempt(pbq), hand: attempt(hand) });

function cases(app: App) {
  const db = createDbx(app);
  const byScore = () => windowSpec().orderBy(S.score.asc(), S.player.asc());
  const peers = () => windowSpec().orderBy(S.score.asc());
  const ranked = () => windowSpec().orderBy(S.score.desc(), S.player.asc());
  const all = () => windowSpec().orderBy(S.score.asc()).groups(unboundedPreceding(), unboundedFollowing());
  const named = select(S.player, sum(S.score).over("w").as("s"), fn.rank().over("w").as("r"), sum(S.score).over("f").as("f1"))
    .from(S)
    .window("w", windowSpec().partitionBy(S.team).orderBy(S.score.desc()))
    .window("f", byScore().rows(preceding(1)))
    .orderBy(S.player.asc())
    .compile();
  // running extends team: team's PARTITION BY plus its own ORDER BY and frame.
  const based = select(S.player, sum(S.score).over("running").as("s"), count().over("team").as("n"))
    .from(S)
    .window("team", windowSpec().partitionBy(S.team))
    .window("running", windowSpec("team").orderBy(S.score.asc(), S.player.asc()).rows(unboundedPreceding(), currentRow()))
    .orderBy(S.player.asc())
    .compile();
  const basedInline = select(S.player, fn.rowNumber().over(windowSpec("team").orderBy(S.score.desc(), S.player.asc())).as("r"))
    .from(S)
    .window("team", windowSpec().partitionBy(S.team))
    .orderBy(S.player.asc())
    .compile();
  return {
    inline: pair(
      () =>
        db
          .select(
            S.player,
            count().over(windowSpec()).as("total"),
            sum(S.score).over(windowSpec().partitionBy(S.team)).as("teamsum"),
            fn.rowNumber().over(ranked()).as("rn"),
          )
          .from(S)
          .orderBy(S.player.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT player, COUNT(*) OVER () AS total, SUM(score) OVER (PARTITION BY team) AS teamsum, ROW_NUMBER() OVER (ORDER BY score DESC, player ASC) AS rn FROM w_scores ORDER BY player",
          {},
          { player: "", total: 0, teamsum: nullFloat(), rn: 0 },
        ),
    ),
    named: pair(
      () => rawRows(app, named.sql, named.params, { player: "", s: nullFloat(), r: 0, f1: nullFloat() }),
      () =>
        rawRows(
          app,
          "SELECT player, SUM(score) OVER w AS s, RANK() OVER w AS r, SUM(score) OVER f AS f1 FROM w_scores WINDOW w AS (PARTITION BY team ORDER BY score DESC), f AS (ORDER BY score, player ROWS 1 PRECEDING) ORDER BY player",
          {},
          { player: "", s: nullFloat(), r: 0, f1: nullFloat() },
        ),
    ),
    baseWindow: pair(
      () => rawRows(app, based.sql, based.params, { player: "", s: nullFloat(), n: 0 }),
      () =>
        rawRows(
          app,
          "SELECT player, SUM(score) OVER running AS s, COUNT(*) OVER team AS n FROM w_scores WINDOW team AS (PARTITION BY team), running AS (team ORDER BY score, player ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) ORDER BY player",
          {},
          { player: "", s: nullFloat(), n: 0 },
        ),
    ),
    baseInline: pair(
      () => rawRows(app, basedInline.sql, basedInline.params, { player: "", r: 0 }),
      () =>
        rawRows(
          app,
          "SELECT player, ROW_NUMBER() OVER (team ORDER BY score DESC, player) AS r FROM w_scores WINDOW team AS (PARTITION BY team) ORDER BY player",
          {},
          { player: "", r: 0 },
        ),
    ),
    frames: pair(
      () =>
        db
          .select(
            S.player,
            sum(S.score).over(byScore().rows(unboundedPreceding())).as("r1"),
            sum(S.score).over(byScore().rows(preceding(1), following(1))).as("r2"),
            sum(S.score).over(byScore().rows(currentRow())).as("r3"),
            sum(S.score).over(byScore().rows(currentRow(), following(2))).as("r4"),
            sum(S.score).over(byScore().rows(currentRow(), unboundedFollowing())).as("r5"),
            sum(S.score).over(peers().range(unboundedPreceding())).as("r6"),
            sum(S.score).over(peers().range(preceding(2), following(2))).as("r7"),
            sum(S.score).over(peers().groups(unboundedPreceding())).as("r8"),
            sum(S.score).over(byScore().rows(preceding(2))).as("r9"),
          )
          .from(S)
          .orderBy(S.player.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT player, SUM(score) OVER (ORDER BY score, player ROWS UNBOUNDED PRECEDING) AS r1, " +
            "SUM(score) OVER (ORDER BY score, player ROWS BETWEEN 1 PRECEDING AND 1 FOLLOWING) AS r2, " +
            "SUM(score) OVER (ORDER BY score, player ROWS CURRENT ROW) AS r3, " +
            "SUM(score) OVER (ORDER BY score, player ROWS BETWEEN CURRENT ROW AND 2 FOLLOWING) AS r4, " +
            "SUM(score) OVER (ORDER BY score, player ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) AS r5, " +
            "SUM(score) OVER (ORDER BY score RANGE UNBOUNDED PRECEDING) AS r6, " +
            "SUM(score) OVER (ORDER BY score RANGE BETWEEN 2 PRECEDING AND 2 FOLLOWING) AS r7, " +
            "SUM(score) OVER (ORDER BY score GROUPS UNBOUNDED PRECEDING) AS r8, " +
            "SUM(score) OVER (ORDER BY score, player ROWS 2 PRECEDING) AS r9 FROM w_scores ORDER BY player",
          {},
          { player: "", r1: nullFloat(), r2: nullFloat(), r3: nullFloat(), r4: nullFloat(), r5: nullFloat(), r6: nullFloat(), r7: nullFloat(), r8: nullFloat(), r9: nullFloat() },
        ),
    ),
    exclude: pair(
      () =>
        db
          .select(
            S.player,
            sum(S.score).over(all().exclude("noOthers")).as("e1"),
            sum(S.score).over(all().exclude("currentRow")).as("e2"),
            sum(S.score).over(all().exclude("group")).as("e3"),
            sum(S.score).over(all().exclude("ties")).as("e4"),
          )
          .from(S)
          .orderBy(S.player.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT player, SUM(score) OVER (ORDER BY score GROUPS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING EXCLUDE NO OTHERS) AS e1, " +
            "SUM(score) OVER (ORDER BY score GROUPS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING EXCLUDE CURRENT ROW) AS e2, " +
            "SUM(score) OVER (ORDER BY score GROUPS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING EXCLUDE GROUP) AS e3, " +
            "SUM(score) OVER (ORDER BY score GROUPS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING EXCLUDE TIES) AS e4 FROM w_scores ORDER BY player",
          {},
          { player: "", e1: nullFloat(), e2: nullFloat(), e3: nullFloat(), e4: nullFloat() },
        ),
    ),
    filter: pair(
      () =>
        db
          .select(S.team, count().filter(S.score.gt(4)).as("n"), sum(S.score).filter(S.score.gt(4)).as("s"))
          .from(S)
          .groupBy(S.team)
          .having(count().filter(S.score.gt(6)).gt(0))
          .orderBy(S.team.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT team, COUNT(*) FILTER (WHERE score > {:a}) AS n, SUM(score) FILTER (WHERE score > {:b}) AS s FROM w_scores GROUP BY team HAVING COUNT(*) FILTER (WHERE score > {:c}) > {:d} ORDER BY team",
          { a: 4, b: 4, c: 6, d: 0 },
          { team: "", n: 0, s: nullFloat() },
        ),
    ),
    windowFilter: pair(
      () =>
        db
          .select(S.player, count().filter(S.score.gt(4)).over(windowSpec()).as("wn"), sum(S.score).filter(S.score.gt(4)).over(byScore()).as("ws"))
          .from(S)
          .orderBy(S.player.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT player, COUNT(*) FILTER (WHERE score > {:a}) OVER () AS wn, SUM(score) FILTER (WHERE score > {:b}) OVER (ORDER BY score, player) AS ws FROM w_scores ORDER BY player",
          { a: 4, b: 4 },
          { player: "", wn: 0, ws: nullFloat() },
        ),
    ),
    aggregateOptions: pair(
      () =>
        db
          .select(S.team, count(S.score, { distinct: true }).as("n"), sum(S.score, { orderBy: [S.player.desc()] }).as("t"), count(S.score).as("c"))
          .from(S)
          .groupBy(S.team)
          .orderBy(S.team.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT team, COUNT(DISTINCT score) AS n, SUM(score ORDER BY player DESC) AS t, COUNT(score) AS c FROM w_scores GROUP BY team ORDER BY team",
          {},
          { team: "", n: 0, t: nullFloat(), c: 0 },
        ),
    ),
    ranking: pair(
      () =>
        db
          .select(
            S.player,
            fn.rowNumber().over(ranked()).as("rn"),
            fn.rank().over(windowSpec().orderBy(S.score.desc())).as("rk"),
            fn.denseRank().over(windowSpec().orderBy(S.score.desc())).as("dr"),
            fn.percentRank().over(windowSpec().orderBy(S.score.desc())).as("pr"),
            fn.cumeDist().over(windowSpec().orderBy(S.score.desc())).as("cd"),
            fn.ntile(2).over(ranked()).as("nt"),
          )
          .from(S)
          .orderBy(S.player.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT player, ROW_NUMBER() OVER (ORDER BY score DESC, player) AS rn, RANK() OVER (ORDER BY score DESC) AS rk, DENSE_RANK() OVER (ORDER BY score DESC) AS dr, " +
            "PERCENT_RANK() OVER (ORDER BY score DESC) AS pr, CUME_DIST() OVER (ORDER BY score DESC) AS cd, NTILE({:a}) OVER (ORDER BY score DESC, player) AS nt FROM w_scores ORDER BY player",
          { a: 2 },
          { player: "", rn: 0, rk: 0, dr: 0, pr: -0, cd: -0, nt: 0 },
        ),
    ),
    fractionalDefault: pair(
      () => db.select(fn.lag(cast(S.score, "INTEGER"), 1, 0.5).over(byScore()).as("v")).from(S).orderBy(S.score.asc(), S.player.asc()).fetch(),
      () => rawRows(app, "SELECT lag(CAST(score AS INTEGER), 1, 0.5) OVER (ORDER BY score, player) AS v FROM w_scores ORDER BY score, player", {}, { v: nullFloat() }),
    ),
    values: pair(
      () =>
        db
          .select(
            S.player,
            fn.lag(S.score).over(byScore()).as("l1"),
            fn.lag(S.score, 2).over(byScore()).as("l2"),
            fn.lag(S.score, 1, 0).over(byScore()).as("l3"),
            fn.lead(S.score).over(byScore()).as("d1"),
            fn.lead(S.score, 2).over(byScore()).as("d2"),
            fn.lead(S.score, 1, 0).over(byScore()).as("d3"),
            fn.firstValue(S.player).over(byScore()).as("fv"),
            fn.lastValue(S.player).over(byScore()).as("lv"),
            fn.nthValue(S.score, 2).over(byScore()).as("nv"),
          )
          .from(S)
          .orderBy(S.player.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT player, LAG(score) OVER (ORDER BY score, player) AS l1, LAG(score, {:a}) OVER (ORDER BY score, player) AS l2, LAG(score, {:b}, {:c}) OVER (ORDER BY score, player) AS l3, " +
            "LEAD(score) OVER (ORDER BY score, player) AS d1, LEAD(score, {:d}) OVER (ORDER BY score, player) AS d2, LEAD(score, {:e}, {:f}) OVER (ORDER BY score, player) AS d3, " +
            "FIRST_VALUE(player) OVER (ORDER BY score, player) AS fv, LAST_VALUE(player) OVER (ORDER BY score, player) AS lv, NTH_VALUE(score, {:g}) OVER (ORDER BY score, player) AS nv FROM w_scores ORDER BY player",
          { a: 2, b: 1, c: 0, d: 2, e: 1, f: 0, g: 2 },
          { player: "", l1: nullFloat(), l2: nullFloat(), l3: nullFloat(), d1: nullFloat(), d2: nullFloat(), d3: nullFloat(), fv: nullString(), lv: nullString(), nv: nullFloat() },
        ),
    ),
    aggregates: pair(
      () =>
        db
          .select(
            S.player,
            sum(S.score).over(windowSpec().partitionBy(S.team).orderBy(S.score.asc(), S.player.asc())).as("su"),
            avg(S.score).over(windowSpec().partitionBy(S.team).orderBy(S.score.asc(), S.player.asc())).as("av"),
            min(S.score).over(windowSpec().partitionBy(S.team).orderBy(S.score.asc(), S.player.asc())).as("mi"),
            max(S.score).over(windowSpec().partitionBy(S.team).orderBy(S.score.asc(), S.player.asc())).as("ma"),
            count(S.score).over(windowSpec().partitionBy(S.team).orderBy(S.score.asc(), S.player.asc())).as("co"),
          )
          .from(S)
          .orderBy(S.player.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT player, SUM(score) OVER (PARTITION BY team ORDER BY score, player) AS su, AVG(score) OVER (PARTITION BY team ORDER BY score, player) AS av, " +
            "MIN(score) OVER (PARTITION BY team ORDER BY score, player) AS mi, MAX(score) OVER (PARTITION BY team ORDER BY score, player) AS ma, " +
            "COUNT(score) OVER (PARTITION BY team ORDER BY score, player) AS co FROM w_scores ORDER BY player",
          {},
          { player: "", su: nullFloat(), av: nullFloat(), mi: nullFloat(), ma: nullFloat(), co: 0 },
        ),
    ),
    whereWindow: attempt(() => db.select(S.player).from(S).where(fn.rank().over(ranked()).gt(1) as never).fetch()),
    unknownWindow: attempt(() => db.select(S.player, fn.rank().over("nope").as("r")).from(S).fetch()),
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
