import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Variant } from "./harness.js";

/** What a figure was measured with. Records written before the hashes and the Go settings were stored lack those fields. */
export interface MeasuredIdentity {
  variants: Variant[];
  harnessSha256?: string | undefined;
  pocketbase: string;
  node: string;
  os: string;
  cpu: string;
  /** GOGC, GOMEMLIMIT and GOMAXPROCS of the PocketBase process. */
  goRuntime?: string | undefined;
  /** The measuring settings two comparable records share; the number of trials is not one of them. */
  settings?: Record<string, string | number | undefined> | undefined;
  /** The scale the compared figures were measured on, when the record or the decision reads only one. */
  scale?: string | undefined;
  /** Row counts per scale name. GC records written before they were stored hold only the name. */
  scaleSettings?: Record<string, Record<string, number>> | undefined;
}

/** An entry of reMeasured. Entries written before the environment was stored in them used that of their file. */
export type ReMeasuredIdentity = Partial<MeasuredIdentity> & Pick<MeasuredIdentity, "variants"> & { fixtures: string[]; scales?: string[] };

/** Hashes the path below the root and the content of every file in the given files and directories, so a rename counts as a change. */
export async function hashFiles(root: string, paths: string[], salt = ""): Promise<string> {
  const found = await Promise.all(
    paths.map(async (path) => {
      const full = join(root, path);
      if (!(await stat(full)).isDirectory()) return [full];
      const entries = await readdir(full, { recursive: true, withFileTypes: true });
      return entries.filter((entry) => entry.isFile() && entry.name !== ".DS_Store").map((entry) => join(entry.parentPath, entry.name));
    }),
  );
  const hash = createHash("sha256").update(salt);
  for (const file of [...new Set(found.flat())].sort()) {
    const content = await readFile(file);
    hash.update(`\0${relative(root, file).split(sep).join("/")}\0${content.length}\0`).update(content);
  }
  return hash.digest("hex");
}

/** The Go settings the PocketBase child inherits; an unset GOGC is the Go default of 100. */
export function goRuntime(env: Record<string, string | undefined> = process.env): string {
  return `GOGC=${env.GOGC || "100"} GOMEMLIMIT=${env.GOMEMLIMIT || "unset"} GOMAXPROCS=${env.GOMAXPROCS || "unset"}`;
}

/** "differs": a missing value is a difference. "legacy": only when one side has it. "ignore": never. */
type Missing = "differs" | "legacy" | "ignore";

function difference(label: string, before: string | number | undefined, after: string | number | undefined, missing: Missing): string[] {
  const unknown = before === undefined || after === undefined;
  const same = unknown ? missing === "ignore" || (missing === "legacy" && before === after) : before === after;
  return same ? [] : [`${label}: ${before ?? "not recorded"} -> ${after ?? "not recorded"}`];
}

/** Environment, measuring settings and data size; settings and sizes are compared only between records that both have them. */
export function environmentDifferences(recorded: MeasuredIdentity, current: MeasuredIdentity, missing: Missing): string[] {
  const settings = recorded.settings === undefined || current.settings === undefined ? [] : [...new Set([...Object.keys(recorded.settings), ...Object.keys(current.settings)])];
  const scales = current.scale === undefined ? Object.keys(current.scaleSettings ?? {}) : [current.scale];
  const rows = (identity: MeasuredIdentity, scale: string) => {
    const counts = identity.scaleSettings?.[scale];
    return counts && Object.entries(counts).map(([name, count]) => `${name}=${count}`).sort().join(" ");
  };
  return [
    ...difference("scale", recorded.scale, current.scale, "ignore"),
    ...scales.flatMap((scale) => difference(`${scale} data`, rows(recorded, scale), rows(current, scale), "ignore")),
    ...(["pocketbase", "node", "os", "cpu", "goRuntime"] as const).flatMap((key) => difference(key, recorded[key], current[key], missing)),
    ...settings.flatMap((key) => difference(key, recorded.settings?.[key], current.settings?.[key], missing)),
  ];
}

/**
 * One line per difference, for the named variants. With "legacy", two records without source hashes are compared by the commit of their variants
 * and the bundle size over that of the first one, which is all they hold about the source: a changed hook adds the same bytes to every variant.
 */
export function identityDifferences(recorded: MeasuredIdentity, current: MeasuredIdentity, missing: Missing = "differs", names = current.variants.map(({ name }) => name)): string[] {
  const unhashed = (identity: MeasuredIdentity, { commit, bundleBytes }: Variant) => {
    const first = identity.variants.find(({ name }) => name === names[0])?.bundleBytes ?? 0;
    return `${commit.slice(0, 7)}, bundle ${bundleBytes - first} bytes over ${names[0]}`;
  };
  const sources = names.flatMap((name) => {
    const before = recorded.variants.find((variant) => variant.name === name);
    const after = current.variants.find((variant) => variant.name === name);
    if (before === undefined || after === undefined || before.kind !== after.kind) return [`${name} kind: ${before?.kind ?? "not recorded"} -> ${after?.kind ?? "not recorded"}`];
    if (after.kind !== "pb-query") return [];
    if (missing === "legacy" && before.sourceSha256 === undefined && after.sourceSha256 === undefined) {
      return difference(`${name} package source`, unhashed(recorded, before), unhashed(current, after), missing);
    }
    return difference(`${name} package source`, before.sourceSha256, after.sourceSha256, missing);
  });
  return [...sources, ...difference("harness source", recorded.harnessSha256, current.harnessSha256, missing), ...environmentDifferences(recorded, current, missing)];
}

/** The path esbuild writes into a bundle once per source file, relative to tests/perf. */
function bundledPath({ source, commit }: Variant): string {
  if (source.startsWith("git:")) return `.variants/${commit}/packages/pb-query/src`;
  return source.startsWith("dir:") ? relative("tests/perf", join(source.slice(4), "src")) : "../../packages/pb-query/src";
}

/**
 * Whether two variants of one record hold the same source. Without hashes the commits must match and the bundles may differ only by the
 * length of their source path, once per file.
 */
export function isSameSource(first: Variant | undefined, second: Variant | undefined): boolean {
  if (first === undefined || second === undefined) return false;
  if (first.sourceSha256 !== undefined || second.sourceSha256 !== undefined) return first.sourceSha256 === second.sourceSha256;
  if (first.commit !== second.commit) return false;
  const bytes = first.bundleBytes - second.bundleBytes;
  const perFile = bundledPath(first).length - bundledPath(second).length;
  if (bytes === 0 || perFile === 0) return bytes === 0 && perFile === 0;
  return bytes / perFile > 0 && Number.isInteger(bytes / perFile);
}

/** The last run that replaced a cell of the named variants of one fixture; undefined when the record's own run measured them. */
function replacingRun<T extends ReMeasuredIdentity>(reMeasured: T[] | undefined, fixture: string, names: string[], scale?: string): T | undefined {
  const covers = ({ fixtures, scales, variants }: T) =>
    fixtures.includes(fixture) && (scale === undefined || scales === undefined || scales.includes(scale)) && variants.some(({ name }) => names.includes(name));
  return reMeasured?.filter(covers).at(-1);
}

/** Throws when cells of two fixtures come from different runs: trial i of one then ran on another server than trial i of the other, whatever their settings. */
export function requireSameRun(reMeasured: ReMeasuredIdentity[] | undefined, fixtures: [string, string], names: string[], scale: string): void {
  const [first, second] = fixtures.map((fixture) => replacingRun(reMeasured, fixture, names, scale));
  if (first !== second) throw new Error(`${scale}: ${fixtures.join(" and ")} were measured in different runs, so their trials are not paired; re-measure them together`);
}

/** What the cells of the named variants of one fixture were measured with: the last run that replaced any of them, otherwise the record's own run. */
export function identityOfCells(record: MeasuredIdentity, reMeasured: ReMeasuredIdentity[] | undefined, fixture: string, names: string[], scale?: string): MeasuredIdentity {
  const entry = replacingRun(reMeasured, fixture, names, scale);
  if (entry === undefined) return record;
  const apart = names.filter((name) => !entry.variants.some((variant) => variant.name === name));
  if (apart.length > 0) throw new Error(`${fixture}: ${apart.join(", ")} was not re-measured together with the other variant, so their trials are not paired`);
  return {
    variants: entry.variants,
    harnessSha256: entry.harnessSha256,
    pocketbase: entry.pocketbase ?? record.pocketbase,
    node: entry.node ?? record.node,
    os: entry.os ?? record.os,
    cpu: entry.cpu ?? record.cpu,
    goRuntime: entry.goRuntime,
    settings: entry.settings ?? record.settings,
    scale: record.scale,
    scaleSettings: entry.scaleSettings ?? record.scaleSettings,
  };
}

/** Throws when figures that one decision combines were not measured with the same sources, harness, environment and settings. */
export function requireSameMeasurement(label: string, differences: string[]): void {
  if (differences.length > 0) throw new Error(`${label} was not measured like the candidate run; measure it again with the same sources and settings:\n- ${differences.join("\n- ")}`);
}

/** An interrupted run continues only with what it started with; there is no override, because its trials are paired. */
export function requireResumable(recorded: MeasuredIdentity | undefined, current: MeasuredIdentity): void {
  const differences = recorded === undefined ? ["the interrupted run recorded no source hashes"] : identityDifferences(recorded, current);
  if (differences.length > 0) throw new Error(`--resume needs the sources and environment of the interrupted run; start again without --resume:\n- ${differences.join("\n- ")}`);
}

/** Throws when --into would mix differing measurements and no --re-measure reason says that this is intended. */
export function requireSameOrReason(file: string, differences: string[], reason: string | undefined): void {
  if (differences.length === 0 || reason !== undefined) return;
  throw new Error(`--into ${file}: this run differs from the record; pass --re-measure "<reason>" if that is intended:\n- ${differences.join("\n- ")}`);
}

type CellKey = { scale?: string; fixture: string; variant: string; status?: string };

/** Throws when --into would replace some variants of a fixture and keep others: their trials ran apart, so no reason makes them pairs. */
export function requireAllVariants(file: string, existing: CellKey[], run: CellKey[]): void {
  const replaced = (cell: CellKey, variant?: string) => run.some((c) => c.scale === cell.scale && c.fixture === cell.fixture && (variant === undefined || c.variant === variant));
  const kept = existing.filter((cell) => cell.status !== "unsupported" && replaced(cell) && !replaced(cell, cell.variant));
  if (kept.length === 0) return;
  const names = kept.map(({ scale, fixture, variant }) => [scale, fixture, variant].filter((part) => part !== undefined).join("/"));
  throw new Error(`--into ${file}: every variant of a fixture must be re-measured in the same run, because their trials are paired; missing: ${names.join(", ")}`);
}
