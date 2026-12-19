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
type Cases = Record<"ancestors" | "distinct" | "walk" | "multipleMembers" | "orderLimit" | "basic" | "columnList" | "chained" | "materialized" | "notMaterialized" | "compound", Pair> & {
  fetchOne: Pair<Record<string, unknown>>;
  undeclared: { error: string };
  outOfOrder: { error: string };
};

/** Asserts a DSL/vanilla pair is equal and returns the DSL result. */
function same<T>(pair: Pair<T>): T {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: T }).rows;
}

const names = (...values: string[]) => values.map((name) => ({ name }));

describe("WITH, WITH RECURSIVE, column lists and MATERIALIZED against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let cases: Cases;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-cte-hooks-"));
    await bundleHooks(join(hooksSource, "sql-cte.ts"), "esbuild", join(bundleDir, "sql-cte.js"));
    await copyFile(join(hooksSource, "sql-cte-routes.pb.js"), join(bundleDir, "sql-cte-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "cte_nodes",
      type: "base",
      fields: [
        { name: "name", type: "text", required: true },
        { name: "parent", type: "text" },
        { name: "rank", type: "number" },
      ],
    });
    // root -> a -> b -> c, and root -> x.
    for (const [name, parent, rank] of [
      ["root", "", 1],
      ["a", "root", 3],
      ["b", "a", 0],
      ["c", "b", 2],
      ["x", "root", 5],
    ] as const) {
      await superuser.collection("cte_nodes").create({ name, parent, rank });
    }

    const response = await fetch(`${server.url}/api/pb-query-test/sql-cte/cases/-`);
    expect(response.status).toBe(200);
    cases = (await response.json()) as Cases;
    expect((cases as { error?: string }).error).toBeUndefined();
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("walks the parents of a row with a recursive CTE [cov:syntax.with-clause.recursive] [cov:syntax.select-stmt.with-recursive] [cov:syntax.recursive-cte.union-all] [cov:syntax.cte-table-name.name]", () => {
    expect(same(cases.ancestors)).toEqual(names("a", "b", "c", "root"));
    expect(same(cases.fetchOne)).toEqual({ name: "root" });
  });

  it("joins the recursive member with UNION under distinct: true, which ends a walk that repeats rows [cov:syntax.recursive-cte.union]", () => {
    expect(same(cases.distinct)).toEqual(names("a", "b", "c", "root"));
  });

  it("walks the tree by depth through a recursive column list, ordered and limited [cov:syntax.cte-table-name.column-list] [cov:syntax.factored-select-stmt.with-recursive]", () => {
    expect(same(cases.walk)).toEqual([
      { n: "root", d: 0 },
      { n: "a", d: 1 },
      { n: "x", d: 1 },
      { n: "b", d: 2 },
    ]);
  });

  it("joins two recursive members to the anchor in order [cov:syntax.recursive-cte.multiple-recursive-selects]", () => {
    expect(same(cases.multipleMembers)).toEqual([1, 2, 3, 11].map((n) => ({ n })));
  });

  it("ends an unbounded recursive query with its own ORDER BY, LIMIT and OFFSET [cov:syntax.recursive-cte.order-limit]", () => {
    expect(same(cases.orderLimit)).toEqual([2, 3, 4, 5].map((m) => ({ m })));
  });

  it("reads a CTE through its fields, ordered and limited [cov:syntax.with-clause.with] [cov:syntax.common-table-expression.basic] [cov:syntax.select-stmt.with] [cov:syntax.simple-select-stmt.with]", () => {
    expect(same(cases.basic)).toEqual([
      { name: "a", rank: 3 },
      { name: "c", rank: 2 },
      { name: "x", rank: 5 },
    ]);
  });

  it("renames a CTE's columns by position with a column list [cov:syntax.common-table-expression.column-list]", () => {
    expect(same(cases.columnList)).toEqual([
      { k: "x", v: 5 },
      { k: "a", v: 3 },
    ]);
  });

  it("reads a second CTE built on the first [cov:syntax.common-table-expression.multiple] [cov:syntax.with-clause.multiple]", () => {
    expect(same(cases.chained)).toEqual([
      { name: "a", twice: 6 },
      { name: "c", twice: 4 },
      { name: "x", twice: 10 },
    ]);
  });

  it("runs AS MATERIALIZED [cov:syntax.common-table-expression.materialized] [cov:syntax.with-clause.materialized]", () => {
    expect(same(cases.materialized)).toEqual(names("a", "c", "root", "x"));
  });

  it("runs AS NOT MATERIALIZED [cov:syntax.common-table-expression.not-materialized] [cov:syntax.with-clause.not-materialized]", () => {
    expect(same(cases.notMaterialized)).toEqual(names("a", "c", "root", "x"));
  });

  it("starts a compound with WITH, visible to every member and the final ORDER BY [cov:syntax.compound-select-stmt.with]", () => {
    expect(same(cases.compound)).toEqual(names("a", "b", "c", "x"));
  });

  it("rejects a CTE read without its WITH clause or before the CTE it reads", () => {
    expect(cases.undeclared.error).toMatch(/CTE doubled is not declared here/);
    expect(cases.outOfOrder.error).toMatch(/CTE top is not declared here/);
  });
});
