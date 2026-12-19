import { describe, expect, it } from "vitest";
import { checkCoverage, engineCause, statusGaps, type CoverageIssue } from "../src/check.js";
import { loadCoverage, type CoverageData, type ManifestEntry } from "../src/load.js";
import { renderReport } from "../src/report.js";

const committed = loadCoverage();
const copy = (): CoverageData => structuredClone(committed);

function entry(data: CoverageData, id: string): ManifestEntry {
  const found = data.manifest.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no manifest entry ${id}`);
  return found;
}

/** Issues about one subject; the report is regenerated first so a mutation is not only seen as a stale report. */
function issuesAbout(data: CoverageData, subject: string): CoverageIssue[] {
  data.report = renderReport(data);
  return checkCoverage(data).filter((issue) => issue.subject === subject);
}

/**
 * The fixture of the mutation tests: the first function ID without [cov:] tags that is not supported and has an ok probe
 * in both darwin records (like the required-ID gate test, DEC-027), so units can raise any status with evidence.
 */
const FIXTURE = (() => {
  const found = committed.manifest.find(
    (candidate) =>
      candidate.id.startsWith("fn.") &&
      committed.tags[candidate.id] === undefined &&
      committed.status[candidate.id]?.runtimes.darwin_arm64.status !== "supported" &&
      committed.runtimes.darwin_arm64?.probes[candidate.id]?.ok === true &&
      committed.runtimes.darwin_amd64?.probes[candidate.id]?.ok === true,
  );
  if (found === undefined) throw new Error("no untagged, unsupported function ID with ok probes left for the mutation tests");
  return found.id;
})();

function withFullEvidence(data: CoverageData, id: string): void {
  data.status[id] = {
    dsl: `fn.${entry(data, id).name ?? "fixture"}()`,
    runtimes: { darwin_arm64: { status: "supported" }, darwin_amd64: { status: "supported" } },
  };
  data.tags[id] = { compile: ["sql-functions.test.ts"], type: ["sql-functions-types.test.ts"], runtime: ["sql-functions.spec.ts"] };
}

describe("checkCoverage on mutated copies of the committed data", () => {
  it("names a manifest ID removed while status.json and probes.json still reference it", () => {
    const data = copy();
    data.manifest = data.manifest.filter((candidate) => candidate.id !== "syntax.vacuum-stmt.into");
    const messages = issuesAbout(data, "syntax.vacuum-stmt.into").map((issue) => issue.message);
    expect(messages).toContain("baseline ID syntax.vacuum-stmt.into is missing from the manifest");
    expect(messages).toContain("status.json references unknown ID syntax.vacuum-stmt.into");
    expect(messages).toContain("probes.json has a probe of unknown ID syntax.vacuum-stmt.into");
  });

  it("names a syntax diagram of sources/ without a manifest ID", () => {
    const data = copy();
    data.sources.diagrams.push("pq-new-diagram");
    expect(issuesAbout(data, "pq-new-diagram")).toEqual([{ subject: "pq-new-diagram", message: "syntax diagram pq-new-diagram has no manifest ID" }]);
  });

  it("names a runtime function and argument count without a manifest ID", () => {
    const data = copy();
    data.runtimes.darwin_arm64?.functions.push({ name: "pq_new_fn", narg: 1, type: "s" });
    expect(issuesAbout(data, "fn.pq_new_fn/1")).toEqual([
      { subject: "fn.pq_new_fn/1", message: "darwin_arm64 lists function pq_new_fn/1 without manifest ID fn.pq_new_fn/1" },
    ]);
  });

  it("names a runtime pragma_* module whose pragma has no manifest ID even when module.pragma exists", () => {
    const data = copy();
    data.runtimes.darwin_arm64?.modules.push("pragma_pq_new_pragma");
    expect(issuesAbout(data, "pragma.pq_new_pragma.table")).toEqual([
      { subject: "pragma.pq_new_pragma.table", message: "darwin_arm64 lists module pragma_pq_new_pragma without manifest ID pragma.pq_new_pragma.table" },
    ]);
  });

  it("names a runtime pragma_* module whose pragma has only a set ID, not the table-valued form", () => {
    const data = copy();
    data.manifest = data.manifest.filter((candidate) => candidate.id !== "pragma.writable_schema.table");
    expect(issuesAbout(data, "pragma.writable_schema.table")).toContainEqual({
      subject: "pragma.writable_schema.table",
      message: "darwin_arm64 lists module pragma_writable_schema without manifest ID pragma.writable_schema.table",
    });
  });

  it("names a documented variant sharing a name and argument count that has no manifest ID of its own", () => {
    const data = copy();
    const id = "fn.datetime/-1.mod-end-of-month";
    data.manifest = data.manifest.filter((candidate) => candidate.id !== id);
    delete data.status[id];
    data.probes = data.probes.filter((probe) => probe.id !== id);
    expect(issuesAbout(data, id).map((issue) => issue.message)).toContain(
      "documented option date-time modifier 'end of month' has no manifest ID fn.datetime/-1.mod-end-of-month",
    );
  });

  it("names a supported status without DSL, tests or probe evidence", () => {
    const data = copy();
    data.status[FIXTURE] = { dsl: null, runtimes: { darwin_arm64: { status: "supported" }, darwin_amd64: { status: "unresolved" } } };
    expect(issuesAbout(data, FIXTURE).map((issue) => issue.message)).toEqual([
      `${FIXTURE} is supported on darwin_arm64 but no DSL entry`,
      `${FIXTURE} is supported on darwin_arm64 but no [cov:${FIXTURE}] compile test`,
      `${FIXTURE} is supported on darwin_arm64 but no [cov:${FIXTURE}] type test`,
      `${FIXTURE} is supported on darwin_arm64 but no [cov:${FIXTURE}] runtime test`,
    ]);
  });

  it("rejects supported on a platform whose record has no ok probe of that ID even when the other platform's record has one", () => {
    const data = copy();
    withFullEvidence(data, FIXTURE);
    const amd64 = data.runtimes.darwin_amd64;
    if (amd64 === undefined) throw new Error("no darwin_amd64 record");
    amd64.probes[FIXTURE] = { path: "newQuery", ok: false, error: "mutated" };
    expect(issuesAbout(data, FIXTURE).map((issue) => issue.message)).toEqual([
      `${FIXTURE} is supported on darwin_amd64 but no recorded DSL execution on darwin_amd64; a standalone probe is not a DSL integration test`,
      `${FIXTURE} is supported on darwin_amd64 but the darwin_amd64 record has no ok probe of ${FIXTURE}`,
    ]);
  });

  it("does not equate an amd64 probe plus global test tags with amd64 DSL execution", () => {
    const data = copy();
    withFullEvidence(data, FIXTURE);
    expect(issuesAbout(data, FIXTURE).map((issue) => issue.message)).toEqual([
      `${FIXTURE} is supported on darwin_amd64 but no recorded DSL execution on darwin_amd64; a standalone probe is not a DSL integration test`,
    ]);
    data.status[FIXTURE]!.runtimes.darwin_amd64 = { status: "compile-only" };
    expect(issuesAbout(data, FIXTURE)).toEqual([]);
  });

  it("retains amd64 restrictions without counting an unverified DSL execution", () => {
    const data = copy();
    withFullEvidence(data, FIXTURE);
    const restricted = { status: "restricted", reason: "fixture limitation", supportedPath: "fixture", syntax: "pass", execution: "pass" } as const;
    const item = data.status[FIXTURE]!;
    item.runtimes.darwin_amd64 = restricted;
    expect(issuesAbout(data, FIXTURE).map((issue) => issue.message)).toEqual([
      `${FIXTURE} is restricted on darwin_amd64 but no recorded DSL execution on darwin_amd64; a standalone probe is not a DSL integration test`,
    ]);
    item.runtimes.darwin_amd64 = { ...restricted, execution: "unverified" };
    expect(issuesAbout(data, FIXTURE)).toEqual([]);
  });

  it("never counts the sql tag or a raw node as the DSL entry", () => {
    const data = copy();
    withFullEvidence(data, FIXTURE);
    const status = data.status[FIXTURE];
    if (status === undefined) throw new Error("no status");
    status.dsl = "sql`f(${x})`";
    expect(issuesAbout(data, FIXTURE).map((issue) => issue.message)).toContain(
      `${FIXTURE} is supported on darwin_arm64 but DSL entry sql\`f(\${x})\` is the sql tag or a raw node`,
    );
  });

  it("names a baseline ID dropped from the manifest together with its status and probe", () => {
    const data = copy();
    const id = "syntax.comment-syntax.block";
    data.manifest = data.manifest.filter((candidate) => candidate.id !== id);
    delete data.status[id];
    data.probes = data.probes.filter((probe) => probe.id !== id);
    expect(issuesAbout(data, id)).toEqual([{ subject: id, message: `baseline ID ${id} is missing from the manifest` }]);
  });

  it("names a stale REPORT.md", () => {
    const data = copy();
    data.status[FIXTURE] = { dsl: null, runtimes: { darwin_arm64: { status: "missing" }, darwin_amd64: { status: "unresolved" } } };
    expect(checkCoverage(data).filter((issue) => issue.subject === "REPORT.md")).toHaveLength(1);
  });

  it("fails goal-named required IDs that are not supported, restricted or runtime-unavailable on darwin_arm64 when the gate is on", () => {
    const data = copy();
    const required = data.required[0];
    const status = required === undefined ? undefined : data.status[required];
    if (required === undefined || status === undefined) throw new Error("no required ID with a status");
    status.runtimes.darwin_arm64 = { status: "unresolved" };
    data.report = renderReport(data);
    expect(checkCoverage(data, { requiredGate: true }).filter((issue) => issue.subject === required)).toEqual([
      { subject: required, message: `required ID ${required} is unresolved on darwin_arm64` },
    ]);
  });
});

describe("status rules against the committed runtime records", () => {
  const record = committed.runtimes.darwin_arm64;
  if (record === undefined) throw new Error("no darwin_arm64 record");

  it("justifies runtime-unavailable only by a failing newQuery probe with an engine-level cause in the same record", () => {
    expect(engineCause(entry(committed, "fn.regexp/2"), record)).toBe("regexp/2 is absent from pragma_function_list");
    expect(engineCause(entry(committed, "syntax.update-stmt-limited.limit"), record)).toBe(
      "compile option ENABLE_UPDATE_DELETE_LIMIT is absent from compile_options",
    );
    expect(engineCause(entry(committed, "fn.datetime/-1.mod-end-of-month"), record)).toBe("sqlite_version 3.53.4 is below 3.54.0");
    expect(statusGaps(committed, entry(committed, "fn.regexp/2"), null, "darwin_arm64", { status: "runtime-unavailable" })).toEqual([]);
    expect(statusGaps(committed, entry(committed, FIXTURE), null, "darwin_arm64", { status: "runtime-unavailable" })).toEqual([
      `the darwin_arm64 record has no probe of ${FIXTURE} failing through app.db().newQuery()`,
    ]);
  });

  it("leaves a failing probe without an engine-level cause unprovable as runtime-unavailable", () => {
    expect(statusGaps(committed, entry(committed, "syntax.begin-stmt.begin"), null, "darwin_arm64", { status: "runtime-unavailable" })).toEqual([
      "the darwin_arm64 record shows no engine-level cause for syntax.begin-stmt.begin",
    ]);
  });

  it("requires a reason, a supported path and both results for restricted", () => {
    expect(statusGaps(committed, entry(committed, "syntax.begin-stmt.begin"), null, "darwin_arm64", { status: "restricted" })).toEqual([
      "restricted without a reason",
      "restricted without a supported path",
      "restricted without both syntax and execution results",
    ]);
  });

  it("does not take an ok probe of a pragma absent from the runtime's pragma list as support", () => {
    const data = copy();
    data.tags["pragma.stats.read"] = { compile: ["a.test.ts"], type: ["a-types.test.ts"], runtime: ["a.spec.ts"] };
    expect(statusGaps(data, entry(data, "pragma.stats.read"), "pragma.stats", "darwin_arm64", { status: "supported" })).toEqual([
      "pragma stats is absent from the darwin_arm64 pragma list",
    ]);
  });
});

describe("renderReport", () => {
  it("lists all four runtimes and shows the linux runtimes as unresolved without execution evidence", () => {
    const report = renderReport(committed);
    const total = committed.manifest.length;
    for (const runtime of ["darwin_arm64", "darwin_amd64"]) expect(report).toContain(`| ${runtime} | pocketbase-0.40.6-${runtime}.json | 3.53.4 | ${total} |`);
    for (const runtime of ["linux_amd64", "linux_arm64"]) {
      expect(report).toContain(`| ${runtime} | none: no execution evidence | - | ${total} | 0 | 0 | 0 | 0 | 0 | ${total} | ${total} |`);
    }
    expect(report).toContain(`all ${total} IDs are unresolved there, with no execution evidence and no support claimed.`);
  });

  it("subtracts proven runtime-unavailable IDs from the denominator and prints 100% only when every denominator ID is supported", () => {
    const data = copy();
    data.manifest = [entry(data, FIXTURE), entry(data, "fn.regexp/2")];
    data.status = {};
    withFullEvidence(data, FIXTURE);
    data.status[FIXTURE]!.runtimes.darwin_amd64 = { status: "compile-only" };
    data.status["fn.regexp/2"] = { dsl: null, runtimes: { darwin_arm64: { status: "runtime-unavailable" }, darwin_amd64: { status: "unresolved" } } };
    const report = renderReport(data);
    expect(report).toContain("| darwin_arm64 | pocketbase-0.40.6-darwin_arm64.json | 3.53.4 | 2 | 1 | 0 | 0 | 1 | 0 | 0 | 1 | 1/1 (100.0%) | 1/1 (100.0%) | yes (100%) |");
    expect(report).toContain("| darwin_amd64 | pocketbase-0.40.6-darwin_amd64.json | 3.53.4 | 2 | 0 | 1 | 0 | 0 | 0 | 1 | 2 | 1/2 (50.0%) | 0/2 (0.0%) | no |");
    expect(report).toContain("| fn.regexp/2 | runtime-unavailable | unresolved |");
  });
});
