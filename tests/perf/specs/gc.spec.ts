import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MEASURED_COLLECTIONS, medianFigure, mergeInto, parseGcTrace, type GcFigure, type GcRecord } from "../src/gc.js";
import { perfRoot } from "../src/harness.js";

/** Collections 28 to 39 of PocketBase 0.40.6 during 350 views-2 operations, heap 17 MB at each start and 9 MB live after it. */
const TRACE = Array.from(
  { length: 12 },
  (_, i) =>
    `gc ${28 + i} @0.${396 + i * 9}s 2%: 0.033+1.5+0.018 ms clock, 0.33+0.13/2.7/2.1+0.18 ms cpu, 17->18->9 MB, 19 MB goal, 0 MB stacks, 0 MB globals, 10 P`,
);

describe("parseGcTrace", () => {
  it("returns the collections and the bytes per operation of a captured trace", () => {
    const sample = parseGcTrace(TRACE.join("\n"), 350);
    expect(sample.collections).toBe(12);
    expect(sample.collectionsPer1000Operations).toEqual({ value: 34.286, label: "measured" });
    // 11 intervals of 8 MB, scaled to 12 collections: 96 MB over 350 operations.
    expect(sample.bytesPerOperation).toEqual({ value: Math.round((96 * 1024 * 1024) / 350), label: "measured" });
    expect(sample.heapMb).toHaveLength(12);
    expect(sample.heapMb[0]).toEqual([17, 18, 9]);
  });

  it("uses the live heap after the previous collection, not the one after the same collection", () => {
    const line = (start: number, live: number) => `gc 1 @0.1s 2%: 0+0+0 ms clock, 0+0/0/0+0 ms cpu, ${start}->${start}->${live} MB, 9 MB goal, 0 MB stacks, 0 MB globals, 10 P`;
    // (20 - 5) + (30 - 10) = 35 MB in 2 intervals, scaled to 3 collections.
    expect(parseGcTrace([line(17, 5), line(20, 10), line(30, 12)].join("\n"), 10).bytesPerOperation).toEqual({ value: 5505024, label: "estimated" });
  });

  it("marks fewer than 10 collections as estimated and gives no bytes below two", () => {
    expect(parseGcTrace(TRACE.slice(0, MEASURED_COLLECTIONS - 1).join("\n"), 100).bytesPerOperation.label).toBe("estimated");
    expect(parseGcTrace(TRACE.slice(0, MEASURED_COLLECTIONS).join("\n"), 100).bytesPerOperation.label).toBe("measured");
    expect(parseGcTrace(TRACE[0] as string, 100)).toMatchObject({ collections: 1, bytesPerOperation: { value: null, label: "estimated" } });
    expect(parseGcTrace("", 100)).toMatchObject({ collections: 0, collectionsPer1000Operations: { value: 0, label: "estimated" } });
  });

  it("ignores log lines that are not collections", () => {
    const foreign = ["2026/12/10 23:00:00 Server started at http://127.0.0.1:8090", "[0.10ms] SELECT 1", "gc forced", "scvg: 0 MB released", ""];
    expect(parseGcTrace([...foreign, ...TRACE.flatMap((line) => [line, ...foreign])].join("\n"), 350)).toEqual(parseGcTrace(TRACE.join("\n"), 350));
  });

  it("calls a median measured only when every trial is", () => {
    const figure = (value: number | null, label: GcFigure["label"]): GcFigure => ({ value, label });
    expect(medianFigure([figure(3, "measured"), figure(1, "measured"), figure(2, "measured")])).toEqual({ value: 2, label: "measured" });
    expect(medianFigure([figure(3, "measured"), figure(1, "estimated")])).toEqual({ value: 2, label: "estimated" });
    expect(medianFigure([figure(null, "estimated")])).toEqual({ value: null, label: "estimated" });
  });
});

describe("mergeInto", () => {
  const variant = (name: string, sourceSha256: string) => ({ name, kind: "pb-query", source: "worktree", commit: "c", sourceSha256, bundleBytes: 1 });
  const record = (overrides: Partial<GcRecord> = {}, collections = 10) =>
    ({
      name: "kept",
      createdAt: "2026-01-01",
      variants: [variant("before", "a"), variant("worktree", "b")],
      harnessSha256: "h",
      pocketbase: "0.40.6",
      node: "v24",
      os: "os",
      cpu: "cpu",
      goRuntime: "GOGC=100",
      scale: "small",
      operations: 4000,
      trials: 5,
      gogc: "100",
      cells: ["before", "worktree"].map((name) => ({ fixture: "pk", variant: name, status: "ok", trials: [{ collections }] })),
      ...overrides,
    }) as unknown as GcRecord;

  it("replaces cells of the same sources without a reason", () => {
    const merged = mergeInto("kept.json", record(), record({ name: "again" }, 20));
    expect(merged.name).toBe("kept");
    expect(merged.cells.map((cell) => cell.trials[0]?.collections)).toEqual([20, 20]);
    expect(merged.reMeasured).toEqual([expect.objectContaining({ run: "again", harnessSha256: "h", reason: "fixtures re-measured with the same method" })]);
    expect(merged.reMeasured?.[0]).not.toHaveProperty("differences");
  });

  it("refuses other sources unless a reason is given, and then records the differences", () => {
    const other = record({ name: "again", variants: [variant("before", "a"), variant("worktree", "c")] as GcRecord["variants"] });
    expect(() => mergeInto("kept.json", record(), other)).toThrow(/worktree package source: b -> c/);
    expect(mergeInto("kept.json", record(), other, "new renderer").reMeasured).toEqual([
      expect.objectContaining({ reason: "new renderer", variants: other.variants, differences: ["worktree package source: b -> c"] }),
    ]);
  });

  it("refuses to replace one variant of a pair, with or without a reason", () => {
    const run = record({ name: "again" });
    run.cells = run.cells.filter(({ variant: name }) => name === "worktree");
    for (const reason of [undefined, "reason"]) expect(() => mergeInto("kept.json", record(), run, reason)).toThrow(/trials are paired; missing: pk\/before/);
  });

  it("never mixes operation counts, not even with a reason", () => {
    expect(() => mergeInto("kept.json", record(), record({ operations: 10 }), "reason")).toThrow(/operations 4000, this run has 10/);
  });
});

const diagnosticsDir = join(perfRoot, "diagnostics");
const records = (existsSync(diagnosticsDir) ? readdirSync(diagnosticsDir) : [])
  .filter((file) => file.endsWith(".json"))
  .map((file) => [file, JSON.parse(readFileSync(join(diagnosticsDir, file), "utf8")) as GcRecord] as const);

describe("stored GC records", () => {
  it("include the baseline record of the select work", () => {
    expect(records.map(([file]) => file)).toContain("select-baseline.json");
  });

  it.each(records)("%s names its GOGC value, its operation count and a label per figure", (file, record) => {
    expect(`${record.name}.json`).toBe(file);
    expect(record.gogc).toMatch(/^(\d+|off)$/);
    expect(record.diagnosisOnly).toBe(record.gogc !== "100");
    expect(record.operations).toBeGreaterThan(0);
    expect(record.derivation.bytesPerOperation).not.toBe("");
    expect(record.derivation.functionProfile).toMatch(/^not done/);
    for (const cell of record.cells) {
      if (cell.status === "unsupported") continue;
      expect(cell.trials, cell.fixture).toHaveLength(record.trials);
      for (const sample of cell.trials) {
        const label = sample.collections >= MEASURED_COLLECTIONS ? "measured" : "estimated";
        expect(sample.collectionsPer1000Operations.label, cell.fixture).toBe(label);
        expect(sample.bytesPerOperation.label, cell.fixture).toBe(label);
      }
      expect(cell.collectionsPer1000Operations, cell.fixture).toEqual(medianFigure(cell.trials.map((sample) => sample.collectionsPer1000Operations)));
      expect(cell.bytesPerOperation, cell.fixture).toEqual(medianFigure(cell.trials.map((sample) => sample.bytesPerOperation)));
    }
  });
});
