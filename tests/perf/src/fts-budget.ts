// npm run fts-budget -w tests/perf -- <timing run> [--gc <diagnostics run>]
// Reads results/<timing run>.json and diagnostics/<diagnostics run>.json (default: the same name) and prints the FTS budget rows:
// per-trial ratios candidate/denominator and their medians for KiB/op, batch p50 and batch p95, single p95 without a limit, and the
// break-even reuse count of a prepared plan. It measures nothing and leaves the candidate command untouched. A verdict needs a valid
// timing file and GC record whose compared cells come from one run each, measured with the same sources, harness and environment;
// otherwise the figures are printed for diagnosis and every verdict stays missing.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MEASURED_COLLECTIONS, type GcRecord } from "./gc.js";
import { perfRoot } from "./harness.js";
import { identityDifferences, identityOfCells, requireSameRun, type MeasuredIdentity } from "./identity.js";
import { identityOfResults, percentile, validateResults, type Cell, type Results } from "./results.js";

export type BudgetMetric = "kib" | "p50" | "p95";
export type Verdict = "met" | "unmet" | "missing";

/** Ratio of the median over trials; rounding is for display only. */
export interface Ratio {
  perTrial: number[];
  median: number;
}

export interface FtsBudgetRow {
  label: string;
  candidate: { fixture: string; variant: string };
  denominator: { fixture: string; variant: string };
  limits?: Record<BudgetMetric, number>;
  kib?: Ratio;
  p50?: Ratio;
  p95?: Ratio;
  singleP95?: Ratio;
  /** Only the budget row has verdicts; any missing reason turns all three into "missing". */
  verdicts?: Record<BudgetMetric, Verdict>;
  missing: string[];
}

export interface BreakEven {
  /** ms/op of fts-records-2, fts-records-prepared-2 and fts-records-prepare-each, total time over total operations. */
  D?: number;
  W?: number;
  E?: number;
  /** E - W: preparing the two plans, without counting the query, bind and dbx.exp twice. */
  P?: number;
  reuse?: number | "not demonstrated";
  formula: string;
  prepareEachKib?: number;
  missing: string[];
}

export interface FtsBudgetReport {
  /** Problems of the timing file or GC record as a whole; each row and the break-even list them too. */
  problems: string[];
  rows: FtsBudgetRow[];
  breakEven: BreakEven;
}

export const LIMITS: Record<BudgetMetric, number> = { kib: 1.22, p50: 1.1, p95: 1.09 };

const MIN_TRIALS = 5;
const MIN_SAMPLES = 200;

const ROWS: Omit<FtsBudgetRow, "missing">[] = [
  { label: "budget: prepared (2) / 0.4.0 manual", candidate: { fixture: "fts-records-prepared-2", variant: "worktree" }, denominator: { fixture: "fts-records-prepared-2", variant: "0.4.0" }, limits: LIMITS },
  { label: "R1: DSL (3) worktree / before", candidate: { fixture: "sx-search-fts-records", variant: "worktree" }, denominator: { fixture: "sx-search-fts-records", variant: "before" } },
  { label: "combined WHERE: DSL (2) / DSL (3)", candidate: { fixture: "fts-records-2", variant: "worktree" }, denominator: { fixture: "sx-search-fts-records", variant: "worktree" } },
  { label: "prepare (3): prepared (3) / DSL (3)", candidate: { fixture: "fts-records-prepared", variant: "worktree" }, denominator: { fixture: "sx-search-fts-records", variant: "worktree" } },
  { label: "prepare (2): prepared (2) / DSL (2)", candidate: { fixture: "fts-records-prepared-2", variant: "worktree" }, denominator: { fixture: "fts-records-2", variant: "worktree" } },
];

const middle = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[half] as number) : ((sorted[half - 1] as number) + (sorted[half] as number)) / 2;
};

/** The parseGcTrace bytes per operation of one trial, without its rounding to whole bytes. */
const bytesPerOperation = (heapMb: [number, number, number][], operations: number): number => {
  const collections = heapMb.length;
  let allocatedMb = 0;
  for (let i = 1; i < collections; i++) allocatedMb += heapMb[i]![0] - heapMb[i - 1]![2];
  return collections < 2 ? Number.NaN : (allocatedMb * 2 ** 20 * collections) / (collections - 1) / operations;
};

type Side = FtsBudgetRow["candidate"];
type Timed = { p50: number[]; p95: number[]; single: number[]; meanMs: number };

/** What makes the timing file or the GC record unusable for any verdict. */
function fileProblems(timing: Results, gc: GcRecord): string[] {
  const problems = validateResults(timing).map((problem) => `timing ${timing.name}: ${problem}`);
  if (timing.protocol?.version !== 2) problems.push(`timing ${timing.name}: needs timing protocol 2`);
  if (gc.diagnosisOnly || gc.gogc !== "100") problems.push(`GC record ${gc.name} ran with GOGC=${gc.gogc}${gc.diagnosisOnly ? " (diagnosisOnly)" : ""}`);
  if (!(Number.isFinite(gc.operations) && gc.operations > 0)) problems.push(`GC record ${gc.name}: operations missing`);
  return problems;
}

/** Per-trial timing inputs from the stored samples, as timedPairs of candidate.ts reads them; a string is the reason they are missing. */
function timed(timing: Results, { fixture, variant }: Side): Timed | string {
  const cell: Cell | undefined = timing.cells.find((c) => c.scale === "small" && c.fixture === fixture && c.variant === variant);
  if (cell === undefined) return `${fixture}/${variant}: no timing cell`;
  if (cell.status !== "ok") return `${fixture}/${variant}: timing cell is ${cell.status}`;
  if (cell.trials.length < MIN_TRIALS) return `${fixture}/${variant}: ${cell.trials.length} timing trials, at least ${MIN_TRIALS} needed`;
  const short = cell.trials.findIndex((trial) => trial.elapsedMs.length < MIN_SAMPLES || (trial.singleUs?.length ?? 0) < MIN_SAMPLES);
  if (short !== -1) return `${fixture}/${variant}: timing trial ${short} has fewer than ${MIN_SAMPLES} batch or single samples`;
  const ops = cell.trials.reduce((sum, trial) => sum + trial.batch * trial.elapsedMs.length, 0);
  const ms = cell.trials.reduce((sum, trial) => sum + trial.elapsedMs.reduce((a, b) => a + b, 0), 0);
  return {
    p50: cell.trials.map((trial) => percentile(trial.elapsedMs, 0.5) / trial.batch),
    p95: cell.trials.map((trial) => percentile(trial.elapsedMs, 0.95) / trial.batch),
    single: cell.trials.map((trial) => percentile(trial.singleUs ?? [], 0.95)),
    meanMs: ms / ops,
  };
}

/** Per-trial KiB/op recomputed from heapMb; usable only for a measured figure of at least MEASURED_COLLECTIONS collections per trial. */
function allocated(gc: GcRecord, { fixture, variant }: Side): number[] | string {
  const cell = gc.cells.find((c) => c.fixture === fixture && c.variant === variant);
  if (cell === undefined) return `${fixture}/${variant}: no GC cell`;
  if (cell.status !== "ok") return `${fixture}/${variant}: GC cell is ${cell.status}`;
  if (cell.trials.length < MIN_TRIALS) return `${fixture}/${variant}: ${cell.trials.length} GC trials, at least ${MIN_TRIALS} needed`;
  if (cell.bytesPerOperation?.label !== "measured" || cell.trials.some((trial) => trial.bytesPerOperation.label !== "measured")) {
    return `${fixture}/${variant}: GC figure is estimated`;
  }
  const few = cell.trials.findIndex((trial) => trial.collections < MEASURED_COLLECTIONS || trial.heapMb.length < MEASURED_COLLECTIONS);
  if (few !== -1) return `${fixture}/${variant}: GC trial ${few} has fewer than ${MEASURED_COLLECTIONS} collections`;
  return cell.trials.map((trial) => bytesPerOperation(trial.heapMb, gc.operations) / 1024);
}

/** The message of what run() throws, if it throws. */
function thrown(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Why the cells of these sides cannot be compared: in each file they must come from one run, so their trials are paired, and the
 * timing and GC cells of every fixture must be measured with the same sources, harness, environment and scale, re-measured cells included.
 */
function pairingProblems(timing: Results, gc: GcRecord, sides: Side[]): string[] {
  const names = [...new Set(sides.map((side) => side.variant))];
  const fixtures = [...new Set(sides.map((side) => side.fixture))];
  const problems: string[] = [];
  for (const other of fixtures.slice(1)) {
    const pair: [string, string] = [fixtures[0] as string, other];
    const timingRun = thrown(() => requireSameRun(timing.reMeasured, pair, names, "small"));
    if (timingRun !== undefined) problems.push(`timing: ${timingRun}`);
    const gcRun = thrown(() => requireSameRun(gc.reMeasured, pair, names, gc.scale));
    if (gcRun !== undefined) problems.push(`GC: ${gcRun}`);
  }
  const onSmall: MeasuredIdentity = { ...identityOfResults(timing), scale: "small" };
  for (const fixture of fixtures) {
    let timingIdentity: MeasuredIdentity | undefined;
    let gcIdentity: MeasuredIdentity | undefined;
    const timingApart = thrown(() => (timingIdentity = identityOfCells(onSmall, timing.reMeasured, fixture, names, "small")));
    const gcApart = thrown(() => (gcIdentity = identityOfCells(gc, gc.reMeasured, fixture, names)));
    if (timingApart !== undefined) problems.push(`timing: ${timingApart}`);
    if (gcApart !== undefined) problems.push(`GC: ${gcApart}`);
    if (timingIdentity === undefined || gcIdentity === undefined) continue;
    for (const difference of identityDifferences(timingIdentity, gcIdentity, "differs", names)) problems.push(`${fixture}: timing and GC differ: ${difference}`);
  }
  return problems;
}

/** Medians of candidate/denominator per trial; a string is the reason the pairing is refused. */
function ratio(label: string, candidate: number[], denominator: number[]): Ratio | string {
  if (candidate.length !== denominator.length) return `${label}: ${candidate.length} and ${denominator.length} trials cannot be paired`;
  if (candidate.length === 0) return `${label}: no trials`;
  if (![...candidate, ...denominator].every((value) => Number.isFinite(value) && value > 0)) return `${label}: a trial value is not a positive finite number`;
  const perTrial = candidate.map((value, i) => value / (denominator[i] as number));
  return { perTrial, median: middle(perTrial) };
}

function budgetRow(timing: Results, gc: GcRecord, problems: string[], row: Omit<FtsBudgetRow, "missing">): FtsBudgetRow {
  const missing = [...problems, ...pairingProblems(timing, gc, [row.candidate, row.denominator])];
  const figures: Pick<FtsBudgetRow, "kib" | "p50" | "p95" | "singleP95"> = {};
  const keep = (key: keyof typeof figures, value: Ratio | string) => {
    if (typeof value === "string") missing.push(value);
    else figures[key] = value;
  };
  const [timedCandidate, timedDenominator] = [timed(timing, row.candidate), timed(timing, row.denominator)];
  for (const side of [timedCandidate, timedDenominator]) if (typeof side === "string") missing.push(side);
  if (typeof timedCandidate !== "string" && typeof timedDenominator !== "string") {
    keep("p50", ratio("batch p50", timedCandidate.p50, timedDenominator.p50));
    keep("p95", ratio("batch p95", timedCandidate.p95, timedDenominator.p95));
    keep("singleP95", ratio("single p95", timedCandidate.single, timedDenominator.single));
  }
  const [gcCandidate, gcDenominator] = [allocated(gc, row.candidate), allocated(gc, row.denominator)];
  for (const side of new Set([gcCandidate, gcDenominator])) if (typeof side === "string") missing.push(side);
  if (typeof gcCandidate !== "string" && typeof gcDenominator !== "string") keep("kib", ratio("KiB/op", gcCandidate, gcDenominator));

  const { limits } = row;
  if (limits === undefined) return { ...row, ...figures, missing };
  const verdict = (metric: BudgetMetric): Verdict => (missing.length > 0 ? "missing" : (figures[metric] as Ratio).median <= limits[metric] ? "met" : "unmet");
  return { ...row, ...figures, verdicts: { kib: verdict("kib"), p50: verdict("p50"), p95: verdict("p95") }, missing };
}

function breakEven(timing: Results, gc: GcRecord, problems: string[]): BreakEven {
  const formula = "P = E - W; reuse = ceil(P / (D - W)) when D > W, else not demonstrated";
  const side = (fixture: string) => ({ fixture, variant: "worktree" });
  const sides = [side("fts-records-2"), side("fts-records-prepared-2"), side("fts-records-prepare-each")];
  const [d, w, e] = sides.map((s) => timed(timing, s)) as [Timed | string, Timed | string, Timed | string];
  const kib = allocated(gc, side("fts-records-prepare-each"));
  const missing = [...problems, ...pairingProblems(timing, gc, sides), ...[d, w, e, kib].filter((value): value is string => typeof value === "string")];
  const prepareEachKib = typeof kib === "string" ? undefined : middle(kib);
  if (prepareEachKib !== undefined && !Number.isFinite(prepareEachKib)) missing.push("fts-records-prepare-each: KiB/op is not finite");
  const kept = prepareEachKib === undefined ? {} : { prepareEachKib };
  if (typeof d === "string" || typeof w === "string" || typeof e === "string") return { formula, ...kept, missing };
  const trials = [d, w, e].map((side) => side.p50.length);
  if (new Set(trials).size !== 1) return { formula, ...kept, missing: [...missing, `D, W and E have ${trials.join(", ")} trials; the break-even needs the same count`] };
  const [D, W, E] = [d.meanMs, w.meanMs, e.meanMs];
  if (![D, W, E].every((value) => Number.isFinite(value) && value > 0)) return { formula, ...kept, missing: [...missing, "a mean time is not a positive finite number"] };
  const P = E - W;
  if (P <= 0) {
    return { D, W, E, P, formula, ...kept, missing: [...missing, "P = E - W is not positive: preparing per operation measured no slower than the warm plan, so the preparation cost is within the noise"] };
  }
  const reuse = D > W ? Math.ceil(P / (D - W)) : "not demonstrated";
  return { D, W, E, P, reuse, formula, ...kept, missing };
}

export function ftsBudget(timing: Results, gc: GcRecord): FtsBudgetReport {
  const problems = fileProblems(timing, gc);
  return { problems, rows: ROWS.map((row) => budgetRow(timing, gc, problems, row)), breakEven: breakEven(timing, gc, problems) };
}

/** Markdown lines of a report; the only place figures are rounded, to six decimals so a ratio at a limit reads as what was judged. */
export function ftsBudgetLines(report: FtsBudgetReport): string[] {
  const shown = (value: Ratio | undefined) => (value === undefined ? "-" : value.median.toFixed(6));
  const verdict = (row: FtsBudgetRow, metric: BudgetMetric) => (row.verdicts === undefined ? "" : ` (${row.verdicts[metric]}, <= ${row.limits?.[metric]})`);
  const { D, W, E, P, reuse, formula, prepareEachKib, missing } = report.breakEven;
  const ms = (value: number | undefined) => (value === undefined ? "-" : value.toFixed(6));
  const withheld = report.problems.length === 0 ? [] : [`Verdict withheld; diagnostic figures only: ${report.problems.join("; ")}.`, ""];
  return [
    ...withheld,
    "| row | KiB/op | batch p50 | batch p95 | single p95 (no limit) | missing |",
    "|---|---:|---:|---:|---:|---|",
    ...report.rows.map(
      (row) =>
        `| ${row.label} | ${shown(row.kib)}${verdict(row, "kib")} | ${shown(row.p50)}${verdict(row, "p50")} | ${shown(row.p95)}${verdict(row, "p95")} | ${shown(row.singleP95)} | ${row.missing.join("; ") || "-"} |`,
    ),
    "",
    `Break-even (${formula}): D ${ms(D)} ms, W ${ms(W)} ms, E ${ms(E)} ms, P ${ms(P)} ms, reuse ${reuse ?? "-"}; fts-records-prepare-each ${prepareEachKib === undefined ? "-" : prepareEachKib.toFixed(1)} KiB/op.${missing.length === 0 ? "" : ` Missing: ${missing.join("; ")}.`}`,
  ];
}

function main() {
  const { values: args, positionals } = parseArgs({ options: { gc: { type: "string" } }, allowPositionals: true });
  const run = positionals[0];
  if (run === undefined) throw new Error("usage: fts-budget <timing run> [--gc <diagnostics run>]");
  const timing = JSON.parse(readFileSync(join(perfRoot, "results", `${run}.json`), "utf8")) as Results;
  const gc = JSON.parse(readFileSync(join(perfRoot, "diagnostics", `${args.gc ?? run}.json`), "utf8")) as GcRecord;
  console.log(ftsBudgetLines(ftsBudget(timing, gc)).join("\n"));
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) main();
