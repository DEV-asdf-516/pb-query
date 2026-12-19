import {
  DSL_EXECUTION_RUNTIMES,
  PROBED_RUNTIMES,
  STATUSES,
  type CoverageData,
  type ManifestEntry,
  type ProbedRuntime,
  type RuntimeRecord,
  type RuntimeStatus,
  type TagKind,
} from "./load.js";
import { renderReport } from "./report.js";

export interface CoverageIssue {
  /** The manifest ID, diagram or file the issue is about. */
  subject: string;
  message: string;
}

const ID_PREFIX: Record<string, RegExp> = {
  syntax: /^syntax\.[a-z-]+\.[a-z0-9-]+$/,
  functions: /^fn\.[^/\s]+\/-?\d+(\.[A-Za-z0-9-]+)?$/,
  pragmas: /^pragma\.[a-z0-9_]+\.(read|set|table)$/,
  modules: /^module\.[a-z0-9_]+(\.[a-z0-9-]+)?$/,
  collations: /^collation\.[a-z0-9_]+$/,
};

/** A DSL entry point that is the sql tag or a raw node never counts as structural DSL support. */
export function isRawDsl(dsl: string): boolean {
  return dsl.trim() === "sql" || /^sql\s*`/.test(dsl.trim()) || /\braw\b/i.test(dsl);
}

function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Why the engine itself lacks the construct, as the runtime record shows it, or undefined when the record shows no such cause. */
export function engineCause(entry: ManifestEntry, record: RuntimeRecord): string | undefined {
  const option = entry.compileOption;
  if (option && !record.compileOptions.some((value) => value === option || value.startsWith(`${option}=`))) {
    return `compile option ${option} is absent from compile_options`;
  }
  if (entry.since && compareVersions(record.sqliteVersion, entry.since) < 0) {
    return `sqlite_version ${record.sqliteVersion} is below ${entry.since}`;
  }
  if (entry.name !== undefined && entry.kind !== "table" && !record.functions.some((fn) => fn.name === entry.name && fn.narg === entry.narg)) {
    return `${entry.name}/${entry.narg} is absent from pragma_function_list`;
  }
  if (entry.module !== undefined && entry.feature === undefined && !record.modules.includes(entry.module)) {
    return `module ${entry.module} is absent from pragma_module_list`;
  }
  if (entry.pragma !== undefined && !record.pragmas.includes(entry.pragma)) return `pragma ${entry.pragma} is absent from pragma_pragma_list`;
  if (entry.collation !== undefined && !record.collations.includes(entry.collation)) {
    return `collation ${entry.collation} is absent from pragma_collation_list`;
  }
  return undefined;
}

function hasTag(data: CoverageData, id: string, kind: TagKind): boolean {
  return (data.tags[id]?.[kind]?.length ?? 0) > 0;
}

/** The reasons the evidence does not justify a status of one ID on one runtime (empty when it does). */
export function statusGaps(data: CoverageData, entry: ManifestEntry, dsl: string | null, runtime: ProbedRuntime, claim: RuntimeStatus): string[] {
  const record = data.runtimes[runtime];
  const probe = record?.probes[entry.id];
  const executionGaps = () => DSL_EXECUTION_RUNTIMES.has(runtime) ? [] : [`no recorded DSL execution on ${runtime}; a standalone probe is not a DSL integration test`];
  const structuralDsl = dsl !== null && !isRawDsl(dsl);
  const syntaxGaps = () => [
    ...(structuralDsl ? [] : [dsl === null ? "no DSL entry" : `DSL entry ${dsl} is the sql tag or a raw node`]),
    ...(["compile", "type"] as const).filter((kind) => !hasTag(data, entry.id, kind)).map((kind) => `no [cov:${entry.id}] ${kind} test`),
  ];
  // An unknown pragma is a silent no-op in SQLite, so its ok probe proves nothing.
  const silentPragma = entry.pragma !== undefined && record !== undefined && !record.pragmas.includes(entry.pragma);
  switch (claim.status) {
    case "supported":
      return [
        ...syntaxGaps(),
        ...executionGaps(),
        ...(hasTag(data, entry.id, "runtime") ? [] : [`no [cov:${entry.id}] runtime test`]),
        ...(record === undefined
          ? [`no ${runtime} runtime record`]
          : probe?.ok !== true
            ? [`the ${runtime} record has no ok probe of ${entry.id}`]
            : silentPragma
              ? [`pragma ${entry.pragma} is absent from the ${runtime} pragma list`]
              : []),
      ];
    case "compile-only":
      return syntaxGaps();
    case "runtime-unavailable": {
      if (record === undefined) return [`no ${runtime} runtime record`];
      const failsOnNewQuery = probe !== undefined && ((probe.path === "newQuery" && !probe.ok) || probe.newQuery?.ok === false);
      if (!failsOnNewQuery) return [`the ${runtime} record has no probe of ${entry.id} failing through app.db().newQuery()`];
      return engineCause(entry, record) === undefined ? [`the ${runtime} record shows no engine-level cause for ${entry.id}`] : [];
    }
    case "restricted": {
      const gaps: string[] = [];
      if (!claim.reason) gaps.push("restricted without a reason");
      if (!claim.supportedPath) gaps.push("restricted without a supported path");
      if (claim.syntax === undefined || claim.execution === undefined) gaps.push("restricted without both syntax and execution results");
      if (claim.syntax === "pass") gaps.push(...syntaxGaps());
      if (claim.execution === "pass") {
        gaps.push(...executionGaps());
        if (!hasTag(data, entry.id, "runtime")) gaps.push(`no [cov:${entry.id}] runtime test`);
        if (probe?.ok !== true && probe?.newQuery?.ok !== true) gaps.push(`the ${runtime} record has no ok outcome of ${entry.id}`);
      }
      return gaps;
    }
    case "missing":
    case "unresolved":
      return [];
  }
}

export function checkCoverage(data: CoverageData, options?: { requiredGate?: boolean }): CoverageIssue[] {
  const issues: CoverageIssue[] = [];
  const issue = (subject: string, message: string) => issues.push({ subject, message });
  const byId = new Map<string, ManifestEntry>();

  for (const entry of data.manifest) {
    if (byId.has(entry.id)) issue(entry.id, `duplicate manifest ID ${entry.id}`);
    byId.set(entry.id, entry);
    if (!Object.values(ID_PREFIX).some((pattern) => pattern.test(entry.id))) issue(entry.id, `manifest ID ${entry.id} has no known area prefix`);
  }

  const diagrams = new Set(data.sources.diagrams);
  const mappedDiagrams = new Set(data.manifest.flatMap((entry) => (entry.diagram === undefined ? [] : [entry.diagram])));
  for (const diagram of data.sources.diagrams) {
    if (!mappedDiagrams.has(diagram)) issue(diagram, `syntax diagram ${diagram} has no manifest ID`);
  }
  for (const entry of data.manifest) {
    if (entry.id.startsWith("syntax.") && (entry.diagram === undefined || !diagrams.has(entry.diagram))) {
      issue(entry.id, `${entry.id} names no syntax diagram of sources/`);
    }
  }
  for (const { signature, id } of data.sources.signatures) {
    if (!byId.has(id)) issue(id, `documented signature ${signature} has no manifest ID ${id}`);
  }
  for (const { option, id } of data.sources.options) {
    if (!byId.has(id)) issue(id, `documented option ${option} has no manifest ID ${id}`);
  }

  for (const [runtime, record] of Object.entries(data.runtimes)) {
    for (const fn of record.functions) {
      const id = `fn.${fn.name}/${fn.narg}`;
      if (!byId.has(id)) issue(id, `${runtime} lists function ${fn.name}/${fn.narg} without manifest ID ${id}`);
    }
    for (const module of record.modules) {
      // A pragma_<name> eponymous module is the table-valued form of pragma <name>: it needs that form's own ID, neither the generic module.pragma ID nor a .read/.set ID of the pragma stands for it.
      if (module.toLowerCase().startsWith("pragma_")) {
        const pragma = module.slice("pragma_".length).toLowerCase();
        if (!data.manifest.some((candidate) => candidate.pragma === pragma && candidate.form === "table")) {
          issue(`pragma.${pragma}.table`, `${runtime} lists module ${module} without manifest ID pragma.${pragma}.table`);
        }
        continue;
      }
      if (!byId.has(`module.${module}`)) issue(`module.${module}`, `${runtime} lists module ${module} without manifest ID module.${module}`);
    }
    const pragmas = new Set(data.manifest.flatMap((entry) => (entry.pragma === undefined ? [] : [entry.pragma])));
    for (const pragma of record.pragmas) {
      if (!pragmas.has(pragma)) issue(`pragma.${pragma}`, `${runtime} lists pragma ${pragma} without a manifest ID`);
    }
    for (const collation of record.collations) {
      const id = `collation.${collation.toLowerCase()}`;
      if (!byId.has(id)) issue(id, `${runtime} lists collation ${collation} without manifest ID ${id}`);
    }
    for (const probe of data.probes) {
      if (record.probes[probe.id] === undefined) issue(probe.id, `the ${runtime} runtime record has no outcome of probe ${probe.id}; rerun probe:sqlite`);
    }
  }

  const probes = new Map(data.probes.map((probe) => [probe.id, probe]));
  for (const probe of data.probes) {
    const entry = byId.get(probe.id);
    if (entry === undefined) issue(probe.id, `probes.json has a probe of unknown ID ${probe.id}`);
    else if (entry.access === "none") issue(probe.id, `probes.json probes ${probe.id} whose access path class is none`);
    else if (entry.access !== probe.path) issue(probe.id, `probe of ${probe.id} runs through ${probe.path}, the manifest names ${entry.access}`);
  }
  for (const entry of data.manifest) {
    if (entry.access !== "none" && !probes.has(entry.id)) issue(entry.id, `${entry.id} has no probe in probes.json`);
  }

  for (const id of data.baseline) {
    if (!byId.has(id)) issue(id, `baseline ID ${id} is missing from the manifest`);
  }

  for (const id of Object.keys(data.status)) {
    if (!byId.has(id)) issue(id, `status.json references unknown ID ${id}`);
  }
  for (const entry of data.manifest) {
    const status = data.status[entry.id];
    if (status === undefined) {
      issue(entry.id, `status.json lacks ${entry.id}`);
      continue;
    }
    for (const runtime of PROBED_RUNTIMES) {
      const claim = status.runtimes[runtime];
      if (claim === undefined || !(STATUSES as readonly string[]).includes(claim.status)) {
        issue(entry.id, `${entry.id} has no valid ${runtime} status`);
        continue;
      }
      for (const gap of statusGaps(data, entry, status.dsl, runtime, claim)) issue(entry.id, `${entry.id} is ${claim.status} on ${runtime} but ${gap}`);
    }
  }

  for (const id of data.required) {
    if (!byId.has(id)) issue(id, `required ID ${id} is missing from the manifest`);
    else if (options?.requiredGate) {
      const status = data.status[id]?.runtimes.darwin_arm64.status;
      if (status !== "supported" && status !== "restricted" && status !== "runtime-unavailable") {
        issue(id, `required ID ${id} is ${status ?? "without status"} on darwin_arm64`);
      }
    }
  }

  if (data.report !== renderReport(data)) issue("REPORT.md", "REPORT.md differs from the regenerated report; run npm run report -w tests/sqlite-coverage");
  return issues;
}
