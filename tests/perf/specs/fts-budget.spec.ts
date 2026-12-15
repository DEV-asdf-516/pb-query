import { describe, expect, it } from "vitest";
import { ftsBudget, ftsBudgetLines, type FtsBudgetReport } from "../src/fts-budget.js";
import type { GcRecord, GcSample } from "../src/gc.js";
import { trialOf, validateResults, type Results } from "../src/results.js";

const TRIALS = 5;
/** Batch and single samples per trial: half of the batch samples at the p50 figure, half at the p95 figure. */
const SAMPLES = 200;
/** 10 collections over 10240 operations: bytes per operation is 1024 times the MB allocated between two collections. */
const OPERATIONS = 10_240;
const VARIANTS = ["0.4.0", "before", "worktree"];
const ENVIRONMENT = { pocketbase: "0.40.6", node: "v24.0.0", os: "linux", cpu: "cpu", goRuntime: "GOGC=100 GOMEMLIMIT=unset GOMAXPROCS=unset" };
const SCALES = { small: { pf_entries: 300 } };

interface Figures {
  /** Batch p50 and p95 of every trial in ms/op, and the single p95 in µs. */
  p50: number;
  p95: number;
  single: number;
  bytes: number;
}
type Spec = Partial<Figures> & { status?: "unsupported" | "differing"; trials?: number; singles?: number; collections?: number };
interface Identity {
  sources?: Record<string, string>;
  harness?: string;
  os?: string;
}

const BASE: Figures = { p50: 0.25, p95: 0.5, single: 400, bytes: 30_000 };

/** Every cell the report reads, at the base figures unless a test overrides one. */
const cells = (overrides: Record<string, Spec> = {}): Record<string, Spec> => ({
  "fts-records-prepared-2|0.4.0": {},
  "fts-records-prepared-2|worktree": {},
  "sx-search-fts-records|before": {},
  "sx-search-fts-records|worktree": {},
  "fts-records-2|worktree": {},
  "fts-records-prepared|worktree": {},
  "fts-records-prepare-each|worktree": {},
  ...overrides,
});

const variants = (sources: Record<string, string> = {}) => [
  ...VARIANTS.map((name) => ({ name, kind: "pb-query" as const, source: name, commit: "c", sourceSha256: sources[name] ?? `src-${name}`, bundleBytes: 1 })),
  ...["vanilla-native", "vanilla-plain"].map((name) => ({ name, kind: "vanilla" as const, source: name, commit: "v", bundleBytes: 1 })),
];

/** A timing file that validateResults accepts: protocol 2, the samples stored the way the harness stores them, cold samples for every variant. */
function timing(specs: Record<string, Spec>, identity: Identity = {}): Results {
  return {
    schemaVersion: 1,
    name: "fts",
    createdAt: "2026-12-15T00:00:00.000Z",
    environment: {
      treeCommit: "a".repeat(40),
      treeDirty: false,
      variants: variants(identity.sources),
      harnessSha256: identity.harness ?? "h",
      runtimeBundleBytes: 1,
      pocketbase: ENVIRONMENT.pocketbase,
      sqlite: "3.50.0",
      node: ENVIRONMENT.node,
      esbuild: "0.25.0",
      os: identity.os ?? ENVIRONMENT.os,
      cpu: { model: ENVIRONMENT.cpu, cores: 2 },
      goRuntime: ENVIRONMENT.goRuntime,
      memoryBytes: 1,
      allocation: "-",
      timerResolutionMs: 0.001,
      scales: SCALES,
      bundle: { bundle: true, format: "cjs", target: "es2015", platform: "neutral" },
    },
    protocol: { version: 2, singlesPerTrial: SAMPLES, trials: TRIALS, samplesPerTrial: SAMPLES, sampleTargetMs: 1, warmupMs: 1, httpRequestsPerTrial: 1, concurrency: 1, coldFixtures: ["pk"], order: "alternating" },
    fixtures: [],
    cells: Object.entries(specs).map(([key, spec]) => {
      const [fixture, variant] = key.split("|");
      const { p50, p95, single } = { ...BASE, ...spec };
      const trials = Array.from({ length: spec.trials ?? TRIALS }, () => ({
        ...trialOf(1, [...Array(SAMPLES / 2).fill(p50), ...Array(SAMPLES / 2).fill(p95)]),
        singleUs: Array(spec.singles ?? SAMPLES).fill(single),
      }));
      return { scale: "small", fixture, variant, status: spec.status ?? "ok", trials, p50Ms: p50, p95Ms: p95, statementCount: 1, plans: [[]] };
    }),
    cold: VARIANTS.map((variant, trial) => ({ fixture: "pk", variant, trial, httpMs: 1, requireMs: 1, opMs: 1, evaluatedNow: true, secondEvaluatedNow: false })),
    stages: {},
    vm: { distinctRuntimes: 1, requests: 1, evaluatedRequests: 1, requireCacheScope: "runtime" },
  } as unknown as Results;
}

/** A trial of `collections` collections whose recomputed bytes per operation is `bytes`; the stored figure is rounded as parseGcTrace rounds it. */
const gcTrial = (bytes: number, collections = 10, label: "measured" | "estimated" = "measured"): GcSample => ({
  collections,
  collectionsPer1000Operations: { value: 1, label },
  bytesPerOperation: { value: Math.round(bytes), label },
  heapMb: Array.from({ length: collections }, () => [bytes / 1024, bytes / 1024, 0] as [number, number, number]),
});

function gc(specs: Record<string, Spec & { label?: "measured" | "estimated" }>, identity: Identity & { gogc?: string; scale?: string } = {}): GcRecord {
  const gogc = identity.gogc ?? "100";
  const scale = identity.scale ?? "small";
  return {
    name: "fts",
    variants: variants(identity.sources),
    harnessSha256: identity.harness ?? "h",
    pocketbase: ENVIRONMENT.pocketbase,
    node: ENVIRONMENT.node,
    os: identity.os ?? ENVIRONMENT.os,
    cpu: ENVIRONMENT.cpu,
    goRuntime: ENVIRONMENT.goRuntime,
    gogc,
    diagnosisOnly: gogc !== "100",
    scale,
    scaleSettings: { [scale]: SCALES.small },
    operations: OPERATIONS,
    cells: Object.entries(specs).map(([key, spec]) => {
      const [fixture, variant] = key.split("|");
      const label = spec.label ?? "measured";
      const trials = spec.status === "unsupported" ? [] : Array.from({ length: spec.trials ?? TRIALS }, () => gcTrial(spec.bytes ?? BASE.bytes, spec.collections, label));
      return { fixture, variant, status: spec.status === "unsupported" ? "unsupported" : "ok", trials, bytesPerOperation: { value: spec.bytes ?? BASE.bytes, label } };
    }),
  } as unknown as GcRecord;
}

const budget = (report: FtsBudgetReport) => report.rows[0]!;
const row = (report: FtsBudgetReport, fixture: string, denominator: string) =>
  report.rows.find((r) => r.candidate.fixture === fixture && `${r.denominator.fixture}|${r.denominator.variant}` === denominator)!;

describe("ftsBudget", () => {
  it("reads valid synthetic files", () => {
    expect(validateResults(timing(cells()))).toEqual([]);
    const report = ftsBudget(timing(cells()), gc(cells()));
    expect(report.problems).toEqual([]);
    for (const r of report.rows) expect({ label: r.label, missing: r.missing }).toEqual({ label: r.label, missing: [] });
  });

  it("meets every limit within them and reports single p95 without a limit", () => {
    const candidate = { p50: 0.25 * 1.05, p95: 0.5 * 1.08, single: 400 * 1.5, bytes: 30_000 * 1.2 };
    const report = ftsBudget(timing(cells({ "fts-records-prepared-2|worktree": candidate })), gc(cells({ "fts-records-prepared-2|worktree": candidate })));
    const r = budget(report);
    expect(r).toMatchObject({ candidate: { fixture: "fts-records-prepared-2", variant: "worktree" }, denominator: { fixture: "fts-records-prepared-2", variant: "0.4.0" } });
    expect(r.missing).toEqual([]);
    expect(r.verdicts).toEqual({ kib: "met", p50: "met", p95: "met" });
    expect(r.kib?.median).toBeCloseTo(1.2);
    expect(r.p50?.median).toBeCloseTo(1.05);
    expect(r.p95?.median).toBeCloseTo(1.08);
    expect(r.p50?.perTrial).toHaveLength(TRIALS);
    expect(r.singleP95?.median).toBeCloseTo(1.5);
    expect(Object.keys(r.verdicts ?? {})).not.toContain("singleP95");
    expect(ftsBudgetLines(report).join("\n")).toContain("1.050000 (met, <= 1.1)");
  });

  it.each([
    ["kib", { bytes: 30_000 * 1.23 }],
    ["p50", { p50: 0.25 * 1.11 }],
    ["p95", { p95: 0.5 * 1.1 }],
  ] as const)("marks %s unmet over its limit and keeps the other verdicts", (metric, over) => {
    const report = ftsBudget(timing(cells({ "fts-records-prepared-2|worktree": over })), gc(cells({ "fts-records-prepared-2|worktree": over })));
    const verdicts = budget(report).verdicts!;
    expect(verdicts[metric]).toBe("unmet");
    expect(Object.entries(verdicts).filter(([key]) => key !== metric).every(([, verdict]) => verdict === "met")).toBe(true);
  });

  it("shows a ratio just over a limit with six decimals", () => {
    const over = { p95: 0.5 * 1.0904337 };
    const lines = ftsBudgetLines(ftsBudget(timing(cells({ "fts-records-prepared-2|worktree": over })), gc(cells())));
    expect(lines.join("\n")).toContain("1.090434 (unmet, <= 1.09)");
  });

  it("judges batch p50 on the samples, not on the rounded trial p50Ms", () => {
    const slow = { p50: 0.00110004 };
    const t = timing(cells({ "fts-records-prepared-2|0.4.0": { p50: 0.001 }, "fts-records-prepared-2|worktree": slow }));
    const stored = (variant: string) => t.cells.find((c) => c.fixture === "fts-records-prepared-2" && c.variant === variant)!.trials[0]!.p50Ms;
    expect(stored("worktree") / stored("0.4.0")).toBeLessThanOrEqual(1.1);
    const r = budget(ftsBudget(t, gc(cells())));
    expect(r.p50?.median).toBeGreaterThan(1.1);
    expect(r.verdicts?.p50).toBe("unmet");
  });

  it("judges KiB/op on the bytes recomputed from heapMb, not on the stored whole bytes", () => {
    const g = gc(cells({ "fts-records-prepared-2|0.4.0": { bytes: 999.6 }, "fts-records-prepared-2|worktree": { bytes: 1220.4 } }));
    const stored = (variant: string) => g.cells.find((c) => c.fixture === "fts-records-prepared-2" && c.variant === variant)!.trials[0]!.bytesPerOperation.value!;
    expect(stored("worktree") / stored("0.4.0")).toBeLessThanOrEqual(1.22);
    const r = budget(ftsBudget(timing(cells()), g));
    expect(r.kib?.median).toBeCloseTo(1220.4 / 999.6, 10);
    expect(r.verdicts?.kib).toBe("unmet");
  });

  it("computes the comparison rows without limits", () => {
    const report = ftsBudget(timing(cells({ "sx-search-fts-records|worktree": { p50: 0.5 } })), gc(cells()));
    const r1 = row(report, "sx-search-fts-records", "sx-search-fts-records|before");
    expect(r1.p50?.median).toBeCloseTo(2);
    expect(r1.limits).toBeUndefined();
    expect(r1.verdicts).toBeUndefined();
    expect(row(report, "fts-records-2", "sx-search-fts-records|worktree").p50?.median).toBeCloseTo(0.5);
    expect(row(report, "fts-records-prepared", "sx-search-fts-records|worktree").missing).toEqual([]);
    expect(row(report, "fts-records-prepared-2", "fts-records-2|worktree").missing).toEqual([]);
  });

  const reMeasuredWorktree = () => {
    const t = timing(cells());
    t.reMeasured = [
      {
        run: "again",
        createdAt: "2026-12-16T00:00:00.000Z",
        reason: "test",
        fixtures: ["fts-records-prepared-2"],
        scales: ["small"],
        trials: TRIALS,
        samplesPerTrial: SAMPLES,
        variants: variants({ worktree: "other" }).filter(({ name }) => name === "0.4.0" || name === "worktree"),
        harnessSha256: "h",
        goRuntime: ENVIRONMENT.goRuntime,
      },
    ] as NonNullable<Results["reMeasured"]>;
    return t;
  };

  const refusals: [string, () => FtsBudgetReport, RegExp][] = [
    ["a timing file without cold samples of a variant", () => ftsBudget({ ...timing(cells()), cold: [] } as Results, gc(cells())), /cold samples missing for before/],
    ["a timing file of the first protocol", () => ftsBudget({ ...timing(cells()), protocol: { ...timing(cells()).protocol, version: undefined } } as unknown as Results, gc(cells())), /protocol 2/],
    ["one trial kept in both budget cells", () => ftsBudget(timing(cells({ "fts-records-prepared-2|0.4.0": { trials: 1 }, "fts-records-prepared-2|worktree": { trials: 1 } })), gc(cells())), /1 timing trials, at least 5 needed/],
    ["too few single samples", () => ftsBudget(timing(cells({ "fts-records-prepared-2|worktree": { singles: 199 } })), gc(cells())), /fewer than 200 batch or single samples/],
    ["a re-measured cell whose source differs from the GC record", () => ftsBudget(reMeasuredWorktree(), gc(cells())), /timing and GC differ: worktree package source/],
    ["a GC record of another OS and scale", () => ftsBudget(timing(cells()), gc(cells(), { os: "darwin", scale: "large" })), /os: linux -> darwin/],
    ["an absent timing cell", () => ftsBudget(timing(withoutKey("fts-records-prepared-2|0.4.0")), gc(cells())), /0\.4\.0: no timing cell/],
    ["an absent GC cell", () => ftsBudget(timing(cells()), gc(withoutKey("fts-records-prepared-2|worktree"))), /worktree: no GC cell/],
    ["an unsupported cell", () => ftsBudget(timing(cells({ "fts-records-prepared-2|0.4.0": { status: "unsupported" } })), gc(cells())), /timing cell is unsupported/],
    ["a differing cell", () => ftsBudget(timing(cells({ "fts-records-prepared-2|worktree": { status: "differing" } })), gc(cells())), /timing cell is differing/],
    ["differing timing trial counts", () => ftsBudget(timing(cells({ "fts-records-prepared-2|worktree": { trials: 6 } })), gc(cells())), /6 and 5 trials cannot be paired/],
    ["differing GC trial counts", () => ftsBudget(timing(cells()), gc(cells({ "fts-records-prepared-2|0.4.0": { trials: 6 } }))), /KiB\/op: 5 and 6 trials/],
    ["too few GC collections", () => ftsBudget(timing(cells()), gc(cells({ "fts-records-prepared-2|worktree": { collections: 9 } }))), /fewer than 10 collections/],
    ["an estimated GC figure", () => ftsBudget(timing(cells()), gc(cells({ "fts-records-prepared-2|worktree": { label: "estimated" } } as Record<string, Spec>))), /GC figure is estimated/],
    ["a diagnosisOnly GC record", () => ftsBudget(timing(cells()), gc(cells(), { gogc: "200" })), /diagnosisOnly/],
    ["a NaN sample", () => ftsBudget(timing(cells({ "fts-records-prepared-2|worktree": { p50: Number.NaN } })), gc(cells())), /batch p50: a trial value is not a positive finite number/],
    ["a source hash mismatch", () => ftsBudget(timing(cells()), gc(cells(), { sources: { worktree: "other" } })), /worktree package source: src-worktree -> other/],
    ["a harness hash mismatch", () => ftsBudget(timing(cells(), { harness: "h1" }), gc(cells(), { harness: "h2" })), /harness source: h1 -> h2/],
  ];

  it.each(refusals)("withholds the budget verdict for %s", (_, report, reason) => {
    const r = budget(report());
    expect(r.verdicts).toEqual({ kib: "missing", p50: "missing", p95: "missing" });
    expect(r.missing.join("\n")).toMatch(reason);
  });

  it("prints the figures of a withheld verdict as diagnosis", () => {
    const lines = ftsBudgetLines(ftsBudget({ ...timing(cells()), cold: [] } as Results, gc(cells()))).join("\n");
    expect(lines).toContain("Verdict withheld; diagnostic figures only");
    expect(lines).toContain("1.000000 (missing, <= 1.09)");
  });

  it("leaves a row whose variants match out of a hash mismatch of another variant", () => {
    const report = ftsBudget(timing(cells()), gc(cells(), { sources: { before: "other" } }));
    expect(budget(report).missing).toEqual([]);
    expect(row(report, "sx-search-fts-records", "sx-search-fts-records|before").missing).toEqual(["sx-search-fts-records: timing and GC differ: before package source: src-before -> other"]);
  });

  it("computes the break-even reuse count from the prepare-each, warm and combined-WHERE cells", () => {
    const [D, W, E] = [0.375, 0.25, 0.75];
    const t = timing(cells({ "fts-records-2|worktree": { p50: D, p95: D }, "fts-records-prepared-2|worktree": { p50: W, p95: W }, "fts-records-prepare-each|worktree": { p50: E, p95: E } }));
    const g = gc(cells({ "fts-records-prepare-each|worktree": { bytes: 40_960 } }));
    const result = ftsBudget(t, g).breakEven;
    expect(result).toMatchObject({ D, W, E, P: E - W, reuse: Math.ceil((E - W) / (D - W)), prepareEachKib: 40, missing: [] });
    expect(result.reuse).toBe(4);
    expect(result.formula).toContain("ceil(P / (D - W))");
  });

  it("reports the break-even as not demonstrated when the warm prepared cell is not faster", () => {
    const t = timing(cells({ "fts-records-2|worktree": { p50: 0.25, p95: 0.25 }, "fts-records-prepared-2|worktree": { p50: 0.25, p95: 0.25 } }));
    expect(ftsBudget(t, gc(cells())).breakEven.reuse).toBe("not demonstrated");
  });

  it("leaves the break-even count missing for differing trial counts or a preparation cost that is not positive", () => {
    const uneven = ftsBudget(timing(cells({ "fts-records-prepare-each|worktree": { trials: 6 } })), gc(cells())).breakEven;
    expect(uneven.reuse).toBeUndefined();
    expect(uneven.missing.join("\n")).toMatch(/D, W and E have 5, 5, 6 trials/);
    const cheap = ftsBudget(timing(cells({ "fts-records-prepare-each|worktree": { p50: 0.2, p95: 0.2 } })), gc(cells())).breakEven;
    expect(cheap.reuse).toBeUndefined();
    expect(cheap.P).toBeLessThan(0);
    expect(cheap.missing.join("\n")).toMatch(/P = E - W is not positive/);
  });

  it("refuses the break-even without the prepare-each cell or with its cells from different runs", () => {
    const result = ftsBudget(timing(withoutKey("fts-records-prepare-each|worktree")), gc(cells())).breakEven;
    expect(result.reuse).toBeUndefined();
    expect(result.missing).toContain("fts-records-prepare-each/worktree: no timing cell");
    const apart = timing(cells());
    apart.reMeasured = [
      { run: "again", createdAt: "2026-12-16T00:00:00.000Z", reason: "test", fixtures: ["fts-records-prepare-each"], scales: ["small"], trials: TRIALS, samplesPerTrial: SAMPLES, variants: variants(), harnessSha256: "h", goRuntime: ENVIRONMENT.goRuntime },
    ] as NonNullable<Results["reMeasured"]>;
    expect(ftsBudget(apart, gc(cells())).breakEven.missing.join("\n")).toMatch(/measured in different runs/);
  });
});

function withoutKey(key: string): Record<string, Spec> {
  const all = cells();
  delete all[key];
  return all;
}
