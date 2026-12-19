import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Runtimes with a probe record (UD-003); linux runtimes are reported without execution evidence. */
export const PROBED_RUNTIMES = ["darwin_arm64", "darwin_amd64"] as const;
export const UNPROBED_RUNTIMES = ["linux_amd64", "linux_arm64"] as const;
export type ProbedRuntime = (typeof PROBED_RUNTIMES)[number];
/** Platforms with recorded DSL integration outcomes as well as the standalone probes. */
export const DSL_EXECUTION_RUNTIMES: ReadonlySet<ProbedRuntime> = new Set(["darwin_arm64"]);

export const STATUSES = ["supported", "compile-only", "missing", "runtime-unavailable", "restricted", "unresolved"] as const;
export type Status = (typeof STATUSES)[number];

export type AccessPath = "newQuery" | "recordQuery" | "dbx" | "trigger" | "none";
export const MANIFEST_AREAS = ["syntax", "functions", "pragmas", "modules", "collations"] as const;
export type ManifestArea = (typeof MANIFEST_AREAS)[number];

export interface ManifestEntry {
  id: string;
  title: string;
  basis: string;
  since?: string;
  compileOption?: string;
  access: AccessPath;
  diagram?: string;
  topic?: string;
  name?: string;
  narg?: number;
  variant?: string;
  kind?: string;
  pragma?: string;
  form?: string;
  module?: string;
  feature?: string;
  collation?: string;
  deprecated?: boolean;
  debugOnly?: boolean;
}

export interface Probe {
  id: string;
  path: Exclude<AccessPath, "none">;
  sql: string;
  bind?: Record<string, unknown>;
  setup?: string[];
  inTransaction?: boolean;
}

export type Outcome = { ok: true } | { ok: false; error: string };
export type ProbeOutcome = Outcome & { path: string; newQuery?: Outcome; transaction?: Outcome };

export interface RuntimeRecord {
  platform: string;
  pocketbaseVersion: string;
  zipSha256: string;
  binarySha256: string;
  sqliteVersion: string;
  sourceId: string;
  compileOptions: string[];
  functions: { name: string; narg: number; type: string }[];
  modules: string[];
  pragmas: string[];
  collations: string[];
  docsReviewed: unknown;
  probes: Record<string, ProbeOutcome>;
}

export interface RuntimeStatus {
  status: Status;
  reason?: string;
  supportedPath?: string;
  syntax?: "pass" | "fail";
  execution?: "pass" | "fail" | "unverified";
}

export interface StatusEntry {
  /** The DSL entry point, or null when there is none. */
  dsl: string | null;
  runtimes: Record<ProbedRuntime, RuntimeStatus>;
}

export type TagKind = "compile" | "type" | "runtime";

export interface CoverageData {
  manifest: ManifestEntry[];
  baseline: string[];
  sources: {
    diagrams: string[];
    signatures: { page: string; signature: string; id: string }[];
    options: { page: string; option: string; id: string }[];
  };
  probes: Probe[];
  runtimes: Partial<Record<ProbedRuntime, RuntimeRecord>>;
  status: Record<string, StatusEntry>;
  required: string[];
  /** ID -> test kind -> files whose it/test titles carry [cov:<ID>]. */
  tags: Record<string, Partial<Record<TagKind, string[]>>>;
  /** The committed REPORT.md, if any. */
  report: string | undefined;
}

const defaultRoot = fileURLToPath(new URL("..", import.meta.url));

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

const TITLE = /\b(?:it|test)(?:\.\w+)*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g;
const TAG = /\[cov:([^\]\s]+)\]/g;

/** [cov:<ID>] tags in it/test titles: compile tests in packages/pb-query/tests, type tests in its *-types.test.ts, runtime tests in tests/integration/specs. */
export function scanTags(repoRoot: string): CoverageData["tags"] {
  const tags: CoverageData["tags"] = {};
  const dirs: { dir: string; kind: (file: string) => TagKind | undefined }[] = [
    {
      dir: join(repoRoot, "packages", "pb-query", "tests"),
      kind: (file) => (file.endsWith("-types.test.ts") ? "type" : file.endsWith(".test.ts") ? "compile" : undefined),
    },
    { dir: join(repoRoot, "tests", "integration", "specs"), kind: (file) => (file.endsWith(".spec.ts") ? "runtime" : undefined) },
  ];
  for (const { dir, kind } of dirs) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).sort()) {
      const tagKind = kind(file);
      if (tagKind === undefined) continue;
      const text = readFileSync(join(dir, file), "utf8");
      for (const title of text.matchAll(TITLE)) {
        for (const tag of (title[2] ?? "").matchAll(TAG)) {
          const id = tag[1] ?? "";
          const files = ((tags[id] ??= {})[tagKind] ??= []);
          if (!files.includes(file)) files.push(file);
        }
      }
    }
  }
  return tags;
}

export function loadCoverage(root: string = defaultRoot): CoverageData {
  const manifest: ManifestEntry[] = MANIFEST_AREAS.flatMap((area) => readJson<ManifestEntry[]>(join(root, "manifest", `${area}.json`)));
  const baseline = readFileSync(join(root, "manifest", "baseline-ids.txt"), "utf8").split("\n").filter((line) => line !== "");
  const runtimes: CoverageData["runtimes"] = {};
  for (const runtime of PROBED_RUNTIMES) {
    const path = join(root, "runtimes", `pocketbase-0.40.6-${runtime}.json`);
    if (existsSync(path)) runtimes[runtime] = readJson<RuntimeRecord>(path);
  }
  const reportPath = join(root, "REPORT.md");
  return {
    manifest,
    baseline,
    sources: {
      diagrams: readJson<{ diagrams: string[] }>(join(root, "sources", "syntax-diagrams.json")).diagrams,
      signatures: readJson<{ signatures: CoverageData["sources"]["signatures"] }>(join(root, "sources", "function-signatures.json")).signatures,
      options: readJson<{ options: CoverageData["sources"]["options"] }>(join(root, "sources", "function-options.json")).options,
    },
    probes: readJson<{ probes: Probe[] }>(join(root, "probes.json")).probes,
    runtimes,
    status: readJson<Record<string, StatusEntry>>(join(root, "status.json")),
    required: readJson<{ ids: string[] }>(join(root, "required-ids.json")).ids,
    tags: scanTags(join(root, "..", "..")),
    report: existsSync(reportPath) ? readFileSync(reportPath, "utf8") : undefined,
  };
}
