import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Row = Record<string, unknown>;
type Outcome = { rows: Row[] | null } | { error: string };
type Pair = { dsl: Outcome; hand: Outcome };

const rowsOf = (outcome: Outcome | undefined) => (outcome as { rows: Row[] }).rows;
/** Stored DDL without identifier quotes, the hand-written mh_ names read as md_. */
const normalized = (sql: unknown) => String(sql).replace(/["`]/g, "").replace(/\bmh_/g, "md_");

/** Both paths returned the same non-empty rows. */
function same(pair: Pair | undefined): Row[] {
  expect(pair?.dsl).toEqual(pair?.hand);
  const rows = rowsOf(pair?.dsl);
  expect(rows.length).toBeGreaterThan(0);
  return rows;
}

describe("virtual-table modules through pb-query/sql on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  const results: Record<string, Record<string, unknown>> = {};

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-modules-hooks-"));
    await bundleHooks(join(hooksSource, "sql-modules.ts"), "esbuild", join(bundleDir, "sql-modules.js"));
    await copyFile(join(hooksSource, "sql-modules-routes.pb.js"), join(bundleDir, "sql-modules-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });
    for (const name of ["guards", "create", "fts", "rtree", "geopoly", "eponymous"]) {
      const response = await fetch(`${server.url}/api/pb-query-test/sql-modules/${name}/-`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body["error"]).toBeUndefined();
      results[name] = body;
    }
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("creates FTS5, fts5vocab, R*Tree, rtree_i32 and Geopoly tables whose stored SQL equals the hand-written CREATE VIRTUAL TABLE [cov:module.fts5] [cov:module.fts5.unindexed] [cov:module.fts5.prefix] [cov:module.fts5.tokenize-unicode61] [cov:module.fts5.tokenize-ascii] [cov:module.fts5.tokenize-porter] [cov:module.fts5.tokenize-trigram] [cov:module.fts5.content-external] [cov:module.fts5.contentless] [cov:module.fts5.contentless-delete] [cov:module.fts5.contentless-unindexed] [cov:module.fts5.columnsize] [cov:module.fts5.detail] [cov:module.fts5.tokendata] [cov:module.fts5.locale] [cov:module.fts5vocab] [cov:module.rtree] [cov:module.rtree.typed-columns] [cov:module.rtree_i32] [cov:module.geopoly]", () => {
    const create = results["create"] as { created: Pair[]; dsl: Row; hand: Row };
    expect(create.created).toEqual(create.created.map(() => ({ dsl: { rows: null }, hand: { rows: null } })));
    expect(Object.keys(create.dsl)).toHaveLength(16);
    for (const [name, sql] of Object.entries(create.dsl)) expect({ name, sql: normalized(sql) }).toEqual({ name, sql: normalized(create.hand[name.replace(/^md_/, "mh_")]) });
    expect(normalized(create.dsl["md_boxes"])).toBe("CREATE VIRTUAL TABLE md_boxes USING rtree(id INTEGER, minx REAL, maxx REAL, +label TEXT)");
    expect(normalized(create.dsl["md_i32"])).toBe("CREATE VIRTUAL TABLE md_i32 USING rtree_i32(id, minx, maxx)");
  });

  it("ranks, highlights and snips matches with bm25(), highlight() and snippet() like raw SQL, over unicode61 and trigram tables [cov:module.fts5.aux-bm25] [cov:module.fts5.aux-highlight] [cov:module.fts5.aux-snippet] [cov:fn.bm25/-1] [cov:fn.highlight/-1] [cov:fn.snippet/-1]", () => {
    const fts = results["fts"] as Record<string, Pair>;
    const ranked = same(fts["ranked"]);
    expect(ranked.map((row) => row["title"])).toEqual(["alpha beta", "gamma delta"]);
    expect(ranked[0]).toMatchObject({ h: "[alpha] gamma [alpha]", s: "<alpha> gamma <alpha>" });
    expect(typeof ranked[0]?.["r"]).toBe("number");
    expect(same(fts["trigram"])).toEqual([
      { title: "basement", h: "(base)ment" },
      { title: "pocketbase", h: "pocket(base)" },
    ]);
  });

  it("reads the FTS5 scalar functions like raw SQL, the locale BLOB as bytes [cov:fn.fts5/1] [cov:fn.fts5_source_id/0] [cov:fn.fts5_locale/2] [cov:fn.fts5_insttoken/1] [cov:fn.fts5_get_locale/-1]", () => {
    const [row] = same((results["fts"] as Record<string, Pair>)["scalars"]);
    expect(row).toMatchObject({ a: null, d: "alpha beta", e: null });
    expect(String(row?.["b"])).toMatch(/^fts5: /);
    expect((row?.["c"] as { hex: string }).hex).toMatch(/^[0-9A-F]+$/);
  });

  it("reads fts5vocab row, col and instance tables [cov:module.fts5vocab.row] [cov:module.fts5vocab.col] [cov:module.fts5vocab.instance]", () => {
    const vocab = (results["fts"] as Record<string, Pair & { col: number; instance: number }>)["vocab"];
    expect(same(vocab)[0]).toEqual({ term: "alpha", doc: 2, cnt: 4 });
    expect(vocab?.col).toBeGreaterThan(0);
    expect(vocab?.instance).toBeGreaterThan(0);
  });

  it("queries R*Tree ranges and returns the stored auxiliary value like raw SQL [cov:module.rtree.range-query] [cov:module.rtree.auxiliary-columns]", () => {
    expect(same((results["rtree"] as Record<string, Pair>)["range"])).toEqual([
      { id: 1, label: "a" },
      { id: 2, label: "b" },
    ]);
  });

  it("reads the R*Tree shadow tables and checks nodes with rtreecheck(), rtreedepth() and rtreenode() like raw SQL [cov:module.rtree.shadow-tables] [cov:fn.rtreecheck/-1] [cov:fn.rtreedepth/1] [cov:fn.rtreenode/2]", () => {
    const rtree = results["rtree"] as Record<string, Record<string, Outcome>>;
    const nodes = rtree["nodes"] as Record<string, Outcome>;
    const [node] = same({ dsl: nodes["dsl"] as Outcome, hand: nodes["hand"] as Outcome });
    expect(node).toMatchObject({ nodeno: 1, depth: 0 });
    expect((node?.["data"] as { hex: string }).hex).toMatch(/^[0-9A-F]+$/);
    expect(String(node?.["entries"])).toContain("{1 ");
    expect(same({ dsl: nodes["rowid"] as Outcome, hand: nodes["rowidHand"] as Outcome })).toHaveLength(3);
    expect(nodes["parent"]).toEqual(nodes["parentHand"]);
    expect(same(rtree["check"] as unknown as Pair)).toEqual([{ a: "ok", b: "ok" }]);
  });

  it("queries Geopoly tables with geopoly_overlap() and geopoly_within() like raw SQL [cov:module.geopoly.overlap-query] [cov:module.geopoly.within-query]", () => {
    const queries = (results["geopoly"] as Record<string, Record<string, Pair>>)["queries"];
    expect(same(queries?.["overlap"])).toEqual([{ label: "square" }]);
    expect(same(queries?.["within"])).toEqual([{ label: "square" }]);
  });

  it("reads every Geopoly function like raw SQL, BLOB results as bytes and NULL for a non-polygon [cov:fn.geopoly_area/1] [cov:fn.geopoly_bbox/1] [cov:fn.geopoly_blob/1] [cov:fn.geopoly_ccw/1] [cov:fn.geopoly_contains_point/3] [cov:fn.geopoly_debug/1] [cov:fn.geopoly_group_bbox/1] [cov:fn.geopoly_json/1] [cov:fn.geopoly_overlap/2] [cov:fn.geopoly_regular/4] [cov:fn.geopoly_svg/-1] [cov:fn.geopoly_within/2] [cov:fn.geopoly_xform/7]", () => {
    const functions = (results["geopoly"] as Record<string, Pair & { group: Pair }>)["functions"];
    const [row] = same(functions as Pair);
    expect(row).toMatchObject({ area: 1, contains: 2, overlap: 2, within: 1, debug: null, bad: null, json: "[[0.0,0.0],[1.0,0.0],[1.0,1.0],[0.0,1.0],[0.0,0.0]]" });
    for (const key of ["bbox", "blob", "ccw", "regular", "xform"]) expect((row?.[key] as { hex: string }).hex).toMatch(/^[0-9A-F]+$/);
    expect(String(row?.["svgStyled"])).toContain("fill:red");
    expect(same(functions?.group)).toHaveLength(1);
  });

  it("reads dbstat, its aggregate rows and sqlite_dbpage page numbers like raw SQL [cov:module.dbstat] [cov:module.dbstat.aggregate] [cov:module.sqlite_dbpage]", () => {
    const eponymous = results["eponymous"] as Record<string, Pair>;
    expect(same(eponymous["dbstat"])[0]).toMatchObject({ name: "md_src" });
    expect(same(eponymous["aggregate"])).toEqual([{ name: "md_src", ncell: 0, pgoffset: null }]);
    expect(same(eponymous["dbpage"])).toEqual([{ pgno: 1 }, { pgno: 2 }]);
  });

  it("reads a table-valued pragma as a source like raw SQL [cov:module.pragma]", () => {
    expect(same((results["eponymous"] as Record<string, Pair>)["pragma"])).toEqual([
      { name: "id", type: "INTEGER" },
      { name: "b", type: "TEXT" },
    ]);
  });

  it("refuses a missing opt-in, a _ name, an invalid R*Tree column name and type name before running", () => {
    const guards = results["guards"] as Record<string, { error: string }>;
    expect(guards["noOptIn"]?.error).toBe("Schema statements run only after allowSchemaChange()");
    expect(guards["system"]?.error).toMatch(/cannot target _md/);
    expect(guards["badColumn"]?.error).toMatch(/Invalid module column "min x"/);
    expect(guards["badType"]?.error).toMatch(/Invalid column type "REAL\)"/);
  });
});
