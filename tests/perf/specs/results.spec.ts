import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_IDS, FIXTURES } from "../src/fixtures.js";
import { perfRoot, repoRoot } from "../src/harness.js";
import { PAIRED_MARKERS, renderPairedReport, renderReport, reportIn } from "../src/report.js";
import { busyTrials, validateOrder, validateResults, type Results } from "../src/results.js";

const resultsDir = join(perfRoot, "results");
const files = readdirSync(resultsDir)
  .filter((file) => file.endsWith(".json"))
  .map((file) => JSON.parse(readFileSync(join(resultsDir, file), "utf8")) as Results);
const candidatesDir = join(resultsDir, "candidates");
const candidates = readdirSync(candidatesDir)
  .filter((file) => file.endsWith(".json"))
  .map((file) => JSON.parse(readFileSync(join(candidatesDir, file), "utf8")) as Results);
/** The fixtures that existed during the PERF candidate runs; the post-0.1.0 API fixtures were added for the final run. */
const ADDED_FOR_FINAL = ["keyset-bounded", "derived-count", "cross-join", "json-rows-insert", "json-rows-update", "record-sql-read", "dbx-exp"];
/** Added with timing protocol 2, after final.json: the equal-work bulk controls and the finer stage cells. */
const ADDED_FOR_PROTOCOL_2 = [
  "bulk-insert-bind",
  "json-rows-insert-7",
  "views-100~ids",
  "views-100~in",
  "bulk-insert-bind~rows",
  "bulk-insert-bind~chain",
  "bulk-insert-bind~compile",
];
/** Added after final-v2.json, with inJson(). */
const ADDED_AFTER_FINAL_V2 = ["views-100-json"];
const FINAL_V2_FIXTURES = FIXTURE_IDS.filter((fixture) => !ADDED_AFTER_FINAL_V2.includes(fixture));
const FINAL_FIXTURES = FINAL_V2_FIXTURES.filter((fixture) => !ADDED_FOR_PROTOCOL_2.includes(fixture));
const CANDIDATE_FIXTURES = FINAL_FIXTURES.filter((fixture) => !ADDED_FOR_FINAL.includes(fixture));
const resultsMd = readFileSync(join(perfRoot, "RESULTS.md"), "utf8");

function isAncestor(older: string, newer: string): boolean {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", older, newer], { cwd: repoRoot, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("busyTrials", () => {
  it("flags only trials in which most vanilla cells ran slower than the limit", () => {
    const calm = { a: 1, b: 2, c: 3 };
    expect(busyTrials([calm, { a: 2, b: 4, c: 6 }, { a: 1, b: 2, c: 9 }])).toEqual([{ trial: 1, vanillaRatio: 2 }]);
    expect(busyTrials([])).toEqual([]);
  });
});

describe("committed perf results", () => {
  it("include the 0.1.0 baseline with the 0.1.0, working-tree and vanilla variants", () => {
    const baseline = files.find((file) => file.name === "baseline-0.1.0");
    expect(baseline).toBeDefined();
    expect(baseline?.environment.variants.map((variant) => variant.name)).toEqual(expect.arrayContaining(["0.1.0", "worktree", "vanilla-native", "vanilla-plain"]));
  });

  it.each(files.map((file) => [file.name, file] as const))("%s satisfies the results contract", (_, file) => {
    expect(validateResults(file)).toEqual([]);
  });

  it("records the baseline and post-D1 runs before every later results file", () => {
    expect(validateOrder([...files, ...candidates], isAncestor)).toEqual([]);
  });

  it.each(candidates.map((file) => [file.name, file] as const))("candidate %s holds post-d1, before and worktree with 5 paired trials", (_, file) => {
    expect(file.candidate).toBe(true);
    expect(validateResults(file)).toEqual([]);
    // A .rerun file repeats only the fixtures a candidate flagged as slower (UD-006); a candidate file covers every fixture.
    if (!file.name.endsWith(".rerun")) {
      for (const variant of ["post-d1", "before", "worktree"]) {
        const omitted = file.omittedCells?.fixtures ?? [];
        expect(file.cells.filter((cell) => cell.variant === variant).map((cell) => cell.fixture)).toEqual(CANDIDATE_FIXTURES.filter((fixture) => !omitted.includes(fixture)));
      }
    }
  });

  it.each(candidates.filter((file) => !file.name.endsWith(".rerun")).map((file) => [file.name] as const))(
    "RESULTS.md records candidate %s with its decision",
    (name) => {
      const entry = resultsMd.slice(resultsMd.indexOf(`candidates/${name}.json`));
      expect(resultsMd).toContain(`candidates/${name}.json`);
      expect(entry).toMatch(/Decision: (adopted|not adopted)\./);
    },
  );

  it("include the final run with every fixture, the post-0.1.0 API fixtures unsupported only in 0.1.0", () => {
    const final = files.find((file) => file.name === "final");
    expect(final).toBeDefined();
    const next = FIXTURES.filter((fixture) => fixture.since === "next" && FINAL_FIXTURES.includes(fixture.id)).map((fixture) => fixture.id);
    for (const scale of Object.keys(final?.environment.scales ?? {})) {
      const status = (fixture: string, variant: string) => final?.cells.find((c) => c.scale === scale && c.fixture === fixture && c.variant === variant)?.status;
      expect(FINAL_FIXTURES.filter((fixture) => status(fixture, "worktree") === undefined), scale).toEqual([]);
      for (const fixture of next) {
        expect(status(fixture, "0.1.0"), `${scale} ${fixture}`).toBe("unsupported");
        expect(status(fixture, "worktree"), `${scale} ${fixture}`).toBe("ok");
      }
    }
  });

  it("RESULTS.md carries the budget, regression and cold tables generated from final.json and post-d1.json", () => {
    const final = files.find((file) => file.name === "final") as Results;
    const postD1 = files.find((file) => file.name === "post-d1") as Results;
    expect(reportIn(resultsMd)).toBe(renderReport(final, postD1));
  });

  it("include the protocol 2 run with 0.1.0, post-D1, the final tree and vanilla in the same trials and every fixture", () => {
    const run = files.find((file) => file.name === "final-v2") as Results;
    expect(run).toBeDefined();
    expect(run.protocol.version).toBe(2);
    expect(run.environment.variants.map((variant) => variant.name)).toEqual(["0.1.0", "post-d1", "worktree", "vanilla-native", "vanilla-plain"]);
    for (const scale of ["small", "large"]) {
      for (const fixture of FINAL_V2_FIXTURES) {
        const cell = run.cells.find((c) => c.scale === scale && c.fixture === fixture && c.variant === "worktree");
        expect(cell?.status, `${scale} ${fixture}`).toBe("ok");
        expect(cell?.single?.perTrial, `${scale} ${fixture}`).toBeGreaterThanOrEqual(200);
      }
    }
    expect(reportIn(resultsMd, PAIRED_MARKERS)).toBe(renderPairedReport(run));
  });
});
