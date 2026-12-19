import { f, table } from "pb-query";
import { createDbx, createSchemaSql, type JsvmApp, type JsvmSchemaApp } from "pb-query/jsvm";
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
  pragmaTable,
  rtree,
  rtreeShadow,
  snippet,
  sqliteDbpage,
  type SchemaStatement,
} from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

type App = JsvmApp & JsvmSchemaApp & RawApp;
type Row = Record<string, unknown>;

declare const nullString: () => unknown;
declare const nullFloat: () => unknown;
declare const nullInt: () => unknown;

const DOCS = table("md_docs", { title: f.text(), body: f.text() });
const TRI = table("md_tri", { title: f.text() });
const BOXES = table("md_boxes", { id: f.number(), minx: f.number(), maxx: f.number(), label: f.text() });
const SHAPES = table("md_shapes", { _shape: f.text(), label: f.text() });
const VOCAB = table("md_vocab_row", { term: f.text(), doc: f.number(), cnt: f.number() });
const SQUARE = "[[0,0],[1,0],[1,1],[0,1],[0,0]]";
const BIG = "[[-1,-1],[3,-1],[3,3],[-1,3],[-1,-1]]";

const exec = (app: RawApp, sql: string, params: Record<string, unknown> = {}): void => {
  app.db().newQuery(sql).bind(params).execute();
};

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join("");

/** DSL rows as JSON, a Uint8Array as { hex } so the spec sees it was one. */
function plain(rows: Row[]): Row[] {
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Uint8Array ? { hex: hex(value) } : value])));
}

/** Hand-written rows with the hex() text of BLOB columns as { hex }, like plain(). */
function hexRows(rows: Row[], keys: readonly string[]): Row[] {
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, keys.includes(key) && value !== null ? { hex: value } : value])));
}

/** Stored CREATE text of the objects named like the pattern. */
function schemaOf(app: RawApp, pattern: string): Row {
  const rows = rawRows(app, "SELECT name, sql FROM sqlite_schema WHERE name LIKE {:p} ESCAPE '!' AND type = 'table' AND sql LIKE 'CREATE VIRTUAL%' ORDER BY name", { p: pattern }, { name: "", sql: "" });
  return Object.fromEntries(rows.map((row) => [row["name"], row["sql"]]));
}

/** Virtual tables through fts5()/fts5vocab()/rtree()/geopoly() specs, next to their hand-written twins (mh_ names). */
function createCases(app: App) {
  exec(app, "CREATE TABLE IF NOT EXISTS md_src (id INTEGER PRIMARY KEY, b TEXT)");
  const schema = createSchemaSql(app);
  const pairs: [SchemaStatement, string][] = [
    [createVirtualTable("md_docs").using(fts5(["title", "body"], { tokenize: "unicode61 remove_diacritics 2" })), "CREATE VIRTUAL TABLE mh_docs USING fts5(title, body, tokenize='unicode61 remove_diacritics 2')"],
    [createVirtualTable("md_tri").using(fts5(["title"], { tokenize: "trigram case_sensitive 0" })), "CREATE VIRTUAL TABLE mh_tri USING fts5(title, tokenize='trigram case_sensitive 0')"],
    [createVirtualTable("md_un").using(fts5(["title", { name: "id", unindexed: true }], { prefix: [2, 3] })), "CREATE VIRTUAL TABLE mh_un USING fts5(title, id UNINDEXED, prefix='2 3')"],
    [createVirtualTable("md_ascii").using(fts5(["title"], { tokenize: "ascii" })), "CREATE VIRTUAL TABLE mh_ascii USING fts5(title, tokenize='ascii')"],
    [createVirtualTable("md_porter").using(fts5(["title"], { tokenize: "porter unicode61" })), "CREATE VIRTUAL TABLE mh_porter USING fts5(title, tokenize='porter unicode61')"],
    [createVirtualTable("md_ext").using(fts5(["b"], { content: "md_src", contentRowid: "id" })), "CREATE VIRTUAL TABLE mh_ext USING fts5(b, content='md_src', content_rowid='id')"],
    [createVirtualTable("md_cl").using(fts5(["title"], { content: "" })), "CREATE VIRTUAL TABLE mh_cl USING fts5(title, content='')"],
    [
      createVirtualTable("md_cld").using(fts5(["title", { name: "id", unindexed: true }], { content: "", contentlessDelete: true, contentlessUnindexed: true })),
      "CREATE VIRTUAL TABLE mh_cld USING fts5(title, id UNINDEXED, content='', contentless_delete=1, contentless_unindexed=1)",
    ],
    [
      createVirtualTable("md_opts").using(fts5(["title"], { columnsize: false, tokendata: true, locale: true, detail: "column" })),
      "CREATE VIRTUAL TABLE mh_opts USING fts5(title, columnsize=0, tokendata=1, locale=1, detail='column')",
    ],
    [createVirtualTable("md_vocab_row").using(fts5vocab(DOCS, "row")), "CREATE VIRTUAL TABLE mh_vocab_row USING fts5vocab(md_docs, row)"],
    [createVirtualTable("md_vocab_col").using(fts5vocab("md_docs", "col")), "CREATE VIRTUAL TABLE mh_vocab_col USING fts5vocab(md_docs, col)"],
    [createVirtualTable("md_vocab_inst").using(fts5vocab("md_docs", "instance")), "CREATE VIRTUAL TABLE mh_vocab_inst USING fts5vocab(md_docs, instance)"],
    [
      createVirtualTable("md_boxes").using(rtree([{ name: "id", type: "INTEGER" }, { name: "minx", type: "REAL" }, { name: "maxx", type: "REAL" }, { name: "label", type: "TEXT", auxiliary: true }])),
      "CREATE VIRTUAL TABLE mh_boxes USING rtree(id INTEGER, minx REAL, maxx REAL, +label TEXT)",
    ],
    [createVirtualTable("md_plain").using(rtree(["id", "minx", "maxx", "miny", "maxy"])), "CREATE VIRTUAL TABLE mh_plain USING rtree(id, minx, maxx, miny, maxy)"],
    [createVirtualTable("md_i32").using(rtree(["id", "minx", "maxx"], { integer: true })), "CREATE VIRTUAL TABLE mh_i32 USING rtree_i32(id, minx, maxx)"],
    [createVirtualTable("md_shapes").using(geopoly(["label"])), "CREATE VIRTUAL TABLE mh_shapes USING geopoly(label)"],
  ];
  const created = pairs.map(([statement, sql]) => ({ dsl: attempt(() => schema.execute(statement.allowSchemaChange())), hand: attempt(() => exec(app, sql)) }));
  return { created, dsl: schemaOf(app, "md!_%"), hand: schemaOf(app, "mh!_%") };
}

function ftsCases(app: App) {
  const db = createDbx(app);
  exec(app, "DELETE FROM md_docs");
  exec(app, "INSERT INTO md_docs (rowid, title, body) VALUES (1, 'alpha beta', 'alpha gamma alpha'), (2, 'gamma delta', 'beta alpha'), (3, 'épsilon', 'zeta')");
  exec(app, "DELETE FROM md_tri");
  exec(app, "INSERT INTO md_tri (rowid, title) VALUES (1, 'pocketbase'), (2, 'basement'), (3, 'other')");
  const ranked = {
    dsl: attempt(() =>
      db
        .select(DOCS.title, bm25(DOCS).as("r"), bm25(DOCS, 10, 1).as("w"), highlight(DOCS, 1, "[", "]").as("h"), snippet(DOCS, -1, "<", ">", "...", 3).as("s"))
        .from(DOCS)
        .where(match(DOCS, "alpha"))
        .orderBy(bm25(DOCS).asc())
        .fetch(),
    ),
    hand: attempt(() =>
      rawRows(
        app,
        "SELECT title, bm25(md_docs) AS r, bm25(md_docs, {:w0}, {:w1}) AS w, highlight(md_docs, {:c}, {:o}, {:x}) AS h, snippet(md_docs, -1, {:a}, {:b}, {:e}, {:n}) AS s " +
          "FROM md_docs WHERE md_docs MATCH {:q} ORDER BY bm25(md_docs) ASC",
        { w0: 10, w1: 1, c: 1, o: "[", x: "]", a: "<", b: ">", e: "...", n: 3, q: "alpha" },
        { title: "", r: -0, w: -0, h: nullString(), s: nullString() },
      ),
    ),
  };
  const trigram = {
    dsl: attempt(() => db.select(TRI.title, highlight(TRI, 0, "(", ")").as("h")).from(TRI).where(match(TRI, "base")).orderBy(bm25(TRI).asc(), TRI.title.asc()).fetch()),
    hand: attempt(() =>
      rawRows(app, "SELECT title, highlight(md_tri, 0, '(', ')') AS h FROM md_tri WHERE md_tri MATCH 'base' ORDER BY bm25(md_tri) ASC, title ASC", {}, { title: "", h: nullString() }),
    ),
  };
  const scalars = {
    dsl: attempt(() =>
      plain(
        db
          .select(
            DOCS.title,
            fn.fts5(literal(null)).as("a"),
            fn.fts5SourceId().as("b"),
            fn.fts5Locale("en", DOCS.title).as("c"),
            fn.fts5Insttoken(DOCS.title).as("d"),
            fn.fts5GetLocale(DOCS, 0).as("e"),
          )
          .from(DOCS)
          .where(DOCS.title.eq("alpha beta"))
          .fetch(),
      ),
    ),
    hand: attempt(() =>
      hexRows(
        rawRows(
          app,
          "SELECT title, fts5(NULL) AS a, fts5_source_id() AS b, hex(fts5_locale('en', title)) AS c, fts5_insttoken(title) AS d, fts5_get_locale(md_docs, 0) AS e FROM md_docs WHERE title = 'alpha beta'",
          {},
          { title: "", a: nullString(), b: "", c: nullString(), d: "", e: nullString() },
        ),
        ["c"],
      ),
    ),
  };
  const vocab = {
    dsl: attempt(() => db.select(VOCAB.term, VOCAB.doc, VOCAB.cnt).from(VOCAB).orderBy(VOCAB.term.asc()).fetch()),
    hand: attempt(() => rawRows(app, "SELECT term, doc, cnt FROM mh_vocab_row ORDER BY term ASC", {}, { term: "", doc: 0, cnt: 0 })),
    col: rawRows(app, "SELECT count(*) AS n FROM md_vocab_col", {}, { n: 0 })[0]?.["n"],
    instance: rawRows(app, "SELECT count(*) AS n FROM md_vocab_inst", {}, { n: 0 })[0]?.["n"],
  };
  return { ranked, trigram, scalars, vocab };
}

function rtreeCases(app: App) {
  const db = createDbx(app);
  for (const prefix of ["md", "mh"]) {
    exec(app, `DELETE FROM ${prefix}_boxes`);
    exec(app, `INSERT INTO ${prefix}_boxes (id, minx, maxx, label) VALUES (1, 0, 5, 'a'), (2, 3, 8, 'b'), (3, 9, 20, 'c')`);
  }
  const range = {
    dsl: attempt(() => db.select(BOXES.id, BOXES.label).from(BOXES).where(BOXES.minx.gte(0)).where(BOXES.maxx.lte(10)).orderBy(BOXES.id.asc()).fetch()),
    hand: attempt(() => rawRows(app, "SELECT id, label FROM mh_boxes WHERE minx >= {:a} AND maxx <= {:b} ORDER BY id ASC", { a: 0, b: 10 }, { id: 0, label: "" })),
  };
  const shadow = rtreeShadow("md_boxes");
  const nodes = {
    dsl: attempt(() =>
      plain(db.select(shadow.node.nodeno, shadow.node.data, fn.rtreedepth(shadow.node.data).as("depth"), fn.rtreenode(1, shadow.node.data).as("entries")).from(shadow.node).fetch()),
    ),
    hand: attempt(() =>
      hexRows(
        rawRows(app, "SELECT nodeno, hex(data) AS data, rtreedepth(data) AS depth, rtreenode(1, data) AS entries FROM md_boxes_node", {}, { nodeno: 0, data: "", depth: nullInt(), entries: nullString() }),
        ["data"],
      ),
    ),
    rowid: attempt(() => db.select(shadow.rowid.rowid, shadow.rowid.nodeno).from(shadow.rowid).orderBy(shadow.rowid.rowid.asc()).fetch()),
    rowidHand: attempt(() => rawRows(app, "SELECT rowid, nodeno FROM md_boxes_rowid ORDER BY rowid ASC", {}, { rowid: 0, nodeno: 0 })),
    parent: attempt(() => db.select(shadow.parent.nodeno, shadow.parent.parentnode).from(shadow.parent).fetch()),
    parentHand: attempt(() => rawRows(app, "SELECT nodeno, parentnode FROM md_boxes_parent", {}, { nodeno: 0, parentnode: 0 })),
  };
  const check = {
    dsl: attempt(() => db.select(fn.rtreecheck("md_boxes").as("a"), fn.rtreecheck("main", "md_boxes").as("b")).fetch()),
    hand: attempt(() => rawRows(app, "SELECT rtreecheck('md_boxes') AS a, rtreecheck('main', 'md_boxes') AS b", {}, { a: "", b: "" })),
  };
  return { range, nodes, check };
}

function geopolyCases(app: App) {
  const db = createDbx(app);
  exec(app, "DELETE FROM md_shapes");
  exec(app, "INSERT INTO md_shapes (_shape, label) VALUES ({:s}, 'square'), ('[[5,5],[6,5],[6,6],[5,6],[5,5]]', 'far')", { s: SQUARE });
  const queries = {
    overlap: {
      dsl: attempt(() => db.select(SHAPES.label).from(SHAPES).where(fn.geopolyOverlap(SHAPES._shape, "[[0,0],[2,0],[2,2],[0,2],[0,0]]").gt(0)).fetch()),
      hand: attempt(() => rawRows(app, "SELECT label FROM md_shapes WHERE geopoly_overlap(_shape, {:p}) > 0", { p: "[[0,0],[2,0],[2,2],[0,2],[0,0]]" }, { label: "" })),
    },
    within: {
      dsl: attempt(() => db.select(SHAPES.label).from(SHAPES).where(fn.geopolyWithin(SHAPES._shape, BIG).gt(0)).fetch()),
      hand: attempt(() => rawRows(app, "SELECT label FROM md_shapes WHERE geopoly_within(_shape, {:p}) > 0", { p: BIG }, { label: "" })),
    },
  };
  const functions = {
    dsl: attempt(() =>
      plain(
        db
          .select(
            fn.geopolyArea(SQUARE).as("area"),
            fn.geopolyBbox(SQUARE).as("bbox"),
            fn.geopolyBlob(SQUARE).as("blob"),
            fn.geopolyCcw(SQUARE).as("ccw"),
            fn.geopolyContainsPoint(SQUARE, 0.5, 0.5).as("contains"),
            fn.geopolyDebug(SQUARE).as("debug"),
            fn.geopolyJson(fn.geopolyBlob(SQUARE)).as("json"),
            fn.geopolyOverlap(SQUARE, BIG).as("overlap"),
            fn.geopolyRegular(0, 0, 1, 6).as("regular"),
            fn.geopolySvg(SQUARE).as("svg"),
            fn.geopolySvg(SQUARE, "fill:red").as("svgStyled"),
            fn.geopolyWithin(SQUARE, BIG).as("within"),
            fn.geopolyXform(SQUARE, 2, 0, 0, 2, 1, 1).as("xform"),
            fn.geopolyArea("not a polygon").as("bad"),
          )
          .fetch(),
      ),
    ),
    hand: attempt(() =>
      hexRows(
        rawRows(
          app,
          "SELECT geopoly_area({:s}) AS area, hex(geopoly_bbox({:s})) AS bbox, hex(geopoly_blob({:s})) AS blob, hex(geopoly_ccw({:s})) AS ccw, geopoly_contains_point({:s}, 0.5, 0.5) AS contains, " +
            "geopoly_debug({:s}) AS debug, geopoly_json(geopoly_blob({:s})) AS json, geopoly_overlap({:s}, {:b}) AS overlap, hex(geopoly_regular(0, 0, 1, 6)) AS regular, geopoly_svg({:s}) AS svg, " +
            "geopoly_svg({:s}, 'fill:red') AS svgStyled, geopoly_within({:s}, {:b}) AS within, hex(geopoly_xform({:s}, 2, 0, 0, 2, 1, 1)) AS xform, geopoly_area('not a polygon') AS bad",
          { s: SQUARE, b: BIG },
          {
            area: nullFloat(),
            bbox: nullString(),
            blob: nullString(),
            ccw: nullString(),
            contains: nullInt(),
            debug: nullString(),
            json: nullString(),
            overlap: nullInt(),
            regular: nullString(),
            svg: nullString(),
            svgStyled: nullString(),
            within: nullInt(),
            xform: nullString(),
            bad: nullFloat(),
          },
        ),
        ["bbox", "blob", "ccw", "regular", "xform"],
      ),
    ),
    group: {
      dsl: attempt(() => plain(db.select(fn.geopolyGroupBbox(SHAPES._shape).as("v")).from(SHAPES).fetch())),
      hand: attempt(() => hexRows(rawRows(app, "SELECT hex(geopoly_group_bbox(_shape)) AS v FROM md_shapes", {}, { v: nullString() }), ["v"])),
    },
  };
  return { queries, functions };
}

function eponymousCases(app: App) {
  const db = createDbx(app);
  return {
    dbstat: {
      dsl: attempt(() => db.select(dbstat.name, dbstat.pageno, dbstat.pagetype).from(dbstat).where(dbstat.name.eq("md_src")).fetch()),
      hand: attempt(() => rawRows(app, "SELECT name, pageno, pagetype FROM dbstat WHERE name = {:n}", { n: "md_src" }, { name: "", pageno: 0, pagetype: nullString() })),
    },
    aggregate: {
      dsl: attempt(() => db.select(dbstat.name, dbstat.ncell, dbstat.pgoffset).from(dbstat).where(dbstat.aggregate.eq(true)).where(dbstat.name.eq("md_src")).fetch()),
      hand: attempt(() => rawRows(app, "SELECT name, ncell, pgoffset FROM dbstat WHERE aggregate = TRUE AND name = 'md_src'", {}, { name: "", ncell: 0, pgoffset: nullFloat() })),
    },
    dbpage: {
      dsl: attempt(() => db.select(sqliteDbpage.pgno).from(sqliteDbpage).where(sqliteDbpage.pgno.lte(2)).fetch()),
      hand: attempt(() => rawRows(app, "SELECT pgno FROM sqlite_dbpage WHERE pgno <= 2", {}, { pgno: 0 })),
    },
    pragma: {
      dsl: attempt(() => {
        const columns = pragmaTable.tableInfo("md_src").as("c");
        return db.select(columns.name, columns.type).from(columns).fetch();
      }),
      hand: attempt(() => rawRows(app, "SELECT name, type FROM pragma_table_info('md_src')", {}, { name: "", type: "" })),
    },
  };
}

function guardCases(app: App) {
  const schema = createSchemaSql(app);
  return {
    noOptIn: attempt(() => schema.execute(createVirtualTable("md_nope").using(fts5(["t"])))),
    system: attempt(() => schema.execute(createVirtualTable("_md").using(rtree(["id", "a", "b"])).allowSchemaChange())),
    badColumn: attempt(() => rtree(["id", "min x", "maxx"])),
    badType: attempt(() => rtree(["id", { name: "minx", type: "REAL)" }, "maxx"])),
  };
}

export function run(app: App, name: string): unknown {
  try {
    if (name === "create") return createCases(app);
    if (name === "fts") return ftsCases(app);
    if (name === "rtree") return rtreeCases(app);
    if (name === "geopoly") return geopolyCases(app);
    if (name === "eponymous") return eponymousCases(app);
    if (name === "guards") return guardCases(app);
    return { error: `unknown case ${name}` };
  } catch (error) {
    return { error: String(error) };
  }
}
