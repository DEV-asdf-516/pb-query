import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { relativePairs } from "../src/candidate.js";
import { FIXTURE_IDS, FIXTURES, SELECT_STAGED } from "../src/fixtures.js";
import type { GcRecord } from "../src/gc.js";
import { perfRoot, repoRoot } from "../src/harness.js";
import { PAIRED_MARKERS, RECORDS_MARKERS, SELECT_MARKERS, renderPairedReport, renderRecordsReport, renderReport, renderSelectReport, reportIn } from "../src/report.js";
import { busyTrials, deriveSelectStages, mergeResults, percentile, validateOrder, validateResults, type Cell, type Results, type StageFigure } from "../src/results.js";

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
/** Added for the select work (select-baseline.json): views-20 and the stage cells of the four views fixtures. */
const ADDED_FOR_SELECT = [
  "views-20",
  ...["ids", "chain", "compile", "slots", "exec", "prebuilt"].flatMap((stage) => [`views-2~${stage}`, `views-20~${stage}`]),
  "views-100~slots",
  "views-100~exec",
  ...["chain", "compile", "slots", "exec", "prebuilt"].map((stage) => `views-100-json~${stage}`),
];
/** Added after select-final.json, for the Record work: the write modes, the wide and transaction writes and the reads. */
const ADDED_FOR_RECORDS = [
  ...["create", "update", "save"].flatMap((operation) => ["-native", "-none", "-wide", "-wide-native", "-wide-none"].map((suffix) => `record-${operation}${suffix}`)),
  ...["", "-native", "-none", "-wide", "-wide-native", "-wide-none"].map((suffix) => `record-tx${suffix}`),
  ...["1", "1-wide", "100", "100-wide", "100-select"].map((read) => `record-find-${read}`),
  "record-sql-1",
  ...["record-find-1", "record-find-100-wide"].flatMap((read) => ["chain", "compile", "prebuilt"].map((stage) => `${read}~${stage}`)),
  "record-sql-1~chain",
  "record-sql-1~prebuilt",
];
/** Added after the Record work, for the SQLite syntax builders (collate, glob, match, unaryPlus, between). */
const ADDED_FOR_SQLITE_SYNTAX = [
  "sx-handle-eq",
  "sx-handle-in",
  "sx-handle-range",
  "sx-search-fts",
  "sx-search-fts-records",
  "sx-search-kind",
  "sx-search-kind-title",
  "sx-search-level",
  "sx-search-prefix",
  "sx-search-contains",
];
/** Added after the SQLite syntax work, for the prepared FTS Record search (prepareDbxExp): comparison ids and stage cells. */
const ADDED_FOR_PREPARED = [
  "fts-records-2",
  "fts-records-prepared",
  "fts-records-prepared-2",
  "fts-records-prepare-each",
  "fts-records~build",
  "fts-records~compile",
  "fts-records~exp",
  "fts-records-prepared-2~prepare",
  "fts-records-prepared-2~bind",
];
/** Added after the prepared work, for the feature_006 comparisons (COMPARISONS in src/fixtures.ts); these are not expected in the earlier runs. */
const ADDED_FOR_FEATURE_006 = [
  "context-single-adapter",
  "context-single-context",
  "context-repos-per-call",
  "context-repos-reused",
  "context-tx-per-call",
  "context-tx-reused",
  "port-detail-before",
  "port-detail",
  "port-rename-tx-before",
  "port-rename-tx",
  "record-sql-1-global",
];
/** Added for the JSVM data API, which no earlier run measured. */
const ADDED_FOR_DATA_API = [
  "data-find-id",
  "data-find-id-filter",
  "data-find-ids-20",
  "data-find-ids-filter",
  "data-find-all",
  "data-find-by-data",
  "data-find-first-filter",
  "data-find-filter",
  "data-find-partial",
  "data-find-partial-20",
  "data-count",
  "data-find-view-file",
  "data-find-email",
  "data-find-token",
  "data-expand-1",
  "data-expand-20",
  "data-query-expand",
  "data-dynamic-select",
  "data-collection-get",
  "data-collection-rules",
  "data-access-rule",
  "data-filter-grammar",
  "data-filter-operands",
  "data-fields",
  "data-build-save",
  "data-load-save",
  "data-modifiers",
  "data-delete-id",
  "data-delete-record",
  "data-unsafe-save",
  "data-unsafe-read",
  "data-truncate",
  "data-auth-linked-record",
  "data-auth-linked-collection",
  "data-auth-linked-one",
  "data-auth-linked-delete",
  "data-filter-grammar~compile",
  "data-filter-operands~compile",
  "data-access-rule~compile",
];
/** Not read from select-final.json: a fixture missing there must fail the checks below. */
const SELECT_FIXTURES = FIXTURE_IDS.filter(
  (fixture) =>
    !ADDED_FOR_RECORDS.includes(fixture) &&
    !ADDED_FOR_SQLITE_SYNTAX.includes(fixture) &&
    !ADDED_FOR_PREPARED.includes(fixture) &&
    !ADDED_FOR_FEATURE_006.includes(fixture) &&
    !ADDED_FOR_DATA_API.includes(fixture),
);
const FINAL_V2_FIXTURES = SELECT_FIXTURES.filter((fixture) => !ADDED_AFTER_FINAL_V2.includes(fixture) && !ADDED_FOR_SELECT.includes(fixture));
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

describe("deriveSelectStages", () => {
  // Per size n: ids 0.01n, builder 0.1, compile 0.05 + 0.001n, slots 0.02, exec 0.2 + 0.002n, conversion 0.03 + 0.003n.
  const stageCells = (fixture: string, size: number, ids: string): [string, number][] => {
    const id = 0.01 * size;
    const compile = 0.05 + 0.001 * size;
    const exec = 0.2 + 0.002 * size;
    const convert = 0.03 + 0.003 * size;
    return [
      [ids, id],
      [`${fixture}~chain`, id + 0.1],
      [`${fixture}~compile`, id + 0.1 + compile],
      [`${fixture}~slots`, 0.02],
      [`${fixture}~exec`, exec],
      [`${fixture}~prebuilt`, compile + 0.02 + exec + convert],
      [fixture, id + 0.1 + compile + 0.02 + exec + convert],
    ];
  };
  const ok = (variant: string, [fixture, p50Ms]: [string, number]): Cell => ({ scale: "small", fixture, variant, status: "ok", trials: [], p50Ms });
  const sizes = [["views-2", 2], ["views-20", 20], ["views-100", 100]] as const;
  const cells = [
    ...sizes.flatMap(([fixture, size]) => stageCells(fixture, size, `${fixture}~ids`).map((entry) => ok("worktree", entry))),
    ...stageCells("views-100-json", 100, "views-100~ids").slice(1).map((entry) => ok("worktree", entry)),
    ...sizes.map(([fixture, size]) => ok("vanilla-plain", [fixture, 0.2 + 0.012 * size])),
  ];

  it("splits each views fixture into labelled stages that add up to the full operation", () => {
    const stages = deriveSelectStages(cells, ["worktree"], ["small"]).small?.worktree;
    expect(Object.keys(stages?.fixtures ?? {})).toEqual(["views-2", "views-20", "views-100", "views-100-json"]);
    const { builder, compile, scanPrep, exec, convert, full } = stages?.fixtures["views-20"] as Record<string, StageFigure>;
    expect(builder).toEqual({ ms: 0.1, kind: "derived", from: ["views-20~chain", "views-20~ids"] });
    expect(compile).toEqual({ ms: 0.07, kind: "derived", from: ["views-20~compile", "views-20~chain"] });
    expect(scanPrep).toEqual({ ms: 0.02, kind: "measured", from: ["views-20~slots"] });
    expect(exec).toEqual({ ms: 0.24, kind: "measured", from: ["views-20~exec"] });
    expect(convert).toEqual({ ms: 0.09, kind: "derived", from: ["views-20~prebuilt", "views-20~compile", "views-20~slots", "views-20~exec", "+views-20~chain"] });
    expect(full).toEqual({ ms: 0.72, kind: "measured", from: ["views-20"] });
    expect(stages?.fixtures["views-100-json"]?.builder).toEqual({ ms: 0.1, kind: "derived", from: ["views-100-json~chain", "views-100~ids"] });
  });

  it("separates the fixed cost of the query pair from the cost per id", () => {
    const cost = deriveSelectStages(cells, ["worktree"], ["small"]).small?.worktree?.cost;
    const line = (name: string) => [cost?.[name]?.fixed.ms, cost?.[name]?.perId.ms, cost?.[name]?.fixed.kind, cost?.[name]?.perId.kind];
    expect(line("builder")).toEqual([0.1, 0, "derived", "derived"]);
    expect(line("compile")).toEqual([0.05, 0.001, "derived", "derived"]);
    expect(line("convert")).toEqual([0.03, 0.003, "derived", "derived"]);
    expect(line("vanillaPlain")).toEqual([0.2, 0.012, "derived", "derived"]);
    expect(line("overhead")).toEqual([0.2, 0.004, "derived", "derived"]);
  });

  it("leaves out what a variant cannot measure and runs without views cells", () => {
    const withoutSlots = cells.filter((cell) => !cell.fixture.endsWith("~slots"));
    const stages = deriveSelectStages(withoutSlots, ["worktree"], ["small"]).small?.worktree;
    expect(Object.keys(stages?.fixtures["views-2"] ?? {})).toEqual(["builder", "compile", "exec", "full"]);
    expect(stages?.cost.scanPrep).toBeUndefined();
    expect(deriveSelectStages([ok("worktree", ["pk", 1])], ["worktree"], ["small"])).toEqual({});
  });
});

describe("mergeResults", () => {
  const recorded = files.find(({ name }) => name === "select-final") as Results;
  const hashed = { harnessSha256: "h", goRuntime: "GOGC=100", variants: recorded.environment.variants.map((variant) => ({ ...variant, sourceSha256: variant.name })) };
  const existing: Results = { ...recorded, environment: { ...recorded.environment, ...hashed } };
  /** A run of pk on the small scale, p50 doubled so that its cells are recognizable. */
  const again = (overrides: Partial<Results["environment"]> = {}): Results => ({
    ...existing,
    name: "again",
    environment: { ...existing.environment, scales: { small: existing.environment.scales.small as Record<string, number> }, ...overrides },
    fixtures: existing.fixtures.filter(({ id }) => id === "pk"),
    cells: existing.cells.filter((cell) => cell.scale === "small" && cell.fixture === "pk").map((cell) => ({ ...cell, p50Ms: (cell.p50Ms as number) * 2 })),
  });

  it("replaces every variant of the fixture and records the identity and settings of the run", () => {
    const merged = mergeResults("x.json", existing, again());
    const p50 = (results: Results, scale: string) => results.cells.filter((cell) => cell.fixture === "pk" && cell.scale === scale).map((cell) => cell.p50Ms);
    expect(p50(merged, "small")).toEqual(p50(again(), "small"));
    expect(p50(merged, "large")).toEqual(p50(existing, "large"));
    expect(merged.reMeasured?.at(-1)).toMatchObject({ run: "again", fixtures: ["pk"], scales: ["small"], harnessSha256: "h", goRuntime: "GOGC=100", settings: { sampleTargetMs: existing.protocol.sampleTargetMs }, scaleSettings: { small: existing.environment.scales.small } });
    expect(validateResults(merged)).toEqual([]);
  });

  it("refuses to replace one variant of a pair, with or without a reason", () => {
    const run = again();
    run.cells = run.cells.filter(({ variant }) => variant === "worktree");
    for (const reason of [undefined, "reason"]) expect(() => mergeResults("x.json", existing, run, reason)).toThrow(/trials are paired; missing: small\/pk\/baseline/);
  });

  it("needs a reason for another harness, Go setting or timing setting, and records the differences", () => {
    const run = again({ goRuntime: "GOGC=400" });
    run.protocol = { ...run.protocol, sampleTargetMs: 10, trials: 6 };
    expect(() => mergeResults("x.json", existing, run)).toThrow(/--re-measure/);
    expect(mergeResults("x.json", existing, run, "why").reMeasured?.at(-1)).toMatchObject({ reason: "why", differences: ["goRuntime: GOGC=100 -> GOGC=400", "sampleTargetMs: 5 -> 10", "trials: 5 -> 6"] });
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

  it("include the select baseline: one source twice and both vanilla variants, with its stages, load limit and discarded trials", () => {
    const run = files.find((file) => file.name === "select-baseline") as Results;
    expect(run).toBeDefined();
    expect(run.environment.variants.map((variant) => variant.name)).toEqual(["baseline", "worktree", "vanilla-native", "vanilla-plain"]);
    const [baseline, worktree] = run.environment.variants;
    expect(baseline?.source).toBe("git:56b5ec9");
    expect(worktree).toMatchObject({ source: "worktree", commit: baseline?.commit, dirty: false });
    expect(run.protocol).toMatchObject({ version: 2, trials: 5, samplesPerTrial: 200, singlesPerTrial: 200 });
    for (const scale of ["small", "large"]) {
      const cell = (fixture: string, variant: string) => run.cells.find((c) => c.scale === scale && c.fixture === fixture && c.variant === variant);
      expect(SELECT_FIXTURES.filter((fixture) => cell(fixture, "worktree")?.status !== "ok" || cell(fixture, "baseline")?.status !== "ok"), scale).toEqual([]);
      for (const { id } of SELECT_STAGED) {
        const stages = run.selectStages?.[scale]?.worktree?.fixtures[id];
        expect(Object.keys(stages ?? {}), `${scale} ${id}`).toEqual(["builder", "compile", "scanPrep", "exec", "convert", "full"]);
        for (const figure of Object.values(stages ?? {})) expect(["measured", "derived"]).toContain(figure.kind);
      }
    }
    expect(deriveSelectStages(run.cells, ["baseline", "worktree"], ["small", "large"])).toEqual(run.selectStages);
    const entry = resultsMd.slice(resultsMd.indexOf("## select-baseline")).split("\n## ")[0] as string;
    const limits = new Set(run.load?.map(({ limit }) => limit));
    expect(limits.size).toBe(1);
    expect(entry).toContain(`Load limit: ${[...limits][0]}.`);
    for (const { start, limit } of run.load ?? []) expect(start).toBeLessThan(limit as number);
    expect(entry).toContain(`Discarded trials: ${run.discardedTrials === undefined ? "none" : run.discardedTrials.map(({ scale, trial }) => `${scale} ${trial}`).join(", ")}.`);
  });

  it("include the Record runs: one source twice as baseline, and a final run of every Record fixture that RESULTS.md reports", () => {
    const [baseline, final] = ["records-baseline", "records-final"].map((name) => files.find((file) => file.name === name)) as [Results, Results];
    const [first, second] = baseline.environment.variants;
    expect(first?.sourceSha256).toBe(second?.sourceSha256);
    expect(final.environment.variants[0]).toMatchObject({ name: "baseline", sourceSha256: first?.sourceSha256 });
    const recorded = FIXTURE_IDS.filter((fixture) => fixture.startsWith("record-") && !ADDED_FOR_FEATURE_006.includes(fixture));
    for (const scale of ["small", "large"]) {
      expect(recorded.filter((fixture) => final.cells.find((c) => c.scale === scale && c.fixture === fixture && c.variant === "worktree")?.status !== "ok"), scale).toEqual([]);
    }
    expect(reportIn(resultsMd, RECORDS_MARKERS)).toBe(renderRecordsReport(final, baseline));
  });

  it("include the reads of the adopted cache, records-cache-3, against the source of the Record baseline at both scales", () => {
    const [baseline, run] = ["records-baseline", "records-cache-3"].map((name) => files.find((file) => file.name === name)) as [Results, Results];
    expect(run).toBeDefined();
    const variants = ["before", "worktree", "vanilla-native", "vanilla-plain"];
    expect(run.environment.variants.map((variant) => variant.name)).toEqual(variants);
    expect(run.environment.variants[0]?.sourceSha256).toBe(baseline.environment.variants[0]?.sourceSha256);
    expect(run.environment.variants[1]?.sourceSha256).not.toBe(run.environment.variants[0]?.sourceSha256);
    expect(run.protocol).toMatchObject({ version: 2, trials: 5, samplesPerTrial: 200, singlesPerTrial: 200 });

    const cell = (scale: string, fixture: string, variant: string) => run.cells.find((c) => c.scale === scale && c.fixture === fixture && c.variant === variant);
    for (const scale of ["small", "large"]) {
      for (const read of ["1", "1-wide", "100", "100-wide", "100-select"]) {
        for (const variant of variants) {
          const found = cell(scale, `record-find-${read}`, variant);
          expect(found?.status, `${scale} ${read} ${variant}`).toBe("ok");
          expect(found?.trials, `${scale} ${read} ${variant}`).toHaveLength(5);
        }
      }
    }

    const entry = resultsMd.slice(resultsMd.indexOf("### records-cache-3:")).split("\n### ")[0] as string;
    // The adoption rule, checked in candidate.spec.ts, reads the small scale only.
    const [narrow, wide] = ["record-find-100", "record-find-100-wide"].map((fixture) => {
      const p50s = (variant: string) => (cell("large", fixture, variant) as Cell).trials.map((trial) => percentile(trial.elapsedMs, 0.5) / trial.batch);
      return (-100 * percentile(relativePairs(fixture, p50s("before"), p50s("worktree")), 0.5)).toFixed(1);
    });
    expect(entry).toContain(`At the large scale the median gains are ${narrow} and ${wide} %.`);
    const fieldReads = (scale: string) => ["record-find-100", "record-find-100-wide"].map((fixture) => cell(scale, fixture, "worktree")?.counters?.fieldReads);
    expect(fieldReads("small")).toEqual(fieldReads("large"));
    expect(entry).toContain(`The metadata calls stay at ${fieldReads("small").join(" and ")}.`);
  });

  describe("what a returning mode saves, after a re-measurement", () => {
    const [baseline, final] = ["records-baseline", "records-final"].map((name) => files.find((file) => file.name === name)) as [Results, Results];
    const again = (...fixtures: string[]): Results => ({
      ...final,
      name: "again",
      fixtures: final.fixtures.filter(({ id }) => fixtures.includes(id)),
      cells: final.cells.filter(({ fixture }) => fixtures.includes(fixture)),
    });
    const merged = (...runs: Results[]) => runs.reduce((existing, run) => mergeResults("x.json", existing, run), final);

    it("refuses to pair trials of different runs, also when their sources and settings are the same", () => {
      const apart = /record-create and record-create-none were measured in different runs/;
      expect(() => renderRecordsReport(merged(again("record-create-none")), baseline)).toThrow(apart);
      expect(() => renderRecordsReport(merged(again("record-create", "record-create-native"), again("record-create-none")), baseline)).toThrow(apart);
    });

    it("pairs a write and its modes that were re-measured together", () => {
      expect(renderRecordsReport(merged(again("record-create", "record-create-native", "record-create-none")), baseline)).toBe(renderRecordsReport(final, baseline));
    });

    it("refuses an unequal number of trials", () => {
      const cells = final.cells.map((cell) => (cell.fixture === "record-create-native" && cell.variant === "worktree" ? { ...cell, trials: cell.trials.slice(1) } : cell));
      expect(() => renderRecordsReport({ ...final, cells }, baseline)).toThrow(/5 and 4 trials cannot be paired/);
    });
  });

  describe("the final run of the select work", () => {
    const run = files.find((file) => file.name === "select-final") as Results;
    const gc = JSON.parse(readFileSync(join(perfRoot, "diagnostics", "select-final.json"), "utf8")) as GcRecord;
    const variants = ["baseline", "worktree", "vanilla-native", "vanilla-plain"];
    const cell = (scale: string, fixture: string, variant: string) => run.cells.find((c) => c.scale === scale && c.fixture === fixture && c.variant === variant);

    it("holds the baseline source, the working tree and both vanilla variants with paired trials of every fixture at both scales", () => {
      expect(run.environment.variants.map((variant) => variant.name)).toEqual(variants);
      expect(run.environment.variants[0]?.source).toBe("git:56b5ec9");
      expect(run.environment.variants[1]?.source).toBe("worktree");
      expect(run.protocol.version).toBe(2);
      expect(run.protocol.trials).toBeGreaterThanOrEqual(5);
      expect(run.fixtures.map(({ id }) => id)).toEqual(SELECT_FIXTURES);
      const stages = FIXTURES.filter((fixture) => fixture.kind === "stage").map((fixture) => fixture.id);
      for (const scale of ["small", "large"]) {
        for (const fixture of SELECT_FIXTURES) {
          // The hand-written variants have no pb-query stages.
          for (const variant of stages.includes(fixture) ? variants.slice(0, 2) : variants) {
            const found = cell(scale, fixture, variant);
            expect(found?.status, `${scale} ${fixture} ${variant}`).toBe("ok");
            expect(found?.trials, `${scale} ${fixture} ${variant}`).toHaveLength(run.protocol.trials);
            expect(found?.single?.perTrial, `${scale} ${fixture} ${variant}`).toBeGreaterThanOrEqual(200);
          }
        }
      }
      for (const { start, limit } of run.load ?? []) expect(start).toBeLessThan(limit as number);
    });

    it("has a GC record of the same variants and fixtures at the default GOGC", () => {
      expect(gc).toMatchObject({ gogc: "100", diagnosisOnly: false });
      expect(gc.variants.map((variant) => variant.name)).toEqual(variants);
      const recorded = new Set(gc.cells.filter((c) => c.status === "ok" && c.variant === "worktree").map((c) => c.fixture));
      expect(run.fixtures.filter((fixture) => !["stage", "floor"].includes(fixture.kind) && !recorded.has(fixture.id))).toEqual([]);
    });

    it("lists a slower stage cell among the slower fixtures", () => {
      const slowed: Results = {
        ...run,
        cells: run.cells.map((c) =>
          c.scale === "large" && c.fixture === "insert~compile" && c.variant === "worktree"
            ? { ...c, trials: (cell("large", c.fixture, "baseline") as Cell).trials.map((trial) => ({ ...trial, elapsedMs: trial.elapsedMs.map((ms) => ms * 2) })) }
            : c,
        ),
      };
      const slower = (results: Results, scale: string) => renderSelectReport(results, gc).split("\n").find((line) => line.startsWith("Every fixture at p50") && line.includes(`${scale} scale`));
      expect(slower(slowed, "large")).toMatch(/Slower, a regression: .*insert~compile \+100\.0 %/);
      expect(slower(slowed, "small")).toBe(slower(run, "small"));
    });

    it("is rendered in RESULTS.md with met or missed per views-100 target and scale", () => {
      const report = reportIn(resultsMd, SELECT_MARKERS);
      expect(report).toBe(renderSelectReport(run, gc));
      for (const scale of ["small", "large"]) {
        const [ours, vanilla] = [cell(scale, "views-100", "worktree") as Cell, cell(scale, "views-100", "vanilla-plain") as Cell];
        const overheads = [
          ["p50", (ours.p50Ms as number) - (vanilla.p50Ms as number), 0.2],
          ["individual p95", (ours.single?.p95Ms as number) - (vanilla.single?.p95Ms as number), 0.5],
        ] as const;
        for (const [metric, overhead, limit] of overheads) {
          const row = report.split("\n").find((line) => line.startsWith(`| ${metric} | ${scale} |`));
          expect(row, `${metric} ${scale}`).toContain(`| ${overhead.toFixed(3)} | ${limit.toFixed(3)} | ${overhead <= limit ? "met" : "missed"} |`);
        }
        for (const fixture of ["bulk-insert-bind", "json-rows-insert-7", "in-100"]) expect(report).toMatch(new RegExp(`^\\| ${fixture} \\| ${scale} \\|.*(no regression|regression at .+) \\|$`, "m"));
      }
    });
  });
});
