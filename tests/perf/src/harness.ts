import { execFile } from "node:child_process";
import { access, copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build, version as esbuildVersion, type Plugin } from "esbuild";
import { startPocketBase } from "../../integration/support/server.js";
import { hashFiles } from "./identity.js";

const execFileAsync = promisify(execFile);

export const perfRoot = fileURLToPath(new URL("..", import.meta.url));
export const repoRoot = join(perfRoot, "..", "..");
const buildRoot = join(perfRoot, ".build");

export const SCALES = {
  small: { items: 1_000, owners: 100, eventsPerItem: 5, tokens: 1_000 },
  large: { items: 20_000, owners: 2_000, eventsPerItem: 5, tokens: 20_000 },
} as const;
export type ScaleName = keyof typeof SCALES;

export const BUNDLE_SETTINGS = { bundle: true, format: "cjs", target: "es2015", platform: "neutral" } as const;

/** 0.1.0 is the release commit; the D1 and candidate snapshots are added as dir: variants under the gitignored .snapshots/. */
export const PRESETS: Record<string, string> = {
  "0.1.0": "git:ee95d33",
  worktree: "worktree",
  "vanilla-native": "vanilla",
  "vanilla-plain": "vanilla",
  /** The released 0.5.0 sources the feature_006 package-change comparison measures the candidate against. */
  "42683cc": "git:42683cc",
};

/** Everything besides the package source that decides what a run measures: drivers, scales, fixtures, hooks, seeding and how the server starts. */
const HARNESS_FILES = [
  ...["hooks", "pb_hooks", "pb_migrations", "src/harness.ts", "src/fixtures.ts", "src/perf.ts", "src/gc.ts", "src/results.ts"].map((path) => `tests/perf/${path}`),
  ...["pb_hooks", "pocketbase.json", "support/server.ts", "support/pocketbase-bin.ts"].map((path) => `tests/integration/${path}`),
];

export interface Variant {
  name: string;
  kind: "pb-query" | "vanilla";
  source: string;
  commit: string;
  dirty?: boolean;
  /** Hash of the pb-query src/ directory the bundle was built from; absent for vanilla and in records written before it existed. */
  sourceSha256?: string;
  bundleBytes: number;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function git(...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 });
  return stdout.trim();
}

/** Parses "--variants": preset names or name=git:<commit> / name=dir:<repo-relative path> / name=worktree. */
export function parseVariants(list: string): { name: string; source: string }[] {
  return list.split(",").map((item) => {
    const [name, source] = item.includes("=") ? (item.split("=", 2) as [string, string]) : [item, PRESETS[item]];
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(name)) throw new Error(`variant name ${name} must match [a-z0-9.-]`);
    if (source === undefined) throw new Error(`unknown variant ${name}; use name=git:<commit>, name=dir:<path> or a preset (${Object.keys(PRESETS).join(", ")})`);
    return { name, source };
  });
}

async function pbQuerySource(source: string): Promise<{ src: string; commit: string; dirty?: boolean }> {
  if (source === "worktree") {
    const dirty = (await git("status", "--porcelain", "--", "packages/pb-query")) !== "";
    return { src: join(repoRoot, "packages", "pb-query", "src"), commit: await git("rev-parse", "HEAD"), dirty };
  }
  if (source.startsWith("git:")) {
    const commit = await git("rev-parse", "--verify", `${source.slice(4)}^{commit}`);
    const dir = join(perfRoot, ".variants", commit);
    const src = join(dir, "packages", "pb-query", "src");
    if (!(await exists(join(src, "index.ts"))) || !(await exists(join(dir, "tsconfig.base.json")))) {
      await mkdir(dir, { recursive: true });
      await execFileAsync("sh", ["-c", `git archive ${commit} packages/pb-query tsconfig.base.json | tar -x -C "${dir}"`], { cwd: repoRoot });
    }
    return { src, commit };
  }
  if (source.startsWith("dir:")) {
    const dir = join(repoRoot, source.slice(4));
    const meta = join(dir, "SNAPSHOT.json");
    const commit = (await exists(meta)) ? String((JSON.parse(await readFile(meta, "utf8")) as { commit?: string }).commit ?? "unknown") : "unknown";
    return { src: join(dir, "src"), commit };
  }
  throw new Error(`unknown variant source ${source}`);
}

/**
 * Resolves pb-query imports to the source of one variant. A path below an entry point (pb-query/ast/sql) is an internal a
 * stage cell measures; a source without that file gets an empty module, so the hook can report the cell as unsupported.
 */
function pbQueryFrom(src: string): Plugin {
  return {
    name: "pb-query-variant",
    setup(builder) {
      builder.onResolve({ filter: /^pb-query(\/[a-z-]+)*$/ }, async (args) => {
        const [, ...rest] = args.path.split("/");
        const path = join(src, `${rest.length === 0 ? "index" : rest.join("/")}.ts`);
        if (rest.length > 1 && !(await exists(path))) return { path: args.path, namespace: "pb-query-missing" };
        return { path };
      });
      builder.onLoad({ filter: /.*/, namespace: "pb-query-missing" }, () => ({ contents: "export {};", loader: "ts" }));
    },
  };
}

async function createDbxTakesDbx(src: string): Promise<boolean> {
  const adapter = await readFile(join(src, "adapters", "jsvm", "dbx.ts"), "utf8");
  return /^export function createDbx\(app: \w+, dbx: /m.test(adapter);
}

/** A source with the native SQLite syntax builders (collate, glob, match, unaryPlus) exports collate from its SQL entry point. */
async function exportsCollate(src: string): Promise<boolean> {
  const sqlEntry = join(src, "sql.ts");
  if (!(await exists(sqlEntry))) return false;
  return /^export \{[^}]*\bcollate\b[^}]*\} from "\.\/dsl\/sql-expr\.js";/m.test(await readFile(sqlEntry, "utf8"));
}

/** A source with prepared plans exports prepareDbxExp from its JSVM entry point. */
async function exportsPrepare(src: string): Promise<boolean> {
  return /^export \{[^}]*\bprepareDbxExp\b[^}]*\} from "\.\/adapters\/jsvm\/record-sql\.js";/m.test(await readFile(join(src, "jsvm.ts"), "utf8"));
}

/** A source with the per-request Context exports createContext from its JSVM entry point. */
async function exportsContext(src: string): Promise<boolean> {
  return /^export \{[^}]*\bcreateContext\b[^}]*\} from "\.\/adapters\/jsvm\/context\.js";/m.test(await readFile(join(src, "jsvm.ts"), "utf8"));
}

/** A source with the whole JSVM data API exports createUnsafeRecords, the last of its factories, from its JSVM entry point. */
async function exportsDataApi(src: string): Promise<boolean> {
  return /^export \{[^}]*\bcreateUnsafeRecords\b[^}]*\} from "\.\/adapters\/jsvm\/unsafe\.js";/m.test(await readFile(join(src, "jsvm.ts"), "utf8"));
}

/** API-01: a source whose createRecordSql has the (app, options?) overload reads $dbx itself when no dbx is passed. */
async function recordSqlOptionalDbx(src: string): Promise<boolean> {
  const path = join(src, "adapters", "jsvm", "record-sql.ts");
  if (!(await exists(path))) return false;
  return /^export function createRecordSql\(app: \w+, options\?: /m.test(await readFile(path, "utf8"));
}

async function bundle(entry: string, outfile: string, plugins: Plugin[] = [], define: Record<string, string> = {}): Promise<number> {
  await build({ ...BUNDLE_SETTINGS, entryPoints: [join(perfRoot, "hooks", entry)], outfile, logLevel: "warning", plugins, define });
  return (await stat(outfile)).size;
}

/** Bundles the runtime and every variant into .build/hooks, the directory handed to startPocketBase. */
export async function buildVariants(specs: { name: string; source: string }[]): Promise<{ hooksDir: string; variants: Variant[]; runtimeBytes: number; harnessSha256: string }> {
  const hooksDir = join(buildRoot, "hooks");
  const out = join(hooksDir, "pbperf");
  await mkdir(out, { recursive: true });
  await copyFile(join(perfRoot, "pb_hooks", "perf_routes.pb.js"), join(hooksDir, "perf_routes.pb.js"));
  const harnessSha256 = await hashFiles(repoRoot, HARNESS_FILES, `esbuild ${esbuildVersion}`);
  const runtimeBytes = await bundle("runtime.ts", join(out, "runtime.js"));
  const variants: Variant[] = [];
  for (const spec of specs) {
    const outfile = join(out, `${spec.name}.js`);
    if (spec.source === "vanilla") {
      if (spec.name !== "vanilla-native" && spec.name !== "vanilla-plain") throw new Error("vanilla variants are vanilla-native and vanilla-plain");
      // Both vanilla variants bundle vanilla-feature.ts, which adds the feature_006 ids to vanilla.ts; the define picks the form.
      const bytes = await bundle("vanilla-feature.ts", outfile, [], { VANILLA_PLAIN: String(spec.name === "vanilla-plain") });
      variants.push({ name: spec.name, kind: "vanilla", source: "vanilla", commit: await git("rev-parse", "HEAD"), bundleBytes: bytes });
      continue;
    }
    const resolved = await pbQuerySource(spec.source);
    // The post-0.1.0 APIs arrived together; createRecordSql is the last of them, so its file marks a source that has them all.
    // A source that also has the native SQLite syntax builders bundles pb-query-sqlite.ts, which extends the next entry, and
    // one that also has prepareDbxExp bundles pb-query-prepared.ts, which extends the sqlite entry. One that also exports
    // createContext bundles pb-query-feature.ts (the feature_006 comparisons), which extends the prepared entry, and one that also
    // exports createUnsafeRecords bundles pb-query-data-api.ts, which extends that.
    const next = await exists(join(resolved.src, "adapters", "jsvm", "record-sql.ts"));
    const sqlite = next && (await exportsCollate(resolved.src));
    const prepared = sqlite && (await exportsPrepare(resolved.src));
    const feature = prepared && (await exportsContext(resolved.src));
    const dataApi = feature && (await exportsDataApi(resolved.src));
    const entry =
      dataApi ? "pb-query-data-api.ts" : feature ? "pb-query-feature.ts" : prepared ? "pb-query-prepared.ts" : sqlite ? "pb-query-sqlite.ts" : next ? "pb-query-next.ts" : "pb-query.ts";
    const sourceSha256 = await hashFiles(resolved.src, ["."]);
    const define = { CREATE_DBX_TAKES_DBX: String(await createDbxTakesDbx(resolved.src)), RECORD_SQL_OPTIONAL_DBX: String(await recordSqlOptionalDbx(resolved.src)) };
    const bytes = await bundle(entry, outfile, [pbQueryFrom(resolved.src)], define);
    variants.push({ name: spec.name, kind: "pb-query", source: spec.source, commit: resolved.commit, ...(resolved.dirty === undefined ? {} : { dirty: resolved.dirty }), sourceSha256, bundleBytes: bytes });
  }
  return { hooksDir, variants, runtimeBytes, harnessSha256 };
}

export type Server = Awaited<ReturnType<typeof startPocketBase>>;

export async function startScale(scale: ScaleName, hooksDir: string, dev: boolean): Promise<Server> {
  // The seed migration reads the scale from the environment the PocketBase child inherits.
  process.env.PB_PERF_SCALE = JSON.stringify(SCALES[scale]);
  return startPocketBase({ hooksDir, migrationsDir: join(perfRoot, "pb_migrations"), dev });
}

export async function post<T = Record<string, unknown>>(server: Server, action: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${server.url}/api/pbperf/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await response.json()) as T & { status?: string; message?: string };
  if (!response.ok || json.status === "error") throw new Error(`${action} ${JSON.stringify(body).slice(0, 200)} failed: ${response.status} ${json.message ?? JSON.stringify(json)}`);
  return json;
}

async function explain(server: Server, sql: string): Promise<string[]> {
  const response = await fetch(`${server.url}/api/pbperf-admin/explain`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: server.superuserToken },
    body: JSON.stringify({ sql }),
  });
  const json = (await response.json()) as { plan?: string[]; message?: string };
  if (!response.ok || json.plan === undefined) return [`EXPLAIN failed: ${json.message ?? response.status}`];
  return json.plan;
}

/** Statements PocketBase --dev logged between the two markers of one check request. */
async function loggedStatements(server: Server, marker: string): Promise<string[]> {
  const begin = `SELECT 'pbperf-begin-${marker}'`;
  const end = `SELECT 'pbperf-end-${marker}'`;
  const deadline = Date.now() + 10_000;
  while (!server.output().includes(end)) {
    if (Date.now() > deadline) throw new Error(`--dev log never showed ${end}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const output = server.output();
  const start = output.indexOf(begin);
  const region = output.slice(output.indexOf("\n", start) + 1, output.indexOf(end));
  return region
    .split("\n")
    .map((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1])
    .filter((sql): sql is string => sql !== undefined);
}

export type Signature = unknown;

export interface CheckCell {
  scale: ScaleName;
  fixture: string;
  variant: string;
  status: "ok" | "unsupported";
  statements: string[];
  plans: string[][];
  counters?: Record<string, number>;
  /** The calls behind the counters by object and method, for the specs only: perf.ts stores the counters. */
  calls?: Record<string, number>;
  result?: Signature;
}

export type Calls = Record<string, number>;

export function addCalls(...parts: Calls[]): Calls {
  const sum: Calls = {};
  for (const [call, times] of parts.flatMap((part) => Object.entries(part))) sum[call] = (sum[call] ?? 0) + times;
  return Object.fromEntries(Object.entries(sum).filter(([, times]) => times !== 0));
}

/** The calls pb-query may make beyond the hand-written code, one entry per case of REQ-044 (DES-057). There is no other. */
export const ALLOWED = {
  /** (1) collection() of each Record a call checks: one it is given, or the one findByToken() finds. */
  checked: (records: number): Calls => ({ "record.collection": records }),
  /** (2) update and delete of a Record refuse one that is not saved yet. */
  isNew: { "record.isNew": 1 } as Calls,
  /** (3) Once per query and expand step: whether the relation is a list. */
  listStep: { "record.collection": 1, "collection.fields": 1, "fields.getByName": 1, "field.isMultiple": 1 } as Calls,
  /** (4) Once per query and collection of a whole read: its live field list. Only kinds that can hold several values have isMultiple(). */
  wholeRead: (fields: number, multiple: number): Calls => ({ "collection.fields": 1, "field.getHidden": fields, "field.getName": fields, "field.type": fields, "field.isMultiple": multiple }),
  /** (5) Once per query and selected field of a dynamicCollection(): how the live collection declares it. */
  dynamicFields: (fields: number): Calls => ({ "record.collection": fields, "collection.fields": fields, "fields.getByName": fields, "field.type": fields, "field.getHidden": fields }),
};

let markerSeq = 0;

/** Runs every fixture once per variant on a --dev server and records the result signature, statements and plans; i is the operation input (default 0). */
export async function checkPass(server: Server, scale: ScaleName, variants: string[], fixtures: string[], i?: number): Promise<CheckCell[]> {
  const cells: CheckCell[] = [];
  for (const fixture of fixtures) {
    for (const variant of variants) {
      const marker = `m${++markerSeq}`;
      const response = await post<{ status: "ok" | "unsupported"; result?: Signature; counters?: Record<string, number>; calls?: Record<string, number> }>(server, "check", {
        variant,
        fixture,
        scale: SCALES[scale],
        marker,
        ...(i === undefined ? {} : { i }),
      });
      if (response.status === "unsupported") {
        cells.push({ scale, fixture, variant, status: "unsupported", statements: [], plans: [] });
        continue;
      }
      const statements = await loggedStatements(server, marker);
      const plans: string[][] = [];
      for (const sql of statements) plans.push(await explain(server, sql));
      cells.push({ scale, fixture, variant, status: "ok", statements, plans, ...(response.counters ? { counters: response.counters } : {}), ...(response.calls ? { calls: response.calls } : {}), result: response.result });
    }
  }
  return cells;
}

export type Comparison = { status: "ok" } | { status: "differing" | "mismatch"; detail: string };

const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Compares a pb-query result signature with the vanilla plain one. A native value whose JSON equals the vanilla JS value is
 * the pre-D1 nullable scan (a Go wrapper instead of a primitive): "differing". Any other difference is a "mismatch".
 */
export function compareSignatures(actual: Signature, expected: Signature): Comparison {
  const problems: string[] = [];
  let nativeOnly = true;
  const walk = (a: unknown, e: unknown, path: string): void => {
    if (JSON.stringify(a) === JSON.stringify(e)) return;
    if (Array.isArray(a) && Array.isArray(e) && a.length === e.length) return a.forEach((item, i) => walk(item, e[i], `${path}[${i}]`));
    if (isPlain(a) && isPlain(e) && !("$native" in a)) {
      const keys = new Set([...Object.keys(a), ...Object.keys(e)]);
      if ([...keys].every((key) => key in a && key in e)) return keys.forEach((key) => walk(a[key], e[key], `${path}.${key}`));
    }
    if (isPlain(a) && "$native" in a && a.$native === JSON.stringify(e)) {
      problems.push(`${path}: native ${String(a.$native)} instead of a JS ${e === null ? "null" : typeof e}`);
      return;
    }
    nativeOnly = false;
    problems.push(`${path}: ${JSON.stringify(a)?.slice(0, 120)} vs ${JSON.stringify(e)?.slice(0, 120)}`);
  };
  walk(actual, expected, "$");
  if (problems.length === 0) return { status: "ok" };
  return { status: nativeOnly ? "differing" : "mismatch", detail: problems.slice(0, 5).join("; ") };
}

export async function environmentProbe(server: Server): Promise<{ sqlite: string; timerResolutionMs: number; clockReadUs: { p50: number; p95: number } }> {
  return post(server, "env", { variant: "noop", fixture: "noop", scale: SCALES.small });
}
