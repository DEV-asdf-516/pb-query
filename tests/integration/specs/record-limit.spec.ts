import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

describe("LINT-04: negative record limits on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  /** Runs a case and returns its body and the --dev logged statements that read rl_items. */
  const route = async <T>(name: string): Promise<{ body: T; statements: string[] }> => {
    const start = server.output().length;
    const response = await fetch(`${server.url}/api/pb-query-test/record-limit/${name}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T;
    await new Promise((resolve) => setTimeout(resolve, 200));
    const statements = server
      .output()
      .slice(start)
      .split("\n")
      .map((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1] ?? "")
      .filter((sql) => /rl_items/.test(sql));
    return { body, statements };
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-record-limit-hooks-"));
    await bundleHooks(join(hooksSource, "record-limit.ts"), "esbuild", join(bundleDir, "record-limit.js"));
    await copyFile(join(hooksSource, "record-limit-routes.pb.js"), join(bundleDir, "record-limit-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });
    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({ name: "rl_items", type: "base", fields: [{ name: "title", type: "text", required: true }] });
    for (const title of ["a", "b", "c", "d", "e"]) await superuser.collection("rl_items").create({ title });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("the 0.5.0 native call recordQuery(c).limit(-1).all() builds SQL without LIMIT and loads every Record", async () => {
    const { body, statements } = await route<{ count: number }>("native");
    expect(body.count).toBe(5);
    const reads = statements.filter((sql) => sql.startsWith("SELECT"));
    expect(reads).toHaveLength(1);
    expect(reads[0]).not.toMatch(/LIMIT/i);
  });

  it("createRecordSql limit(-1).fetchFirst() throws PbQueryError before any native query", async () => {
    const { body, statements } = await route<{ name: string; message: string }>("negative-limit");
    expect(body).toEqual({ name: "PbQueryError", message: "limit() must be a non-negative count, got -1" });
    expect(statements).toEqual([]);
  });

  it("offset() and limit(0) keep their 0.5.0 behavior", async () => {
    const { body } = await route<Record<string, string[]>>("offset");
    expect(body).toEqual({ negative: ["a", "b", "c", "d", "e"], two: ["c", "d", "e"], page: ["b", "c"], zero: [] });
  });
});
