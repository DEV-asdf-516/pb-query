import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Outcome = { rows: Record<string, unknown>[] } | { error: string };
type Pair = { pbq: Outcome; hand: Outcome };
type PairName =
  | "rightOn"
  | "fullOn"
  | "usingInner"
  | "usingLeft"
  | "usingRight"
  | "usingFull"
  | "natural"
  | "naturalLeft"
  | "naturalRight"
  | "naturalFull"
  | "withoutOn"
  | "rightWithoutOn"
  | "mixedQualified";
type Cases = Record<PairName, Pair> & { mixedStar: { error: string }; unknownUsing: { error: string } };

/** Asserts a DSL/vanilla pair is equal and returns the DSL rows. */
function same(pair: Pair): Record<string, unknown>[] {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: Record<string, unknown>[] }).rows;
}

describe("RIGHT, FULL, NATURAL, USING and ON-less joins against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let cases: Cases;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-joins-hooks-"));
    await bundleHooks(join(hooksSource, "sql-joins.ts"), "esbuild", join(bundleDir, "sql-joins.js"));
    await copyFile(join(hooksSource, "sql-joins-routes.pb.js"), join(bundleDir, "sql-joins-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const create = (name: string, fields: { name: string; type: string; required?: boolean }[]) => superuser.collections.create({ name, type: "base", fields });
    await create("jn_left", [
      { name: "k", type: "text", required: true },
      { name: "lv", type: "number" },
    ]);
    await create("jn_right", [
      { name: "k", type: "text", required: true },
      { name: "rv", type: "number" },
    ]);
    await create("jn_num", [
      { name: "k", type: "number" },
      { name: "nv", type: "number" },
    ]);
    await create("jn_other", [{ name: "o", type: "text", required: true }]);
    // x is only on the left, z only on the right, y on both.
    await superuser.collection("jn_left").create({ k: "x", lv: 1 });
    await superuser.collection("jn_left").create({ k: "y", lv: 2 });
    await superuser.collection("jn_right").create({ k: "y", rv: 20 });
    await superuser.collection("jn_right").create({ k: "z", rv: 30 });
    await superuser.collection("jn_num").create({ k: 2, nv: 200 });

    const response = await fetch(`${server.url}/api/pb-query-test/sql-joins/cases/-`);
    expect(response.status).toBe(200);
    cases = (await response.json()) as Cases;
    expect((cases as { error?: string }).error).toBeUndefined();
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("returns the null-extended rows of RIGHT JOIN ... ON like the hand-written SQL [cov:syntax.join-operator.right]", () => {
    expect(same(cases.rightOn)).toEqual([
      { lk: "y", lv: 2, rk: "y", rv: 20 },
      { lk: null, lv: null, rk: "z", rv: 30 },
    ]);
  });

  it("returns the null-extended rows of FULL JOIN ... ON on both sides like the hand-written SQL [cov:syntax.join-operator.full]", () => {
    expect(same(cases.fullOn)).toEqual([
      { lk: null, lv: null, rk: "z", rv: 30 },
      { lk: "x", lv: 1, rk: null, rv: null },
      { lk: "y", lv: 2, rk: "y", rv: 20 },
    ]);
  });

  it("returns one merged USING column, filled from the right source on unmatched right rows, and source-qualified columns of differently typed sides [cov:syntax.join-constraint.using]", () => {
    expect(same(cases.usingInner)).toEqual([{ k: "y", lv: 2, rv: 20 }]);
    expect(same(cases.usingLeft)).toEqual([
      { k: "x", lv: 1, rv: null },
      { k: "y", lv: 2, rv: 20 },
    ]);
    expect(same(cases.usingRight)).toEqual([
      { k: "y", lv: 2, rv: 20 },
      { k: "z", lv: null, rv: 30 },
    ]);
    expect(same(cases.usingFull)).toEqual([
      { k: "z", lv: null, rv: 30 },
      { k: "x", lv: 1, rv: null },
      { k: "y", lv: 2, rv: 20 },
    ]);
    expect(same(cases.mixedQualified)).toEqual([
      { lk: null, nk: 2, nv: 200 },
      { lk: "x", nk: null, nv: null },
      { lk: "y", nk: null, nv: null },
    ]);
    expect(cases.mixedStar.error).toMatch(/merged column k of a RIGHT JOIN/);
    expect(cases.unknownUsing.error).toMatch(/USING column lv is not declared on both sides/);
  });

  it("merges the shared columns of NATURAL joins of every kind like the hand-written SQL [cov:syntax.join-operator.natural] [cov:syntax.join-operator.natural-left] [cov:syntax.join-operator.natural-right] [cov:syntax.join-operator.natural-full]", () => {
    expect(same(cases.natural)).toEqual([{ k: "y", lv: 2, rv: 20 }]);
    expect(same(cases.naturalLeft)).toEqual([
      { k: "x", lv: 1, rv: null },
      { k: "y", lv: 2, rv: 20 },
    ]);
    expect(same(cases.naturalRight)).toEqual([
      { k: "y", lv: 2, rv: 20 },
      { k: "z", lv: null, rv: 30 },
    ]);
    expect(same(cases.naturalFull)).toEqual([
      { k: "z", lv: null, rv: 30 },
      { k: "x", lv: 1, rv: null },
      { k: "y", lv: 2, rv: 20 },
    ]);
  });

  it("joins without ON as every pair of rows, null-extended by the join kind, in a chain [cov:syntax.join-constraint.none] [cov:syntax.join-clause.chain]", () => {
    expect(same(cases.withoutOn)).toEqual([
      { lk: "x", rk: "y", o: null },
      { lk: "x", rk: "z", o: null },
      { lk: "y", rk: "y", o: null },
      { lk: "y", rk: "z", o: null },
    ]);
    expect(same(cases.rightWithoutOn)).toEqual([
      { lk: "x", o: null },
      { lk: "y", o: null },
    ]);
  });
});
