import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decideSelect, judgeSelect, postD1Report, selectCandidateReport, selectReport, type Metric, type SelectDecision, type SelectInput } from "../src/candidate.js";
import type { GcRecord, GcSample } from "../src/gc.js";
import { perfRoot } from "../src/harness.js";
import type { Results } from "../src/results.js";

const SOURCES: Record<string, string> = { before: "a", baseline: "b", worktree: "b" };
/** Identity fields as a run records them; sources names the variants that differ from SOURCES. */
const measuredWith = (sources: Record<string, string> = {}) => ({
  variants: Object.entries({ ...SOURCES, ...sources }).map(([name, sourceSha256]) => ({ name, kind: "pb-query" as const, source: "worktree", commit: "c", sourceSha256, bundleBytes: 1 })),
  harnessSha256: "h",
  pocketbase: "0.40.6",
  node: "v24",
  os: "os",
  goRuntime: "GOGC=100",
});

/** A run whose trials hold the given p50 per fixture and variant (ms); the individual p95 is ten times the p50. */
function run(cells: Record<string, Record<string, number[]>>, identity: object = {}): Results {
  return {
    environment: { ...measuredWith(), cpu: { model: "cpu", cores: 1 }, scales: { small: { items: 1_000, owners: 100 } }, ...identity },
    protocol: { version: 2, samplesPerTrial: 200, sampleTargetMs: 5, warmupMs: 200, singlesPerTrial: 200, httpRequestsPerTrial: 50 },
    cells: Object.entries(cells).flatMap(([fixture, variants]) =>
      Object.entries(variants).map(([variant, p50s]) => ({
        scale: "small",
        fixture,
        variant,
        status: "ok",
        trials: p50s.map((p50) => ({ batch: 2, elapsedMs: [p50 * 2], p50Ms: p50, p95Ms: p50, singleUs: [p50 * 10_000] })),
      })),
    ),
  } as unknown as Results;
}

const ones = (count: number) => Array.from({ length: count }, () => 1);
/** Paired trials against a before of 1 ms. */
const against = (after: number[]) => ({ before: ones(after.length), worktree: after });
/** Identical sources differ by at most 2 % in pk and 3 % in views-2 and detail. */
const baseline = run({
  pk: { baseline: ones(5), worktree: [1.01, 0.98, 1, 1.02, 0.99] },
  "views-2": { baseline: ones(5), worktree: [1.03, 0.99, 1, 1.01, 0.98] },
  detail: { baseline: ones(5), worktree: [1.01, 0.97, 1, 1.01, 0.99] },
});
const decide = (input: Partial<SelectInput> & Pick<SelectInput, "run">) => decideSelect({ targets: ["views-2"], metric: "p50", baseline, ...input });

const report = (result: SelectDecision) => selectReport("select-x", { decision: result.decision, passed: result.decision === "adopted" ? ["p50"] : [], metrics: { p50: result } });

const SAME_BYTES = { baseline: [300, 300, 300, 300, 300], worktree: [301, 299, 300, 300, 302] };
/** A GC record of one fixture, measured at the default GOGC unless stated otherwise. */
const gcRecord = (variants: Record<string, number[]>, label = "measured", gogc = "100", fixture = "views-2", identity: object = {}) =>
  ({
    ...measuredWith(),
    cpu: "cpu",
    scale: "small",
    ...identity,
    name: "gc",
    gogc,
    diagnosisOnly: gogc !== "100",
    cells: Object.entries(variants).map(([variant, bytes]) => ({
      fixture,
      variant,
      status: "ok",
      trials: bytes.map((value) => ({ bytesPerOperation: { value, label } }) as GcSample),
      bytesPerOperation: { value: bytes[0], label },
    })),
  }) as unknown as GcRecord;

const CLEAR = [0.9, 0.89, 0.91, 0.9, 0.9];

describe("decideSelect", () => {
  it("adopts a clear gain without a slower fixture", () => {
    const result = decide({ run: run({ "views-2": against(CLEAR), pk: against([1.01, 1, 0.99, 1.01, 1]) }) });
    expect(result).toMatchObject({ decision: "adopted", needTrials: [], needRerun: [], regressions: [] });
    const [target, other] = result.effects;
    expect(target).toMatchObject({ fixture: "views-2", targeted: true, trials: 5, improved: 1 });
    expect(target?.median).toBeCloseTo(-0.1);
    expect(target?.identical).toBeCloseTo(0.03);
    expect(other).toMatchObject({ fixture: "pk", targeted: false });
    expect(report(result).at(-1)).toBe("Decision: adopted (p50).");
  });

  it("asks for 10 trials when the gain is close to the variation, and rejects a gain inside the identical-source difference", () => {
    const small = [0.98, 0.981, 0.979, 0.98, 0.98];
    const pending = decide({ run: run({ "views-2": against(small) }) });
    expect(pending).toMatchObject({ decision: "pending", needTrials: ["views-2"] });
    expect(report(pending).join("\n")).toContain("--name select-x.more --fixtures views-2 ");
    expect(decide({ run: run({ "views-2": against(small) }), more: run({ "views-2": against(small) }) })).toMatchObject({ decision: "not adopted", needTrials: [] });
  });

  it("asks for 10 trials when the gain is smaller than the range of its own trials", () => {
    const wide = [0.9, 0.95, 0.8, 0.97, 0.93];
    expect(decide({ run: run({ "views-2": against(wide) }) })).toMatchObject({ decision: "pending", needTrials: ["views-2"] });
    expect(decide({ run: run({ "views-2": against(wide) }), more: run({ "views-2": against(wide) }) })).toMatchObject({ decision: "adopted" });
  });

  it("rejects a gain that fewer than 80 percent of the trials show", () => {
    const uneven = [0.9, 0.9, 0.9, 1.01, 1.02];
    const result = decide({ run: run({ "views-2": against(uneven) }), more: run({ "views-2": against(uneven) }) });
    expect(result.decision).toBe("not adopted");
    expect(result.reason).toContain("fewer than 80.0 %");
  });

  it("counts a slowdown of another fixture only when a rerun repeats it", () => {
    const slower = run({ "views-2": against(CLEAR), detail: against([1.05, 1.06, 1.05, 1.04, 1.05]) });
    const pending = decide({ run: slower });
    expect(pending).toMatchObject({ decision: "pending", needRerun: ["detail"] });
    expect(report(pending).join("\n")).toContain("--name select-x.rerun --fixtures detail ");
    expect(decide({ run: slower, rerun: run({ detail: against([1.05, 1.04, 1.06, 1.05, 1.05]) }) })).toMatchObject({ decision: "not adopted", regressions: ["detail"] });
    expect(decide({ run: slower, rerun: run({ detail: against([1, 1.01, 0.99, 1, 1.01]) }) })).toMatchObject({ decision: "adopted", regressions: [] });
  });

  it("reads the individual p95 for that metric and needs at least 5 paired trials", () => {
    expect(decide({ metric: "p95", run: run({ "views-2": against(CLEAR) }) })).toMatchObject({ decision: "adopted" });
    expect(() => decide({ run: run({ "views-2": against(CLEAR.slice(1)) }) })).toThrow(/at least 5 paired trials/);
    expect(() => decide({ targets: ["in-1"], run: run({ "views-2": against(CLEAR) }) })).toThrow(/in-1/);
  });

  it("keeps a slowdown pending until the rerun itself has at least 5 trials", () => {
    const slower = run({ "views-2": against(CLEAR), detail: against([1.3, 1.31, 1.3, 1.29, 1.3]) });
    for (const after of [[1], [1, 1, 1, 1], [1.3]]) {
      expect(decide({ run: slower, rerun: run({ detail: against(after) }) })).toMatchObject({ decision: "pending", needRerun: ["detail"], regressions: [] });
    }
    expect(decide({ run: slower, rerun: run({ detail: against(ones(5)) }) })).toMatchObject({ decision: "adopted" });
  });

  it("rejects trials that cannot be paired, in every input", () => {
    const uneven = { before: ones(4), worktree: CLEAR };
    const good = run({ "views-2": against(CLEAR) });
    const slower = run({ "views-2": against(CLEAR), detail: against([1.3, 1.31, 1.3, 1.29, 1.3]) });
    const unpaired = /4 and 5 trials cannot be paired/;
    expect(() => decide({ run: run({ "views-2": uneven }) })).toThrow(unpaired);
    expect(() => decide({ run: good, more: run({ "views-2": uneven }) })).toThrow(unpaired);
    expect(() => decide({ run: slower, rerun: run({ detail: uneven }) })).toThrow(unpaired);
    expect(() => decide({ run: good, baseline: run({ "views-2": { baseline: ones(4), worktree: ones(5) } }) })).toThrow(unpaired);
    const bytes = { before: [300, 300, 300, 300], worktree: [250, 250, 250, 250, 250] };
    expect(() => decide({ metric: "bytes", run: good, gc: gcRecord(bytes), gcBaselines: [gcRecord(SAME_BYTES)] })).toThrow(unpaired);
  });

  it("rejects invalid values and too few identical-source trials", () => {
    for (const invalid of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
      expect(() => decide({ run: run({ "views-2": against([0.9, 0.9, 0.9, 0.9, invalid]) }) })).toThrow(/positive finite value/);
    }
    expect(() => decide({ run: run({ "views-2": against(CLEAR) }), baseline: run({ "views-2": { baseline: [1], worktree: [1] } }) })).toThrow(/identical-source difference needs at least 5/);
  });

  it("reads measured bytes per operation from GC records at the default GOGC only", () => {
    // The identical sources of a fixture may be in any of the baseline records.
    const gcBaselines = [gcRecord(SAME_BYTES, "measured", "100", "pk"), gcRecord(SAME_BYTES)];
    const timing = run({ "views-2": against([1, 1, 1, 1, 1]) });
    const less = { before: [300, 300, 300, 300, 300], worktree: [250, 251, 249, 250, 250] };
    expect(decide({ metric: "bytes", run: timing, gc: gcRecord(less), gcBaselines })).toMatchObject({ decision: "adopted" });
    expect(() => decide({ metric: "bytes", run: timing, gc: gcRecord(less, "measured", "1600"), gcBaselines })).toThrow(/GOGC=1600/);
    expect(() => decide({ metric: "bytes", run: timing, gc: gcRecord(less, "estimated"), gcBaselines })).toThrow(/not measured/);
    expect(() => decide({ metric: "bytes", run: timing })).toThrow(/GC records/);
  });
});

describe("the sources behind one decision", () => {
  const slow = { "views-2": against(CLEAR), detail: against([1.3, 1.31, 1.3, 1.29, 1.3]) };
  const calm = { detail: against(ones(5)) };
  const other = measuredWith({ worktree: "c" });
  const apart = /was not measured like the candidate run/;

  it("does not let a rerun of another source, harness, environment or Go setting clear a slowdown", () => {
    expect(decide({ run: run(slow), rerun: run(calm) }).decision).toBe("adopted");
    for (const identity of [other, { harnessSha256: "i" }, { node: "v25" }, { goRuntime: "GOGC=400" }, { goRuntime: undefined }]) {
      expect(() => decide({ run: run(slow), rerun: run(calm, identity) })).toThrow(apart);
    }
    const rerun = run(calm);
    rerun.protocol.sampleTargetMs = 10;
    expect(() => decide({ run: run(slow), rerun })).toThrow(/sampleTargetMs: 5 -> 10/);
  });

  it("checks additional trials and GC records the same way", () => {
    const target = run({ "views-2": against(CLEAR) });
    expect(() => decide({ run: target, more: run({ "views-2": against(CLEAR) }, other) })).toThrow(apart);
    const less = { before: [300, 300, 300, 300, 300], worktree: [250, 251, 249, 250, 250] };
    const gc = gcRecord(less, "measured", "100", "views-2", other);
    expect(() => decide({ metric: "bytes", run: target, gc, gcBaselines: [gcRecord(SAME_BYTES)] })).toThrow(apart);
  });

  it("uses the identity of the run that re-measured a fixture", () => {
    const entry = { fixtures: ["detail"], scales: ["small"], ...other, cpu: "cpu" };
    expect(() => decide({ run: { ...run(slow), reMeasured: [entry] } as unknown as Results })).toThrow(/candidate run: detail/);
    const oneSided = { ...entry, ...measuredWith(), variants: measuredWith().variants.filter(({ name }) => name === "worktree") };
    expect(() => decide({ run: { ...run(slow), reMeasured: [oneSided] } as unknown as Results })).toThrow(/before was not re-measured together/);
  });

  it("needs a baseline of one source, from the same machine", () => {
    const cells = { "views-2": { baseline: ones(5), worktree: [1.03, 0.99, 1, 1.01, 0.98] } };
    const target = run({ "views-2": against(CLEAR) });
    expect(() => decide({ run: target, baseline: run(cells, other) })).toThrow(/not the same source/);
    expect(() => decide({ run: target, baseline: run(cells, { os: "other" }) })).toThrow(apart);
    expect(decide({ run: target, baseline: run(cells, { goRuntime: undefined, harnessSha256: undefined }) }).decision).toBe("adopted");
  });

  it("needs one source in a baseline without hashes, by commit and bundle size apart from the source path", () => {
    const cells = { "views-2": { baseline: ones(5), worktree: [1.03, 0.99, 1, 1.01, 0.98] } };
    const commit = "56b5ec93a2a69af8cb4d79eaeec79274bf6bc914";
    const legacy = (worktree: object) => ({
      variants: [
        { name: "baseline", kind: "pb-query", source: "git:56b5ec9", commit, bundleBytes: 97_197 },
        { name: "worktree", kind: "pb-query", source: "git:56b5ec9", commit, bundleBytes: 97_197, ...worktree },
      ],
      harnessSha256: undefined,
      goRuntime: undefined,
    });
    const target = run({ "views-2": against(CLEAR) });
    const judged = (worktree: object) => () => decide({ run: target, baseline: run(cells, legacy(worktree)) });
    expect(judged({})().decision).toBe("adopted");
    // The same 22 files below a path that is 45 characters shorter, as in select-baseline.json.
    expect(judged({ source: "worktree", bundleBytes: 96_207 })().decision).toBe("adopted");
    for (const other of [{ commit: "other" }, { bundleBytes: 97_198 }, { source: "worktree" }, { source: "worktree", bundleBytes: 96_208 }, { source: "worktree", bundleBytes: 98_187 }, { sourceSha256: "b" }]) {
      expect(judged(other)).toThrow(/not the same source/);
    }
    const gcBaselines = [gcRecord(SAME_BYTES, "measured", "100", "views-2", legacy({ commit: "other" }))];
    const less = { before: [300, 300, 300, 300, 300], worktree: [250, 251, 249, 250, 250] };
    expect(() => decide({ metric: "bytes", run: target, gc: gcRecord(less), gcBaselines })).toThrow(/GC baseline: views-2: baseline and worktree are not the same source/);
  });

  it("needs every record on the same scale and data size", () => {
    const target = run({ "views-2": against(CLEAR) });
    const less = { before: [300, 300, 300, 300, 300], worktree: [250, 251, 249, 250, 250] };
    const bytes = (gc: object, gcBaseline: object) => () =>
      decide({ metric: "bytes", run: target, gc: gcRecord(less, "measured", "100", "views-2", gc), gcBaselines: [gcRecord(SAME_BYTES, "measured", "100", "views-2", gcBaseline)] });
    const rows = (items: number) => ({ scaleSettings: { small: { items, owners: 100 } } });
    expect(bytes({}, {})().decision).toBe("adopted");
    expect(bytes(rows(1_000), rows(1_000))().decision).toBe("adopted");
    expect(bytes({ scale: "large" }, {})).toThrow(/GC record: views-2[^]*scale: small -> large/);
    expect(bytes({}, { scale: "large" })).toThrow(/GC baseline: views-2[^]*scale: small -> large/);
    expect(bytes(rows(2_000), {})).toThrow(/small data: items=1000 owners=100 -> items=2000 owners=100/);
    expect(bytes({}, rows(2_000))).toThrow(/GC baseline/);

    const larger = { scales: { small: { items: 2_000, owners: 100 } }, harnessSha256: "i" };
    const cells = { "views-2": { baseline: ones(5), worktree: [1.03, 0.99, 1, 1.01, 0.98] } };
    expect(() => decide({ run: target, baseline: run(cells, larger) })).toThrow(/select-baseline: views-2[^]*items=1000 owners=100 -> items=2000 owners=100/);
    const entry = { fixtures: ["views-2"], scales: ["small"], ...measuredWith(), ...rows(2_000), harnessSha256: "i" };
    expect(() => decide({ run: target, baseline: { ...run(cells), reMeasured: [entry] } as unknown as Results })).toThrow(/items=2000/);
  });

  it("compares files without hashes by commit and the bundle size over the first variant", () => {
    const legacy = (before: number, worktree: number) => ({
      variants: Object.entries({ before, worktree }).map(([name, bundleBytes]) => ({ name, kind: "pb-query", source: "worktree", commit: "c", bundleBytes })),
      harnessSha256: undefined,
      goRuntime: undefined,
    });
    expect(decide({ run: run(slow, legacy(10, 12)), rerun: run(calm, legacy(30, 32)) }).decision).toBe("adopted");
    expect(() => decide({ run: run(slow, legacy(10, 12)), rerun: run(calm, legacy(10, 13)) })).toThrow(/worktree package source: c, bundle 2 bytes over before -> c, bundle 3 bytes/);
    expect(() => decide({ run: run(slow, legacy(10, 12)), rerun: run(calm) })).toThrow(apart);
  });
});

describe("judgeSelect", () => {
  const flat = { before: [300, 300, 300, 300, 300], worktree: [300, 301, 299, 300, 300] };
  const less = { before: [300, 300, 300, 300, 300], worktree: [250, 251, 249, 250, 250] };
  const judge = (p50s: number[], bytes: Record<string, number[]>, input: Partial<SelectInput> = {}, metrics: Metric[] = ["p50", "bytes"]) => {
    const trials = { "views-2": against(p50s) };
    const timing = { run: run(trials), more: run(trials), gc: gcRecord({ before: [...bytes.before!, ...bytes.before!], worktree: [...bytes.worktree!, ...bytes.worktree!] }) };
    return judgeSelect({ targets: ["views-2"], baseline, gcBaselines: [gcRecord(SAME_BYTES)], ...timing, ...input }, metrics);
  };

  it("adopts a candidate that passes in p50 only, in bytes only or in both, and no other", () => {
    expect(judge(CLEAR, flat)).toMatchObject({ decision: "adopted", passed: ["p50"], metrics: { bytes: { decision: "not adopted" } } });
    expect(judge(ones(5), less)).toMatchObject({ decision: "adopted", passed: ["bytes"], metrics: { p50: { decision: "not adopted" } } });
    expect(judge(CLEAR, less)).toMatchObject({ decision: "adopted", passed: ["p50", "bytes"] });
    expect(judge(ones(5), flat)).toMatchObject({ decision: "not adopted", passed: [] });
  });

  it("adopts on bytes although a target is slower at p50, and names that target", () => {
    const result = judge([1.08, 1.07, 1.08, 1.09, 1.08], less);
    expect(result).toMatchObject({ decision: "adopted", passed: ["bytes"] });
    const lines = selectReport("select-x", result);
    expect(lines).toContain("Targets slower at p50 than identical sources differ: `views-2` +8.0 % (identical 3.0 %).");
    expect(lines.at(-1)).toBe("Decision: adopted (bytes).");
  });

  it("rejects under both metrics when a rerun repeats the slowdown of another fixture", () => {
    const slower = { run: run({ "views-2": against(CLEAR), detail: against([1.05, 1.06, 1.05, 1.04, 1.05]) }) };
    expect(judge(CLEAR, less, slower)).toMatchObject({ decision: "pending", passed: [] });
    const rejected = judge(CLEAR, less, { ...slower, rerun: run({ detail: against([1.05, 1.04, 1.06, 1.05, 1.05]) }) });
    expect(rejected).toMatchObject({ decision: "not adopted", passed: [], metrics: { p50: { regressions: ["detail"] }, bytes: { regressions: ["detail"] } } });
    expect(selectReport("select-x", rejected).join("\n")).toContain("`detail` +5.0 % (identical 3.0 %, repeated by the rerun)");
  });
});

const resultsMd = readFileSync(join(perfRoot, "RESULTS.md"), "utf8");

describe("the select rule on the committed files", () => {
  const ids = readdirSync(join(perfRoot, "results"))
    .map((file) => /^(select-.+?)\.json$/.exec(file)?.[1])
    .filter((id) => id !== undefined && !/\.(more|rerun)$|^select-(baseline|final)$/.test(id)) as string[];
  /** Named, not read from the directory, so a missing file fails. records-cache is left out: it was replaced while its decision was pending. */
  const recordIds = ["records-cache-2", "records-cache-3"];

  it.each([...ids, ...recordIds])("prints the recorded decision of %s", (id) => {
    const entry = resultsMd.slice(resultsMd.indexOf(`### ${id}:`)).split("\n### ")[0] as string;
    const targets = [...new Set([...entry.matchAll(/^\| (\S+) \(target\) \|/gm)].map((match) => match[1] as string))];
    expect(targets).not.toEqual([]);
    const lines = selectCandidateReport(id, targets);
    const verdict = lines.slice(lines.indexOf("") + 1);
    expect(verdict.at(-1)).toMatch(/^Decision: (adopted \(.+\)|not adopted)\.$/);
    for (const line of verdict) expect(entry).toContain(`- ${line}`);
    for (const line of lines.filter((row) => row.includes(" (target) "))) expect(entry).toContain(line);
  });
});

describe("the PERF rule against post-d1.json", () => {
  const ids = readdirSync(join(perfRoot, "results", "candidates"))
    .filter((file) => file.endsWith(".json") && !file.endsWith(".rerun.json"))
    .map((file) => file.slice(0, -".json".length));

  it.each(ids)("still prints the recorded decision of %s", (id) => {
    const entry = resultsMd.slice(resultsMd.indexOf(`### ${id}:`)).split("\n### ")[0] as string;
    const table = entry.slice(entry.indexOf("| fixture | post-D1 p50 |")).split("\n\n")[0] as string;
    const targets = table.split("\n").slice(2).map((row) => (row.split("|")[1] as string).trim());
    for (const line of postD1Report(id, targets).slice(2)) expect(entry).toContain(line);
  });
});
