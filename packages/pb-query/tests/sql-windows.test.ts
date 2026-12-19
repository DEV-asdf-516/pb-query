import { describe, expect, it } from "vitest";
import { PbQueryError, f, table } from "../src/index.js";
import { compileCondition, prepareCondition } from "../src/compiler/sql.js";
import {
  avg,
  count,
  currentRow,
  fn,
  following,
  max,
  min,
  param,
  preceding,
  select,
  sum,
  unboundedFollowing,
  unboundedPreceding,
  windowSpec,
  type WindowSpec,
} from "../src/sql.js";

const S = table("w_scores", { player: f.text(), team: f.text(), score: f.number() });

const P = "[[w_scores.player]]";
const T = "[[w_scores.team]]";
const V = "[[w_scores.score]]";
const ranked = windowSpec().orderBy(S.score.desc(), S.player.asc());
const byScore = windowSpec().orderBy(S.score.asc());

describe("OVER and WINDOW", () => {
  it("compile aggregates and window functions over inline windows [cov:syntax.expr.function-over] [cov:syntax.over-clause.empty] [cov:syntax.over-clause.partition-by] [cov:syntax.over-clause.order-by] [cov:syntax.window-function-invocation.over-defn] [cov:syntax.window-function-invocation.star] [cov:fn.count/0.window]", () => {
    const query = select(S.player, count().over(windowSpec()).as("total"), sum(S.score).over(windowSpec().partitionBy(S.team)).as("teamsum"), fn.rowNumber().over(ranked).as("rn")).from(S);
    expect(query.compile()).toEqual({
      sql: `SELECT ${P} AS [[player]], COUNT(*) OVER () AS [[total]], SUM(${V}) OVER (PARTITION BY ${T}) AS [[teamsum]], ROW_NUMBER() OVER (ORDER BY ${V} DESC, ${P} ASC) AS [[rn]] FROM {{w_scores}}`,
      params: {},
    });
  });

  it("compile windows named with window() and read by over(name) [cov:syntax.over-clause.window-name] [cov:syntax.select-core.window] [cov:syntax.window-defn.partition-by] [cov:syntax.window-defn.order-by] [cov:syntax.window-defn.frame] [cov:syntax.window-function-invocation.over-name]", () => {
    const query = select(S.player, sum(S.score).over("w").as("s"), fn.rank().over("w").as("r"), sum(S.score).over("f").as("f1"))
      .from(S)
      .window("w", windowSpec().partitionBy(S.team).orderBy(S.score.desc()))
      .window("f", byScore.rows(preceding(1)))
      .orderBy(S.player.asc());
    expect(query.compile().sql).toBe(
      `SELECT ${P} AS [[player]], SUM(${V}) OVER [[w]] AS [[s]], RANK() OVER [[w]] AS [[r]], SUM(${V}) OVER [[f]] AS [[f1]] FROM {{w_scores}} ` +
        `WINDOW [[w]] AS (PARTITION BY ${T} ORDER BY ${V} DESC), [[f]] AS (ORDER BY ${V} ASC ROWS 1 PRECEDING) ORDER BY ${P} ASC`,
    );
  });

  it("throw for an unknown window name, a window a subquery cannot see, a repeated window and bad window() arguments", () => {
    expect(() => select(fn.rank().over("nope").as("r")).from(S).compile()).toThrow(PbQueryError);
    expect(() => select(fn.rank().over("nope").as("r")).from(S).compile()).toThrow(/defines no window nope/);
    const inner = select(sum(S.score).over("w").as("s")).from(S);
    expect(() => select(S.player).from(S).window("w", byScore).where(S.score.in(inner)).compile()).toThrow(/defines no window w/);
    expect(() => select(S.player).from(S).window("w", byScore).window("w", ranked)).toThrow(/already defines the window w/);
    expect(() => select(S.player).from(S).window("bad name", byScore)).toThrow(PbQueryError);
    expect(() => select(S.player).from(S).window("w", {} as never)).toThrow(/takes a name and a windowSpec/);
    expect(() => count().over("bad name")).toThrow(PbQueryError);
    expect(() => count().over({} as never)).toThrow(/takes a windowSpec\(\) or a window name/);
  });

  it("compile a named window defined on a base window [cov:syntax.window-defn.base-window]", () => {
    const query = select(S.player, sum(S.score).over("running").as("s"))
      .from(S)
      .window("team", windowSpec().partitionBy(S.team))
      .window("running", windowSpec("team").orderBy(S.score.asc()).rows(unboundedPreceding(), currentRow()));
    expect(query.compile().sql).toBe(
      `SELECT ${P} AS [[player]], SUM(${V}) OVER [[running]] AS [[s]] FROM {{w_scores}} ` +
        `WINDOW [[team]] AS (PARTITION BY ${T}), [[running]] AS ([[team]] ORDER BY ${V} ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`,
    );
    expect(select(S.player, count().over("b").as("n")).from(S).window("a", byScore).window("b", windowSpec("a")).compile().sql).toBe(
      `SELECT ${P} AS [[player]], COUNT(*) OVER [[b]] AS [[n]] FROM {{w_scores}} WINDOW [[a]] AS (ORDER BY ${V} ASC), [[b]] AS ([[a]])`,
    );
    expect("base" in byScore.node).toBe(false);
  });

  it("compile an inline OVER on a base window [cov:syntax.over-clause.base-window]", () => {
    const query = select(S.player, fn.rowNumber().over(windowSpec("team").orderBy(S.score.desc())).as("r"))
      .from(S)
      .window("team", windowSpec().partitionBy(S.team));
    expect(query.compile().sql).toBe(
      `SELECT ${P} AS [[player]], ROW_NUMBER() OVER ([[team]] ORDER BY ${V} DESC) AS [[r]] FROM {{w_scores}} WINDOW [[team]] AS (PARTITION BY ${T})`,
    );
  });

  it("reject partitionBy() on a based window, a bad base name and a base the select does not define", () => {
    expect(() => (windowSpec("team") as unknown as WindowSpec).partitionBy(S.team)).toThrow(PbQueryError);
    expect(() => (windowSpec("team") as unknown as WindowSpec).partitionBy(S.team)).toThrow(/takes its partitioning from team/);
    expect(() => windowSpec("bad name")).toThrow(PbQueryError);
    const inline = select(fn.rank().over(windowSpec("nope").orderBy(S.score.asc())).as("r")).from(S);
    expect(() => inline.compile()).toThrow(PbQueryError);
    expect(() => inline.compile()).toThrow(/windowSpec\("nope"\): the select defines no window nope/);
    expect(() => select(count().over("b").as("n")).from(S).window("b", windowSpec("a")).compile()).toThrow(/the select defines no window a/);
    const inner = select(count().over(windowSpec("w")).as("n")).from(S);
    expect(() => select(S.player).from(S).window("w", byScore).where(S.score.in(inner)).compile()).toThrow(/the select defines no window w/);
  });

  it("reject window expressions in WHERE, GROUP BY and HAVING but not inside their subqueries", () => {
    const rank = fn.rank().over(ranked);
    expect(() => select(S.player).from(S).where(rank.gt(1) as never)).toThrow(/cannot be used in WHERE/);
    expect(() => select(S.team).from(S).groupBy(rank as never)).toThrow(/cannot be used in GROUP BY/);
    expect(() => select(S.team).from(S).groupBy(S.team).having(rank.gt(1) as never)).toThrow(/cannot be used in HAVING/);
    expect(() => select(S.player).from(S).where(fn.rank() as never)).toThrow(PbQueryError);
    const ranks = select(S.player, rank.as("r")).from(S).as("ranks");
    expect(select(ranks.player).from(ranks).where(ranks.r.eq(1)).compile().sql).toBe(
      `SELECT [[ranks.player]] AS [[player]] FROM (SELECT ${P} AS [[player]], RANK() OVER (ORDER BY ${V} DESC, ${P} ASC) AS [[r]] FROM {{w_scores}}) [[ranks]] WHERE [[ranks.r]] = {:p0}`,
    );
  });
});

describe("frames", () => {
  it("compile ROWS, RANGE and GROUPS frames with every bound [cov:syntax.over-clause.frame] [cov:syntax.frame-spec.rows] [cov:syntax.frame-spec.range] [cov:syntax.frame-spec.groups] [cov:syntax.frame-spec.between] [cov:syntax.frame-spec.unbounded-preceding] [cov:syntax.frame-spec.expr-preceding] [cov:syntax.frame-spec.current-row] [cov:syntax.frame-spec.expr-following] [cov:syntax.frame-spec.unbounded-following] [cov:syntax.frame-spec.range-offset]", () => {
    const frame = (spec: WindowSpec<"w_scores">) => select(sum(S.score).over(spec).as("s")).from(S).compile().sql.slice(`SELECT SUM(${V}) OVER (ORDER BY ${V} ASC `.length, -" AS [[s]] FROM {{w_scores}}".length - 1);
    expect(frame(byScore.rows(unboundedPreceding()))).toBe("ROWS UNBOUNDED PRECEDING");
    expect(frame(byScore.rows(preceding(1), following(1)))).toBe("ROWS BETWEEN 1 PRECEDING AND 1 FOLLOWING");
    expect(frame(byScore.rows(currentRow()))).toBe("ROWS CURRENT ROW");
    expect(frame(byScore.rows(currentRow(), following(2)))).toBe("ROWS BETWEEN CURRENT ROW AND 2 FOLLOWING");
    expect(frame(byScore.rows(currentRow(), unboundedFollowing()))).toBe("ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING");
    expect(frame(byScore.range(unboundedPreceding()))).toBe("RANGE UNBOUNDED PRECEDING");
    expect(frame(byScore.range(preceding(2), following(2)))).toBe("RANGE BETWEEN 2 PRECEDING AND 2 FOLLOWING");
    expect(frame(byScore.groups(unboundedPreceding()))).toBe("GROUPS UNBOUNDED PRECEDING");
    expect(frame(byScore.rows(preceding(2)))).toBe("ROWS 2 PRECEDING");
  });

  it("compile EXCLUDE NO OTHERS, CURRENT ROW, GROUP and TIES [cov:syntax.frame-spec.exclude-no-others] [cov:syntax.frame-spec.exclude-current-row] [cov:syntax.frame-spec.exclude-group] [cov:syntax.frame-spec.exclude-ties]", () => {
    const all = byScore.groups(unboundedPreceding(), unboundedFollowing());
    const sql = (mode: "noOthers" | "currentRow" | "group" | "ties") => select(sum(S.score).over(all.exclude(mode)).as("s")).from(S).compile().sql;
    expect(sql("noOthers")).toContain("GROUPS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING EXCLUDE NO OTHERS)");
    expect(sql("currentRow")).toContain("EXCLUDE CURRENT ROW)");
    expect(sql("group")).toContain("EXCLUDE GROUP)");
    expect(sql("ties")).toContain("EXCLUDE TIES)");
  });

  it("reject bad bounds, offsets and an EXCLUDE without a frame", () => {
    expect(() => preceding(-1)).toThrow(/non-negative integer/);
    expect(() => following(1.5)).toThrow(/non-negative integer/);
    expect(() => byScore.rows({ kind: "sideways" } as never)).toThrow(/takes unboundedPreceding\(\)/);
    expect(() => byScore.exclude("ties")).toThrow(/needs a frame/);
    expect(() => byScore.rows(currentRow()).exclude("others" as never)).toThrow(/exclude\(\) takes/);
    expect(() => windowSpec().partitionBy("team" as never)).toThrow(/partitionBy\(\) takes fields and expressions/);
  });
});

describe("FILTER and aggregate options", () => {
  it("compile FILTER (WHERE ...) on aggregates, also before OVER [cov:syntax.aggregate-function-invocation.filter] [cov:syntax.expr.function-filter] [cov:syntax.filter-clause.filter] [cov:syntax.filter-clause.window-filter] [cov:syntax.window-function-invocation.filter]", () => {
    const query = select(S.team, count().filter(S.score.gt(4)).as("n"), sum(S.score).filter(S.score.gt(4)).filter(S.player.ne("z")).as("s"))
      .from(S)
      .groupBy(S.team)
      .having(count().filter(S.score.gt(6)).gt(0));
    expect(query.compile()).toEqual({
      sql: `SELECT ${T} AS [[team]], COUNT(*) FILTER (WHERE ${V} > {:p0}) AS [[n]], SUM(${V}) FILTER (WHERE ${V} > {:p1} AND ${P} <> {:p2}) AS [[s]] FROM {{w_scores}} GROUP BY ${T} HAVING COUNT(*) FILTER (WHERE ${V} > {:p3}) > {:p4}`,
      params: { p0: 4, p1: 4, p2: "z", p3: 6, p4: 0 },
    });
    expect(select(count().filter(S.score.gt(4)).over(windowSpec()).as("wn")).from(S).compile().sql).toBe(
      `SELECT COUNT(*) FILTER (WHERE ${V} > {:p0}) OVER () AS [[wn]] FROM {{w_scores}}`,
    );
  });

  it("compile a FILTER aggregate condition the same through compileCondition and prepareCondition", () => {
    const plain = count().filter(S.score.gt(2)).gt(0);
    const prepared = prepareCondition(plain.node, "h");
    expect(prepared.sql).toBe(compileCondition(plain.node, "h").sql);
    expect(Object.fromEntries(prepared.fixed)).toEqual(compileCondition(plain.node, "h").params);
    const slotted = prepareCondition(count().filter(S.score.gt(param.number("min"))).gt(0).node, "h");
    expect(slotted.sql).toBe(`COUNT(*) FILTER (WHERE ${V} > {:h_p0}) > {:h_p1}`);
    expect(slotted.slots).toEqual([{ name: "min", slot: "number" }]);
    expect(() => compileCondition(count().filter(S.score.gt(param.number("min"))).gt(0).node, "h")).toThrow(/has no value/);
  });

  it("compile DISTINCT and ORDER BY inside aggregates [cov:syntax.aggregate-function-invocation.distinct] [cov:syntax.aggregate-function-invocation.order-by] [cov:fn.count/1]", () => {
    const query = select(S.team, count(S.score, { distinct: true }).as("n"), sum(S.score, { orderBy: [S.player.desc()] }).as("t"), count(S.score).as("c"))
      .from(S)
      .groupBy(S.team);
    expect(query.compile().sql).toBe(
      `SELECT ${T} AS [[team]], COUNT(DISTINCT ${V}) AS [[n]], SUM(${V} ORDER BY ${P} DESC) AS [[t]], COUNT(${V}) AS [[c]] FROM {{w_scores}} GROUP BY ${T}`,
    );
    expect(select(avg(S.score, { distinct: true, orderBy: [S.score.asc().nullsLast()] }).as("a")).from(S).compile().sql).toBe(
      `SELECT AVG(DISTINCT ${V} ORDER BY ${V} ASC NULLS LAST) AS [[a]] FROM {{w_scores}}`,
    );
    expect(select(count(S.score, {}).as("c")).from(S).compile().sql).toBe(`SELECT COUNT(${V}) AS [[c]] FROM {{w_scores}}`);
    expect(() => count(S.score, 1 as never)).toThrow(/options must be/);
  });
});

describe("window functions", () => {
  it("compile the ranking window functions [cov:fn.row_number/0] [cov:fn.rank/0] [cov:fn.dense_rank/0] [cov:fn.percent_rank/0] [cov:fn.cume_dist/0] [cov:fn.ntile/1]", () => {
    const query = select(
      fn.rowNumber().over(ranked).as("rn"),
      fn.rank().over(byScore).as("rk"),
      fn.denseRank().over(byScore).as("dr"),
      fn.percentRank().over(byScore).as("pr"),
      fn.cumeDist().over(byScore).as("cd"),
      fn.ntile(2).over(ranked).as("nt"),
    ).from(S);
    expect(query.compile()).toEqual({
      sql:
        `SELECT ROW_NUMBER() OVER (ORDER BY ${V} DESC, ${P} ASC) AS [[rn]], RANK() OVER (ORDER BY ${V} ASC) AS [[rk]], DENSE_RANK() OVER (ORDER BY ${V} ASC) AS [[dr]], ` +
        `PERCENT_RANK() OVER (ORDER BY ${V} ASC) AS [[pr]], CUME_DIST() OVER (ORDER BY ${V} ASC) AS [[cd]], NTILE({:p0}) OVER (ORDER BY ${V} DESC, ${P} ASC) AS [[nt]] FROM {{w_scores}}`,
      params: { p0: 2 },
    });
    expect(() => fn.ntile(0)).toThrow(/positive integer/);
  });

  it("compile the value window functions with offsets and defaults [cov:fn.lag/1] [cov:fn.lag/2] [cov:fn.lag/3] [cov:fn.lead/1] [cov:fn.lead/2] [cov:fn.lead/3] [cov:fn.first_value/1] [cov:fn.last_value/1] [cov:fn.nth_value/2]", () => {
    const query = select(
      fn.lag(S.score).over(byScore).as("l1"),
      fn.lag(S.score, 2).over(byScore).as("l2"),
      fn.lag(S.score, 1, 0).over(byScore).as("l3"),
      fn.lead(S.score).over(byScore).as("d1"),
      fn.lead(S.score, 2).over(byScore).as("d2"),
      fn.lead(S.score, undefined, 0).over(byScore).as("d3"),
      fn.firstValue(S.player).over(byScore).as("fv"),
      fn.lastValue(S.player).over(byScore).as("lv"),
      fn.nthValue(S.score, 2).over(byScore).as("nv"),
    ).from(S);
    const w = `OVER (ORDER BY ${V} ASC)`;
    expect(query.compile()).toEqual({
      sql:
        `SELECT LAG(${V}) ${w} AS [[l1]], LAG(${V}, {:p0}) ${w} AS [[l2]], LAG(${V}, {:p1}, {:p2}) ${w} AS [[l3]], LEAD(${V}) ${w} AS [[d1]], LEAD(${V}, {:p3}) ${w} AS [[d2]], ` +
        `LEAD(${V}, {:p4}, {:p5}) ${w} AS [[d3]], FIRST_VALUE(${P}) ${w} AS [[fv]], LAST_VALUE(${P}) ${w} AS [[lv]], NTH_VALUE(${V}, {:p6}) ${w} AS [[nv]] FROM {{w_scores}}`,
      params: { p0: 2, p1: 1, p2: 0, p3: 2, p4: 1, p5: 0, p6: 2 },
    });
    expect(() => fn.lag(S.score, -1)).toThrow(/non-negative integer/);
    expect(() => fn.lag(S.score, 1, "missing" as never)).toThrow(/default must scan as NUMERIC/);
    expect(() => fn.nthValue(S.score, 0)).toThrow(/positive integer/);
  });

  it("compile sum, avg, min, max and count as window aggregates [cov:fn.sum/1.window] [cov:fn.avg/1.window] [cov:fn.min/1.window] [cov:fn.max/1.window] [cov:fn.count/1.window]", () => {
    const w = windowSpec().partitionBy(S.team).orderBy(S.score.asc());
    const query = select(sum(S.score).over(w).as("su"), avg(S.score).over(w).as("av"), min(S.score).over(w).as("mi"), max(S.score).over(w).as("ma"), count(S.score).over(w).as("co")).from(S);
    const over = `OVER (PARTITION BY ${T} ORDER BY ${V} ASC)`;
    expect(query.compile().sql).toBe(
      `SELECT SUM(${V}) ${over} AS [[su]], AVG(${V}) ${over} AS [[av]], MIN(${V}) ${over} AS [[mi]], MAX(${V}) ${over} AS [[ma]], COUNT(${V}) ${over} AS [[co]] FROM {{w_scores}}`,
    );
  });
});

describe("window immutability and determinism", () => {
  it("freeze specs, bounds and window expressions, and leave earlier steps unchanged", () => {
    const base = windowSpec().partitionBy(S.team);
    const ordered = base.orderBy(S.score.asc());
    const framed = ordered.rows(preceding(1)).exclude("ties");
    expect(Object.isFrozen(base)).toBe(true);
    expect(Object.isFrozen(framed.node)).toBe(true);
    expect(Object.isFrozen(framed.node.frame)).toBe(true);
    expect(Object.isFrozen(preceding(1))).toBe(true);
    expect(base.node.orderBy).toEqual([]);
    expect(ordered.node.frame).toBeUndefined();
    const aggregate = count();
    const filtered = aggregate.filter(S.score.gt(1));
    expect("filter" in aggregate.node).toBe(false);
    expect(Object.isFrozen(filtered.over(framed).node)).toBe(true);
    const query = select(S.player).from(S);
    const named = query.window("w", framed);
    expect(query.node.windows).toBeUndefined();
    expect(Object.isFrozen(named.node.windows)).toBe(true);
    const { over } = fn.rank();
    expect(over(byScore).node.kind).toBe("over");
  });

  it("compile the same window query to the same SQL every time, and leave aggregates without options unchanged", () => {
    const query = select(sum(S.score).filter(S.score.gt(1)).over("w").as("s")).from(S).window("w", byScore.rows(preceding(1)));
    expect(query.compile()).toEqual(query.compile());
    expect(select(count().as("n"), sum(S.score).as("s")).from(S).compile().sql).toBe(`SELECT COUNT(*) AS [[n]], SUM(${V}) AS [[s]] FROM {{w_scores}}`);
    expect(Object.keys(count(S.score).node)).toEqual(["kind", "fn", "arg"]);
  });
});
