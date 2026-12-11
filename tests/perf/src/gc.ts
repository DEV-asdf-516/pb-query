// npm run gc -w tests/perf -- --name <run> [--variants <list>] [--fixtures <list>] [--trials <n>] [--operations <n>] [--scale small] [--resume] [--max-minutes <n>] [--into <diagnostics/ file> [--re-measure <reason>]]
// Diagnostic only: starts PocketBase with GODEBUG=gctrace=1 and derives collections and allocated bytes per operation from the GC log.
// Writes diagnostics/<run>.json. It times nothing, and no timing run reads or sets GODEBUG or GOGC.
// --into <file> re-measures the chosen fixtures of an existing record: the new cells replace the old ones (same fixture and variant),
// the file keeps its name, createdAt and every other cell, and a reMeasured entry records the run. Other sources or another environment
// than the record need --re-measure <reason>; the entry then lists the differences.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { arch, cpus, platform, release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import pinned from "../../integration/pocketbase.json" with { type: "json" };
import { FIXTURE_IDS, SELECT_STAGED } from "./fixtures.js";
import { goRuntime, identityDifferences, requireAllVariants, requireResumable, requireSameOrReason, type MeasuredIdentity, type ReMeasuredIdentity } from "./identity.js";
import { SCALES, buildVariants, git, parseVariants, perfRoot, post, startScale, type ScaleName, type Variant } from "./harness.js";

/** A figure from fewer collections than this is an estimate: the log rounds every heap size to whole MB. */
export const MEASURED_COLLECTIONS = 10;

export type Label = "measured" | "estimated";

export interface GcFigure {
  /** null when the log cannot give the figure (fewer than two collections). */
  value: number | null;
  label: Label;
}

export interface GcSample {
  collections: number;
  collectionsPer1000Operations: GcFigure;
  bytesPerOperation: GcFigure;
  /** Heap in MB of every collection: at its start, at its end, and live after it. */
  heapMb: [start: number, end: number, live: number][];
}

export interface GcCell {
  fixture: string;
  variant: string;
  status: "ok" | "unsupported";
  trials: GcSample[];
  /** Median over the trials; "measured" only when every trial is. */
  collectionsPer1000Operations?: GcFigure;
  bytesPerOperation?: GcFigure;
}

export interface GcRecord {
  schemaVersion: 1;
  name: string;
  createdAt: string;
  treeCommit: string;
  treeDirty: boolean;
  variants: Variant[];
  /** Hash of the measuring code, hooks, seeding and server start; absent in records written before it existed. */
  harnessSha256?: string;
  pocketbase: string;
  node: string;
  os: string;
  cpu: string;
  /** GOGC, GOMEMLIMIT and GOMAXPROCS of the PocketBase process; absent in records written before it was stored. */
  goRuntime?: string;
  godebug: string;
  /** GOGC of the PocketBase process; 100 is the Go default. */
  gogc: string;
  /** True for a changed GOGC: the record may explain a result but never support a verdict or an adoption decision. */
  diagnosisOnly: boolean;
  scale: string;
  /** Row counts of the scale; absent in records written before they were stored. */
  scaleSettings?: Record<string, Record<string, number>>;
  operations: number;
  trials: number;
  derivation: Record<"collectionsPer1000Operations" | "bytesPerOperation" | "label" | "functionProfile", string>;
  cells: GcCell[];
  /** Runs that replaced cells of this record after it was written. */
  reMeasured?: ({ run: string; createdAt: string; reason: string; differences?: string[] } & ReMeasuredIdentity)[];
}

const COLLECTION = /^gc \d+ @[\d.]+s \d+%: .* (\d+)->(\d+)->(\d+) MB, \d+ MB goal/;

/** Collections and bytes per operation from the part of a server log that belongs to one request of `operations` operations. */
export function parseGcTrace(log: string, operations: number): GcSample {
  const heapMb = log
    .split("\n")
    .map((line) => COLLECTION.exec(line))
    .filter((match) => match !== null)
    .map((match): GcSample["heapMb"][number] => [Number(match[1]), Number(match[2]), Number(match[3])]);
  const collections = heapMb.length;
  const label: Label = collections >= MEASURED_COLLECTIONS ? "measured" : "estimated";
  let allocatedMb = 0;
  for (let i = 1; i < collections; i++) allocatedMb += (heapMb[i] as number[])[0]! - (heapMb[i - 1] as number[])[2]!;
  const bytes = collections < 2 ? null : Math.round((allocatedMb * 2 ** 20 * collections) / (collections - 1) / operations);
  return {
    collections,
    collectionsPer1000Operations: { value: Math.round((collections * 1_000_000) / operations) / 1000, label },
    bytesPerOperation: { value: bytes, label },
    heapMb,
  };
}

export function medianFigure(figures: GcFigure[]): GcFigure {
  const values = figures.map((figure) => figure.value).filter((value) => value !== null).sort((a, b) => a - b);
  const middle = values.length / 2;
  const value = values.length === 0 ? null : values.length % 2 === 1 ? values[Math.floor(middle)]! : (values[middle - 1]! + values[middle]!) / 2;
  return { value, label: values.length === figures.length && figures.every((figure) => figure.label === "measured") ? "measured" : "estimated" };
}

async function main() {
  const selectCells = FIXTURE_IDS.filter((id) => SELECT_STAGED.some((fixture) => id === fixture.id || id.startsWith(`${fixture.id}~`)));
  const { values: args } = parseArgs({
    options: {
      name: { type: "string" },
      variants: { type: "string", default: "worktree,vanilla-native,vanilla-plain" },
      fixtures: { type: "string", default: selectCells.join(",") },
      trials: { type: "string", default: "5" },
      operations: { type: "string", default: "4000" },
      scale: { type: "string", default: "small" },
      resume: { type: "boolean", default: false },
      "max-minutes": { type: "string" },
      into: { type: "string" },
      "re-measure": { type: "string" },
    },
  });
  if (args.name === undefined || !/^[a-z0-9][a-z0-9.-]*$/.test(args.name)) throw new Error("--name <run> is required ([a-z0-9.-])");
  if (!(args.scale in SCALES)) throw new Error(`unknown scale ${args.scale}`);
  const scale = args.scale as ScaleName;
  const fixtures = args.fixtures.split(",");
  for (const fixture of fixtures) if (!FIXTURE_IDS.includes(fixture)) throw new Error(`unknown fixture ${fixture}`);
  const operations = Number(args.operations);
  const trials = Number(args.trials);
  if (!Number.isSafeInteger(operations) || !Number.isSafeInteger(trials) || operations < 1 || trials < 1) {
    throw new Error("--operations and --trials must be positive whole numbers");
  }
  const gogc = process.env.GOGC || "100";

  const reason = args["re-measure"];
  if (reason !== undefined && (args.into === undefined || reason.trim() === "")) throw new Error("--re-measure <reason> needs --into and a reason");

  const specs = parseVariants(args.variants);
  const built = await buildVariants(specs);
  const identity = {
    variants: built.variants,
    harnessSha256: built.harnessSha256,
    pocketbase: pinned.version,
    node: process.version,
    os: `${platform()} ${release()} ${arch()}`,
    cpu: cpus()[0]?.model ?? "unknown",
    goRuntime: goRuntime(),
    scaleSettings: { [scale]: { ...SCALES[scale] } },
  };
  if (args.into !== undefined) {
    const existing = await readRecord(args.into);
    requireAllVariants(args.into, existing.cells, fixtures.flatMap((fixture) => specs.map(({ name }) => ({ fixture, variant: name }))));
    requireSameOrReason(args.into, identityDifferences(existing, identity), reason);
  }
  // Set after the build: esbuild is a Go program too and would print its own collections.
  process.env.GODEBUG = "gctrace=1";

  type TrialOutput = Record<string, GcSample | null>;
  const config = { variants: args.variants, fixtures, scale, operations, gogc };
  const partialPath = join(perfRoot, ".build", `${args.name}.gc.partial.json`);
  let done: TrialOutput[] = [];
  if (args.resume && existsSync(partialPath)) {
    const partial = JSON.parse(await readFile(partialPath, "utf8")) as { config: typeof config; identity?: MeasuredIdentity; done: TrialOutput[] };
    if (JSON.stringify(partial.config) !== JSON.stringify(config)) throw new Error(`--resume needs the same options as the interrupted run: ${JSON.stringify(partial.config)}`);
    requireResumable(partial.identity, identity);
    done = partial.done;
  }

  const deadline = args["max-minutes"] === undefined ? Infinity : Date.now() + Number(args["max-minutes"]) * 60_000;
  for (let trial = done.length; trial < trials; trial++) {
    if (Date.now() > deadline) {
      console.log(`stopped before trial ${trial}; continue with the same options plus --resume`);
      process.exit(2);
    }
    const started = Date.now();
    const output: TrialOutput = {};
    const server = await startScale(scale, built.hooksDir, false);
    try {
      for (const fixture of fixtures) {
        for (let k = 0; k < specs.length; k++) {
          const variant = (specs[(k + trial) % specs.length] as { name: string }).name;
          const body = { variant, fixture, scale: SCALES[scale], operations };
          const warm = await post<{ status: string }>(server, "operations", { ...body, i: 0 });
          if (warm.status !== "ok") {
            output[`${fixture}|${variant}`] = null;
            continue;
          }
          await settled(server.output);
          const from = server.output().length;
          await post(server, "operations", { ...body, i: operations });
          await settled(server.output);
          output[`${fixture}|${variant}`] = parseGcTrace(server.output().slice(from), operations);
        }
      }
    } finally {
      await server.stop();
    }
    done.push(output);
    await writeFile(partialPath, JSON.stringify({ config, identity, done }));
    console.log(`gc trial ${trial} done in ${Math.round((Date.now() - started) / 1000)}s`);
  }

  const cells = fixtures.flatMap((fixture) =>
    specs.map(({ name: variant }): GcCell => {
      const samples = done.slice(0, trials).map((trial) => trial[`${fixture}|${variant}`]).filter((sample): sample is GcSample => sample != null);
      if (samples.length === 0) return { fixture, variant, status: "unsupported", trials: [] };
      return {
        fixture,
        variant,
        status: "ok",
        trials: samples,
        collectionsPer1000Operations: medianFigure(samples.map((sample) => sample.collectionsPer1000Operations)),
        bytesPerOperation: medianFigure(samples.map((sample) => sample.bytesPerOperation)),
      };
    }),
  );
  const record: GcRecord = {
    schemaVersion: 1,
    name: args.name,
    createdAt: new Date().toISOString(),
    treeCommit: await git("rev-parse", "HEAD"),
    treeDirty: (await git("status", "--porcelain")) !== "",
    ...identity,
    godebug: "gctrace=1",
    gogc,
    diagnosisOnly: gogc !== "100",
    scale,
    operations,
    trials,
    derivation: {
      collectionsPer1000Operations: "gctrace lines printed between the start and the end of one request of `operations` operations, after the same number of unmeasured operations",
      bytesPerOperation:
        "sum over consecutive collections of heap at the start of a collection minus live heap after the previous one, scaled from those intervals to all collections of the request, divided by the operations; heap sizes are whole MB, and what is allocated while a collection marks counts as live, so it is left out",
      label: `measured: at least ${MEASURED_COLLECTIONS} collections in every trial; estimated: fewer`,
      functionProfile: "not done: the machine has no Go toolchain to build a PocketBase with profiling",
    },
    cells,
  };
  const output = args.into === undefined ? record : mergeInto(args.into, await readRecord(args.into), record, reason);
  const file = args.into ?? `${args.name}.json`;
  await mkdir(join(perfRoot, "diagnostics"), { recursive: true });
  const json = JSON.stringify(output, null, 1).replace(/\[\s*(\d+),\s*(\d+),\s*(\d+)\s*\](,?)\s*/g, "[$1,$2,$3]$4");
  await writeFile(join(perfRoot, "diagnostics", file), `${json}\n`);
  console.log(`wrote diagnostics/${file}`);
}

const readRecord = async (file: string) => JSON.parse(await readFile(join(perfRoot, "diagnostics", file), "utf8")) as GcRecord;

/** The existing record with this run's cells swapped in; it must be measured the same way, or its figures would not be comparable. */
export function mergeInto(file: string, existing: GcRecord, run: GcRecord, reason?: string): GcRecord {
  for (const key of ["scale", "operations", "trials", "gogc"] as const) {
    if (existing[key] !== run[key]) throw new Error(`--into ${file}: recorded with ${key} ${existing[key]}, this run has ${run[key]}`);
  }
  requireAllVariants(file, existing.cells, run.cells);
  const differences = identityDifferences(existing, run);
  requireSameOrReason(file, differences, reason);
  const unmatched = run.cells.filter((c) => !existing.cells.some((cell) => cell.fixture === c.fixture && cell.variant === c.variant));
  if (unmatched.length > 0) throw new Error(`--into ${file}: cells without a counterpart: ${unmatched.map((c) => `${c.fixture}/${c.variant}`).join(", ")}`);
  const cells = existing.cells.map((cell) => run.cells.find((c) => c.fixture === cell.fixture && c.variant === cell.variant) ?? cell);
  const reMeasured = [
    ...(existing.reMeasured ?? []),
    {
      run: run.name,
      createdAt: run.createdAt,
      reason: reason ?? "fixtures re-measured with the same method",
      fixtures: [...new Set(run.cells.map((cell) => cell.fixture))],
      variants: run.variants,
      ...(run.harnessSha256 === undefined ? {} : { harnessSha256: run.harnessSha256 }),
      pocketbase: run.pocketbase,
      node: run.node,
      os: run.os,
      cpu: run.cpu,
      ...(run.goRuntime === undefined ? {} : { goRuntime: run.goRuntime }),
      ...(run.scaleSettings === undefined ? {} : { scaleSettings: run.scaleSettings }),
      ...(differences.length === 0 ? {} : { differences }),
    },
  ];
  return { ...existing, cells, reMeasured };
}

/** Waits until the log stops growing: the server's stderr arrives a little after the response. */
async function settled(output: () => string) {
  let length = -1;
  while (output().length !== length) {
    length = output().length;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) await main();
