import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import pinned from "../pocketbase.json" with { type: "json" };
import { ensurePocketBase } from "../support/pocketbase-bin.js";
import { startPocketBase } from "../support/server.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function tempCache(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pb-query-cache-"));
  tempDirs.push(dir);
  return dir;
}

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.skipIf(process.env.POCKETBASE_BIN !== undefined)("ensurePocketBase", () => {
  it("rejects a cached zip whose sha256 does not match without extracting it", async () => {
    const cacheDir = await tempCache();
    const zipNames = Object.values(pinned.platforms).map((platform) => platform.zip);
    await Promise.all(zipNames.map((zip) => writeFile(join(cacheDir, zip), "corrupted")));

    await expect(ensurePocketBase({ cacheDir })).rejects.toThrow(/sha256 mismatch/);
    expect(existsSync(join(cacheDir, "pocketbase"))).toBe(false);
  });

  it("downloads, verifies and caches the pinned binary into an empty cache", async () => {
    const cacheDir = await tempCache();

    const bin = await ensurePocketBase({ cacheDir });

    expect(bin).toBe(join(cacheDir, "pocketbase"));
    const { stdout } = await execFileAsync(bin, ["--version"]);
    expect(stdout).toContain("0.40.6");
  });
});

describe("startPocketBase", () => {
  it("serves the virtual schema and removes the data dir on stop", async () => {
    const server = await startPocketBase();
    try {
      expect((await fetch(`${server.url}/api/health`)).ok).toBe(true);
      expect(server.superuserToken).not.toBe("");
      const response = await fetch(`${server.url}/api/pb-query-test/collections`);
      expect(await response.json()).toEqual({
        names: ["comments", "members", "post_stats", "posts", "teams", "users"],
      });
    } finally {
      await server.stop();
    }
    expect(existsSync(server.dataDir)).toBe(false);
  });
});
