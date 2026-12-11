import { identityDifferences, requireAllVariants, requireSameOrReason, type MeasuredIdentity } from "./identity.js";
import { FIXTURES, SELECT_STAGED, STAGED, type FixtureInfo } from "./fixtures.js";

export type CellStatus = "ok" | "unsupported" | "differing";

export interface Trial {
  batch: number;
  /** Raw Date.now() durations of each warm sample; one sample is `batch` operations, so ms/op = elapsedMs / batch. */
  elapsedMs: number[];
  p50Ms: number;
  p95Ms: number;
  /** Time spent in resets per sample, outside elapsedMs (protocol 2, write fixtures). */
  resetMs?: number[];
  /** Durations of individually timed executions in microseconds (protocol 2). */
  singleUs?: number[];
}

export interface Cell {
  scale: string;
  fixture: string;
  variant: string;
  status: CellStatus;
  difference?: string;
  trials: Trial[];
  p50Ms?: number;
  p95Ms?: number;
  throughputOpsPerSec?: number;
  /** Total time over total operations; unlike p50Ms it does not depend on the batch size steps. */
  meanMs?: number;
  /** Median over trials of each trial's percentiles over individual executions; p50Ms/p95Ms above are over batch means. */
  single?: { perTrial: number; p50Ms: number; p95Ms: number };
  /** Mean reset cost per operation, not part of any other figure. */
  resetMeanMs?: number;
  spread?: { p50MinMs: number; p50MaxMs: number; p50RelativeRange: number };
  overVanillaPlain?: { p50Ms: number; p95Ms: number };
  http?: { requestsPerTrial: number; p50Ms: number; p95Ms: number; samplesMs: number[][] };
  statementCount?: number;
  statements?: string[];
  plans?: string[][];
  counters?: Record<string, number>;
}

export interface Results {
  schemaVersion: 1;
  name: string;
  /** A PERF candidate run (DEC-006): variants post-d1, before and worktree on the small scale, without vanilla. */
  candidate?: boolean;
  createdAt: string;
  environment: {
    treeCommit: string;
    treeDirty: boolean;
    variants: { name: string; kind: "pb-query" | "vanilla"; source: string; commit: string; dirty?: boolean; sourceSha256?: string; bundleBytes: number }[];
    /** Hash of the measuring code, hooks, seeding and server start; absent in files written before it existed. */
    harnessSha256?: string;
    runtimeBundleBytes: number;
    pocketbase: string;
    sqlite: string;
    node: string;
    esbuild: string;
    os: string;
    cpu: { model: string; cores: number };
    /** GOGC, GOMEMLIMIT and GOMAXPROCS of the PocketBase process; absent in files written before it was stored. */
    goRuntime?: string;
    memoryBytes: number;
    allocation: string;
    timerResolutionMs: number;
    /** Cost of one clock reading; a write or single execution contains about one. */
    clockReadUs?: { p50: number; p95: number };
    scales: Record<string, Record<string, number>>;
    bundle: { bundle: boolean; format: string; target: string; platform: string };
  };
  protocol: {
    /** Absent: 1 ms Date.now() batches, write resets subtracted. 2: microsecond clock, resets outside the timed interval. */
    version?: 2;
    singlesPerTrial?: number;
    trials: number;
    samplesPerTrial: number;
    sampleTargetMs: number;
    warmupMs: number;
    httpRequestsPerTrial: number;
    concurrency: 1;
    coldFixtures: string[];
    order: string;
  };
  fixtures: FixtureInfo[];
  cells: Cell[];
  cold: { fixture: string; variant: string; trial: number; httpMs: number; requireMs: number; opMs: number; evaluatedNow: boolean; secondEvaluatedNow: boolean }[];
  stages: Record<string, Record<string, Record<string, Record<string, number>>>>;
  /** Stage figures of the views fixtures, for runs that measured their stage cells (DES-002 of the select work). */
  selectStages?: SelectStages;
  /** One entry per timing trial: the --max-load limit it waited for (null without one) and the one-minute load average around it. */
  load?: { scale: string; trial: number; limit: number | null; start: number; end: number }[];
  vm: { distinctRuntimes: number; requests: number; evaluatedRequests: number; requireCacheScope: string };
  /** Cells removed from a withdrawn candidate's file because they were measured under an earlier write protocol and cannot be re-measured. */
  omittedCells?: { fixtures: string[]; reason: string };
  /** Timing trials measured again because the machine was busy: judged on vanilla-plain only, see busyTrials. */
  discardedTrials?: { scale: string; trial: number; vanillaRatio: number }[];
  /** Later runs of some fixtures that replaced cells of this file (perf.ts --into). */
  reMeasured?: {
    run: string;
    createdAt: string;
    reason: string;
    fixtures: string[];
    scales: string[];
    trials: number;
    samplesPerTrial: number;
    variants: Results["environment"]["variants"];
    harnessSha256?: string;
    pocketbase?: string;
    node?: string;
    os?: string;
    cpu?: string;
    goRuntime?: string;
    settings?: Record<string, string | number | undefined>;
    scaleSettings?: Record<string, Record<string, number>>;
    differences?: string[];
    load?: Results["load"];
    discardedTrials?: Results["discardedTrials"];
  }[];
}

/** "measured": the p50 of the one cell in `from`. "derived": the first cell in `from` minus the others (plus those marked +), or a fit over them. */
export interface StageFigure {
  ms: number;
  kind: "measured" | "derived";
  from: string[];
}

export interface SelectStages {
  [scale: string]: {
    [variant: string]: {
      /** Per fixture: builder, compile, scanPrep, exec, convert and full. A stage whose cell the variant lacks is absent. */
      fixtures: Record<string, Record<string, StageFigure>>;
      /** Per stage, for full, vanillaPlain and overhead: least-squares line over 2, 20 and 100 ids, per pair of queries. */
      cost: Record<string, { fixed: StageFigure; perId: StageFigure }>;
    };
  };
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;

export function percentile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? Number.NaN;
}

const median = (values: readonly number[]) => percentile(values, 0.5);

export function trialOf(batch: number, elapsedMs: number[]): Trial {
  const perOp = elapsedMs.map((ms) => ms / batch);
  return { batch, elapsedMs, p50Ms: round(percentile(perOp, 0.5)), p95Ms: round(percentile(perOp, 0.95)) };
}

/** Cell summary over paired trials: the median of the trial p50/p95 values, total throughput and trial-to-trial spread. */
export function summarize(cell: Cell): Cell {
  if (cell.trials.length === 0) return cell;
  const p50s = cell.trials.map((trial) => trial.p50Ms);
  const ops = cell.trials.reduce((sum, trial) => sum + trial.batch * trial.elapsedMs.length, 0);
  const ms = cell.trials.reduce((sum, trial) => sum + trial.elapsedMs.reduce((a, b) => a + b, 0), 0);
  const p50 = median(p50s);
  const singles = cell.trials.map((trial) => trial.singleUs ?? []).filter((list) => list.length > 0);
  const singleMs = (q: number) => round(median(singles.map((list) => percentile(list, q))) / 1000);
  const resets = cell.trials.flatMap((trial) => trial.resetMs ?? []);
  return {
    ...cell,
    meanMs: ops === 0 ? 0 : round(ms / ops),
    ...(singles.length === 0 ? {} : { single: { perTrial: singles[0]?.length ?? 0, p50Ms: singleMs(0.5), p95Ms: singleMs(0.95) } }),
    ...(resets.length === 0 ? {} : { resetMeanMs: round(resets.reduce((a, b) => a + b, 0) / ops) }),
    p50Ms: round(p50),
    p95Ms: round(median(cell.trials.map((trial) => trial.p95Ms))),
    throughputOpsPerSec: ms === 0 ? 0 : Math.round((ops / ms) * 1000),
    spread: { p50MinMs: round(Math.min(...p50s)), p50MaxMs: round(Math.max(...p50s)), p50RelativeRange: p50 === 0 ? 0 : round((Math.max(...p50s) - Math.min(...p50s)) / p50) },
  };
}

export function httpSummary(samplesMs: number[][]): NonNullable<Cell["http"]> {
  const all = samplesMs.flat();
  return { requestsPerTrial: samplesMs[0]?.length ?? 0, p50Ms: round(median(all)), p95Ms: round(percentile(all, 0.95)), samplesMs: samplesMs.map((trial) => trial.map(round)) };
}

/** Stage costs per scale and pb-query variant, derived from the stage cells and the vanilla cells (DEC-002). */
export function deriveStages(cells: Cell[], variants: string[], scales: string[]): Results["stages"] {
  const p50 = (scale: string, fixture: string, variant: string) =>
    cells.find((c) => c.scale === scale && c.fixture === fixture && c.variant === variant && c.status !== "unsupported")?.p50Ms ?? Number.NaN;
  const stages: Results["stages"] = {};
  for (const scale of scales) {
    stages[scale] = {};
    for (const variant of variants) {
      const adapter = p50(scale, "adapter-dbx", variant);
      const perVariant: Record<string, Record<string, number>> = {
        global: {
          floorMs: p50(scale, "noop", variant),
          schemaDeclareMs: p50(scale, "schema-declare", variant),
          createDbxMs: adapter,
          createRecordsMs: p50(scale, "adapter-records", variant),
        },
      };
      for (const fixture of STAGED) {
        const chain = p50(scale, `${fixture}~chain`, variant);
        const compile = p50(scale, `${fixture}~compile`, variant);
        const native = p50(scale, fixture, "vanilla-native");
        const plain = p50(scale, fixture, "vanilla-plain");
        const full = p50(scale, fixture, variant);
        perVariant[fixture] = {
          createDbxMs: adapter,
          chainMs: round(chain - adapter),
          compileMs: round(compile - chain),
          prebuiltFetchMs: p50(scale, `${fixture}~prebuilt`, variant),
          nativeExecuteMs: native,
          convertMs: round(plain - native),
          fullMs: full,
          overheadVsVanillaPlainMs: round(full - plain),
        };
      }
      stages[scale][variant] = perVariant;
    }
  }
  return stages;
}

/** Stage figures of every select fixture, and their fixed and per-id cost. Scales, variants and stages without cells are left out. */
export function deriveSelectStages(cells: Cell[], variants: string[], scales: string[]): SelectStages {
  const stages: SelectStages = {};
  for (const scale of scales) {
    const p50 = (fixture: string, variant: string) => cells.find((c) => c.scale === scale && c.fixture === fixture && c.variant === variant)?.p50Ms ?? Number.NaN;
    for (const variant of variants) {
      const fixtures: Record<string, Record<string, StageFigure>> = {};
      for (const { id, ids } of SELECT_STAGED) {
        const minus = (first: string, ...others: string[]): StageFigure => ({
          ms: round(others.reduce((ms, cell) => ms - p50(cell, variant), p50(first, variant))),
          kind: others.length === 0 ? "measured" : "derived",
          from: [first, ...others],
        });
        const conversion = minus(`${id}~prebuilt`, `${id}~compile`, `${id}~slots`, `${id}~exec`);
        const figures: Record<string, StageFigure> = {
          builder: minus(`${id}~chain`, ids),
          compile: minus(`${id}~compile`, `${id}~chain`),
          scanPrep: minus(`${id}~slots`),
          exec: minus(`${id}~exec`),
          // prebuilt - (compile - chain) - slots - exec
          convert: { ...conversion, ms: round(conversion.ms + p50(`${id}~chain`, variant)), from: [...conversion.from, `+${id}~chain`] },
          full: minus(id),
        };
        const known = Object.entries(figures).filter(([, figure]) => Number.isFinite(figure.ms));
        if (known.length > 0) fixtures[id] = Object.fromEntries(known);
      }
      const bound = SELECT_STAGED.filter(({ id }) => id !== "views-100-json");
      const fit = (value: (id: string) => number, from: string[]) => {
        const points = bound.map(({ id, size }) => ({ x: size, y: value(id) }));
        const meanX = points.reduce((sum, { x }) => sum + x, 0) / points.length;
        const meanY = points.reduce((sum, { y }) => sum + y, 0) / points.length;
        const slope = points.reduce((sum, { x, y }) => sum + (x - meanX) * (y - meanY), 0) / points.reduce((sum, { x }) => sum + (x - meanX) ** 2, 0);
        return {
          fixed: { ms: round(meanY - slope * meanX), kind: "derived" as const, from },
          // Two more digits than other figures: a per-id cost is a few microseconds.
          perId: { ms: Math.round(slope * 1_000_000) / 1_000_000 + 0, kind: "derived" as const, from },
        };
      };
      const sizes = bound.map(({ id }) => id);
      const cost = Object.fromEntries(
        Object.entries({
          ...Object.fromEntries(
            ["builder", "compile", "scanPrep", "exec", "convert", "full"].map((stage) => [stage, fit((id) => fixtures[id]?.[stage]?.ms ?? Number.NaN, sizes.map((id) => `${id}:${stage}`))]),
          ),
          vanillaPlain: fit((id) => p50(id, "vanilla-plain"), sizes.map((id) => `${id}:vanilla-plain`)),
          overhead: fit((id) => p50(id, variant) - p50(id, "vanilla-plain"), sizes.map((id) => `${id}:overhead`)),
        }).filter(([, { fixed, perId }]) => Number.isFinite(fixed.ms) && Number.isFinite(perId.ms)),
      );
      if (Object.keys(fixtures).length > 0) (stages[scale] ??= {})[variant] = { fixtures, cost };
    }
  }
  return stages;
}

/** A trial whose median vanilla-plain cell is this many times slower than that cell's fastest trial ran on a busy machine. */
export const BUSY_RATIO = 1.25;

/**
 * Trials slowed by the machine, judged only on the hand-written vanilla-plain cells, so a slow pb-query result can never
 * cause its own trial to be repeated. msPerOp[trial][fixture] is the vanilla-plain p50.
 */
export function busyTrials(msPerOp: readonly Readonly<Record<string, number>>[]): { trial: number; vanillaRatio: number }[] {
  const fixtures = Object.keys(msPerOp[0] ?? {});
  if (fixtures.length === 0) return [];
  const fastest = fixtures.map((fixture) => Math.min(...msPerOp.map((trial) => trial[fixture] as number)));
  return msPerOp
    .map((trial, i) => ({ trial: i, vanillaRatio: round(median(fixtures.map((fixture, k) => (trial[fixture] as number) / (fastest[k] as number)))) }))
    .filter(({ vanillaRatio }) => vanillaRatio > BUSY_RATIO);
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Checks a results file against DEC-003; returns readable problems, empty when the file is valid. */
export function validateResults(results: Results): string[] {
  const problems: string[] = [];
  const need = (ok: unknown, message: string) => {
    if (!ok) problems.push(message);
  };
  need(results.schemaVersion === 1, "schemaVersion must be 1");
  need(typeof results.name === "string" && results.name !== "", "name missing");
  need(!Number.isNaN(Date.parse(results.createdAt)), "createdAt is not a date");
  const env = results.environment;
  if (env === undefined) return [...problems, "environment missing"];
  need(/^[0-9a-f]{40}$/.test(env.treeCommit), "environment.treeCommit must be a full commit");
  for (const key of ["pocketbase", "sqlite", "node", "esbuild", "os"] as const) need(typeof env[key] === "string" && env[key] !== "", `environment.${key} missing`);
  need(typeof env.cpu?.model === "string" && isNumber(env.cpu?.cores), "environment.cpu missing");
  need(env.bundle?.format === "cjs" && env.bundle?.target === "es2015" && env.bundle?.platform === "neutral" && env.bundle?.bundle === true, "bundle settings must be cjs/es2015/neutral");
  need(isNumber(env.runtimeBundleBytes), "runtime bundle size missing");
  need(env.scales !== undefined && Object.keys(env.scales).length >= 1, "data scales missing");
  const variants = env.variants ?? [];
  for (const variant of variants) need(variant.commit !== "" && isNumber(variant.bundleBytes) && variant.bundleBytes > 0, `variant ${variant.name} needs a commit and bundle size`);
  const names = variants.map((variant) => variant.name);
  if (results.candidate === true) {
    need(["post-d1", "before", "worktree"].every((name) => names.includes(name)), "a candidate run needs the post-d1, before and worktree variants");
  } else {
    need(names.includes("vanilla-native") && names.includes("vanilla-plain"), "vanilla-native and vanilla-plain variants are required");
  }
  const pbQuery = variants.filter((variant) => variant.kind === "pb-query").map((variant) => variant.name);
  need(pbQuery.length > 0, "at least one pb-query variant is required");
  if (results.name === "baseline-0.1.0") {
    need(variants.some((variant) => variant.name === "0.1.0" && variant.source === "git:ee95d33"), "baseline-0.1.0 needs the 0.1.0 variant from git:ee95d33");
    need(names.includes("worktree"), "baseline-0.1.0 needs the worktree variant");
  }
  need(results.protocol?.trials >= 5, "protocol needs at least 5 trials");
  need(results.protocol?.samplesPerTrial >= 200, "protocol needs at least 200 warm samples per trial");

  const cells = results.cells ?? [];
  need(cells.length > 0, "no cells");
  for (const cell of cells) {
    const id = `${cell.scale}/${cell.fixture}/${cell.variant}`;
    need(["ok", "unsupported", "differing"].includes(cell.status), `${id}: bad status ${cell.status}`);
    if (cell.status === "unsupported") continue;
    const stage = FIXTURES.find((fixture) => fixture.id === cell.fixture)?.kind === "stage";
    if (cell.status === "ok") {
      need(cell.trials.length >= 5, `${id}: needs at least 5 trials`);
      for (const trial of cell.trials) need(trial.elapsedMs.length >= 200 && trial.batch >= 1, `${id}: trial needs at least 200 warm samples`);
      need(isNumber(cell.p50Ms) && isNumber(cell.p95Ms), `${id}: p50/p95 missing`);
    }
    if (!stage) {
      need(isNumber(cell.statementCount) && Array.isArray(cell.plans) && cell.plans.length === cell.statementCount, `${id}: statement count and plans missing`);
    }
    if (cell.fixture === "pk") need(cell.statementCount === 1, `${id}: the PK lookup must run exactly 1 statement`);
  }
  // A partial run (for example a candidate rerun of one fixture) has no staged fixtures to derive stages from.
  const staged = STAGED.every((fixture) => cells.some((cell) => cell.fixture === fixture));
  for (const scale of staged ? Object.keys(env.scales ?? {}) : []) {
    for (const variant of pbQuery) {
      const stages = results.stages?.[scale]?.[variant];
      need(stages !== undefined && STAGED.every((fixture) => isNumber(stages[fixture]?.fullMs)), `stages missing for ${scale}/${variant}`);
    }
  }
  for (const variant of pbQuery) need((results.cold ?? []).some((sample) => sample.variant === variant), `cold samples missing for ${variant}`);
  return problems;
}

const ANCHORS = ["baseline-0.1.0", "post-d1"] as const;

/** TST-035: the baseline and post-D1 runs were recorded before every other (candidate or final) results file. */
export function validateOrder(files: Results[], isAncestor: (older: string, newer: string) => boolean): string[] {
  const problems: string[] = [];
  const anchors = ANCHORS.map((name) => files.find((file) => file.name === name)).filter((file): file is Results => file !== undefined);
  const [baseline, postD1] = [files.find((file) => file.name === ANCHORS[0]), files.find((file) => file.name === ANCHORS[1])];
  if (postD1 !== undefined && baseline === undefined) problems.push("post-d1 exists without baseline-0.1.0");
  const later = (anchor: Results, other: Results) => {
    if (Date.parse(anchor.createdAt) >= Date.parse(other.createdAt)) problems.push(`${anchor.name} must be created before ${other.name}`);
    if (!isAncestor(anchor.environment.treeCommit, other.environment.treeCommit)) problems.push(`${anchor.name} commit must precede ${other.name}`);
  };
  if (baseline !== undefined && postD1 !== undefined) later(baseline, postD1);
  for (const anchor of anchors) {
    for (const other of files) if (!(ANCHORS as readonly string[]).includes(other.name)) later(anchor, other);
  }
  return problems;
}

/** The part of a file that is known before a run measures anything. */
export interface RunConditions {
  environment: Pick<Results["environment"], "variants" | "harnessSha256" | "pocketbase" | "node" | "os" | "cpu" | "goRuntime" | "scales">;
  protocol: Results["protocol"];
}

/** The identity of a file's own run; the settings leave out the number of trials, which a further run may change. */
export function identityOfResults({ environment, protocol }: RunConditions): MeasuredIdentity {
  return {
    variants: environment.variants,
    harnessSha256: environment.harnessSha256,
    pocketbase: environment.pocketbase,
    node: environment.node,
    os: environment.os,
    cpu: environment.cpu.model,
    goRuntime: environment.goRuntime,
    scaleSettings: environment.scales,
    settings: {
      protocol: protocol.version,
      samplesPerTrial: protocol.samplesPerTrial,
      sampleTargetMs: protocol.sampleTargetMs,
      warmupMs: protocol.warmupMs,
      singlesPerTrial: protocol.singlesPerTrial,
      httpRequestsPerTrial: protocol.httpRequestsPerTrial,
    },
  };
}

/** What --into would mix: sources, harness, environment, settings and the number of trials. */
export function differencesFrom(existing: Results, run: RunConditions): string[] {
  const trials = existing.protocol.trials === run.protocol.trials ? [] : [`trials: ${existing.protocol.trials} -> ${run.protocol.trials}`];
  return [...identityDifferences(identityOfResults(existing), identityOfResults(run)), ...trials];
}

/** Sets the cost over vanilla-plain of every pb-query cell. */
export function compareWithVanilla(cells: Cell[]): void {
  for (const cell of cells) {
    const vanilla = cells.find((c) => c.scale === cell.scale && c.fixture === cell.fixture && c.variant === "vanilla-plain");
    if (cell.variant.startsWith("vanilla") || cell.p50Ms === undefined || vanilla?.p50Ms === undefined || vanilla.p95Ms === undefined) continue;
    cell.overVanillaPlain = { p50Ms: round(cell.p50Ms - vanilla.p50Ms), p95Ms: round((cell.p95Ms ?? 0) - vanilla.p95Ms) };
  }
}

/** The existing file with this run's cells swapped in; every other cell, the environment and createdAt stay as recorded. */
export function mergeResults(path: string, existing: Results, run: Results, reason?: string): Results {
  if (existing.protocol.version !== run.protocol.version) throw new Error(`--into ${path}: recorded under another timing protocol; its cells must not be mixed with this run`);
  requireAllVariants(path, existing.cells, run.cells);
  const differences = differencesFrom(existing, run);
  requireSameOrReason(path, differences, reason);
  const cells = existing.cells.map((cell) => run.cells.find((c) => c.scale === cell.scale && c.fixture === cell.fixture && c.variant === cell.variant) ?? cell);
  // A file recorded before a fixture existed (the jsonRows fixtures arrived after post-d1) keeps its fixture list; only those cells are skipped.
  const unmatched = run.cells.filter(
    (c) => existing.fixtures.some((f) => f.id === c.fixture) && !existing.cells.some((cell) => cell.scale === c.scale && cell.fixture === c.fixture && cell.variant === c.variant),
  );
  if (unmatched.length > 0) throw new Error(`--into ${path}: cells without a counterpart: ${unmatched.map((c) => `${c.scale}/${c.fixture}/${c.variant}`).join(", ")}`);
  compareWithVanilla(cells);
  const pbQueryVariants = existing.environment.variants.filter((variant) => variant.kind === "pb-query").map((variant) => variant.name);
  const scales = Object.keys(existing.environment.scales);
  const { harnessSha256, goRuntime, pocketbase, node, os, cpu, variants } = run.environment;
  const { settings } = identityOfResults(run);
  const entry: NonNullable<Results["reMeasured"]>[number] = {
    run: run.name,
    createdAt: run.createdAt,
    reason: reason ?? "fixtures re-measured with the same timing protocol",
    fixtures: run.fixtures.map(({ id }) => id).filter((fixture) => existing.fixtures.some((f) => f.id === fixture)),
    scales: Object.keys(run.environment.scales),
    trials: run.protocol.trials,
    samplesPerTrial: run.protocol.samplesPerTrial,
    variants,
    ...(harnessSha256 === undefined ? {} : { harnessSha256 }),
    pocketbase,
    node,
    os,
    cpu: cpu.model,
    ...(goRuntime === undefined ? {} : { goRuntime }),
    ...(settings === undefined ? {} : { settings }),
    scaleSettings: run.environment.scales,
    ...(differences.length === 0 ? {} : { differences }),
    ...(run.load === undefined ? {} : { load: run.load }),
    ...(run.discardedTrials === undefined ? {} : { discardedTrials: run.discardedTrials }),
  };
  return {
    ...existing,
    cells,
    stages: deriveStages(cells, pbQueryVariants, scales),
    ...(existing.selectStages === undefined ? {} : { selectStages: deriveSelectStages(cells, pbQueryVariants, scales) }),
    reMeasured: [...(existing.reMeasured ?? []), entry],
  };
}
