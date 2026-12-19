import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Outcome = { rows: Record<string, unknown>[] } | { error: string };
type Pair = { pbq: Outcome; hand: Outcome };
type Cases = Record<"inline" | "named" | "baseWindow" | "baseInline" | "frames" | "exclude" | "filter" | "windowFilter" | "aggregateOptions" | "ranking" | "values" | "fractionalDefault" | "aggregates", Pair> & {
  whereWindow: { error: string };
  unknownWindow: { error: string };
};

/** Asserts a DSL/vanilla pair is equal and returns the DSL result. */
function same(pair: Pair): Record<string, unknown>[] {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: Record<string, unknown>[] }).rows;
}

const column = (rows: Record<string, unknown>[], key: string) => rows.map((row) => row[key]);

describe("window functions, frames, FILTER and aggregate options against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let cases: Cases;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-windows-hooks-"));
    await bundleHooks(join(hooksSource, "sql-windows.ts"), "esbuild", join(bundleDir, "sql-windows.js"));
    await copyFile(join(hooksSource, "sql-windows-routes.pb.js"), join(bundleDir, "sql-windows-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "w_scores",
      type: "base",
      fields: [
        { name: "player", type: "text", required: true },
        { name: "team", type: "text", required: true },
        { name: "score", type: "number" },
      ],
    });
    // Ties in both teams: a and b at 10, e and f at 3.
    for (const [player, team, score] of [
      ["a", "x", 10],
      ["b", "x", 10],
      ["c", "x", 7],
      ["d", "y", 5],
      ["e", "y", 3],
      ["f", "y", 3],
    ] as const) {
      await superuser.collection("w_scores").create({ player, team, score });
    }

    const response = await fetch(`${server.url}/api/pb-query-test/sql-windows/cases/-`);
    expect(response.status).toBe(200);
    cases = (await response.json()) as Cases;
    expect((cases as { error?: string }).error).toBeUndefined();
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("runs aggregates and window functions over inline windows [cov:syntax.expr.function-over] [cov:syntax.over-clause.empty] [cov:syntax.over-clause.partition-by] [cov:syntax.over-clause.order-by] [cov:syntax.window-function-invocation.over-defn] [cov:syntax.window-function-invocation.star] [cov:fn.count/0.window]", () => {
    const rows = same(cases.inline);
    expect(column(rows, "total")).toEqual([6, 6, 6, 6, 6, 6]);
    expect(column(rows, "teamsum")).toEqual([27, 27, 27, 11, 11, 11]);
    expect(column(rows, "rn")).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("runs windows the select names with window() [cov:syntax.over-clause.window-name] [cov:syntax.select-core.window] [cov:syntax.window-defn.partition-by] [cov:syntax.window-defn.order-by] [cov:syntax.window-defn.frame] [cov:syntax.window-function-invocation.over-name]", () => {
    const rows = same(cases.named);
    expect(column(rows, "r")).toEqual([1, 1, 3, 1, 2, 2]);
    expect(column(rows, "s")).toEqual([20, 20, 27, 5, 11, 11]);
  });

  it("runs a named window defined on a base window [cov:syntax.window-defn.base-window]", () => {
    const rows = same(cases.baseWindow);
    expect(column(rows, "n")).toEqual([3, 3, 3, 3, 3, 3]);
    expect(column(rows, "s")).toEqual([17, 27, 7, 11, 3, 6]);
  });

  it("runs an inline OVER on a base window [cov:syntax.over-clause.base-window]", () => {
    expect(column(same(cases.baseInline), "r")).toEqual([1, 2, 3, 1, 2, 3]);
  });

  it("runs ROWS, RANGE and GROUPS frames with every bound [cov:syntax.over-clause.frame] [cov:syntax.frame-spec.rows] [cov:syntax.frame-spec.range] [cov:syntax.frame-spec.groups] [cov:syntax.frame-spec.between] [cov:syntax.frame-spec.unbounded-preceding] [cov:syntax.frame-spec.expr-preceding] [cov:syntax.frame-spec.current-row] [cov:syntax.frame-spec.expr-following] [cov:syntax.frame-spec.unbounded-following] [cov:syntax.frame-spec.range-offset]", () => {
    const rows = same(cases.frames);
    // Ordered by score then player: e 3, f 3, d 5, c 7, a 10, b 10.
    expect(column(rows, "r1")).toEqual([28, 38, 18, 11, 3, 6]);
    expect(column(rows, "r6")).toEqual([38, 38, 18, 11, 6, 6]);
    expect(column(rows, "r8")).toEqual([38, 38, 18, 11, 6, 6]);
  });

  it("excludes no others, the current row, its group or its ties [cov:syntax.frame-spec.exclude-no-others] [cov:syntax.frame-spec.exclude-current-row] [cov:syntax.frame-spec.exclude-group] [cov:syntax.frame-spec.exclude-ties]", () => {
    const rows = same(cases.exclude);
    expect(column(rows, "e1")).toEqual([38, 38, 38, 38, 38, 38]);
    expect(column(rows, "e2")).toEqual([28, 28, 31, 33, 35, 35]);
    expect(column(rows, "e3")).toEqual([18, 18, 31, 33, 32, 32]);
    expect(column(rows, "e4")).toEqual([28, 28, 38, 38, 35, 35]);
  });

  it("filters aggregates with FILTER (WHERE ...), also in HAVING and before OVER [cov:syntax.aggregate-function-invocation.filter] [cov:syntax.expr.function-filter] [cov:syntax.filter-clause.filter] [cov:syntax.filter-clause.window-filter] [cov:syntax.window-function-invocation.filter]", () => {
    expect(same(cases.filter)).toEqual([{ team: "x", n: 3, s: 27 }]);
    expect(column(same(cases.windowFilter), "wn")).toEqual([4, 4, 4, 4, 4, 4]);
  });

  it("takes DISTINCT and ORDER BY inside aggregates [cov:syntax.aggregate-function-invocation.distinct] [cov:syntax.aggregate-function-invocation.order-by] [cov:fn.count/1]", () => {
    expect(same(cases.aggregateOptions)).toEqual([
      { team: "x", n: 2, t: 27, c: 3 },
      { team: "y", n: 2, t: 11, c: 3 },
    ]);
  });

  it("runs the ranking window functions [cov:fn.row_number/0] [cov:fn.rank/0] [cov:fn.dense_rank/0] [cov:fn.percent_rank/0] [cov:fn.cume_dist/0] [cov:fn.ntile/1]", () => {
    const rows = same(cases.ranking);
    expect(column(rows, "rk")).toEqual([1, 1, 3, 4, 5, 5]);
    expect(column(rows, "dr")).toEqual([1, 1, 2, 3, 4, 4]);
    expect(column(rows, "nt")).toEqual([1, 1, 1, 2, 2, 2]);
  });

  it("does not truncate a fractional default in an integer value window", () => {
    expect(same(cases.fractionalDefault)[0]).toEqual({ v: 0.5 });
  });

  it("runs the value window functions with offsets and defaults [cov:fn.lag/1] [cov:fn.lag/2] [cov:fn.lag/3] [cov:fn.lead/1] [cov:fn.lead/2] [cov:fn.lead/3] [cov:fn.first_value/1] [cov:fn.last_value/1] [cov:fn.nth_value/2]", () => {
    const rows = same(cases.values);
    expect(column(rows, "l1")).toEqual([7, 10, 5, 3, null, 3]);
    expect(column(rows, "l3")).toEqual([7, 10, 5, 3, 0, 3]);
    expect(column(rows, "nv")).toEqual([3, 3, 3, 3, null, 3]);
  });

  it("runs sum, avg, min, max and count as window aggregates [cov:fn.sum/1.window] [cov:fn.avg/1.window] [cov:fn.min/1.window] [cov:fn.max/1.window] [cov:fn.count/1.window]", () => {
    const rows = same(cases.aggregates);
    expect(column(rows, "su")).toEqual([17, 27, 7, 11, 3, 6]);
    expect(column(rows, "co")).toEqual([2, 3, 1, 3, 1, 2]);
  });

  it("rejects a window expression in WHERE and a window name the select does not define", () => {
    expect(cases.whereWindow.error).toMatch(/cannot be used in WHERE/);
    expect(cases.unknownWindow.error).toMatch(/defines no window nope/);
  });
});
