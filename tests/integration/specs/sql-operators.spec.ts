import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Outcome = { rows: unknown } | { error: string };
type Pair = { pbq: Outcome; hand: Outcome };

/** Asserts a DSL/hand-written pair is equal and returns the DSL rows. */
function same(pair: Pair): unknown {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: unknown }).rows;
}

const ids = (...list: string[]) => list.map((id) => ({ id }));

describe("SQL operators against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  const route = async <T>(name: string, arg = "-"): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/sql-operators/${name}/${arg}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T & { error?: string };
    expect(body.error).toBeUndefined();
    return body;
  };

  type Operators = Record<
    "arithmetic" | "concat" | "is" | "like" | "notLike" | "json" | "jsonNumber" | "rowCompare" | "rowNull" | "rowIn" | "rowNotIn" | "caseOf" | "values",
    Pair
  > & { rowArity: { error: string }; rowQueryArity: { error: string }; handArity: { error: string } };
  let operators: Operators;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-operators-hooks-"));
    await bundleHooks(join(hooksSource, "sql-operators.ts"), "esbuild", join(bundleDir, "sql-operators.js"));
    await copyFile(join(hooksSource, "sql-operators-routes.pb.js"), join(bundleDir, "sql-operators-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });
    expect(await route<{ n: number }>("setup")).toEqual({ n: 4 });
    operators = await route<Operators>("operators");
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("returns the hand-written result for every generated tree of operators over integers, text and NULL", async () => {
    for (const seed of [1, 2, 3]) {
      const trees = await route<(Pair & { sql: string })[]>("generated", String(seed));
      expect(trees).toHaveLength(40);
      for (const tree of trees) {
        expect({ sql: tree.sql, ...tree.pbq }).toEqual({ sql: tree.sql, ...tree.hand });
        expect(tree.pbq).toHaveProperty("rows");
      }
      // The trees reach NULL results and unknown conditions, not only values.
      const cells = trees.flatMap((tree) => (tree.pbq as { rows: Record<string, unknown>[] }).rows);
      expect(cells.some((cell) => cell["n"] === null)).toBe(true);
      expect(cells.some((cell) => cell["c"] === null)).toBe(true);
      expect(cells.some((cell) => cell["c"] === 0)).toBe(true);
    }
  });

  it("keeps SQLite's precedence through explicit parentheses [cov:syntax.expr.modulo] [cov:syntax.expr.bit-and] [cov:syntax.expr.bit-or] [cov:syntax.expr.bitwise-not] [cov:syntax.expr.shift-left] [cov:syntax.expr.shift-right] [cov:syntax.expr.concat]", async () => {
    const cases = await route<Record<"mulMod" | "bits" | "shiftSum" | "unary" | "concat", Pair>>("precedence");
    expect(same(cases.mulMod)).toEqual([
      { id: "r1", v: 7 },
      { id: "r2", v: -4 },
      { id: "r3", v: 0 },
      { id: "r4", v: 10 },
    ]);
    for (const name of ["bits", "shiftSum", "unary"] as const) same(cases[name]);
    expect(same(cases.concat)).toEqual([{ id: "r1", v: "ab7" }]);
  });

  it("runs %, &, |, ~, << and >> with NULL operands and NULL on modulo by zero [cov:syntax.expr.modulo] [cov:syntax.expr.bit-and] [cov:syntax.expr.bit-or] [cov:syntax.expr.bitwise-not] [cov:syntax.expr.shift-left] [cov:syntax.expr.shift-right]", () => {
    expect(same(operators.arithmetic)).toEqual([
      { id: "r1", m: 1, x: 6, o: 15, n: -8, l: 28, r: 3 },
      { id: "r2", m: -1, x: 2, o: -5, n: 4, l: -20, r: -3 },
      { id: "r3", m: null, x: null, o: 8, n: -1, l: 0, r: 0 },
      { id: "r4", m: 0, x: 4, o: 12, n: -13, l: 48, r: 6 },
    ]);
  });

  it("concatenates with ||, NULL when an operand is NULL [cov:syntax.expr.concat]", () => {
    expect(same(operators.concat)).toEqual([
      { id: "r1", c: "ab-7", n: "abab" },
      { id: "r2", c: "x%y--5", n: "x%yx%y" },
      { id: "r3", c: "_-0", n: null },
      { id: "r4", c: "AB-12", n: "ABAB" },
    ]);
  });

  it("compares with IS, IS NOT and IS [NOT] DISTINCT FROM, where NULL is a value [cov:syntax.expr.is] [cov:syntax.expr.is-not] [cov:syntax.expr.is-distinct-from] [cov:syntax.expr.is-not-distinct-from]", () => {
    expect(same(operators.is)).toEqual(ids("r2", "r3", "r4"));
  });

  it("matches LIKE patterns case-insensitively, with ESCAPE and NOT LIKE [cov:syntax.expr.like] [cov:syntax.expr.not-like] [cov:syntax.expr.like-escape]", () => {
    expect(same(operators.like)).toEqual([ids("r1", "r4"), ids("r2"), ids("r2"), ids("r3")]);
    expect(same(operators.notLike)).toEqual(ids("r3"));
  });

  it("extracts JSON with -> and ->>, by path and by array index [cov:syntax.expr.json-extract-arrow] [cov:syntax.expr.json-extract-arrow2]", () => {
    expect(same(operators.json)).toEqual([
      { id: "r1", a: "[1,2]", s: "x", i: "1", x: null },
      { id: "r2", a: "[3]", s: "y", i: "3", x: null },
      { id: "r3", a: null, s: null, i: null, x: "20" },
      { id: "r4", a: null, s: null, i: null, x: null },
    ]);
    expect(same(operators.jsonNumber)).toEqual(ids("r1"));
  });

  it("compares row values, tests them IN VALUES rows and subqueries, and rejects rows of another arity [cov:syntax.expr.row-value]", () => {
    expect(same(operators.rowCompare)).toEqual(ids("r1", "r2", "r3", "r4"));
    expect(same(operators.rowNull)).toEqual([
      { id: "r1", c: 0 },
      { id: "r2", c: 0 },
      { id: "r3", c: null },
      { id: "r4", c: 0 },
    ]);
    expect(same(operators.rowIn)).toEqual(ids("r1", "r3", "r4"));
    expect(same(operators.rowNotIn)).toEqual(ids("r2", "r3", "r4"));
    expect(operators.rowArity.error).toMatch(/a row of 2 values cannot be compared with a row of 3/);
    expect(operators.rowQueryArity.error).toMatch(/needs a subquery with 2 columns, got 1/);
    expect(operators.handArity.error).toMatch(/row value misused|must have the same number/);
  });

  it("selects simple CASE results, NULL operands matching no WHEN [cov:syntax.expr.case-simple]", () => {
    expect(same(operators.caseOf)).toEqual([
      { id: "r1", e: "seven", o: "same", n: 7 },
      { id: "r2", e: "other", o: "same", n: 0 },
      { id: "r3", e: "zero", o: null, n: 0 },
      { id: "r4", e: "other", o: "same", n: -1 },
    ]);
    expect(same(operators.values)).toEqual([{ n: 5, s: "a'b", z: null }]);
  });

  it("runs qualified columns, *, -, parenthesized operands, >, <, <= and AND/OR with bound values like the hand-written SQL [cov:syntax.expr.table-column] [cov:syntax.expr.multiply] [cov:syntax.expr.subtract] [cov:syntax.expr.parenthesized] [cov:syntax.expr.greater] [cov:syntax.expr.less] [cov:syntax.expr.less-equal] [cov:syntax.expr.or] [cov:syntax.expr.bind-parameter-question]", async () => {
    const cases = await route<Record<"comparisons", Pair>>("forms");
    expect(same(cases.comparisons)).toEqual([
      { id: "r2", m: -10, s: -7, p: -8 },
      { id: "r3", m: 0, s: 0, p: 2 },
      { id: "r4", m: 24, s: 13, p: 26 },
    ]);
  });

  it("filters with NOT, NOT BETWEEN, NOT EXISTS and NOT IN a subquery like the hand-written SQL [cov:syntax.expr.not] [cov:syntax.expr.not-between] [cov:syntax.expr.not-exists] [cov:syntax.expr.not-in-select]", async () => {
    const cases = await route<Record<"negations", Pair>>("forms");
    expect(same(cases.negations)).toEqual([ids("r2", "r3", "r4"), ids("r2", "r4"), ids("r1", "r2", "r4"), ids("r1", "r2", "r4")]);
  });

  it("reads CURRENT_DATE, CURRENT_TIME and CURRENT_TIMESTAMP as the statement's UTC now [cov:syntax.literal-value.current-date] [cov:syntax.literal-value.current-time] [cov:syntax.literal-value.current-timestamp]", async () => {
    const cases = await route<{ pbq: Record<"d" | "t" | "ts" | "d2" | "t2" | "ts2", string>; hand: Record<"d" | "t" | "ts", string>; filtered: Pair }>("time");
    expect(cases.pbq.d).toBe(cases.pbq.d2);
    expect(cases.pbq.t).toBe(cases.pbq.t2);
    expect(cases.pbq.ts).toBe(cases.pbq.ts2);
    expect(cases.pbq.ts).toBe(`${cases.pbq.d} ${cases.pbq.t}`);
    expect(cases.hand.d).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(cases.hand.t).toMatch(/^\d\d:\d\d:\d\d$/);
    expect(Math.abs(Date.parse(`${cases.hand.ts}Z`) - Date.parse(`${cases.pbq.ts}Z`))).toBeLessThan(60_000);
    expect(same(cases.filtered)).toEqual(ids("r1", "r2", "r3", "r4"));
  });
});
