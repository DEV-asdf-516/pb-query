import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import pinned from "../pocketbase.json" with { type: "json" };

const execFileAsync = promisify(execFile);

type Platform = keyof typeof pinned.platforms;

function currentPlatform(): Platform {
  const os = process.platform === "darwin" || process.platform === "linux" ? process.platform : undefined;
  const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "amd64" : undefined;
  const name = `${os}_${arch}`;
  if (os === undefined || arch === undefined || !(name in pinned.platforms)) {
    throw new Error(
      `PocketBase ${pinned.version} has no pinned binary for ${process.platform}/${process.arch}; ` +
        `supported: ${Object.keys(pinned.platforms).join(", ")}. Set POCKETBASE_BIN to a ${pinned.version} binary.`,
    );
  }
  return name as Platform;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function ensurePocketBase(options?: { cacheDir?: string }): Promise<string> {
  const override = process.env.POCKETBASE_BIN;
  if (override) return override;

  const { zip, sha256 } = pinned.platforms[currentPlatform()];
  const cacheDir = options?.cacheDir ?? join(homedir(), ".cache", "pb-query", "pocketbase", pinned.version);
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

  const actual = createHash("sha256").update(await readFile(zipPath)).digest("hex");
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
