import { diffItems } from "./extract.js";
import { AREAS, CATEGORIES, EXCLUSIONS, RUNTIMES, STATUSES, type Evidence, type MatrixData, type MatrixEntry } from "./load.js";
import { renderReport } from "./report.js";
import { testRef, type TestCase } from "./tests-scan.js";

export interface MatrixIssue {
  /** The matrix ID or file the issue is about. */
  subject: string;
  message: string;
}

const ID = new RegExp(`^(?:${AREAS.join("|")})\\.[A-Za-z0-9_$.#-]+$`);

/** A raw string or the filter or sql tag never counts as a DSL entry. */
export function isRawDsl(dsl: string): boolean {
  return /^(?:(?:filter|sql)\b(?!\.)|["'`])/.test(dsl.trim());
}

/** The type and behavior evidence of an ID: the files whose test titles carry its tag. */
export function taggedEvidence(tests: readonly TestCase[], id: string): Pick<Evidence, "type" | "behavior"> {
  const tagged = tests.filter((test) => test.ids.includes(id));
  const files = (kinds: readonly TestCase["kind"][]) => [...new Set(tagged.filter(({ kind }) => kinds.includes(kind)).map(({ file }) => file))].sort();
  return { type: files(["type"]), behavior: files(["unit", "lint", "runtime"]) };
}

/** The reasons the entry does not justify its status (empty when it does). */
export function statusGaps(data: MatrixData, entry: MatrixEntry): string[] {
  const reason = entry.reason ? [] : ["no reason"];
  switch (entry.status) {
    case "SUPPORTED_VERIFIED": {
      const kinds = new Set(data.tests.filter((test) => test.ids.includes(entry.id)).map(({ kind }) => kind));
      const lintOnly = entry.runtimes.every((runtime) => runtime === "lint");
      const required: TestCase["kind"][] = lintOnly ? ["lint"] : ["type", "unit", "runtime"];
      return [
        ...(entry.dsl === null ? ["no DSL entry"] : isRawDsl(entry.dsl) ? [`DSL entry ${entry.dsl} is a raw string or the filter or sql tag`] : []),
        ...required.filter((kind) => !kinds.has(kind)).map((kind) => `no [api:${entry.id}] ${kind} test`),
        ...(entry.executes && entry.evidence.performance.length === 0 ? ["no call-count test"] : []),
        ...(entry.id.includes(".refused-") && !entry.nativeError ? ["no native error"] : []),
      ];
    }
    case "PARTIAL":
    case "UNVERIFIED":
      return [...(entry.dsl === null ? ["no DSL entry"] : []), ...reason];
    case "MISSING":
      return [...(entry.dsl === null ? [] : [`DSL entry ${entry.dsl}`]), ...reason];
    case "OUT_OF_SCOPE":
      return entry.exclusion !== undefined && EXCLUSIONS.includes(entry.exclusion) ? [] : ["no exclusion of the goal"];
  }
}

function formIssues(entry: MatrixEntry): string[] {
  return [
    ...(ID.test(entry.id) ? [] : ["has no known area prefix"]),
    ...(entry.category in CATEGORIES ? [] : [`has the unknown category ${entry.category}`]),
    ...(entry.runtimes.length > 0 && entry.runtimes.every((runtime) => RUNTIMES.includes(runtime)) ? [] : ["has no valid runtime list"]),
    ...(entry.basis && entry.versions.length > 0 ? [] : ["has no basis or version"]),
    ...(STATUSES.includes(entry.status) ? [] : [`has the unknown status ${entry.status}`]),
  ];
}

export function checkMatrix(data: MatrixData, options?: { completionGate?: boolean }): MatrixIssue[] {
  const issues: MatrixIssue[] = [];
  const issue = (subject: string, message: string) => issues.push({ subject, message });

  const byId = new Map<string, MatrixEntry>();
  for (const entry of data.matrix) {
    if (byId.has(entry.id)) issue(entry.id, `duplicate matrix ID ${entry.id}`);
    byId.set(entry.id, entry);
    for (const message of formIssues(entry)) issue(entry.id, `${entry.id} ${message}`);
  }

  const native = new Map<string, string>();
  for (const { id, signature } of [...data.sources.sdk, ...data.sources.jsvm]) native.set(id, signature);
  for (const item of data.sources.grammar) native.set(item.id, item.native);
  for (const [id, text] of native) {
    const entry = byId.get(id);
    if (entry === undefined) issue(id, `snapshot item ${id} has no matrix entry`);
    else if (entry.native !== text) issue(id, `${id} differs from its snapshot item: ${text}`);
  }
  for (const { id } of data.matrix) if (!native.has(id)) issue(id, `${id} names no snapshot item of sources/`);

  const decisionOf = (id: string | undefined) => data.userDecisions.find((decision) => decision.id === id);
  for (const { id, outOfScope } of data.baseline) {
    const entry = byId.get(id);
    if (entry === undefined) issue(id, `baseline ID ${id} is missing from the matrix`);
    else if (entry.status === "OUT_OF_SCOPE" && !outOfScope && decisionOf(entry.userDecision)?.scope !== "out") issue(id, `${id} left the scope without a user decision`);
  }
  // Each decision holds its entries on its own, so dropping the reference of an entry cannot undo it.
  for (const decision of data.userDecisions) {
    if (decision.scope !== "in" && decision.scope !== "out") issue(decision.id, `${decision.id} records no scope direction "in" or "out"`);
    for (const id of decision.entries) {
      const entry = byId.get(id);
      if (entry === undefined) issue(decision.id, `${decision.id} covers ${id}, which the matrix does not have`);
      else if (entry.userDecision !== decision.id) issue(id, `${id} no longer names the user decision ${decision.id}, which covers it`);
      else if (decision.scope === "in" && entry.status === "OUT_OF_SCOPE") issue(id, `${id} is OUT_OF_SCOPE, but the user decision ${decision.id} moved it into scope`);
      else if (decision.scope === "out" && entry.status !== "OUT_OF_SCOPE") issue(id, `${id} is ${entry.status}, but the user decision ${decision.id} moved it out of scope`);
    }
  }
  for (const entry of data.matrix) {
    if (entry.userDecision === undefined) continue;
    const decision = data.userDecisions.find(({ id }) => id === entry.userDecision);
    if (decision === undefined) issue(entry.id, `${entry.id} names the user decision ${entry.userDecision}, which sources/user-decisions.json does not record`);
    else if (!decision.entries.includes(entry.id)) issue(entry.id, `${entry.id} names the user decision ${decision.id}, which does not cover it`);
  }

  const { meta, installedSdk } = data;
  if (installedSdk.version !== meta.sdk.version || installedSdk.integrity !== meta.sdk.integrity) {
    issue("sources/meta.json", `the locked SDK is ${installedSdk.version} ${installedSdk.integrity}, the snapshot ${meta.sdk.version} ${meta.sdk.integrity}`);
  }
  for (const { id, difference } of diffItems(data.sources.sdk, installedSdk.items)) issue(id, `SDK snapshot differs from the installed declarations: ${id} ${difference}`);

  const tests = new Map(data.tests.map((test) => [testRef(test), test]));
  for (const test of data.tests) {
    for (const id of test.ids) if (!byId.has(id)) issue(id, `${testRef(test)} is tagged with the unknown ID ${id}`);
  }
  for (const entry of data.matrix) {
    const tagged = taggedEvidence(data.tests, entry.id);
    const recorded = { type: entry.evidence.type, behavior: entry.evidence.behavior };
    if (JSON.stringify(recorded) !== JSON.stringify(tagged)) issue(entry.id, `the evidence of ${entry.id} differs from its tagged tests; run npm run report -w tests/data-api-coverage`);
    for (const ref of entry.evidence.performance) {
      const test = tests.get(ref);
      if (test?.ids.includes(entry.id) !== true) issue(entry.id, `${entry.id} names the call-count test ${ref}, which does not exist with its tag`);
      else if (test.kind !== "runtime" && test.kind !== "performance") issue(entry.id, `${entry.id} names the call-count test ${ref}, which is a ${test.kind} test and counts no real requests`);
    }
    for (const ref of entry.relatedTests ?? []) if (!tests.has(ref)) issue(entry.id, `${entry.id} names the missing test ${ref}`);
    for (const gap of statusGaps(data, entry)) issue(entry.id, `${entry.id} is ${entry.status} with ${gap}`);
    if (options?.completionGate && entry.status !== "SUPPORTED_VERIFIED" && entry.status !== "OUT_OF_SCOPE") {
      issue(entry.id, `${entry.id} is ${entry.status}: ${entry.reason ?? "no reason"}`);
    }
  }

  if (data.report !== renderReport(data)) issue("REPORT.md", "REPORT.md differs from the regenerated report; run npm run report -w tests/data-api-coverage");
  return issues;
}
