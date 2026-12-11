// npm run perf -- --name <run> [--variants <list>] [--fixtures <list>] [--scales small,large] [--resume] [--max-minutes <n>] [--candidate] [--into <file> [--re-measure <reason>]]
// Writes tests/perf/results/<run>.json (results/candidates/<run>.json with --candidate) when the run satisfies the results contract, otherwise .build/<run>.json.
// --into <results/ path> re-measures the chosen fixtures of an existing file: the new cells replace the old ones (same scale, fixture and variant),
// the file keeps its name, createdAt and environment, and a reMeasured entry records the run. Other sources, settings or another environment
// than the file need --re-measure <reason>; the entry then lists the differences.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus, loadavg, platform, release, arch, totalmem } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { version as esbuildVersion } from "esbuild";
import pinned from "../../integration/pocketbase.json" with { type: "json" };
import { FIXTURE_IDS, FIXTURES } from "./fixtures.js";
import {
  BUNDLE_SETTINGS,
  SCALES,
  buildVariants,
  checkPass,
  compareSignatures,
  environmentProbe,
  git,
  parseVariants,
  perfRoot,
  post,
  startScale,
  type ScaleName,
} from "./harness.js";
import { goRuntime, requireAllVariants, requireResumable, requireSameOrReason, type MeasuredIdentity } from "./identity.js";
import {
  busyTrials,
  compareWithVanilla,
  deriveSelectStages,
  deriveStages,
  differencesFrom,
  httpSummary,
  identityOfResults,
  mergeResults,
  summarize,
  trialOf,
  validateResults,
  type Cell,
  type Results,
} from "./results.js";

const { values: args } = parseArgs({
  options: {
    name: { type: "string" },
    variants: { type: "string", default: "0.1.0,worktree,vanilla-native,vanilla-plain" },
    fixtures: { type: "string", default: FIXTURE_IDS.join(",") },
    scales: { type: "string", default: "small,large" },
    trials: { type: "string", default: "5" },
    samples: { type: "string", default: "200" },
    "sample-ms": { type: "string", default: "10" },
    "warmup-ms": { type: "string", default: "200" },
    singles: { type: "string", default: "200" },
    "http-requests": { type: "string", default: "50" },
    "cold-fixtures": { type: "string", default: "pk,views-100" },
    resume: { type: "boolean", default: false },
    candidate: { type: "boolean", default: false },
    into: { type: "string" },
    "re-measure": { type: "string" },
    "max-minutes": { type: "string" },
    "max-load": { type: "string" },
  },
});

if (args.name === undefined || !/^[a-z0-9][a-z0-9.-]*$/.test(args.name)) throw new Error("--name <run> is required ([a-z0-9.-])");
const name = args.name;
const reason = args["re-measure"];
if (reason !== undefined && (args.into === undefined || reason.trim() === "")) throw new Error("--re-measure <reason> needs --into and a reason");
const config = {
  variants: args.variants,
  fixtures: args.fixtures.split(","),
  scales: args.scales.split(",") as ScaleName[],
  trials: Number(args.trials),
  samples: Number(args.samples),
  sampleMs: Number(args["sample-ms"]),
  warmupMs: Number(args["warmup-ms"]),
  singles: Number(args.singles),
  httpRequests: Number(args["http-requests"]),
  coldFixtures: args["cold-fixtures"].split(",").filter((fixture) => fixture !== ""),
};
for (const fixture of [...config.fixtures, ...config.coldFixtures]) if (!FIXTURE_IDS.includes(fixture)) throw new Error(`unknown fixture ${fixture}`);
for (const scale of config.scales) if (!(scale in SCALES)) throw new Error(`unknown scale ${scale}`);

interface TimeOutput {
  status: "ok" | "unsupported";
  batch?: number;
  elapsedMs?: number[];
  resetMs?: number[];
  singleUs?: number[];
  vm?: string;
  evaluatedNow?: boolean;
}

interface State {
  config: typeof config;
  identity?: MeasuredIdentity;
  startedAt: string;
  environment?: Awaited<ReturnType<typeof environmentProbe>>;
  units: Record<string, unknown>;
  discarded?: NonNullable<Results["discardedTrials"]>;
  load?: NonNullable<Results["load"]>;
}

// The GC diagnostic sets GODEBUG; a timing run must not inherit it.
delete process.env.GODEBUG;

const specs = parseVariants(config.variants);
const variantNames = specs.map((spec) => spec.name);
const built = await buildVariants(specs);
const cpu = cpus();
const protocol: Results["protocol"] = {
  version: 2,
  singlesPerTrial: config.singles,
  trials: config.trials,
  samplesPerTrial: config.samples,
  sampleTargetMs: config.sampleMs,
  warmupMs: config.warmupMs,
  httpRequestsPerTrial: config.httpRequests,
  concurrency: 1,
  coldFixtures: config.coldFixtures,
  order: "per scale and trial: one server without --dev; per fixture the variants run back to back, rotated by trial",
};

const environment: Omit<Results["environment"], "sqlite" | "timerResolutionMs" | "clockReadUs"> = {
  treeCommit: await git("rev-parse", "HEAD"),
  treeDirty: (await git("status", "--porcelain")) !== "",
  variants: built.variants,
  harnessSha256: built.harnessSha256,
  runtimeBundleBytes: built.runtimeBytes,
  pocketbase: pinned.version,
  node: process.version,
  esbuild: esbuildVersion,
  os: `${platform()} ${release()} ${arch()}`,
  cpu: { model: cpu[0]?.model ?? "unknown", cores: cpu.length },
  goRuntime: goRuntime(),
  memoryBytes: totalmem(),
  allocation: "not measured: the PocketBase JSVM exposes no heap or allocation counters to hooks",
  scales: Object.fromEntries(config.scales.map((scale) => [scale, { ...SCALES[scale] }])),
  bundle: { ...BUNDLE_SETTINGS },
};
const identity = identityOfResults({ environment, protocol });

const readResults = async (path: string) => JSON.parse(await readFile(join(perfRoot, "results", path), "utf8")) as Results;
if (args.into !== undefined) {
  const existing = await readResults(args.into);
  const planned = config.scales.flatMap((scale) => config.fixtures.flatMap((fixture) => variantNames.map((variant) => ({ scale, fixture, variant }))));
  requireAllVariants(args.into, existing.cells, planned);
  requireSameOrReason(args.into, differencesFrom(existing, { environment, protocol }), reason);
}

const partialPath = join(perfRoot, ".build", `${name}.partial.json`);
await mkdir(join(perfRoot, ".build"), { recursive: true });
let state: State = { config, identity, startedAt: new Date().toISOString(), units: {} };
if (args.resume && existsSync(partialPath)) {
  state = JSON.parse(await readFile(partialPath, "utf8")) as State;
  if (JSON.stringify(state.config) !== JSON.stringify(config)) throw new Error(`--resume needs the same options as the interrupted run: ${JSON.stringify(state.config)}`);
  requireResumable(state.identity, identity);
  console.log(`resuming ${name}: ${Object.keys(state.units).length} units done`);
}
const save = () => writeFile(partialPath, JSON.stringify(state));

const rotate = <T>(list: T[], by: number) => list.map((_, i) => list[(i + by) % list.length] as T);

async function checkUnit(scale: ScaleName) {
  const server = await startScale(scale, built.hooksDir, true);
  try {
    state.environment ??= await environmentProbe(server);
    const cells = await checkPass(server, scale, variantNames, config.fixtures);
    return cells.map((cell) => {
      const vanilla = cells.find((c) => c.fixture === cell.fixture && c.variant === "vanilla-plain");
      const pbQuery = built.variants.find((v) => v.name === cell.variant)?.kind === "pb-query";
      const comparison = pbQuery && cell.status === "ok" && vanilla?.status === "ok" ? compareSignatures(cell.result, vanilla.result) : { status: "ok" as const };
      return {
        fixture: cell.fixture,
        variant: cell.variant,
        status: cell.status === "unsupported" ? "unsupported" : comparison.status === "ok" ? "ok" : "differing",
        ...("detail" in comparison ? { difference: `${comparison.status}: ${comparison.detail}` } : {}),
        statements: cell.statements,
        plans: cell.plans,
        counters: cell.counters,
      };
    });
  } finally {
    await server.stop();
  }
}

async function coldUnit(trial: number) {
  const samples = [];
  for (const fixture of config.coldFixtures) {
    for (const variant of rotate(variantNames, trial)) {
      const server = await startScale("small", built.hooksDir, false);
      try {
        const body = { variant, fixture, scale: SCALES.small, i: trial };
        const started = performance.now();
        const first = await post<{ status: string; opMs: number; requireMs: number; evaluatedNow: boolean }>(server, "once", body);
        const httpMs = performance.now() - started;
        if (first.status !== "ok") continue;
        const second = await post<{ evaluatedNow: boolean }>(server, "once", { ...body, i: trial + 1 });
        samples.push({ fixture, variant, trial, httpMs, requireMs: first.requireMs, opMs: first.opMs, evaluatedNow: first.evaluatedNow, secondEvaluatedNow: second.evaluatedNow });
      } finally {
        await server.stop();
      }
    }
  }
  return samples;
}

/** With --max-load, waits before a timing trial until the one-minute load average is below the limit. */
async function waitForIdle(unit: string) {
  const limit = args["max-load"] === undefined ? Infinity : Number(args["max-load"]);
  if ((loadavg()[0] as number) < limit) return;
  console.log(`${unit} waits for load below ${limit} (now ${(loadavg()[0] as number).toFixed(1)})`);
  while ((loadavg()[0] as number) >= limit) await new Promise((resolve) => setTimeout(resolve, 10_000));
}

async function timeUnit(scale: ScaleName, trial: number) {
  await waitForIdle(`time:${scale}:${trial}`);
  const start = loadavg()[0] as number;
  const server = await startScale(scale, built.hooksDir, false);
  try {
    const timing: Record<string, TimeOutput> = {};
    const http: Record<string, number[]> = {};
    for (const fixture of config.fixtures) {
      for (const variant of rotate(variantNames, trial)) {
        timing[`${fixture}|${variant}`] = await post<TimeOutput>(server, "time", {
          variant,
          fixture,
          scale: SCALES[scale],
          samples: config.samples,
          sampleMs: config.sampleMs,
          warmupMs: config.warmupMs,
          singles: config.singles,
        });
      }
    }
    // Uninstrumented HTTP pass: one operation per request, timed by the client only.
    for (const fixture of config.fixtures) {
      for (const variant of rotate(variantNames, trial)) {
        if (timing[`${fixture}|${variant}`]?.status !== "ok") continue;
        const samples: number[] = [];
        for (let k = 0; k < config.httpRequests; k++) {
          const started = performance.now();
          await post(server, "once", { variant, fixture, scale: SCALES[scale], i: 1_000_000 + k });
          samples.push(performance.now() - started);
        }
        http[`${fixture}|${variant}`] = samples;
      }
    }
    const limit = args["max-load"] === undefined ? null : Number(args["max-load"]);
    state.load = [...(state.load ?? []), { scale, trial, limit, start, end: loadavg()[0] as number }];
    return { timing, http };
  } finally {
    await server.stop();
  }
}

const units: [string, () => Promise<unknown>][] = [
  ...config.scales.map((scale): [string, () => Promise<unknown>] => [`check:${scale}`, () => checkUnit(scale)]),
  ...Array.from({ length: config.trials }, (_, trial): [string, () => Promise<unknown>] => [`cold:${trial}`, () => coldUnit(trial)]),
  ...config.scales.flatMap((scale) =>
    Array.from({ length: config.trials }, (_, trial): [string, () => Promise<unknown>] => [`time:${scale}:${trial}`, () => timeUnit(scale, trial)]),
  ),
];

const deadline = args["max-minutes"] === undefined ? Infinity : Date.now() + Number(args["max-minutes"]) * 60_000;
for (const [unit, run] of units) {
  if (unit in state.units) continue;
  if (Date.now() > deadline) {
    await save();
    console.log(`stopped before ${unit}; continue with the same options plus --resume`);
    process.exit(2);
  }
  const started = Date.now();
  state.units[unit] = await run();
  await save();
  console.log(`${unit} done in ${Math.round((Date.now() - started) / 1000)}s`);
}

/** Repeats trials the machine slowed down, at most twice each; every discarded trial is recorded in the results. */
for (let round = 0; round < 2; round++) {
  for (const scale of config.scales) {
    const msPerOp = Array.from({ length: config.trials }, (_, trial) => {
      const { timing } = state.units[`time:${scale}:${trial}`] as Awaited<ReturnType<typeof timeUnit>>;
      const cells = config.fixtures.filter((fixture) => fixture !== "noop" && timing[`${fixture}|vanilla-plain`]?.status === "ok");
      return Object.fromEntries(
        cells.map((fixture) => {
          const output = timing[`${fixture}|vanilla-plain`] as TimeOutput;
          return [fixture, trialOf(output.batch as number, output.elapsedMs as number[]).p50Ms];
        }),
      );
    });
    for (const { trial, vanillaRatio } of busyTrials(msPerOp)) {
      console.log(`repeating time:${scale}:${trial}: vanilla-plain ran at ${vanillaRatio}x its fastest trial`);
      state.discarded = [...(state.discarded ?? []), { scale, trial, vanillaRatio }];
      state.units[`time:${scale}:${trial}`] = await timeUnit(scale, trial);
      await save();
    }
  }
}

type CheckOutput = Awaited<ReturnType<typeof checkUnit>>;
type ColdOutput = Awaited<ReturnType<typeof coldUnit>>;
type TimeUnitOutput = Awaited<ReturnType<typeof timeUnit>>;

const cells: Cell[] = [];
const vmIds = new Set<string>();
let requests = 0;
let evaluatedRequests = 0;
for (const scale of config.scales) {
  const checks = state.units[`check:${scale}`] as CheckOutput;
  const trials = Array.from({ length: config.trials }, (_, trial) => state.units[`time:${scale}:${trial}`] as TimeUnitOutput);
  for (const fixture of config.fixtures) {
    for (const variant of variantNames) {
      const check = checks.find((c) => c.fixture === fixture && c.variant === variant);
      const key = `${fixture}|${variant}`;
      const outputs = trials.map((trial) => trial.timing[key]).filter((output): output is TimeOutput => output?.status === "ok");
      for (const output of outputs) {
        if (output.vm !== undefined) vmIds.add(output.vm);
        requests += 1;
        if (output.evaluatedNow) evaluatedRequests += 1;
      }
      const status = check?.status ?? "unsupported";
      const httpSamples = trials.map((trial) => trial.http[key]).filter((samples): samples is number[] => samples !== undefined);
      const stage = FIXTURES.find((f) => f.id === fixture)?.kind === "stage";
      cells.push(
        summarize({
          scale,
          fixture,
          variant,
          status: status as Cell["status"],
          ...(check?.difference === undefined ? {} : { difference: check.difference }),
          trials: status === "unsupported" ? [] : outputs.map((output) => ({
            ...trialOf(output.batch as number, output.elapsedMs as number[]),
            ...((output.resetMs ?? []).length > 0 ? { resetMs: output.resetMs as number[] } : {}),
            ...((output.singleUs ?? []).length > 0 ? { singleUs: output.singleUs as number[] } : {}),
          })),
          ...(httpSamples.length > 0 ? { http: httpSummary(httpSamples) } : {}),
          ...(status === "unsupported" || stage ? {} : { statementCount: check?.statements.length ?? 0, statements: check?.statements ?? [], plans: check?.plans ?? [] }),
          ...(check?.counters === undefined ? {} : { counters: check.counters }),
        }),
      );
    }
  }
}
compareWithVanilla(cells);

const cold = Array.from({ length: config.trials }, (_, trial) => state.units[`cold:${trial}`] as ColdOutput).flat();
const pbQueryVariants = built.variants.filter((variant) => variant.kind === "pb-query").map((variant) => variant.name);
const results: Results = {
  schemaVersion: 1,
  name,
  ...(args.candidate ? { candidate: true } : {}),
  createdAt: new Date().toISOString(),
  environment: {
    ...environment,
    sqlite: state.environment?.sqlite ?? "",
    timerResolutionMs: state.environment?.timerResolutionMs ?? Number.NaN,
    ...(state.environment === undefined ? {} : { clockReadUs: state.environment.clockReadUs }),
  },
  protocol,
  fixtures: FIXTURES.filter((fixture) => config.fixtures.includes(fixture.id)),
  cells,
  cold,
  ...(state.discarded === undefined ? {} : { discardedTrials: state.discarded }),
  stages: deriveStages(cells, pbQueryVariants, config.scales),
  selectStages: deriveSelectStages(cells, pbQueryVariants, config.scales),
  ...(state.load === undefined ? {} : { load: state.load }),
  vm: {
    distinctRuntimes: vmIds.size,
    requests,
    evaluatedRequests,
    requireCacheScope: "per pooled JSVM runtime: a bundle is evaluated on the first require in each runtime and served from that runtime's require cache afterwards",
  },
};

const output = args.into === undefined ? results : mergeResults(args.into, await readResults(args.into), results, reason);
const problems = validateResults(output);
const resultsDir = args.candidate ? join(perfRoot, "results", "candidates") : join(perfRoot, "results");
const target = problems.length === 0 ? (args.into === undefined ? join(resultsDir, `${name}.json`) : join(perfRoot, "results", args.into)) : join(perfRoot, ".build", `${name}.json`);
await mkdir(join(target, ".."), { recursive: true });
const json = JSON.stringify(output, null, 1).replace(/\[\s*(-?[\d.]+(?:,\s*-?[\d.]+)*)\s*\]/g, (_, body: string) => `[${body.replace(/\s+/g, "")}]`);
await writeFile(target, `${json}\n`);
console.log(`wrote ${target.slice(perfRoot.length)}`);
if (problems.length > 0) {
  console.log(`not a valid results file (kept out of results/):\n- ${problems.join("\n- ")}`);
  process.exitCode = 1;
}
