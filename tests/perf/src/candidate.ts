// npm run candidate -w tests/perf -- <candidate-id> --targets <fixture,...> [--metric p50|p95|bytes]
// <candidate-id> select-* or records-*: applies the adoption rule of the select work (judgeSelect) to the committed files of <id>, see README.md.
// Without --metric it judges p50 and, when diagnostics/<id>.json exists, bytes: the decision that RESULTS.md records.
// Any other id: applies the DEC-006 rule to results/candidates/<candidate-id>.json against the small-scale spread in results/post-d1.json.
// A flagged non-target slowdown counts only if results/candidates/<candidate-id>.rerun.json (that fixture alone, same variants) repeats it (UD-006).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { FIXTURES } from "./fixtures.js";
import type { GcRecord } from "./gc.js";
import { perfRoot } from "./harness.js";
import { environmentDifferences, identityDifferences, identityOfCells, isSameSource, requireSameMeasurement, type MeasuredIdentity } from "./identity.js";
import { identityOfResults, percentile, type Cell, type Results } from "./results.js";

const load = (path: string) => JSON.parse(readFileSync(join(perfRoot, "results", path), "utf8")) as Results;
const pct = (value: number) => `${(value * 100).toFixed(1)} %`;
const signed = (value: number) => `${value > 0 ? "+" : ""}${pct(value)}`;

/** The PERF rule: medians against post-D1 and the spread of post-d1.json. Returns the lines the command prints. */
export function postD1Report(id: string, targets: string[]): string[] {
  const run = load(join("candidates", `${id}.json`));
  const postD1 = load("post-d1.json");

  const p50 = (results: Results, fixture: string, variant: string) =>
    results.cells.find((c: Cell) => c.scale === "small" && c.fixture === fixture && c.variant === variant && c.status === "ok")?.p50Ms;
  const spread = (fixture: string) =>
    postD1.cells.find((c) => c.scale === "small" && c.fixture === fixture && c.variant === "worktree")?.spread?.p50RelativeRange ?? 0;
  const median = (values: number[]) => percentile(values, 0.5);

  // The noop floor (0.0001 ms) is below the timer's per-op resolution, so relative changes there are not meaningful.
  const compared = FIXTURES.filter((fixture) => fixture.kind !== "floor" && p50(run, fixture.id, "worktree") !== undefined).map((fixture) => fixture.id);
  const rows = compared.map((fixture) => {
    const post = p50(run, fixture, "post-d1") as number;
    const before = p50(run, fixture, "before") as number;
    const after = p50(run, fixture, "worktree") as number;
    return { fixture, post, before, after, vsPost: (post - after) / post, vsBefore: (before - after) / before, spread: spread(fixture) };
  });
  const targeted = rows.filter((row) => targets.includes(row.fixture));
  if (targeted.length !== targets.length) throw new Error(`targets without an ok worktree cell: ${targets.filter((t) => !targeted.some((r) => r.fixture === t)).join(", ")}`);
  const targetSpread = median(targeted.map((row) => row.spread));
  const gainVsPost = median(targeted.map((row) => row.vsPost));
  const gainVsBefore = median(targeted.map((row) => row.vsBefore));
  const flagged = rows.filter((row) => -row.vsPost > row.spread);
  const rerunPath = join("candidates", `${id}.rerun.json`);
  const rerun = existsSync(join(perfRoot, "results", rerunPath)) ? load(rerunPath) : undefined;
  const trialCount = (results: Results, fixture: string, variant: string) =>
    results.cells.find((c) => c.scale === "small" && c.fixture === fixture && c.variant === variant && c.status === "ok")?.trials.length ?? 0;
  // A rerun with too few trials neither confirms nor refutes a slowdown.
  const rerunSlowdown = (fixture: string) => {
    const names = ["post-d1", "worktree"];
    if (rerun === undefined || names.some((variant) => trialCount(rerun, fixture, variant) < MIN_TRIALS)) return undefined;
    const [first, again] = [run, rerun].map((results) => timingIdentity(results, fixture, names)) as [MeasuredIdentity, MeasuredIdentity];
    // Reruns recorded before the hashes existed used later hooks, so neither the hash nor the bundle size can compare them.
    const hashed = first.harnessSha256 !== undefined || again.harnessSha256 !== undefined;
    if (hashed) requireSameMeasurement(`${rerunPath}: ${fixture}`, identityDifferences(first, again, "legacy", names));
    const post = p50(rerun, fixture, "post-d1");
    const after = p50(rerun, fixture, "worktree");
    return post === undefined || after === undefined ? undefined : (after - post) / post;
  };
  const unconfirmed = flagged.filter((row) => rerunSlowdown(row.fixture) === undefined);
  const regressions = flagged.filter((row) => (rerunSlowdown(row.fixture) ?? 0) > row.spread);
  const adopted = gainVsPost > targetSpread && gainVsBefore > targetSpread && regressions.length === 0 && unconfirmed.length === 0;

  return [
    `| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | vs before | post-d1.json spread |`,
    `|---|---:|---:|---:|---:|---:|---:|`,
    ...targeted.map((r) => `| ${r.fixture} | ${r.post.toFixed(4)} | ${r.before.toFixed(4)} | ${r.after.toFixed(4)} | ${pct(r.vsPost)} | ${pct(r.vsBefore)} | ${pct(r.spread)} |`),
    "",
    `Targeted median gain: ${pct(gainVsPost)} vs post-D1, ${pct(gainVsBefore)} vs before; targeted median spread ${pct(targetSpread)}.`,
    `Fixtures slower than post-D1 beyond their spread: ${flagged.length === 0 ? "none" : flagged.map((r) => `${r.fixture} (${pct(-r.vsPost)} > ${pct(r.spread)})`).join(", ")}.`,
    ...(flagged.length === 0
      ? []
      : [
          `Rerun (${rerunPath}): ${flagged.map((r) => `${r.fixture} ${rerunSlowdown(r.fixture) === undefined ? "not rerun" : `${pct(rerunSlowdown(r.fixture) as number)} vs post-D1 (positive = slower)`}`).join(", ")}; reproduced regressions: ${regressions.length === 0 ? "none" : regressions.map((r) => r.fixture).join(", ")}.`,
        ]),
    unconfirmed.length === 0
      ? `Decision: ${adopted ? "adopted" : "not adopted"}.`
      : `Decision pending: rerun ${unconfirmed.map((r) => r.fixture).join(",")} with --name ${id}.rerun --candidate --fixtures <those>.`,
  ];
}

/** What an effect is measured in: batch-mean p50, individual-execution p95, or bytes allocated per operation (GC record). */
export type Metric = "p50" | "p95" | "bytes";

export interface SelectInput {
  targets: string[];
  metric: Metric;
  /** The candidate run with the variants before and worktree. */
  run: Results;
  /** select-baseline.json: baseline and worktree are the same source. */
  baseline: Results;
  /** More trials of the targeted fixtures that were too close to the variation. */
  more?: Results | undefined;
  /** The flagged other fixtures, measured again. */
  rerun?: Results | undefined;
  /** GC record of the candidate and those of the identical sources, which hold different fixtures; needed for the metric bytes. */
  gc?: GcRecord | undefined;
  gcBaselines?: GcRecord[] | undefined;
}

/** Relative differences of paired trials; negative is an improvement. */
export interface PairedEffect {
  fixture: string;
  targeted: boolean;
  trials: number;
  median: number;
  min: number;
  max: number;
  /** Largest difference, in either direction, between two identical sources in one paired trial of the baseline run. */
  identical: number;
  improved: number;
}

export interface SelectDecision {
  decision: "adopted" | "not adopted" | "pending";
  reason: string;
  effects: PairedEffect[];
  /** Targeted fixtures that need at least 10 trials in total. */
  needTrials: string[];
  /** Other fixtures whose slowdown is not yet confirmed or refuted by a rerun. */
  needRerun: string[];
  regressions: string[];
}

/** The decisions per metric and the one they combine to. */
export interface SelectJudgement {
  decision: SelectDecision["decision"];
  /** The metrics that passed the whole rule. */
  passed: Metric[];
  metrics: Partial<Record<Metric, SelectDecision>>;
}

const middle = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[half] as number) : ((sorted[half - 1] as number) + (sorted[half] as number)) / 2;
};

const MIN_TRIALS = 5;
const CLOSE_TRIALS = 10;
const IMPROVED_SHARE = 0.8;

const PAIR = ["before", "worktree"];
const IDENTICAL_PAIR = ["baseline", "worktree"];

/** A decision reads the small scale only. */
const onSmall = (results: Results): MeasuredIdentity => ({ ...identityOfResults(results), scale: "small" });
const timingIdentity = (results: Results, fixture: string, names: string[]) => identityOfCells(onSmall(results), results.reMeasured, fixture, names, "small");
const gcIdentity = (record: GcRecord, fixture: string, names: string[]) => identityOfCells(record, record.reMeasured, fixture, names);

/** The baseline measures noise, so its two variants must be one source, and the machine, settings and data size those of the candidate run. */
function requireIdenticalSources(label: string, baseline: MeasuredIdentity, reference: MeasuredIdentity): void {
  const [first, second] = IDENTICAL_PAIR.map((name) => baseline.variants.find((variant) => variant.name === name));
  if (!isSameSource(first, second)) throw new Error(`${label}: baseline and worktree are not the same source`);
  requireSameMeasurement(label, environmentDifferences(reference, baseline, "ignore"));
}

/** after / before - 1 per trial. Trial i of both variants ran back to back, so an unequal count or an invalid value leaves no valid pairing. */
export function relativePairs(label: string, before: number[], after: number[]): number[] {
  if (before.length !== after.length) throw new Error(`${label}: ${before.length} and ${after.length} trials cannot be paired`);
  if (![...before, ...after].every((value) => Number.isFinite(value) && value > 0)) throw new Error(`${label}: every trial needs a positive finite value`);
  return after.map((value, i) => value / (before[i] as number) - 1);
}

/** One relative difference per trial of a timing run on the small scale; undefined when either variant has no ok cell. */
function timedPairs(results: Results, fixture: string, metric: "p50" | "p95", from: string, to: string): number[] | undefined {
  const values = (variant: string) =>
    results.cells
      .find((c) => c.scale === "small" && c.fixture === fixture && c.variant === variant && c.status === "ok")
      // From the samples, because a trial's p50Ms is rounded to 0.0001 ms, 10 % of the smallest stage cells.
      ?.trials.map((trial) => (metric === "p50" ? percentile(trial.elapsedMs, 0.5) / trial.batch : percentile(trial.singleUs ?? [], 0.95)));
  const before = values(from);
  const after = values(to);
  return before === undefined || after === undefined ? undefined : relativePairs(`${fixture} ${metric} ${from}/${to}`, before, after);
}

function bytePairs(record: GcRecord | undefined, fixture: string, from: string, to: string): number[] {
  if (record === undefined) throw new Error("the metric bytes needs the GC records of the candidate and of identical sources");
  if (record.diagnosisOnly) throw new Error(`GC record ${record.name} ran with GOGC=${record.gogc}; an adoption decision needs the default`);
  const values = (variant: string) => {
    const cell = record.cells.find((c) => c.fixture === fixture && c.variant === variant);
    if (cell?.bytesPerOperation?.label !== "measured") throw new Error(`GC record ${record.name}: ${fixture}/${variant} is not measured; run more operations`);
    return cell.trials.map((trial) => trial.bytesPerOperation.value as number);
  };
  return relativePairs(`GC record ${record.name}: ${fixture} ${from}/${to}`, values(from), values(to));
}

/**
 * The adoption rule of the select work: the targeted fixtures improve by more than two identical sources differ, in at least
 * 80 percent of their trials, and no other fixture is slower at p50 by more than that in the run and again in a rerun.
 */
export function decideSelect({ targets, metric, run, baseline, more, rerun, gc, gcBaselines }: SelectInput): SelectDecision {
  const gcBaseline = (fixture: string) => gcBaselines?.find((record) => record.cells.some((cell) => cell.fixture === fixture));
  // Every figure of the decision must come from the sources and settings of the candidate run, re-measured cells included.
  const reference = onSmall(run);
  const candidatePairs = (label: string, results: Results | undefined, fixture: string, measured: "p50" | "p95") => {
    const pairs = results && timedPairs(results, fixture, measured, "before", "worktree");
    if (results !== undefined && pairs !== undefined) requireSameMeasurement(`${label}: ${fixture}`, identityDifferences(reference, timingIdentity(results, fixture, PAIR), "legacy", PAIR));
    return pairs;
  };
  const candidateBytes = (fixture: string) => {
    const pairs = bytePairs(gc, fixture, "before", "worktree");
    requireSameMeasurement(`GC record: ${fixture}`, identityDifferences(reference, gcIdentity(gc as GcRecord, fixture, PAIR), "legacy", PAIR));
    return pairs;
  };
  const identicalPairs = (fixture: string, measured: Metric) => {
    if (measured !== "bytes") {
      const pairs = timedPairs(baseline, fixture, measured, "baseline", "worktree");
      if (pairs !== undefined) requireIdenticalSources(`select-baseline: ${fixture}`, timingIdentity(baseline, fixture, IDENTICAL_PAIR), reference);
      return pairs;
    }
    const record = gcBaseline(fixture);
    const pairs = bytePairs(record, fixture, "baseline", "worktree");
    requireIdenticalSources(`GC baseline: ${fixture}`, gcIdentity(record as GcRecord, fixture, IDENTICAL_PAIR), reference);
    return pairs;
  };
  const effect = (fixture: string, targeted: boolean, measured: Metric): PairedEffect | undefined => {
    const pairs =
      measured === "bytes"
        ? candidateBytes(fixture)
        : [...(candidatePairs("candidate run", run, fixture, measured) ?? []), ...((targeted && candidatePairs("more trials", more, fixture, measured)) || [])];
    if (pairs.length === 0) return undefined;
    const identical = identicalPairs(fixture, measured);
    if (identical === undefined || identical.length === 0) throw new Error(`select-baseline has no identical-source pair for ${fixture}`);
    if (identical.length < MIN_TRIALS) throw new Error(`${fixture}: the identical-source difference needs at least ${MIN_TRIALS} paired trials`);
    if (pairs.length < MIN_TRIALS) throw new Error(`${fixture}: an effect needs at least ${MIN_TRIALS} paired trials`);
    return {
      fixture,
      targeted,
      trials: pairs.length,
      median: middle(pairs),
      min: Math.min(...pairs),
      max: Math.max(...pairs),
      identical: Math.max(...identical.map(Math.abs)),
      improved: pairs.filter((pair) => pair < 0).length / pairs.length,
    };
  };

  const targeted = targets.map((fixture) => {
    const found = effect(fixture, true, metric);
    if (found === undefined) throw new Error(`target ${fixture} has no ok before and worktree cells`);
    return found;
  });
  const others = FIXTURES.filter((fixture) => fixture.kind !== "floor" && !targets.includes(fixture.id))
    .map((fixture) => effect(fixture.id, false, "p50"))
    .filter((found) => found !== undefined);

  const close = ({ median, min, max, identical }: PairedEffect) => Math.abs(median) < max - min || Math.abs(median) < identical;
  const needTrials = targeted.filter((row) => row.trials < CLOSE_TRIALS && close(row)).map((row) => row.fixture);

  const flagged = others.filter((row) => row.median > row.identical);
  const repeated = (row: PairedEffect) => {
    const pairs = candidatePairs("rerun", rerun, row.fixture, "p50");
    return pairs === undefined || pairs.length < MIN_TRIALS ? undefined : middle(pairs) > row.identical;
  };
  const regressions = flagged.filter((row) => repeated(row) === true).map((row) => row.fixture);
  const needRerun = flagged.filter((row) => repeated(row) === undefined).map((row) => row.fixture);

  const gain = -middle(targeted.map((row) => row.median));
  const identical = middle(targeted.map((row) => row.identical));
  const trials = targeted.reduce((sum, row) => sum + row.trials, 0);
  const share = targeted.reduce((sum, row) => sum + row.improved * row.trials, 0) / trials;
  const found = `targeted median gain ${pct(gain)}, identical sources ${pct(identical)}, ${pct(share)} of ${trials} targeted trials improved`;
  const result = (decision: SelectDecision["decision"], reason: string): SelectDecision => ({ decision, reason: `${reason}; ${found}`, effects: [...targeted, ...others], needTrials, needRerun, regressions });

  if (regressions.length > 0) return result("not adopted", `the rerun repeats the slowdown of ${regressions.join(", ")}`);
  if (needTrials.length > 0) return result("pending", `close to the variation, measure at least ${CLOSE_TRIALS} trials in total: ${needTrials.join(",")}`);
  if (gain <= identical) return result("not adopted", "the gain is not larger than the difference of identical sources");
  // The epsilon absorbs the rounding of shares such as 8 of 10.
  if (share < IMPROVED_SHARE - 1e-9) return result("not adopted", `fewer than ${pct(IMPROVED_SHARE)} of the targeted trials improved`);
  if (needRerun.length > 0) return result("pending", `rerun the slower fixtures with at least ${MIN_TRIALS} trials: ${needRerun.join(",")}`);
  return result("adopted", "the gain holds and no other fixture is repeatedly slower");
}

/**
 * Either metric that passes the whole rule adopts the candidate. A repeated slowdown of another fixture rejects it under both, because
 * every metric compares the other fixtures at p50. A slower target does not reject it; selectReport names it.
 */
export function judgeSelect(input: Omit<SelectInput, "metric">, metrics: Metric[]): SelectJudgement {
  const decisions = metrics.map((metric) => [metric, decideSelect({ ...input, metric })] as const);
  const passed = decisions.filter(([, { decision }]) => decision === "adopted").map(([metric]) => metric);
  const pending = decisions.some(([, { decision }]) => decision === "pending");
  return { decision: passed.length > 0 ? "adopted" : pending ? "pending" : "not adopted", passed, metrics: Object.fromEntries(decisions) };
}

export function selectReport(id: string, { decision, passed, metrics }: SelectJudgement): string[] {
  const judged = Object.entries(metrics);
  // Every metric compares the other fixtures at p50, so any decision holds the same ones.
  const { effects: allEffects, regressions, needRerun } = judged[0]?.[1] as SelectDecision;
  const others = allEffects.filter((effect) => !effect.targeted);
  const rerun = (fixture: string) => (needRerun.includes(fixture) ? ", no rerun of enough trials yet" : regressions.includes(fixture) ? ", repeated by the rerun" : ", not repeated by the rerun");
  const row = (metric: string, { fixture, targeted, trials, median, min, max, identical, improved }: PairedEffect) =>
    `| ${fixture}${targeted ? " (target)" : ""} | ${metric} | ${trials} | ${signed(median)} | ${signed(min)} to ${signed(max)} | ${pct(identical)} | ${pct(improved)} |`;
  const slower = (effects: PairedEffect[], note: (fixture: string) => string = () => "") => {
    const found = effects.filter(({ median, identical }) => median > identical);
    return found.length === 0 ? "none" : found.map(({ fixture, median, identical }) => `\`${fixture}\` ${signed(median)} (identical ${pct(identical)}${note(fixture)})`).join(", ");
  };
  const missing = (key: "needTrials" | "needRerun") => [...new Set(judged.flatMap(([, result]) => result[key]))];
  return [
    `| fixture | metric | trials | median change | range | identical sources | improved trials |`,
    `|---|---|---:|---:|---:|---:|---:|`,
    ...judged.flatMap(([metric, { effects }]) => effects.filter((effect) => effect.targeted).map((effect) => row(metric, effect))),
    ...others.map((effect) => row("p50", effect)),
    "",
    ...judged.map(([metric, result]) => `Rule, ${metric}: ${result.decision}. ${result.reason}.`),
    ...(metrics.p50 === undefined ? [] : [`Targets slower at p50 than identical sources differ: ${slower(metrics.p50.effects.filter((effect) => effect.targeted))}.`]),
    `Other fixtures slower at p50 than identical sources differ (${others.length} compared): ${slower(others, rerun)}.`,
    `Decision: ${decision}${passed.length === 0 ? "" : ` (${passed.join(" and ")})`}.`,
    ...(decision !== "pending"
      ? []
      : [
          ...(missing("needTrials").length === 0 ? [] : [`Missing: npm run perf -- --name ${id}.more --fixtures ${missing("needTrials").join(",")} (same variants and options)`]),
          ...(missing("needRerun").length === 0 ? [] : [`Missing: npm run perf -- --name ${id}.rerun --fixtures ${missing("needRerun").join(",")} (same variants and options)`]),
        ]),
  ];
}

/** Judges a select candidate from its committed files. Returns the lines the command prints. */
export function selectCandidateReport(id: string, targets: string[], metric?: Metric): string[] {
  const optional = (path: string) => (existsSync(join(perfRoot, "results", path)) ? load(path) : undefined);
  const diagnostics = join(perfRoot, "diagnostics");
  const gcRecord = (file: string) => JSON.parse(readFileSync(join(diagnostics, file), "utf8")) as GcRecord;
  const gc = existsSync(join(diagnostics, `${id}.json`)) ? gcRecord(`${id}.json`) : undefined;
  const metrics: Metric[] = metric !== undefined ? [metric] : gc === undefined ? ["p50"] : ["p50", "bytes"];
  const judgement = judgeSelect(
    {
      targets,
      run: load(`${id}.json`),
      // Two runs of one source: the select work and the Record work (records-*) each have their own, with their own fixtures.
      baseline: load(`${id.split("-")[0]}-baseline.json`),
      more: optional(`${id}.more.json`),
      rerun: optional(`${id}.rerun.json`),
      gc,
      gcBaselines: readdirSync(diagnostics)
        .filter((file) => /^select-baseline.*\.json$/.test(file))
        .map(gcRecord),
    },
    metrics,
  );
  return selectReport(id, judgement);
}

function main() {
  const { values: args, positionals } = parseArgs({ options: { targets: { type: "string" }, metric: { type: "string" } }, allowPositionals: true });
  const id = positionals[0];
  if (id === undefined || args.targets === undefined) throw new Error("usage: candidate <candidate-id> --targets <fixture,...> [--metric p50|p95|bytes]");
  const targets = args.targets.split(",");
  if (!/^(select|records)-/.test(id)) return console.log(postD1Report(id, targets).join("\n"));
  if (args.metric !== undefined && !["p50", "p95", "bytes"].includes(args.metric)) throw new Error(`unknown metric ${args.metric}`);
  console.log(selectCandidateReport(id, targets, args.metric as Metric | undefined).join("\n"));
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) main();
