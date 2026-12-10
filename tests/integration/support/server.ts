import { execFile, spawn } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ensurePocketBase } from "./pocketbase-bin.js";

const execFileAsync = promisify(execFile);

const integrationRoot = fileURLToPath(new URL("..", import.meta.url));

export const SUPERUSER = { email: "superuser@pb-query.test", password: "pb-query-test-password" } as const;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address === null || typeof address === "string") reject(new Error("No TCP port assigned"));
        else resolve(address.port);
      });
    });
  });
}

async function waitForHealth(url: string, exited: () => string | undefined): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const exit = exited();
    if (exit !== undefined) throw new Error(`PocketBase exited before becoming healthy: ${exit}`);
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) return;
    } catch {
      // server not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`PocketBase at ${url} did not answer /api/health within 30s`);
}

export async function startPocketBase(options?: {
  hooksDir?: string;
  migrationsDir?: string;
  dev?: boolean;
}): Promise<{ url: string; dataDir: string; superuserToken: string; output(): string; stop(): Promise<void> }> {
  const bin = await ensurePocketBase();
  const dataDir = await mkdtemp(join(tmpdir(), "pb-query-it-"));
  const migrationsDir = join(dataDir, "pb_migrations");
  const hooksDir = join(dataDir, "pb_hooks");
  await cp(options?.migrationsDir ?? join(integrationRoot, "pb_migrations"), migrationsDir, { recursive: true });
  await cp(join(integrationRoot, "pb_hooks"), hooksDir, { recursive: true });
  if (options?.hooksDir) await cp(options.hooksDir, hooksDir, { recursive: true });

  const dirArgs = [`--dir=${join(dataDir, "pb_data")}`, `--migrationsDir=${migrationsDir}`, `--hooksDir=${hooksDir}`];
  try {
    await execFileAsync(bin, ["superuser", "upsert", SUPERUSER.email, SUPERUSER.password, ...dirArgs]);
  } catch (error) {
    await rm(dataDir, { recursive: true, force: true });
    throw error;
  }

  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const devArgs = options?.dev ? ["--dev"] : [];
  const child = spawn(bin, ["serve", `--http=127.0.0.1:${port}`, "--hooksWatch=false", ...devArgs, ...dirArgs], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const exitedPromise = new Promise<void>((resolve) => child.once("exit", () => resolve()));

  async function stop(): Promise<void> {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await exitedPromise;
    }
    await rm(dataDir, { recursive: true, force: true });
  }

  try {
    await waitForHealth(url, () =>
      child.exitCode !== null || child.signalCode !== null ? `${child.exitCode ?? child.signalCode}\n${output}` : undefined,
    );
    const response = await fetch(`${url}/api/collections/_superusers/auth-with-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identity: SUPERUSER.email, password: SUPERUSER.password }),
    });
    if (!response.ok) throw new Error(`Superuser auth failed: HTTP ${response.status} ${await response.text()}`);
    const { token } = (await response.json()) as { token: string };
    return { url, dataDir, superuserToken: token, output: () => output, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
