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
  | "noFrom"
  | "star"
  | "starOf"
  | "values"
  | "valuesDerived"
  | "fromMultiple"
  | "joinGroup"
  | "indexedBy"
  | "notIndexed"
  | "inTable"
  | "notInTable"
  | "inTableFunction"
  | "schemaTables";
type ListPair = { pbq: { rows: Record<string, unknown>[][] } | { error: string }; hand: { rows: Record<string, unknown>[][] } | { error: string } };
type Cases = Record<PairName, Pair> & Record<"tableRefs" | "selectCore" | "functionArgs", ListPair> & {
  duplicateStar: { error: string };
  badSchema: { error: string };
  unknownIndex: { error: string };
  indexedPlan: string[];
};

/** Asserts a pair of DSL/vanilla result lists is equal and returns the DSL lists. */
function sameLists(pair: ListPair): Record<string, unknown>[][] {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: Record<string, unknown>[][] }).rows;
}

/** Asserts a DSL/vanilla pair is equal and returns the DSL rows. */
function same(pair: Pair): Record<string, unknown>[] {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: Record<string, unknown>[] }).rows;
}

describe("SELECT sources and result columns against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let cases: Cases;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-select-sources-hooks-"));
    await bundleHooks(join(hooksSource, "sql-select-sources.ts"), "esbuild", join(bundleDir, "sql-select-sources.js"));
    await copyFile(join(hooksSource, "sql-select-sources-routes.pb.js"), join(bundleDir, "sql-select-sources-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "ss_items",
      type: "base",
      fields: [
        { name: "ref", type: "text", required: true },
        { name: "score", type: "number" },
      ],
      indexes: ["CREATE INDEX idx_ss_items_ref ON ss_items (ref)"],
    });
    for (const [name, field] of [
      ["ss_tags", "label"],
      ["ss_notes", "body"],
    ] as const) {
      await superuser.collections.create({
        name,
        type: "base",
        fields: [
          { name: "ref", type: "text", required: true },
          { name: field, type: "text", required: true },
        ],
      });
    }
    for (const [ref, score] of [
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ] as const) {
      await superuser.collection("ss_items").create({ ref, score });
    }
    await superuser.collection("ss_tags").create({ ref: "a", label: "la" });
    await superuser.collection("ss_tags").create({ ref: "b", label: "lb" });
    await superuser.collection("ss_notes").create({ ref: "a", body: "na" });

    const response = await fetch(`${server.url}/api/pb-query-test/sql-select-sources/cases/-`);
    expect(response.status).toBe(200);
    cases = (await response.json()) as Cases;
    expect((cases as { error?: string }).error).toBeUndefined();
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("runs select(...) without from() like the hand-written SELECT [cov:syntax.select-core.no-from] [cov:syntax.expr.bind-parameter-question]", () => {
    expect(same(cases.noFrom)).toEqual([{ one: 1, sum: 5, text: "it's" }]);
  });

  it("returns star() and starOf() rows with the declared columns, null on the LEFT JOIN side, and refuses repeated keys [cov:syntax.result-column.star] [cov:syntax.result-column.table-star]", () => {
    const star = same(cases.star);
    expect(star.map((row) => [row["ref"], row["score"]])).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
    const starOf = same(cases.starOf);
    expect(starOf.map((row) => [row["ref"], row["label"], row["score"]])).toEqual([
      ["a", "la", 1],
      ["b", "lb", 2],
      [null, null, 3],
    ]);
    expect(cases.duplicateStar.error).toMatch(/Duplicate output key/);
  });

  it("runs values() as a query and as a derived table [cov:syntax.select-core.values]", () => {
    expect(same(cases.values)).toEqual([
      { column1: "a", column2: 1 },
      { column1: "b", column2: null },
    ]);
    expect(same(cases.valuesDerived)).toEqual([
      { ref: "a", n: 10, score: 1 },
      { ref: "c", n: 30, score: 3 },
    ]);
  });

  it("joins several FROM sources and a parenthesized join group as the hand-written SQL [cov:syntax.select-core.from-multiple] [cov:syntax.join-operator.comma] [cov:syntax.join-clause.nested] [cov:syntax.table-or-subquery.parenthesized-join]", () => {
    expect(same(cases.fromMultiple)).toEqual([
      { ref: "a", label: "la" },
      { ref: "b", label: "lb" },
    ]);
    expect(same(cases.joinGroup)).toEqual([
      { ref: "a", body: "na", label: "la" },
      { ref: "b", body: null, label: null },
      { ref: "c", body: null, label: null },
    ]);
  });

  it("filters by IN a one-column table, also schema-qualified and negated [cov:syntax.expr.in-table]", () => {
    expect(same(cases.inTable)).toEqual([{ ref: "a" }, { ref: "c" }]);
    expect(same(cases.notInTable)).toEqual([{ ref: "b" }]);
  });

  it("filters by IN a table-valued function [cov:syntax.expr.in-table-function]", () => {
    expect(same(cases.inTableFunction)).toEqual([{ ref: "a" }, { ref: "b" }, { ref: "c" }]);
  });

  it("reads schema-qualified tables in FROM and JOIN and their schema-qualified columns, and refuses a schema that is not an identifier [cov:syntax.table-or-subquery.schema-table] [cov:syntax.expr.schema-table-column]", () => {
    expect(same(cases.schemaTables)).toEqual([
      { ref: "b", label: "lb" },
      { ref: "c", label: null },
    ]);
    expect(cases.badSchema.error).toMatch(/Invalid schema name/);
  });

  it("reads a table, an aliased table, a lone parenthesized source, a join and an unaliased compound member subquery like the hand-written SQL [cov:syntax.table-or-subquery.table] [cov:syntax.table-or-subquery.alias] [cov:syntax.table-or-subquery.parenthesized] [cov:syntax.table-or-subquery.subquery] [cov:syntax.join-clause.single] [cov:syntax.select-core.from-join]", () => {
    expect(sameLists(cases.tableRefs)).toEqual([
      [{ ref: "a" }, { ref: "b" }, { ref: "c" }],
      [{ ref: "b" }, { ref: "c" }],
      [{ ref: "a" }, { ref: "b" }, { ref: "c" }],
      [
        { ref: "a", label: "la" },
        { ref: "b", label: "lb" },
      ],
      [{ ref: "a" }, { ref: "b" }, { ref: "c" }],
    ]);
  });

  it("runs DISTINCT, expression GROUP BY, HAVING without GROUP BY, expression and COLLATE sort terms with LIMIT/OFFSET and an ordered compound like the hand-written SQL [cov:syntax.select-core.distinct] [cov:syntax.result-column.expr] [cov:syntax.select-core.group-by-expr] [cov:syntax.select-core.having-without-group] [cov:syntax.ordering-term.expr] [cov:syntax.ordering-term.collate] [cov:syntax.simple-select-stmt.order-limit] [cov:syntax.factored-select-stmt.compound] [cov:syntax.expr.column]", () => {
    expect(sameLists(cases.selectCore)).toEqual([
      [{ ref: "a" }, { ref: "b" }],
      [
        { odd: 0, n: 1 },
        { odd: 1, n: 2 },
      ],
      [{ n: 3 }],
      [],
      [{ ref: "b" }, { ref: "a" }],
      [{ label: "lb" }, { label: "la" }],
      [{ ref: "a" }, { ref: "b" }, { ref: "c" }],
    ]);
  });

  it("calls functions with expression, no, *, DISTINCT and ORDER BY arguments like the hand-written SQL [cov:syntax.expr.function-call] [cov:syntax.function-arguments.exprs] [cov:syntax.function-arguments.none] [cov:syntax.function-arguments.star] [cov:syntax.function-arguments.distinct] [cov:syntax.function-arguments.order-by] [cov:syntax.simple-function-invocation.args] [cov:syntax.simple-function-invocation.no-args] [cov:syntax.simple-function-invocation.star]", () => {
    const [calls, aggregates] = sameLists(cases.functionArgs);
    expect(calls).toEqual([
      { ref: "a", u: "A", s: "a" },
      { ref: "b", u: "B", s: "b" },
      { ref: "c", u: "C", s: "c" },
    ]);
    expect(aggregates).toEqual([{ p: Math.PI, n: 3, k: 2, refs: '["c","b","a"]' }]);
  });

  it("forces and forbids an index with INDEXED BY and NOT INDEXED, and surfaces SQLite's error for an unknown index [cov:syntax.table-or-subquery.indexed-by] [cov:syntax.table-or-subquery.not-indexed]", () => {
    expect(same(cases.indexedBy)).toEqual([{ ref: "b" }, { ref: "c" }]);
    expect(cases.indexedPlan.join(" ")).toContain("idx_ss_items_ref");
    expect(same(cases.notIndexed)).toEqual([{ ref: "a" }]);
    expect(cases.unknownIndex.error).toMatch(/no such index: nope/);
  });
});
