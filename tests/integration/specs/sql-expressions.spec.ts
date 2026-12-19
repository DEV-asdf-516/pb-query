import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

const SEED = [
  { label: "s-a", sort_order: 1, status: "draft", weight: 3 },
  { label: "s-b", sort_order: 2, status: "review", weight: 7 },
  { label: "t-c", sort_order: 3, status: "draft", weight: 10 },
  { label: "t-d", sort_order: 4, status: "review", weight: 0 },
  { label: "t-e", sort_order: 5, status: "live", weight: 6 },
  { label: "Upper", sort_order: 6, status: "live", weight: 1 },
];

describe("R1/R2/R4: SQL expressions in update().set() and comparisons on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  const route = async <T>(name: string): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/jsvm-expressions/${name}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T & { error?: string };
    expect(body.error).toBeUndefined();
    return body;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-expressions-hooks-"));
    await bundleHooks(join(hooksSource, "sql-expressions.ts"), "esbuild", join(bundleDir, "sql-expressions.js"));
    await copyFile(join(hooksSource, "sql-expressions-routes.pb.js"), join(bundleDir, "sql-expressions-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "seq_items",
      type: "base",
      fields: [
        { name: "label", type: "text", required: true },
        { name: "sort_order", type: "number", onlyInt: true },
        { name: "status", type: "select", values: ["draft", "review", "live"], maxSelect: 1 },
        { name: "weight", type: "number" },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_seq_items_sort_order ON seq_items (sort_order)"],
    });
    for (const row of SEED) await superuser.collection("seq_items").create(row);
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("swaps a unique sort column in two statements of one transaction (negate, then per-key values) like hand-written SQL, with values bound [cov:syntax.update-stmt.expression]", async () => {
    type Compiled = { sql: string; params: Record<string, unknown> };
    const result = await route<{ pbq: unknown; hand: unknown; compiled: Compiled[]; rows: string; ids: string[]; after: unknown }>("swap");
    expect(result.pbq).toEqual(result.hand);
    expect(result.pbq).toEqual(
      expect.arrayContaining([
        { label: "s-a", sort_order: 2, status: "draft" },
        { label: "s-b", sort_order: 1, status: "review" },
      ]),
    );
    expect(result.compiled).toHaveLength(2);
    const [flip, perKey] = result.compiled as [Compiled, Compiled];
    expect(flip.sql).toBe("UPDATE {{seq_items}} SET [[sort_order]] = (-[[seq_items.sort_order]]) WHERE [[seq_items.id]] IN ({:p0}, {:p1})");
    expect(Object.keys(flip.params).sort()).toEqual(["p0", "p1"]);
    expect(Object.values(flip.params).sort()).toEqual([...result.ids].sort());
    // The per-key statement binds the whole key-to-value mapping as one JSON parameter and the target ids; no plain value is inlined.
    expect(perKey.sql).toMatch(/^UPDATE \{\{seq_items\}\} SET \[\[sort_order\]\] = COALESCE\(\(SELECT .*json_each\(\{:p\d+\}\)/);
    expect(Object.values(perKey.params)).toEqual(expect.arrayContaining([result.rows, ...result.ids]));
    expect(Object.values(perKey.params)).toHaveLength(3);
    expect(perKey.sql).not.toMatch(/\b[12]\b/);
    expect(result.after).toEqual(expect.arrayContaining([{ label: "s-a", sort_order: 1, status: "draft" }]));
  });

  it("runs a CASE status transition like hand-written SQL", async () => {
    const result = await route<{ pbq: { label: string; status: string }[]; hand: unknown }>("transition");
    expect(result.pbq).toEqual(result.hand);
    expect(result.pbq.filter((row) => row.label.startsWith("t-")).map((row) => row.status)).toEqual(["review", "live", "live"]);
    expect(result.pbq.find((row) => row.label === "s-a")?.status).toBe("draft");
  });

  it("selects arithmetic, negation, division and CASE items like hand-written SQL [cov:syntax.expr.add] [cov:syntax.expr.divide] [cov:syntax.expr.unary-minus] [cov:syntax.expr.case-searched] [cov:syntax.expr.case-else]", async () => {
    const result = await route<{ pbq: Record<string, unknown>[]; hand: unknown }>("arith");
    expect(result.pbq).toEqual(result.hand);
    expect(result.pbq[0]).toEqual({ label: "s-a", w1: 4, s2: 2, nw: -3, half: 1, cls: "light" });
    expect(result.pbq[2]).toMatchObject({ label: "t-c", cls: "heavy" });
  });

  it("compares fields with scalar subqueries, fn.lower and arithmetic like hand-written SQL", async () => {
    const result = await route<{ pbq: Record<string, { label: string }[]>; hand: unknown }>("neighbours");
    expect(result.pbq).toEqual(result.hand);
    expect(result.pbq.before?.map((row) => row.label)).toEqual(["t-d", "t-c"]);
    expect(result.pbq.lower?.map((row) => row.label)).toEqual(["s-a", "s-b", "t-c", "t-d", "t-e"]);
    expect(result.pbq.heavy?.map((row) => row.label)).toEqual(["s-a", "s-b", "t-c"]);
  });
});
