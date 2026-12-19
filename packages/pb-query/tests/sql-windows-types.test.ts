import { describe, expectTypeOf, it } from "vitest";
import { f, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import {
  avg,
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
} from "../src/sql.js";

declare const app: JsvmApp;

const S = table("w_scores", { player: f.text(), team: f.text(), score: f.number() });
const OTHER = table("w_other", { score: f.number() });

describe("OVER and WINDOW types", () => {
  it("type window expressions in the select list by their function [cov:syntax.expr.function-over] [cov:syntax.over-clause.empty] [cov:syntax.over-clause.partition-by] [cov:syntax.over-clause.order-by] [cov:syntax.window-function-invocation.over-defn] [cov:syntax.window-function-invocation.star] [cov:fn.count/0.window]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(S.player, count().over(windowSpec()).as("total"), sum(S.score).over(windowSpec().partitionBy(S.team)).as("teamsum"), fn.rowNumber().over(windowSpec().orderBy(S.score.desc())).as("rn"))
        .from(S)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ player: string; total: number; teamsum: number | null; rn: number }[]>();
      // @ts-expect-error: a window function needs over()
      select(fn.rowNumber()).from(S);
      // @ts-expect-error: a window function is no expression before over()
      fn.rowNumber().as("rn");
      // @ts-expect-error: the window orders by a table missing from FROM
      select(sum(S.score).over(windowSpec().orderBy(OTHER.score.asc())).as("s")).from(S).compile();
    };
    void check;
  });

  it("type window() and over(name) [cov:syntax.over-clause.window-name] [cov:syntax.select-core.window] [cov:syntax.window-defn.partition-by] [cov:syntax.window-defn.order-by] [cov:syntax.window-defn.frame] [cov:syntax.window-function-invocation.over-name]", () => {
    const check = () => {
      const query = select(S.player, fn.rank().over("w").as("r"))
        .from(S)
        .window("w", windowSpec().partitionBy(S.team).orderBy(S.score.desc()).rows(preceding(1)));
      expectTypeOf(query.row).toEqualTypeOf<{ player: string; r: number } | undefined>();
      query.compile();
      // @ts-expect-error: the named window partitions by a table missing from FROM
      select(S.player).from(S).window("w", windowSpec().partitionBy(OTHER.score)).compile();
    };
    void check;
  });

  it("type a named window on a base window, which has no partitionBy() [cov:syntax.window-defn.base-window]", () => {
    const check = () => {
      const query = select(S.player, sum(S.score).over("running").as("s"))
        .from(S)
        .window("team", windowSpec().partitionBy(S.team))
        .window("running", windowSpec("team").orderBy(S.score.asc()).rows(unboundedPreceding(), currentRow()));
      expectTypeOf(query.row).toEqualTypeOf<{ player: string; s: number | null } | undefined>();
      // @ts-expect-error: the base window owns the partitioning
      windowSpec("team").partitionBy(S.team);
      // @ts-expect-error: still none after orderBy()
      windowSpec("team").orderBy(S.score.asc()).partitionBy(S.team);
      // @ts-expect-error: the based window orders by a table missing from FROM
      select(S.player).from(S).window("team", windowSpec().partitionBy(S.team)).window("w", windowSpec("team").orderBy(OTHER.score.asc())).compile();
    };
    void check;
  });

  it("type an inline OVER on a base window [cov:syntax.over-clause.base-window]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(S.player, fn.rowNumber().over(windowSpec("team").orderBy(S.score.desc())).as("r"))
        .from(S)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ player: string; r: number }[]>();
      // @ts-expect-error: the inline based window orders by a table missing from FROM
      select(fn.rowNumber().over(windowSpec("team").orderBy(OTHER.score.desc())).as("r")).from(S).compile();
    };
    void check;
  });

  it("reject window expressions in WHERE, GROUP BY and HAVING", () => {
    const check = () => {
      const rank = fn.rank().over(windowSpec().orderBy(S.score.desc()));
      // @ts-expect-error: a window expression in WHERE
      select(S.player).from(S).where(rank.gt(1)).compile();
      // @ts-expect-error: a window expression in HAVING
      createDbx(app).select(S.team).from(S).groupBy(S.team).having(rank.gt(1)).fetch();
      // @ts-expect-error: a window expression in GROUP BY
      select(S.team).from(S).groupBy(rank);
      select(S.player).from(S).where(S.score.gt(1)).orderBy(rank.asc()).compile();
    };
    void check;
  });
});

describe("frame types", () => {
  it("type frames by their bound helpers [cov:syntax.over-clause.frame] [cov:syntax.frame-spec.rows] [cov:syntax.frame-spec.range] [cov:syntax.frame-spec.groups] [cov:syntax.frame-spec.between] [cov:syntax.frame-spec.unbounded-preceding] [cov:syntax.frame-spec.expr-preceding] [cov:syntax.frame-spec.current-row] [cov:syntax.frame-spec.expr-following] [cov:syntax.frame-spec.unbounded-following] [cov:syntax.frame-spec.range-offset]", () => {
    const check = () => {
      const w = windowSpec().orderBy(S.score.asc());
      w.rows(unboundedPreceding());
      w.rows(preceding(1), following(1));
      w.rows(currentRow(), unboundedFollowing());
      w.range(preceding(2), following(2));
      w.groups(unboundedPreceding());
      // @ts-expect-error: a bound is a bound helper's result, not a number
      w.rows(1);
    };
    void check;
  });

  it("type EXCLUDE modes [cov:syntax.frame-spec.exclude-no-others] [cov:syntax.frame-spec.exclude-current-row] [cov:syntax.frame-spec.exclude-group] [cov:syntax.frame-spec.exclude-ties]", () => {
    const check = () => {
      const all = windowSpec().orderBy(S.score.asc()).groups(unboundedPreceding(), unboundedFollowing());
      all.exclude("noOthers");
      all.exclude("currentRow");
      all.exclude("group");
      all.exclude("ties");
      // @ts-expect-error: no such EXCLUDE mode
      all.exclude("others");
    };
    void check;
  });
});

describe("FILTER and aggregate option types", () => {
  it("type filter() on aggregates only, with its condition's tables [cov:syntax.aggregate-function-invocation.filter] [cov:syntax.expr.function-filter] [cov:syntax.filter-clause.filter] [cov:syntax.filter-clause.window-filter] [cov:syntax.window-function-invocation.filter]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(S.team, count().filter(S.score.gt(4)).as("n"), sum(S.score).filter(S.score.gt(4)).over(windowSpec()).as("s"))
        .from(S)
        .groupBy(S.team)
        .having(count().filter(S.score.gt(6)).gt(0))
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ team: string; n: number; s: number | null }[]>();
      // @ts-expect-error: the filter references a table missing from FROM
      select(count().filter(OTHER.score.gt(1)).as("n")).from(S).compile();
      // @ts-expect-error: FILTER goes before OVER
      count().over(windowSpec()).filter(S.score.gt(1));
      // @ts-expect-error: only aggregates take FILTER
      fn.lower(S.player).filter(S.score.gt(1));
    };
    void check;
  });

  it("type the DISTINCT and ORDER BY options of aggregates [cov:syntax.aggregate-function-invocation.distinct] [cov:syntax.aggregate-function-invocation.order-by] [cov:fn.count/1]", () => {
    const check = () => {
      const row = select(S.team, count(S.score, { distinct: true }).as("n"), sum(S.score, { orderBy: [S.player.desc()] }).as("t"), count(S.score).as("c"))
        .from(S)
        .groupBy(S.team).row;
      expectTypeOf(row).toEqualTypeOf<{ team: string; n: number; t: number | null; c: number } | undefined>();
      // @ts-expect-error: distinct is a boolean
      count(S.score, { distinct: "yes" });
      // @ts-expect-error: the aggregate orders by a table missing from FROM
      select(sum(S.score, { orderBy: [OTHER.score.asc()] }).as("t")).from(S).compile();
    };
    void check;
  });
});

describe("window function types", () => {
  it("type the ranking functions as non-null numbers [cov:fn.row_number/0] [cov:fn.rank/0] [cov:fn.dense_rank/0] [cov:fn.percent_rank/0] [cov:fn.cume_dist/0] [cov:fn.ntile/1]", () => {
    const check = () => {
      const w = windowSpec().orderBy(S.score.desc());
      const row = select(fn.rowNumber().over(w).as("rn"), fn.rank().over(w).as("rk"), fn.denseRank().over(w).as("dr"), fn.percentRank().over(w).as("pr"), fn.cumeDist().over(w).as("cd"), fn.ntile(2).over(w).as("nt"))
        .from(S).row;
      expectTypeOf(row).toEqualTypeOf<{ rn: number; rk: number; dr: number; pr: number; cd: number; nt: number } | undefined>();
      // @ts-expect-error: ntile takes a bucket count
      fn.ntile("2");
    };
    void check;
  });

  it("type the value functions as their argument's value or NULL [cov:fn.lag/1] [cov:fn.lag/2] [cov:fn.lag/3] [cov:fn.lead/1] [cov:fn.lead/2] [cov:fn.lead/3] [cov:fn.first_value/1] [cov:fn.last_value/1] [cov:fn.nth_value/2]", () => {
    const check = () => {
      const w = windowSpec().orderBy(S.score.asc());
      const row = select(
        fn.lag(S.score).over(w).as("l1"),
        fn.lag(S.score, 2).over(w).as("l2"),
        fn.lag(S.score, 1, 0).over(w).as("l3"),
        fn.lead(S.score).over(w).as("d1"),
        fn.lead(S.score, 2).over(w).as("d2"),
        fn.lead(S.score, 1, 0).over(w).as("d3"),
        fn.firstValue(S.player).over(w).as("fv"),
        fn.lastValue(S.player).over(w).as("lv"),
        fn.nthValue(S.score, 2).over(w).as("nv"),
      ).from(S).row;
      expectTypeOf(row).toEqualTypeOf<
        { l1: number | null; l2: number | null; l3: number | null; d1: number | null; d2: number | null; d3: number | null; fv: string | null; lv: string | null; nv: number | null } | undefined
      >();
      // @ts-expect-error: the fallback must share the value's scan domain
      fn.lag(S.score, 1, "missing");
      // @ts-expect-error: the fallback must share the value's scan domain
      fn.lead(S.player, 1, OTHER.score);
      const bound = createDbx(app).select(fn.lead(S.score, 1, OTHER.score).over(w).as("v")).from(S);
      // @ts-expect-error: a table referenced only by the fallback must still be in scope
      bound.fetch();
      expectTypeOf(bound.crossJoin(OTHER).withoutOn().fetch()).toEqualTypeOf<{ v: number | null }[]>();
      // @ts-expect-error: nth_value takes a row number
      fn.nthValue(S.score);
    };
    void check;
  });

  it("type sum, avg, min, max and count over a window like the aggregates [cov:fn.sum/1.window] [cov:fn.avg/1.window] [cov:fn.min/1.window] [cov:fn.max/1.window] [cov:fn.count/1.window]", () => {
    const check = () => {
      const w = windowSpec().partitionBy(S.team).orderBy(S.score.asc());
      const row = select(sum(S.score).over(w).as("su"), avg(S.score).over(w).as("av"), min(S.score).over(w).as("mi"), max(S.score).over(w).as("ma"), count(S.score).over(w).as("co")).from(S).row;
      expectTypeOf(row).toEqualTypeOf<{ su: number | null; av: number | null; mi: number | null; ma: number | null; co: number } | undefined>();
    };
    void check;
  });
});
