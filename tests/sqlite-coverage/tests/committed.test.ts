import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkCoverage } from "../src/check.js";
import { loadCoverage, type CoverageData } from "../src/load.js";

type TestsField = { compile: string[]; type: string[]; runtime: string[] };

/** The tests field of every status.json entry as committed (DEC-025). */
function committedTests(): Record<string, TestsField | undefined> {
  const status = JSON.parse(readFileSync(new URL("../status.json", import.meta.url), "utf8")) as Record<string, { tests?: TestsField }>;
  return Object.fromEntries(Object.entries(status).map(([id, entry]) => [id, entry.tests]));
}

/** IDs whose persisted tests field differs from the files the tag scan finds, or is present without tags. */
function testsFieldDrift(tags: CoverageData["tags"], tests: Record<string, TestsField | undefined>): string[] {
  return Object.keys(tests).filter((id) => {
    const scanned = tags[id];
    const expected = scanned === undefined ? undefined : { compile: [...(scanned.compile ?? [])].sort(), type: [...(scanned.type ?? [])].sort(), runtime: [...(scanned.runtime ?? [])].sort() };
    return JSON.stringify(tests[id]) !== JSON.stringify(expected);
  });
}

/** The rows of the README tables of IDs outside the required list: the ID and the backticked cells after it. */
function readmeRows(): string[][] {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  return [...readme.matchAll(/^\| `([^`]+)` \|([^\n]*)\|$/gm)].map((match) => [match[1] ?? "", ...[...(match[2] ?? "").matchAll(/`([^`]+)`/g)].map((cell) => cell[1] ?? "")]);
}

describe("committed CAP-01 coverage data", () => {
  it("passes every coverage check with the required-ID gate on", () => {
    expect(checkCoverage(loadCoverage(), { requiredGate: true })).toEqual([]);
  });

  it("records in the tests field of status.json exactly the files whose titles carry each ID's [cov:<ID>] tag", () => {
    const data = loadCoverage();
    const tests = committedTests();
    expect(Object.keys(tests).sort()).toEqual(Object.keys(data.status).sort());
    expect(testsFieldDrift(data.tags, tests)).toEqual([]);
    const tagged = Object.keys(data.tags).find((id) => (data.tags[id]?.compile?.length ?? 0) > 0) ?? "";
    const named = tests[tagged];
    expect(named).toBeDefined();
    const drifted = { ...tests, [tagged]: { ...(named as TestsField), compile: [...(named as TestsField).compile, "untagged.test.ts"].sort() } };
    expect(testsFieldDrift(data.tags, drifted)).toEqual([tagged]);
    const untagged = Object.keys(tests).find((id) => data.tags[id] === undefined) ?? "";
    expect(testsFieldDrift(data.tags, { ...tests, [untagged]: { compile: [], type: [], runtime: [] } })).toEqual([untagged]);
  });

  it("keeps every ID the README lists outside the required list in the manifest, the baseline and REPORT.md with its own status, paired with a passing required ID", () => {
    const data = loadCoverage();
    const manifest = new Set(data.manifest.map((entry) => entry.id));
    const rows = readmeRows();
    const unpaired = ["syntax.expr.not-match", "pragma.schema_version.set", "pragma.writable_schema.set"];
    expect(rows.map(([id]) => id)).toEqual(expect.arrayContaining(unpaired));
    for (const [id = "", carrier = ""] of rows) {
      expect(manifest.has(id)).toBe(true);
      expect(data.baseline).toContain(id);
      expect(data.required).not.toContain(id);
      expect(["missing", "unresolved"]).toContain(data.status[id]?.runtimes.darwin_arm64.status);
      expect(data.report).toContain(`| ${id} |`);
      if (unpaired.includes(id)) continue;
      expect(data.required).toContain(carrier);
      expect(["supported", "restricted"]).toContain(data.status[carrier]?.runtimes.darwin_arm64.status);
    }
  });
});
