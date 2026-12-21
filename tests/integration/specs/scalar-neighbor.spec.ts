import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Result = { rows: { id: string; sort_order: number }[]; compiled: { sql: string; params: Record<string, unknown> } };

const FIRST = { id: "first", sort_order: 10 };
const MIDDLE = { id: "middle", sort_order: 20 };
const LAST = { id: "last", sort_order: 30 };

describe("a site and its neighbor through an inferred scalar() on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  const run = async (form: string, id: string, direction: string): Promise<Result & { statements: string[] }> => {
    const start = server.output().length;
    const response = await fetch(`${server.url}/api/pb-query-test/scalar-neighbor/${form}/${id}/${direction}`);
    expect(response.status).toBe(200);
    const result = (await response.json()) as Result;
    await vi.waitFor(() => expect(server.output().slice(start)).toMatch(/sn_done.*\n/), { timeout: 10_000 });
    const statements = server
      .output()
      .slice(start)
      .split("\n")
      .map((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1] ?? "")
      .filter((sql) => sql.includes("sn_sites"));
    return { ...result, statements };
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-scalar-neighbor-hooks-"));
    await bundleHooks(join(hooksSource, "scalar-neighbor.ts"), "esbuild", join(bundleDir, "scalar-neighbor.js"));
    await copyFile(join(hooksSource, "scalar-neighbor-routes.pb.js"), join(bundleDir, "scalar-neighbor-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });
    const response = await fetch(`${server.url}/api/pb-query-test/scalar-neighbor/setup`, { method: "POST" });
    expect(response.status).toBe(200);
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it.each([
    ["middle", "up", [MIDDLE, FIRST]],
    ["middle", "down", [MIDDLE, LAST]],
    ["first", "up", [FIRST]],
    ["first", "down", [FIRST, MIDDLE]],
    ["last", "up", [LAST, MIDDLE]],
    ["last", "down", [LAST]],
    ["absent", "up", []],
    ["absent", "down", []],
  ])("reads %s %s with one SELECT, like the explicit type argument form", async (id, direction, rows) => {
    const explicit = await run("explicit", id, direction);
    expect(explicit.rows).toEqual(rows);
    expect(Object.values(explicit.compiled.params)).toEqual([id]);
    expect(explicit.statements).toHaveLength(1);
    expect(explicit.statements[0]).toMatch(/^SELECT /);
    for (const form of ["variable", "inline"]) expect(await run(form, id, direction)).toEqual(explicit);
  });
});
