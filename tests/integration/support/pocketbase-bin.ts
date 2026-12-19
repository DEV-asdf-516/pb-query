import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import pinned from "../pocketbase.json" with { type: "json" };

const execFileAsync = promisify(execFile);

export type Platform = keyof typeof pinned.platforms;

/** The pinned platform name of a host (`darwin_arm64`, `linux_amd64`, ...), whether or not a binary is pinned for it. */
export function hostPlatformName(host: { platform: string; arch: string }): string {
  const arch = host.arch === "arm64" ? "arm64" : host.arch === "x64" ? "amd64" : host.arch;
  return `${host.platform}_${arch}`;
}

export function isPinnedPlatform(name: string): name is Platform {
  return name in pinned.platforms;
}

function currentPlatform(): Platform {
  const name = hostPlatformName(process);
  if (!isPinnedPlatform(name)) {
    throw new Error(
      `PocketBase ${pinned.version} has no pinned binary for ${process.platform}/${process.arch}; ` +
        `supported: ${Object.keys(pinned.platforms).join(", ")}. Set POCKETBASE_BIN to a ${pinned.version} binary.`,
    );
  }
  return name;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function sha256File(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

/**
 * Resolves a verified PocketBase binary. Without `platform` it is the host binary (or POCKETBASE_BIN) at
 * <cacheDir>/pocketbase; an explicit non-host platform is kept apart under <cacheDir>/<platform>/.
 */
export async function ensurePocketBase(options?: { cacheDir?: string; platform?: Platform }): Promise<string> {
  const override = process.env.POCKETBASE_BIN;
  if (override && options?.platform === undefined) return override;

  const platform = options?.platform ?? currentPlatform();
  const { zip, sha256 } = pinned.platforms[platform];
  const versionDir = options?.cacheDir ?? join(homedir(), ".cache", "pb-query", "pocketbase", pinned.version);
  const cacheDir = platform === hostPlatformName(process) ? versionDir : join(versionDir, platform);
  const zipPath = join(cacheDir, zip);
  const binPath = join(cacheDir, "pocketbase");
  await mkdir(cacheDir, { recursive: true });

  if (!(await exists(zipPath))) {
    const url = `https://github.com/pocketbase/pocketbase/releases/download/v${pinned.version}/${zip}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Downloading ${url} failed: HTTP ${response.status}`);
    const partPath = `${zipPath}.part`;
    await writeFile(partPath, Buffer.from(await response.arrayBuffer()));
    await rename(partPath, zipPath);
  }

  const actual = await sha256File(zipPath);
  if (actual !== sha256) {
    throw new Error(
      `sha256 mismatch for ${zipPath}: expected ${sha256}, got ${actual}. Remove the file to download it again.`,
    );
  }

  if (!(await exists(binPath))) {
    await execFileAsync("unzip", ["-o", "-q", zipPath, "pocketbase", "-d", cacheDir]);
    await chmod(binPath, 0o755);
  }
  return binPath;
}
