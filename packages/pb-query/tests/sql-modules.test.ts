import { describe, expect, it } from "vitest";
import { InvalidIdentifierError, PbQueryError, f, table, collection, alias } from "../src/index.js";
import { compileCondition, prepareCondition } from "../src/compiler/sql.js";
import { fn as exprFunctions } from "../src/dsl/sql-expr.js";
import {
  bm25,
  createVirtualTable,
  dbstat,
  fn,
  fts5,
  fts5vocab,
  geopoly,
  highlight,
  literal,
  match,
  param,
  pragmaTable,
  rtree,
  rtreeShadow,
  select,
  snippet,
  sqliteDbpage,
  type AliasedExpr,
} from "../src/sql.js";

const DOCS = table("md_docs", { title: f.text(), body: f.text() });
const BOXES = table("md_boxes", { id: f.number(), minx: f.number(), maxx: f.number(), label: f.text() });
const SHAPES = table("md_shapes", { _shape: f.text(), label: f.text() });
const POSTS = collection("md_posts", "base", { title: f.text() });
const SQUARE = "[[0,0],[1,0],[1,1],[0,1],[0,0]]";

/** The select of one aliased item, without FROM or over a source. */
const one = (item: AliasedExpr) => (select(item) as unknown as { compile(): { sql: string; params: Record<string, unknown> } }).compile();
const over = (item: AliasedExpr, source: typeof DOCS) => (select(item).from(source) as unknown as { compile(): { sql: string; params: Record<string, unknown> } }).compile();

describe("FTS5 tables", () => {
  it("compiles fts5() specs with column and table options [cov:module.fts5] [cov:module.fts5.unindexed] [cov:module.fts5.prefix] [cov:module.fts5.tokenize-unicode61] [cov:module.fts5.tokenize-ascii] [cov:module.fts5.tokenize-porter] [cov:module.fts5.tokenize-trigram] [cov:module.fts5.content-external] [cov:module.fts5.contentless] [cov:module.fts5.contentless-delete] [cov:module.fts5.contentless-unindexed] [cov:module.fts5.columnsize] [cov:module.fts5.detail] [cov:module.fts5.tokendata] [cov:module.fts5.locale]", () => {
    const sql = (spec: ReturnType<typeof fts5>) => createVirtualTable("md_f").using(spec).compile().sql;
    expect(sql(fts5(["title", "body"]))).toBe("CREATE VIRTUAL TABLE [[md_f]] USING fts5([[title]], [[body]])");
    expect(sql(fts5(["title", { name: "id", unindexed: true }], { prefix: [2, 3], tokenize: "unicode61 remove_diacritics 2" }))).toBe(
      "CREATE VIRTUAL TABLE [[md_f]] USING fts5([[title]], [[id]] UNINDEXED, prefix='2 3', tokenize='unicode61 remove_diacritics 2')",
    );
    expect(sql(fts5(["t"], { tokenize: "ascii" }))).toBe("CREATE VIRTUAL TABLE [[md_f]] USING fts5([[t]], tokenize='ascii')");
    expect(sql(fts5(["t"], { tokenize: "porter unicode61" }))).toBe("CREATE VIRTUAL TABLE [[md_f]] USING fts5([[t]], tokenize='porter unicode61')");
    expect(sql(fts5(["t"], { tokenize: "trigram case_sensitive 0" }))).toBe("CREATE VIRTUAL TABLE [[md_f]] USING fts5([[t]], tokenize='trigram case_sensitive 0')");
    expect(sql(fts5(["b"], { content: "md_src", contentRowid: "id" }))).toBe("CREATE VIRTUAL TABLE [[md_f]] USING fts5([[b]], content='md_src', content_rowid='id')");
    expect(sql(fts5(["t", { name: "id", unindexed: true }], { content: "", contentlessDelete: true, contentlessUnindexed: true }))).toBe(
      "CREATE VIRTUAL TABLE [[md_f]] USING fts5([[t]], [[id]] UNINDEXED, content='', contentless_delete=1, contentless_unindexed=1)",
    );
    expect(sql(fts5(["t"], { columnsize: false, detail: "column", tokendata: true, locale: true }))).toBe(
      "CREATE VIRTUAL TABLE [[md_f]] USING fts5([[t]], columnsize=0, tokendata=1, locale=1, detail='column')",
    );
  });

  it("refuses invalid columns, tokenizers, content tables and option values while building", () => {
    expect(() => fts5([] as never)).toThrow(PbQueryError);
    expect(() => fts5(["a b"])).toThrow(InvalidIdentifierError);
    expect(() => fts5(["t"], { tokenize: "icu" as never })).toThrow(PbQueryError);
    expect(() => fts5(["t"], { tokenize: "porter'); DROP" as never })).toThrow(PbQueryError);
    expect(() => fts5(["t"], { content: "a;b" })).toThrow(InvalidIdentifierError);
    expect(() => fts5(["t"], { prefix: [0] })).toThrow(PbQueryError);
    expect(() => fts5(["t"], { detail: "some" as never })).toThrow(PbQueryError);
    const using = createVirtualTable("md_f").using as (...args: unknown[]) => unknown;
    expect(() => using(fts5(["t"]), "x")).toThrow(PbQueryError);
  });

  it("compiles bm25(), highlight() and snippet() over the FTS5 hidden column, aliases included [cov:module.fts5.aux-bm25] [cov:module.fts5.aux-highlight] [cov:module.fts5.aux-snippet] [cov:fn.bm25/-1] [cov:fn.highlight/-1] [cov:fn.snippet/-1]", () => {
    expect(over(bm25(DOCS).as("r"), DOCS)).toEqual({ sql: "SELECT BM25([[md_docs.md_docs]]) AS [[r]] FROM {{md_docs}}", params: {} });
    expect(over(bm25(DOCS, 10, 1.5).as("r"), DOCS).sql).toBe("SELECT BM25([[md_docs.md_docs]], {:p0}, {:p1}) AS [[r]] FROM {{md_docs}}");
    expect(over(highlight(DOCS, 0, "<b>", "</b>").as("h"), DOCS)).toEqual({
      sql: "SELECT HIGHLIGHT([[md_docs.md_docs]], {:p0}, {:p1}, {:p2}) AS [[h]] FROM {{md_docs}}",
      params: { p0: 0, p1: "<b>", p2: "</b>" },
    });
    expect(over(snippet(DOCS, -1, "[", "]", "...", 8).as("s"), DOCS).params).toEqual({ p0: -1, p1: "[", p2: "]", p3: "...", p4: 8 });
    const d = alias(DOCS, "d");
    const query = select(bm25(d).as("r"), d.title).from(d).where(match(d, "alpha"));
    expect((query as unknown as { compile(): { sql: string } }).compile().sql).toBe(
      "SELECT BM25([[d.md_docs]]) AS [[r]], [[d.title]] AS [[title]] FROM {{md_docs}} [[d]] WHERE [[d.md_docs]] MATCH {:p0}",
    );
  });

  it("refuses non-FTS sources, collections and invalid column indexes or token counts", () => {
    expect(() => bm25(POSTS as never)).toThrow(/not the base collection md_posts/);
    expect(() => bm25({} as never)).toThrow(PbQueryError);
    expect(() => bm25(DOCS, Number.NaN)).toThrow(PbQueryError);
    expect(() => highlight(DOCS, -1, "<", ">")).toThrow(PbQueryError);
    expect(() => snippet(DOCS, 0, "<", ">", "", 0)).toThrow(PbQueryError);
    expect(() => snippet(DOCS, 0, "<", ">", "", 65)).toThrow(PbQueryError);
  });

  it("compiles the FTS5 scalar functions [cov:fn.fts5/1] [cov:fn.fts5_source_id/0] [cov:fn.fts5_locale/2] [cov:fn.fts5_insttoken/1] [cov:fn.fts5_get_locale/-1]", () => {
    expect(one(fn.fts5(literal(null)).as("v"))).toEqual({ sql: "SELECT FTS5(NULL) AS [[v]]", params: {} });
    expect(one(fn.fts5SourceId().as("v")).sql).toBe("SELECT FTS5_SOURCE_ID() AS [[v]]");
    expect(one(fn.fts5Locale("en", "alpha").as("v")).sql).toBe("SELECT CASE WHEN FTS5_LOCALE({:p0}, {:p1}) IS NULL THEN NULL ELSE hex(FTS5_LOCALE({:p0}, {:p1})) END AS [[v]]");
    expect(one(fn.fts5Insttoken("alpha").as("v")).sql).toBe("SELECT FTS5_INSTTOKEN({:p0}) AS [[v]]");
    expect(over(fn.fts5GetLocale(DOCS, 1).as("v"), DOCS).sql).toBe("SELECT FTS5_GET_LOCALE([[md_docs.md_docs]], {:p0}) AS [[v]] FROM {{md_docs}}");
    expect(() => fn.fts5GetLocale(DOCS, -1)).toThrow(PbQueryError);
  });

  it("compiles fts5vocab() specs [cov:module.fts5vocab] [cov:module.fts5vocab.row] [cov:module.fts5vocab.col] [cov:module.fts5vocab.instance]", () => {
    expect(createVirtualTable("md_v").using(fts5vocab(DOCS, "row")).compile().sql).toBe("CREATE VIRTUAL TABLE [[md_v]] USING fts5vocab([[md_docs]], [[row]])");
    expect(createVirtualTable("md_v").using(fts5vocab("md_docs", "col")).compile().sql).toBe("CREATE VIRTUAL TABLE [[md_v]] USING fts5vocab([[md_docs]], [[col]])");
    expect(createVirtualTable("md_v").using(fts5vocab("md_docs", "instance")).compile().sql).toBe("CREATE VIRTUAL TABLE [[md_v]] USING fts5vocab([[md_docs]], [[instance]])");
    expect(() => fts5vocab("md_docs", "rows" as never)).toThrow(PbQueryError);
    expect(() => fts5vocab("a b", "row")).toThrow(InvalidIdentifierError);
  });
});

describe("R*Tree and Geopoly", () => {
  it("compiles rtree() and rtree_i32 specs with typed and auxiliary columns [cov:module.rtree] [cov:module.rtree.typed-columns] [cov:module.rtree.auxiliary-columns] [cov:module.rtree_i32]", () => {
    const sql = (spec: ReturnType<typeof rtree>) => createVirtualTable("md_r").using(spec).compile().sql;
    expect(sql(rtree(["id", "minx", "maxx", "miny", "maxy"]))).toBe("CREATE VIRTUAL TABLE [[md_r]] USING rtree([[id]], [[minx]], [[maxx]], [[miny]], [[maxy]])");
    expect(sql(rtree([{ name: "id", type: "INTEGER" }, { name: "minx", type: "REAL" }, { name: "maxx", type: "REAL" }, { name: "label", type: "TEXT", auxiliary: true }, { name: "note", auxiliary: true }]))).toBe(
      "CREATE VIRTUAL TABLE [[md_r]] USING rtree([[id]] INTEGER, [[minx]] REAL, [[maxx]] REAL, +[[label]] TEXT, +[[note]])",
    );
    expect(sql(rtree(["id", "minx", "maxx"], { integer: true }))).toBe("CREATE VIRTUAL TABLE [[md_r]] USING rtree_i32([[id]], [[minx]], [[maxx]])");
  });

  it("refuses invalid R*Tree column names, type names and column counts while building", () => {
    expect(() => rtree(["id", "min x", "maxx"])).toThrow(InvalidIdentifierError);
    expect(() => rtree(["id", { name: "minx", type: "REAL); DROP TABLE x; --" }, "maxx"])).toThrow(PbQueryError);
    expect(() => rtree(["id", "minx", "maxx", { name: "+label", auxiliary: true }])).toThrow(InvalidIdentifierError);
    expect(() => rtree(["id", "minx"])).toThrow(/id column and 1 to 5 min\/max pairs/);
    expect(() => rtree(["id", { name: "a", auxiliary: true }, "minx", "maxx"])).toThrow(/auxiliary columns after the coordinates/);
    expect(() => rtree(["id", "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"])).toThrow(PbQueryError);
  });

  it("compiles R*Tree range queries and shadow-table reads [cov:module.rtree.range-query] [cov:module.rtree.shadow-tables]", () => {
    const range = select(BOXES.id).from(BOXES).where(BOXES.minx.gte(0)).where(BOXES.maxx.lte(10));
    expect((range as unknown as { compile(): { sql: string } }).compile().sql).toBe(
      "SELECT [[md_boxes.id]] AS [[id]] FROM {{md_boxes}} WHERE [[md_boxes.minx]] >= {:p0} AND [[md_boxes.maxx]] <= {:p1}",
    );
    const shadow = rtreeShadow("md_boxes");
    expect((select(shadow.node.nodeno, fn.rtreedepth(shadow.node.data).as("depth")).from(shadow.node) as unknown as { compile(): { sql: string } }).compile().sql).toBe(
      "SELECT [[md_boxes_node.nodeno]] AS [[nodeno]], RTREEDEPTH([[md_boxes_node.data]]) AS [[depth]] FROM {{md_boxes_node}}",
    );
    expect((select(shadow.node.data).from(shadow.node) as unknown as { compile(): { sql: string } }).compile().sql).toBe(
      "SELECT hex([[md_boxes_node.data]]) AS [[data]] FROM {{md_boxes_node}}",
    );
    expect((select(shadow.rowid.rowid, shadow.parent.parentnode).from(shadow.rowid, shadow.parent) as unknown as { compile(): { sql: string } }).compile().sql).toBe(
      "SELECT [[md_boxes_rowid.rowid]] AS [[rowid]], [[md_boxes_parent.parentnode]] AS [[parentnode]] FROM {{md_boxes_rowid}}, {{md_boxes_parent}}",
    );
    expect(() => rtreeShadow("a b")).toThrow(InvalidIdentifierError);
    expect(Object.isFrozen(shadow)).toBe(true);
  });

  it("compiles the R*Tree functions [cov:fn.rtreecheck/-1] [cov:fn.rtreedepth/1] [cov:fn.rtreenode/2]", () => {
    expect(one(fn.rtreecheck("md_boxes").as("v"))).toEqual({ sql: "SELECT RTREECHECK({:p0}) AS [[v]]", params: { p0: "md_boxes" } });
    expect(one(fn.rtreecheck("main", "md_boxes").as("v")).params).toEqual({ p0: "main", p1: "md_boxes" });
    const shadow = rtreeShadow("md_boxes");
    expect((select(fn.rtreenode(1, shadow.node.data).as("v")).from(shadow.node) as unknown as { compile(): { sql: string } }).compile().sql).toBe(
      "SELECT RTREENODE({:p0}, [[md_boxes_node.data]]) AS [[v]] FROM {{md_boxes_node}}",
    );
    expect(() => fn.rtreecheck("a;b")).toThrow(InvalidIdentifierError);
    expect(() => (fn.rtreecheck as (...names: string[]) => unknown)()).toThrow(PbQueryError);
  });

  it("compiles geopoly() specs and overlap/within queries [cov:module.geopoly] [cov:module.geopoly.overlap-query] [cov:module.geopoly.within-query]", () => {
    expect(createVirtualTable("md_g").using(geopoly(["label"])).compile().sql).toBe("CREATE VIRTUAL TABLE [[md_g]] USING geopoly([[label]])");
    expect(createVirtualTable("md_g").using(geopoly()).compile().sql).toBe("CREATE VIRTUAL TABLE [[md_g]] USING geopoly");
    const overlap = select(SHAPES.label).from(SHAPES).where(fn.geopolyOverlap(SHAPES._shape, SQUARE).gt(0));
    expect((overlap as unknown as { compile(): { sql: string; params: object } }).compile()).toEqual({
      sql: "SELECT [[md_shapes.label]] AS [[label]] FROM {{md_shapes}} WHERE GEOPOLY_OVERLAP([[md_shapes._shape]], {:p0}) > {:p1}",
      params: { p0: SQUARE, p1: 0 },
    });
    const within = select(SHAPES.label).from(SHAPES).where(fn.geopolyWithin(SHAPES._shape, SQUARE).gt(0));
    expect((within as unknown as { compile(): { sql: string } }).compile().sql).toContain("GEOPOLY_WITHIN([[md_shapes._shape]], {:p0}) > {:p1}");
    expect(() => geopoly(["a-b"])).toThrow(InvalidIdentifierError);
  });

  it("compiles the Geopoly functions, BLOB results through hex() [cov:fn.geopoly_area/1] [cov:fn.geopoly_bbox/1] [cov:fn.geopoly_blob/1] [cov:fn.geopoly_ccw/1] [cov:fn.geopoly_contains_point/3] [cov:fn.geopoly_debug/1] [cov:fn.geopoly_group_bbox/1] [cov:fn.geopoly_json/1] [cov:fn.geopoly_overlap/2] [cov:fn.geopoly_regular/4] [cov:fn.geopoly_svg/-1] [cov:fn.geopoly_within/2] [cov:fn.geopoly_xform/7]", () => {
    const nullableHex = (call: string) => `CASE WHEN ${call} IS NULL THEN NULL ELSE hex(${call}) END`;
    expect(one(fn.geopolyArea(SQUARE).as("v")).sql).toBe("SELECT GEOPOLY_AREA({:p0}) AS [[v]]");
    expect(one(fn.geopolyBbox(SQUARE).as("v")).sql).toBe(`SELECT ${nullableHex("GEOPOLY_BBOX({:p0})")} AS [[v]]`);
    expect(one(fn.geopolyBlob(SQUARE).as("v")).sql).toBe(`SELECT ${nullableHex("GEOPOLY_BLOB({:p0})")} AS [[v]]`);
    expect(one(fn.geopolyCcw(SQUARE).as("v")).sql).toBe(`SELECT ${nullableHex("GEOPOLY_CCW({:p0})")} AS [[v]]`);
    expect(one(fn.geopolyContainsPoint(SQUARE, 0.5, 0.5).as("v")).params).toEqual({ p0: SQUARE, p1: 0.5, p2: 0.5 });
    expect(one(fn.geopolyDebug(SQUARE).as("v")).sql).toBe("SELECT GEOPOLY_DEBUG({:p0}) AS [[v]]");
    expect(one(fn.geopolyJson(fn.geopolyBlob(SQUARE)).as("v")).sql).toBe("SELECT GEOPOLY_JSON(GEOPOLY_BLOB({:p0})) AS [[v]]");
    expect(one(fn.geopolyOverlap(SQUARE, SQUARE).as("v")).sql).toBe("SELECT GEOPOLY_OVERLAP({:p0}, {:p1}) AS [[v]]");
    expect(one(fn.geopolyRegular(0, 0, 1, 6).as("v")).sql).toBe(`SELECT ${nullableHex("GEOPOLY_REGULAR({:p0}, {:p1}, {:p2}, {:p3})")} AS [[v]]`);
    expect(one(fn.geopolySvg(SQUARE).as("v")).sql).toBe("SELECT GEOPOLY_SVG({:p0}) AS [[v]]");
    expect(one(fn.geopolySvg(SQUARE, "fill:red").as("v")).sql).toBe("SELECT GEOPOLY_SVG({:p0}, {:p1}) AS [[v]]");
    expect(one(fn.geopolyWithin(SQUARE, SQUARE).as("v")).sql).toBe("SELECT GEOPOLY_WITHIN({:p0}, {:p1}) AS [[v]]");
    expect(one(fn.geopolyXform(SQUARE, 1, 0, 0, 1, 0, 0).as("v")).sql).toBe(
      `SELECT ${nullableHex("GEOPOLY_XFORM({:p0}, {:p1}, {:p2}, {:p3}, {:p4}, {:p5}, {:p6})")} AS [[v]]`,
    );
    expect((select(fn.geopolyGroupBbox(SHAPES._shape).as("v")).from(SHAPES) as unknown as { compile(): { sql: string } }).compile().sql).toBe(
      `SELECT ${nullableHex("GEOPOLY_GROUP_BBOX([[md_shapes._shape]])")} AS [[v]] FROM {{md_shapes}}`,
    );
  });

  it("compile through compileCondition and prepareCondition to the same SQL, parameters apart from slot names and errors", () => {
    const cases: [(v: unknown) => { node: never }, unknown, unknown][] = [
      [(v) => fn.geopolyArea(SHAPES._shape).gt(v as never) as never, param.number("a"), 1],
      [(v) => fn.geopolyOverlap(SHAPES._shape, SQUARE).eq(v as never) as never, param.int("o"), 1],
      [(v) => fn.geopolyJson(SHAPES._shape).ne(v as never) as never, param.text("j"), SQUARE],
    ];
    for (const [build, slot, plainValue] of cases) {
      const plain = compileCondition(build(plainValue).node, "s");
      const prepared = prepareCondition(build(slot).node, "s");
      expect(prepared.sql).toBe(plain.sql);
      const params = Object.fromEntries([...prepared.fixed, ...prepared.slotParams.map(([name]) => [name, plainValue] as const)]);
      expect(params).toEqual(plain.params);
    }
  });
});

describe("dbstat, sqlite_dbpage and table-valued pragmas", () => {
  it("compiles dbstat reads, its aggregate form and sqlite_dbpage reads [cov:module.dbstat] [cov:module.dbstat.aggregate] [cov:module.sqlite_dbpage]", () => {
    expect((select(dbstat.name, dbstat.pageno).from(dbstat).limit(1) as unknown as { compile(): { sql: string } }).compile().sql).toBe(
      "SELECT [[dbstat.name]] AS [[name]], [[dbstat.pageno]] AS [[pageno]] FROM {{dbstat}} LIMIT 1",
    );
    expect((select(dbstat.name, dbstat.ncell).from(dbstat).where(dbstat.aggregate.eq(true)) as unknown as { compile(): { sql: string; params: object } }).compile()).toEqual({
      sql: "SELECT [[dbstat.name]] AS [[name]], [[dbstat.ncell]] AS [[ncell]] FROM {{dbstat}} WHERE [[dbstat.aggregate]] = {:p0}",
      params: { p0: true },
    });
    expect((select(sqliteDbpage.pgno).from(sqliteDbpage).limit(1) as unknown as { compile(): { sql: string } }).compile().sql).toBe(
      "SELECT [[sqlite_dbpage.pgno]] AS [[pgno]] FROM {{sqlite_dbpage}} LIMIT 1",
    );
    expect(Object.isFrozen(dbstat) && Object.isFrozen(sqliteDbpage)).toBe(true);
  });

  it("compiles a table-valued pragma as a source [cov:module.pragma]", () => {
    const columns = pragmaTable.tableInfo("md_docs").as("c");
    expect((select(columns.name).from(columns) as unknown as { compile(): { sql: string; params: object } }).compile()).toEqual({
      sql: "SELECT [[c.name]] AS [[name]] FROM pragma_table_info({:p0}) [[c]]",
      params: { p0: "md_docs" },
    });
  });
});

describe("freezing, determinism and fn", () => {
  it("freezes specs, keeps the existing fn members and compiles the same input alike", () => {
    const spec = fts5(["title"], { tokenize: "trigram" });
    expect(Object.isFrozen(spec)).toBe(true);
    expect(createVirtualTable("md_f").using(spec).compile()).toEqual(createVirtualTable("md_f").using(fts5(["title"], { tokenize: "trigram" })).compile());
    expect(Object.isFrozen(fn)).toBe(true);
    for (const [name, member] of Object.entries(exprFunctions)) expect((fn as Record<string, unknown>)[name]).toBe(member);
    expect(over(bm25(DOCS).as("r"), DOCS)).toEqual(over(bm25(DOCS).as("r"), DOCS));
  });
});
