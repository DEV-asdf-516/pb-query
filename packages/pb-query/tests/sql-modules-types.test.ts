import { describe, expectTypeOf, it } from "vitest";
import { collection, f, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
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
  pragmaTable,
  rtree,
  rtreeShadow,
  snippet,
  sqliteDbpage,
  type ModuleSpec,
  type SchemaStatement,
} from "../src/sql.js";

declare const app: JsvmApp;

const DOCS = table("md_docs", { title: f.text(), body: f.text() });
const OTHER = table("md_other", { title: f.text() });
const BOXES = table("md_boxes", { id: f.number(), minx: f.number(), maxx: f.number() });
const SHAPES = table("md_shapes", { _shape: f.text(), label: f.text() });
const POSTS = collection("md_posts", "base", { title: f.text() });
const SQUARE = "[[0,0],[1,0],[1,1],[0,1],[0,0]]";

describe("FTS5 types", () => {
  it("types fts5() specs and their options [cov:module.fts5] [cov:module.fts5.unindexed] [cov:module.fts5.prefix] [cov:module.fts5.tokenize-unicode61] [cov:module.fts5.tokenize-ascii] [cov:module.fts5.tokenize-porter] [cov:module.fts5.tokenize-trigram] [cov:module.fts5.content-external] [cov:module.fts5.contentless] [cov:module.fts5.contentless-delete] [cov:module.fts5.contentless-unindexed] [cov:module.fts5.columnsize] [cov:module.fts5.detail] [cov:module.fts5.tokendata] [cov:module.fts5.locale]", () => {
    expectTypeOf(fts5(["title", { name: "id", unindexed: true }], { prefix: [2], tokenize: "unicode61 remove_diacritics 2" })).toEqualTypeOf<ModuleSpec<"fts5">>();
    expectTypeOf(fts5(["t"], { tokenize: "ascii" })).toEqualTypeOf<ModuleSpec<"fts5">>();
    expectTypeOf(fts5(["t"], { tokenize: "porter unicode61" })).toEqualTypeOf<ModuleSpec<"fts5">>();
    expectTypeOf(fts5(["t"], { tokenize: "trigram" })).toEqualTypeOf<ModuleSpec<"fts5">>();
    expectTypeOf(fts5(["b"], { content: "md_src", contentRowid: "id", columnsize: false, detail: "none", tokendata: true, locale: true })).toEqualTypeOf<ModuleSpec<"fts5">>();
    expectTypeOf(fts5(["t"], { content: "", contentlessDelete: true, contentlessUnindexed: true })).toEqualTypeOf<ModuleSpec<"fts5">>();
    expectTypeOf(createVirtualTable("md_f").using(fts5(["t"]))).toEqualTypeOf<SchemaStatement>();
    const check = () => {
      // @ts-expect-error: tokenizers are unicode61, ascii, porter and trigram
      fts5(["t"], { tokenize: "icu" });
      // @ts-expect-error: detail is full, column or none
      fts5(["t"], { detail: "some" });
      // @ts-expect-error: fts5() needs a column
      fts5([]);
      // @ts-expect-error: an UNINDEXED column is { name, unindexed: true }
      fts5([{ name: "t" }]);
    };
    void check;
  });

  it("types bm25(), highlight() and snippet() over the FTS5 table [cov:module.fts5.aux-bm25] [cov:module.fts5.aux-highlight] [cov:module.fts5.aux-snippet] [cov:fn.bm25/-1] [cov:fn.highlight/-1] [cov:fn.snippet/-1]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(bm25(DOCS).as("r"), bm25(DOCS, 2, 1).as("w"), highlight(DOCS, 0, "<b>", "</b>").as("h"), snippet(DOCS, -1, "[", "]", "...", 8).as("s"))
        .from(DOCS)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ r: number; w: number; h: string | null; s: string | null }[]>();
      // @ts-expect-error: the auxiliary functions read the FTS5 table of the query
      createDbx(app).select(bm25(DOCS).as("r")).from(OTHER).fetch();
      // @ts-expect-error: a collection is no FTS5 table
      bm25(POSTS);
      // @ts-expect-error: weights are numbers
      bm25(DOCS, "1");
      // @ts-expect-error: snippet() needs its token count
      snippet(DOCS, 0, "[", "]", "...");
    };
    void check;
  });

  it("types the FTS5 scalar functions [cov:fn.fts5/1] [cov:fn.fts5_source_id/0] [cov:fn.fts5_locale/2] [cov:fn.fts5_insttoken/1] [cov:fn.fts5_get_locale/-1]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.fts5(literal(null)).as("a"),
          fn.fts5SourceId().as("b"),
          fn.fts5Locale("en", DOCS.title).as("c"),
          fn.fts5Insttoken(DOCS.title).as("d"),
          fn.fts5GetLocale(DOCS, 0).as("e"),
        )
        .from(DOCS)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ a: string | null; b: string; c: Uint8Array | null; d: string; e: string | null }[]>();
      // @ts-expect-error: fts5_insttoken() takes text
      fn.fts5Insttoken(1);
      // @ts-expect-error: fts5_get_locale() takes the FTS5 table
      fn.fts5GetLocale(POSTS, 0);
    };
    void check;
  });

  it("types fts5vocab() specs [cov:module.fts5vocab] [cov:module.fts5vocab.row] [cov:module.fts5vocab.col] [cov:module.fts5vocab.instance]", () => {
    expectTypeOf(fts5vocab(DOCS, "row")).toEqualTypeOf<ModuleSpec<"fts5vocab">>();
    expectTypeOf(fts5vocab("md_docs", "col")).toEqualTypeOf<ModuleSpec<"fts5vocab">>();
    expectTypeOf(fts5vocab("md_docs", "instance")).toEqualTypeOf<ModuleSpec<"fts5vocab">>();
    const check = () => {
      // @ts-expect-error: the vocabulary types are row, col and instance
      fts5vocab(DOCS, "rows");
    };
    void check;
  });
});

describe("R*Tree and Geopoly types", () => {
  it("types rtree() specs with typed and auxiliary columns [cov:module.rtree] [cov:module.rtree.typed-columns] [cov:module.rtree.auxiliary-columns] [cov:module.rtree_i32]", () => {
    expectTypeOf(rtree(["id", "minx", "maxx"])).toEqualTypeOf<ModuleSpec<"rtree" | "rtree_i32">>();
    expectTypeOf(rtree([{ name: "id", type: "INTEGER" }, { name: "minx", type: "REAL" }, "maxx", { name: "label", type: "TEXT", auxiliary: true }, { name: "note", auxiliary: true }])).toEqualTypeOf<
      ModuleSpec<"rtree" | "rtree_i32">
    >();
    expectTypeOf(rtree(["id", "minx", "maxx"], { integer: true })).toEqualTypeOf<ModuleSpec<"rtree" | "rtree_i32">>();
    const check = () => {
      // @ts-expect-error: a non-auxiliary column object needs its type
      rtree(["id", { name: "minx" }, "maxx"]);
      // @ts-expect-error: rtree() needs at least the id column
      rtree([]);
    };
    void check;
  });

  it("types R*Tree range queries and shadow tables [cov:module.rtree.range-query] [cov:module.rtree.shadow-tables]", () => {
    const shadow = rtreeShadow("md_boxes");
    const check = () => {
      expectTypeOf(createDbx(app).select(BOXES.id).from(BOXES).where(BOXES.minx.gte(0)).where(BOXES.maxx.lte(10)).fetch()).toEqualTypeOf<{ id: number }[]>();
      expectTypeOf(createDbx(app).select(shadow.node.nodeno, shadow.node.data).from(shadow.node).fetch()).toEqualTypeOf<{ nodeno: number; data: Uint8Array }[]>();
      expectTypeOf(createDbx(app).select(shadow.rowid.rowid, shadow.parent.parentnode).from(shadow.rowid, shadow.parent).fetch()).toEqualTypeOf<{ rowid: number; parentnode: number }[]>();
      // @ts-expect-error: the shadow table is a source of its own
      createDbx(app).select(shadow.node.data).from(BOXES).fetch();
    };
    void check;
  });

  it("types the R*Tree functions [cov:fn.rtreecheck/-1] [cov:fn.rtreedepth/1] [cov:fn.rtreenode/2]", () => {
    const shadow = rtreeShadow("md_boxes");
    const check = () => {
      const rows = createDbx(app)
        .select(fn.rtreecheck("md_boxes").as("a"), fn.rtreecheck("main", "md_boxes").as("b"), fn.rtreedepth(shadow.node.data).as("c"), fn.rtreenode(1, shadow.node.data).as("d"))
        .from(shadow.node)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ a: string; b: string; c: number | null; d: string | null }[]>();
      // @ts-expect-error: rtreecheck() takes one or two names
      fn.rtreecheck();
      // @ts-expect-error: rtreenode() takes the dimension count first
      fn.rtreenode("1", shadow.node.data);
    };
    void check;
  });

  it("types geopoly() specs and overlap/within queries [cov:module.geopoly] [cov:module.geopoly.overlap-query] [cov:module.geopoly.within-query]", () => {
    expectTypeOf(geopoly(["label"])).toEqualTypeOf<ModuleSpec<"geopoly">>();
    const check = () => {
      expectTypeOf(createDbx(app).select(SHAPES.label).from(SHAPES).where(fn.geopolyOverlap(SHAPES._shape, SQUARE).gt(0)).fetch()).toEqualTypeOf<{ label: string }[]>();
      expectTypeOf(createDbx(app).select(SHAPES.label).from(SHAPES).where(fn.geopolyWithin(SHAPES._shape, SQUARE).gt(0)).fetch()).toEqualTypeOf<{ label: string }[]>();
      // @ts-expect-error: geopoly() takes column names
      geopoly([1]);
    };
    void check;
  });

  it("types the Geopoly functions [cov:fn.geopoly_area/1] [cov:fn.geopoly_bbox/1] [cov:fn.geopoly_blob/1] [cov:fn.geopoly_ccw/1] [cov:fn.geopoly_contains_point/3] [cov:fn.geopoly_debug/1] [cov:fn.geopoly_group_bbox/1] [cov:fn.geopoly_json/1] [cov:fn.geopoly_overlap/2] [cov:fn.geopoly_regular/4] [cov:fn.geopoly_svg/-1] [cov:fn.geopoly_within/2] [cov:fn.geopoly_xform/7]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.geopolyArea(SHAPES._shape).as("a"),
          fn.geopolyBbox(SHAPES._shape).as("b"),
          fn.geopolyBlob(SQUARE).as("c"),
          fn.geopolyCcw(SQUARE).as("d"),
          fn.geopolyContainsPoint(SQUARE, 0.5, 0.5).as("e"),
          fn.geopolyDebug(SQUARE).as("g"),
          fn.geopolyJson(fn.geopolyBlob(SQUARE)).as("h"),
          fn.geopolyOverlap(SQUARE, SHAPES._shape).as("i"),
          fn.geopolyRegular(0, 0, 1, 6).as("j"),
          fn.geopolySvg(SQUARE, "fill:red").as("k"),
          fn.geopolyWithin(SQUARE, SQUARE).as("l"),
          fn.geopolyXform(SQUARE, 1, 0, 0, 1, 0, 0).as("m"),
        )
        .from(SHAPES)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<
        {
          a: number | null;
          b: Uint8Array | null;
          c: Uint8Array | null;
          d: Uint8Array | null;
          e: number | null;
          g: string | null;
          h: string | null;
          i: number | null;
          j: Uint8Array | null;
          k: string | null;
          l: number | null;
          m: Uint8Array | null;
        }[]
      >();
      expectTypeOf(createDbx(app).select(fn.geopolyGroupBbox(SHAPES._shape).as("v")).from(SHAPES).fetch()).toEqualTypeOf<{ v: Uint8Array | null }[]>();
      // @ts-expect-error: the point coordinates are numbers
      fn.geopolyContainsPoint(SQUARE, "0", 0);
      // @ts-expect-error: geopoly_xform() takes six coefficients
      fn.geopolyXform(SQUARE, 1, 0, 0, 1, 0);
    };
    void check;
  });
});

describe("dbstat, sqlite_dbpage and table-valued pragma types", () => {
  it("types dbstat and sqlite_dbpage rows [cov:module.dbstat] [cov:module.dbstat.aggregate] [cov:module.sqlite_dbpage]", () => {
    const check = () => {
      expectTypeOf(createDbx(app).select(dbstat.name, dbstat.path, dbstat.pgoffset).from(dbstat).where(dbstat.aggregate.eq(true)).fetch()).toEqualTypeOf<
        { name: string; path: string | null; pgoffset: number | null }[]
      >();
      expectTypeOf(createDbx(app).select(sqliteDbpage.pgno, sqliteDbpage.data).from(sqliteDbpage).fetch()).toEqualTypeOf<{ pgno: number; data: Uint8Array }[]>();
      // @ts-expect-error: aggregate is a boolean
      dbstat.aggregate.eq("yes");
    };
    void check;
  });

  it("types a table-valued pragma source [cov:module.pragma]", () => {
    const check = () => {
      const columns = pragmaTable.tableInfo("md_docs").as("c");
      expectTypeOf(createDbx(app).select(columns.name, columns.notnull).from(columns).fetch()).toEqualTypeOf<{ name: string; notnull: number }[]>();
      // @ts-expect-error: table_info needs the table name
      pragmaTable.tableInfo();
    };
    void check;
  });
});
