import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Compiled = { sql: string; params: Record<string, unknown> };
interface KeysetResult {
  expected: string[];
  forward: string[];
  backward: string[];
  bounded: { sql: string; plan: string[] };
  plainPlan: string[];
  sameRows: boolean;
}
interface Phase {
  stats: number;
  partialIndex: { compiled: Compiled; bound: string[]; literal: string[]; index: string };
  keyset: Record<"ascAsc" | "descDesc" | "descAsc" | "ascDesc", KeysetResult> & { filtered: { sql: string; plan: string[] } };
  crossJoin: { compiled: Compiled; plans: Record<"inner" | "crossJoin" | "cross", string[]>; rows: Record<"inner" | "crossJoin" | "cross", string[]> };
  derived: { compiled: Compiled; rows: { id: string; ahead: number }[]; hand: unknown; capped: unknown };
}

const ORDERS = ["ascAsc", "descDesc", "descAsc", "ascDesc"] as const;
const SEARCH_KEYSET_INDEX = /^SEARCH qs_items USING (COVERING )?INDEX idx_qs_items_rank_id \(rank[<>]\?\)$/;

describe("D2/D3/D4/R5: derived tables, CROSS JOIN, keyset bound and partial index on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  const phases: Record<"plain" | "analyzed", Phase> = {} as never;

  const route = async <T>(name: string): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/query-shapes/${name}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T & { error?: string };
    expect(body.error).toBeUndefined();
    return body;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-query-shapes-hooks-"));
    await bundleHooks(join(hooksSource, "sql-query-shapes.ts"), "esbuild", join(bundleDir, "sql-query-shapes.js"));
    await copyFile(join(hooksSource, "sql-query-shapes-routes.pb.js"), join(bundleDir, "sql-query-shapes-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "qs_items",
      type: "base",
      fields: [
        { name: "grp", type: "text" },
        { name: "rank", type: "number", onlyInt: true },
        { name: "flag", type: "bool" },
      ],
      indexes: [
        "CREATE INDEX idx_qs_items_rank_id ON qs_items (rank, id)",
        "CREATE INDEX idx_qs_items_grp ON qs_items (grp)",
        "CREATE INDEX idx_qs_items_flag ON qs_items (rank) WHERE flag = 1",
      ],
    });
    await superuser.collections.create({
      name: "qs_groups",
      type: "base",
      fields: [
        { name: "code", type: "text" },
        { name: "label", type: "text" },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_qs_groups_code ON qs_groups (code)"],
    });
    await route("seed");
    phases.plain = await route<Phase>("plain");
    phases.analyzed = await route<Phase>("analyzed");
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("runs the plain phase without statistics and the analyzed phase with sqlite_stat1", () => {
    expect(phases.plain.stats).toBe(0);
    expect(phases.analyzed.stats).toBeGreaterThan(0);
  });

  describe.each(["plain", "analyzed"] as const)("%s", (name) => {
    it("R5: a bound pb-query filter uses the partial index like the literal", () => {
      const { compiled, bound, literal, index } = phases[name].partialIndex;
      expect(compiled).toEqual({ sql: "SELECT [[qs_items.id]] AS [[id]] FROM {{qs_items}} WHERE [[qs_items.flag]] = {:p0}", params: { p0: true } });
      expect(bound.join("\n")).toContain(`USING INDEX ${index}`);
      expect(literal.join("\n")).toContain(`USING INDEX ${index}`);
    });

    it("D2: counts a correlated LIMITed derived table like hand-written SQL, never above the limit [cov:syntax.table-or-subquery.subquery-alias]", () => {
      const { compiled, rows, hand, capped } = phases[name].derived;
      expect(compiled.sql).toContain("(SELECT COUNT(*) AS [[n]] FROM (SELECT [[i2.id]] AS [[id]] FROM {{qs_items}} [[i2]] WHERE [[i2.grp]] = [[qs_items.grp]] AND [[i2.rank]] < [[qs_items.rank]] LIMIT 5) [[ahead]]) AS [[ahead]]");
      expect(rows.length).toBeGreaterThan(0);
      expect(rows).toEqual(hand);
      expect(rows).toEqual(capped);
      const counts = new Set(rows.map((row) => row.ahead));
      expect(Math.max(...counts)).toBe(5);
      expect(counts.has(0)).toBe(true);
    });

    it("D4: keyset pages concatenate to the ordered list forwards and backwards with the outer bound", () => {
      for (const order of ORDERS) {
        const result = phases[name].keyset[order];
        expect(result.expected).toHaveLength(5000);
        expect(result.forward).toEqual(result.expected);
        expect(result.backward).toEqual(result.expected);
        expect(result.sameRows).toBe(true);
        expect(result.bounded.sql).toMatch(/WHERE \[\[qs_items\.rank\]\] (>=|<=) \{:p0\} AND \(\[\[qs_items\.rank\]\] [<>] \{:p1\} OR /);
        expect(result.bounded.plan[0]).toMatch(SEARCH_KEYSET_INDEX);
        expect(result.plainPlan[0]).not.toMatch(SEARCH_KEYSET_INDEX);
      }
      expect(phases[name].keyset.filtered.plan.some((line) => SEARCH_KEYSET_INDEX.test(line))).toBe(true);
    });
  });

  it("D3: crossJoin and hand-written CROSS JOIN keep the written outer table where the INNER JOIN is reordered [cov:syntax.join-operator.cross]", () => {
    const { compiled, plans, rows } = phases.analyzed.crossJoin;
    expect(compiled.sql).toBe(
      "SELECT [[qs_items.id]] AS [[id]], [[qs_groups.code]] AS [[code]] FROM {{qs_items}} CROSS JOIN {{qs_groups}} ON [[qs_groups.code]] = [[qs_items.grp]] WHERE [[qs_groups.label]] = {:p0}",
    );
    expect(plans.inner[0]).toMatch(/^(SCAN|SEARCH) qs_groups\b/);
    expect(plans.crossJoin[0]).toMatch(/^(SCAN|SEARCH) qs_items\b/);
    expect(plans.cross).toEqual(plans.crossJoin);
    expect(rows.inner).toHaveLength(5);
    expect(rows.crossJoin).toEqual(rows.inner);
    expect(rows.cross).toEqual(rows.inner);
  });
});
