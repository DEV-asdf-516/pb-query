import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pinned from "../pocketbase.json" with { type: "json" };
import { bundleHooks } from "./bundle.js";
import { hostPlatformName, isPinnedPlatform, sha256File, type Platform } from "./pocketbase-bin.js";
import { startPocketBase } from "./server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const coverageRoot = fileURLToPath(new URL("../../sqlite-coverage/", import.meta.url));

/** Platforms whose official binary this Mac can execute (darwin_amd64 through Rosetta); linux has no runtime record (UD-003). */
export const PROBED_PLATFORMS = ["darwin_arm64", "darwin_amd64"] as const satisfies readonly Platform[];
export type ProbedPlatform = (typeof PROBED_PLATFORMS)[number];

export type Outcome = { ok: true } | { ok: false; error: string };
export type ProbeOutcome = Outcome & { path: string; newQuery?: Outcome; transaction?: Outcome };

export interface RuntimeRecord {
  platform: Platform;
  pocketbaseVersion: string;
  zipSha256: string;
  binarySha256: string;
  sqliteVersion: string;
  sourceId: string;
  compileOptions: string[];
  functions: { name: string; narg: number; type: string }[];
  /** pragma_module_list read after every pragma table was prepared on the connection, so the pragma_* modules are included. */
  modules: string[];
  pragmas: string[];
  collations: string[];
  docsReviewed: unknown;
  probes: Record<string, ProbeOutcome>;
}

export function runtimeRecordPath(platform: Platform): string {
  return join(coverageRoot, "runtimes", `pocketbase-${pinned.version}-${platform}.json`);
}

export async function readRuntimeRecord(platform: Platform): Promise<RuntimeRecord> {
  return JSON.parse(await readFile(runtimeRecordPath(platform), "utf8")) as RuntimeRecord;
}

export async function writeRuntimeRecord(record: RuntimeRecord): Promise<void> {
  await writeFile(runtimeRecordPath(record.platform), `${JSON.stringify(record, null, 2)}\n`);
}

/** Whether the host run of the probe is compared with a committed runtime record, or skipped with the reason. */
export function probeComparison(
  host: { platform: string; arch: string },
  override: string | undefined,
): { compare: true; platform: Platform } | { compare: false; reason: string } {
  const name = hostPlatformName(host);
  if (override) {
    return { compare: false, reason: `POCKETBASE_BIN is set (${override}): the executed binary is not the pinned ${name} binary` };
  }
  if (!isPinnedPlatform(name)) return { compare: false, reason: `no pinned PocketBase ${pinned.version} binary for ${name}` };
  if (!(PROBED_PLATFORMS as readonly string[]).includes(name)) {
    return { compare: false, reason: `${name} has no runtime record: linux runtimes have no execution evidence` };
  }
  return { compare: true, platform: name };
}

function canonical(outcome: Outcome): Outcome {
  return outcome.ok ? { ok: true } : { ok: false, error: outcome.error };
}

/** Probes the given PocketBase binary on a temporary instance and returns its runtime record. */
export async function runSqliteProbe(platform: Platform, binPath: string): Promise<RuntimeRecord> {
  const bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sqlite-probe-hooks-"));
  const previousBin = process.env.POCKETBASE_BIN;
  try {
    await bundleHooks(join(hooksSource, "sqlite-probe.ts"), "esbuild", join(bundleDir, "sqlite-probe.js"));
    await copyFile(join(hooksSource, "sqlite-probe-routes.pb.js"), join(bundleDir, "sqlite-probe-routes.pb.js"));
    // startPocketBase launches ensurePocketBase(), which returns POCKETBASE_BIN when it is set.
    process.env.POCKETBASE_BIN = binPath;
    const server = await startPocketBase({ hooksDir: bundleDir });
    try {
      const response = await fetch(`${server.url}/api/pb-query-test/sqlite-probe`);
      if (!response.ok) {
        throw new Error(`Probe route failed: HTTP ${response.status} ${await response.text()}\n${server.output()}`);
      }
      const body = (await response.json()) as Omit<RuntimeRecord, "platform" | "pocketbaseVersion" | "zipSha256" | "binarySha256" | "docsReviewed"> & {
        error?: string;
      };
      if (body.error !== undefined) throw new Error(`Probe hook failed: ${body.error}`);
      const meta = JSON.parse(await readFile(join(coverageRoot, "sources", "meta.json"), "utf8")) as { docsReviewed: unknown };
      const probeFile = JSON.parse(await readFile(join(coverageRoot, "probes.json"), "utf8")) as { probes: { id: string }[] };
      // The hook's JSON loses key order, so the record is rebuilt in probes.json order with fixed keys to stay byte-stable.
      const probes: Record<string, ProbeOutcome> = {};
      for (const { id } of probeFile.probes) {
        const outcome = body.probes[id];
        if (outcome === undefined) throw new Error(`Probe hook returned no outcome for ${id}`);
        probes[id] = {
          path: outcome.path,
          ...canonical(outcome),
          ...(outcome.newQuery && { newQuery: canonical(outcome.newQuery) }),
          ...(outcome.transaction && { transaction: canonical(outcome.transaction) }),
        };
      }
      return {
        platform,
        pocketbaseVersion: pinned.version,
        zipSha256: pinned.platforms[platform].sha256,
        binarySha256: await sha256File(binPath),
        sqliteVersion: body.sqliteVersion,
        sourceId: body.sourceId,
        compileOptions: body.compileOptions,
        functions: body.functions.map(({ name, narg, type }) => ({ name, narg, type })),
        modules: body.modules,
        pragmas: body.pragmas,
        collations: body.collations,
        docsReviewed: meta.docsReviewed,
        probes,
      };
    } finally {
      await server.stop();
    }
  } finally {
    if (previousBin === undefined) delete process.env.POCKETBASE_BIN;
    else process.env.POCKETBASE_BIN = previousBin;
    await rm(bundleDir, { recursive: true, force: true });
  }
}
