import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPARISONS, FIXTURES } from "../src/fixtures.js";
import { perfRoot } from "../src/harness.js";
import { COMPARISON_MARKERS, renderComparisonReport, renderComparisonReports, reportIn } from "../src/report.js";
import type { Cell, Results } from "../src/results.js";

/** A summarized cell of 5 trials; only the figures the comparison report reads are filled. */
function timed(fixture: string, variant: string, p50: number, extra: Partial<Cell> = {}): Cell {
  const trial = { batch: 10, elapsedMs: [p50 * 10], p50Ms: p50, p95Ms: p50 * 1.5 };
  return {
    scale: "small",
    fixture,
    variant,
    status: "ok",
    trials: [trial, trial, trial, trial, trial],
    p50Ms: p50,
    p95Ms: p50 * 1.5,
    single: { perTrial: 200, p50Ms: p50, p95Ms: p50 * 2 },
    spread: { p50MinMs: p50, p50MaxMs: p50 * 1.02, p50RelativeRange: 0.02 },
    statementCount: 1,
    counters: { boundaryCalls: 4, recordSets: 0 },
    ...extra,
  };
}

const missing = (fixture: string, variant: string, status: "unsupported" | "differing", difference?: string): Cell => ({
  scale: "small",
  fixture,
  variant,
  status,
  trials: [],
  ...(difference === undefined ? {} : { difference }),
});

/** A small in-memory run: a supported pair, an unsupported cell, a non-equivalent cell and a synthetic porting pair. */
const sample = {
  schemaVersion: 1,
  name: "f006-sample",
  createdAt: "2026-12-17T00:00:00.000Z",
  environment: { scales: { small: {} }, clockReadUs: { p50: 0.1, p95: 0.2 } },
  protocol: { version: 2, trials: 5, samplesPerTrial: 200, sampleTargetMs: 10, singlesPerTrial: 200 },
  fixtures: FIXTURES.filter((fixture) => ["record-sql-1", "record-sql-1-global", "port-detail", "port-detail-before"].includes(fixture.id)),
  cells: [
    timed("record-sql-1", "worktree", 0.4),
    timed("record-sql-1-global", "worktree", 0.5),
    missing("record-sql-1-global", "42683cc", "unsupported"),
    missing("record-sql-1", "42683cc", "differing", "$.id: 1 vs 2"),
    timed("port-detail-before", "worktree", 0.2, { statementCount: 1 }),
    timed("port-detail", "worktree", 0.3, { statementCount: 1 }),
  ],
} as unknown as Results;

describe("feature_006 comparison report", () => {
  const report = renderComparisonReport(sample);
  const section = (id: string) => {
    const title = COMPARISONS.find((comparison) => comparison.id === id)?.title as string;
    const start = report.indexOf(`#### ${title}`);
    const next = report.indexOf("#### ", start + 1);
    return report.slice(start, next === -1 ? undefined : next);
  };

  it("states the paired trials, batches and individual executions of the run", () => {
    expect(report).toContain("`results/f006-sample.json`");
    expect(report).toContain("5 paired trials, 200 batches");
    expect(report).toContain("200 individual executions per trial");
  });

  it("renders batch p50/p95, individual p95, the difference and ratio against the reference, statements and call counts", () => {
    const signature = section("record-sql-signature");
    expect(signature).toContain("| record-sql-1-global | worktree | 5 | 0.500 | 0.750 | 1.000 | record-sql-1 worktree | 0.100 | 1.25x | 1.25x | 1 | boundaryCalls 4, recordSets 0 |");
    expect(signature).toContain("| record-sql-1 | worktree | 5 | 0.400 | 0.600 | 0.800 | - | - | - | - | 1 | boundaryCalls 4, recordSets 0 |");
  });

  it("lists the unsupported and non-equivalent cells apart from the timed ones", () => {
    const signature = section("record-sql-signature");
    expect(signature).toContain("Unsupported: small record-sql-1-global 42683cc.");
    expect(signature).toContain("Non-equivalent: small record-sql-1 42683cc ($.id: 1 vs 2).");
    expect(signature).not.toMatch(/\| record-sql-1(-global)? \| 42683cc \|/);
    expect(signature).toContain("Within trial noise (the p50 change does not exceed the larger trial range of the two cells): none.");
  });

  it("labels the synthetic consumer-porting fixtures from the run's fixture list", () => {
    const porting = section("consumer-porting");
    expect(porting).toContain("| port-detail (synthetic) | worktree |");
    expect(porting).toContain("| port-detail-before worktree | 0.100 | 1.50x |");
    expect(porting).toMatch(/Synthetic fixtures \(port-detail-before, port-detail\): no bwr_portal or dazbee source was readable/);
  });

  it("leaves out comparisons the run did not measure", () => {
    expect(report).not.toContain("Per-request Context cost");
    expect(report).not.toContain("Package change cost");
  });

  it("records all measured comparisons without mixing the paired runs", () => {
    const resultsMd = readFileSync(join(perfRoot, "RESULTS.md"), "utf8");
    const runs = COMPARISONS.map(({ run, fixtures, variants }) => {
      const result = JSON.parse(readFileSync(join(perfRoot, "results", `${run}.json`), "utf8")) as Results;
      expect(result.name).toBe(run);
      expect(result.protocol).toMatchObject({ version: 2, trials: 5, samplesPerTrial: 200, singlesPerTrial: 200 });
      expect(Object.keys(result.environment.scales)).toEqual(["small", "large"]);
      const keys = (scale: string, fixture: string, variant: string) => `${scale}/${fixture}/${variant}`;
      const expected = ["small", "large"].flatMap((scale) => fixtures.flatMap((fixture) => variants.map((variant) => keys(scale, fixture, variant))));
      expect(result.cells.map(({ scale, fixture, variant }) => keys(scale, fixture, variant)).sort()).toEqual(expected.sort());
      expect(result.cells.filter(({ status }) => status === "ok").every(({ trials }) => trials.length === 5)).toBe(true);
      return result;
    });
    expect(reportIn(resultsMd, COMPARISON_MARKERS)).toBe(renderComparisonReports(runs));
  });
});
