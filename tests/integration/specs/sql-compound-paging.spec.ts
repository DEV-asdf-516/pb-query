import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Outcome<T = Record<string, unknown>[]> = { rows: T } | { error: string };
type Pair<T = Record<string, unknown>[]> = { pbq: Outcome<T>; hand: Outcome<T> };
type PairName =
  | "nullsLast"
  | "nullsFirst"
  | "intersectBranch"
  | "exceptOrdered"
  | "exceptDesc"
  | "compoundPage"
  | "compoundNulls"
  | "limitExpr"
  | "offsetExpr"
  | "valuesBranch"
  | "valuesExcept"
  | "valuesPlain"
  | "valuesChained";
type Cases = Record<PairName, Pair> & {
  fetchFirstExpr: Pair<Record<string, unknown> | null>;
  negativeLimit: { error: string };
  valuesMismatch: { error: string };
};

/** Asserts a DSL/vanilla pair is equal and returns the DSL result. */
function same<T>(pair: Pair<T>): T {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: T }).rows;
}

const titles = (...values: string[]) => values.map((title) => ({ title }));

describe("INTERSECT/EXCEPT, compound ORDER BY, NULLS FIRST/LAST and paging expressions against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let cases: Cases;

  it("uses declared column order for wildcards in compounds and INSERT SELECT", async () => {
    const response = await fetch(`${server.url}/api/pb-query-test/sql-compound-paging/wildcardPositions/-`);
    expect(response.status).toBe(200);
    const result = (await response.json()) as { compound: Pair; insert: Outcome };
    const expected = [{ id: "A1", name: "Ann" }, { id: "B1", name: "Bob" }];
    expect(same(result.compound)).toEqual(expected);
    expect(result.insert).toEqual({ rows: expected });
  });

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-compound-paging-hooks-"));
    await bundleHooks(join(hooksSource, "sql-compound-paging.ts"), "esbuild", join(bundleDir, "sql-compound-paging.js"));
    await copyFile(join(hooksSource, "sql-compound-paging-routes.pb.js"), join(bundleDir, "sql-compound-paging-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    for (const name of ["cp_a", "cp_b"]) {
      await superuser.collections.create({
        name,
        type: "base",
        fields: [
          { name: "title", type: "text", required: true },
          { name: "rank", type: "number" },
        ],
      });
    }
    // A rank of 0 is the NULL sort key.
    for (const [title, rank] of [
      ["a", 1],
      ["b", 0],
      ["c", 3],
      ["d", 0],
    ] as const) {
      await superuser.collection("cp_a").create({ title, rank });
    }
    for (const [title, rank] of [
      ["b", 2],
      ["c", 0],
      ["e", 5],
    ] as const) {
      await superuser.collection("cp_b").create({ title, rank });
    }

    const response = await fetch(`${server.url}/api/pb-query-test/sql-compound-paging/cases/-`);
    expect(response.status).toBe(200);
    cases = (await response.json()) as Cases;
    expect((cases as { error?: string }).error).toBeUndefined();
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("places NULL sort keys first or last like the hand-written SQL [cov:syntax.ordering-term.nulls-first] [cov:syntax.ordering-term.nulls-last]", () => {
    expect(same(cases.nullsLast)).toEqual([
      { title: "a", r: 1 },
      { title: "c", r: 3 },
      { title: "b", r: null },
      { title: "d", r: null },
    ]);
    expect(same(cases.nullsFirst)).toEqual([
      { title: "b", r: null },
      { title: "d", r: null },
      { title: "c", r: 3 },
      { title: "a", r: 1 },
    ]);
  });

  it("intersects with a branch limit kept inside its member [cov:syntax.compound-operator.intersect] [cov:syntax.compound-select-stmt.branch-limit]", () => {
    expect(same(cases.intersectBranch)).toEqual(titles("b"));
  });

  it("excepts and orders the whole compound by an output key, with a final LIMIT [cov:syntax.compound-operator.except] [cov:syntax.compound-select-stmt.order-by] [cov:syntax.compound-select-stmt.limit]", () => {
    expect(same(cases.exceptOrdered)).toEqual(titles("a", "d"));
    expect(same(cases.exceptDesc)).toEqual(titles("d", "a"));
  });

  it("pages and NULL-orders the whole compound result [cov:syntax.compound-select-stmt.limit-offset]", () => {
    expect(same(cases.compoundPage)).toEqual(titles("b", "b", "c"));
    expect(same(cases.compoundNulls)).toEqual([
      { title: "b", r: null },
      { title: "c", r: null },
      { title: "d", r: null },
      { title: "a", r: 1 },
      { title: "b", r: 2 },
      { title: "c", r: 3 },
      { title: "e", r: 5 },
    ]);
  });

  it("adds VALUES members matched by position to the first member's columns, and rejects a mismatched one [cov:syntax.compound-select-stmt.values-branch]", () => {
    expect(same(cases.valuesBranch)).toEqual([
      { title: "a", rank: 1 },
      { title: "a", rank: 1 },
      { title: "b", rank: 0 },
      { title: "c", rank: 3 },
      { title: "d", rank: 0 },
      { title: "z", rank: 9 },
    ]);
    expect(same(cases.valuesExcept)).toEqual(titles("b", "d"));
    expect(same(cases.valuesPlain)).toEqual(titles("a", "z"));
    expect(same(cases.valuesChained)).toEqual(titles("a", "c", "d"));
    expect(cases.valuesMismatch.error).toMatch(/VALUES column1 scans as NUMERIC/);
  });

  it("takes LIMIT and OFFSET expressions and still rejects a negative literal limit [cov:syntax.select-stmt.limit-expr] [cov:syntax.select-stmt.limit-offset]", () => {
    expect(same(cases.limitExpr)).toEqual(titles("a", "b"));
    expect(same(cases.offsetExpr)).toEqual(titles("d"));
    expect(same(cases.fetchFirstExpr)).toEqual({ title: "d" });
    expect(cases.negativeLimit.error).toMatch(/limit must be a non-negative integer/);
  });
});
