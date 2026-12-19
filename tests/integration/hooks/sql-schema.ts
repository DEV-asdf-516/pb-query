import { collection, f, table } from "pb-query";
import { createSchemaSql, type JsvmSchemaApp } from "pb-query/jsvm";
import {
  alterTable,
  cast,
  concat,
  createIndex,
  createTable,
  createTrigger,
  createView,
  createVirtualTable,
  dropIndex,
  dropTable,
  dropTrigger,
  dropView,
  fn,
  literal,
  mul,
  raise,
  select,
  type SchemaStatement,
} from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

type App = JsvmSchemaApp & RawApp & { runInTransaction(fn: (txApp: App) => void): void };
type Row = Record<string, unknown>;

const PARENT = table("sc_parent", { id: f.number(), code: f.text() });
const ITEMS = table("sc_items", { id: f.number(), name: f.text(), qty: f.number(), parent: f.number(), note: f.text(), price: f.number(), big: f.number() });
const LOG = table("sc_log", { v: f.number(), note: f.text() });
const GEN = table("sc_gen", { a: f.number(), b: f.text() });
const POSTS = collection("sc_posts", "base", { title: f.text() });

/** The DDL statements, in order; each has a hand-written twin over sh_ names below. */
function dslStatements(): SchemaStatement[] {
  return [
    createTable("sc_parent")
      .column("id", "INTEGER", { primaryKey: { order: "asc", conflict: "abort", autoincrement: true } })
      .column("code", "TEXT", { notNull: { conflict: "fail" }, unique: { name: "u_code" }, collate: "NOCASE", default: "it's" })
      .strict(),
    createTable("sc_log").column("v", "INTEGER").column("note", "TEXT", { null: true }),
    createTable("sc_items")
      .ifNotExists()
      .column("id", "INTEGER")
      .column("name", "TEXT", { unique: { conflict: "ignore" } })
      .column("qty", "INTEGER", { notNull: { conflict: "rollback" }, default: -1, check: ITEMS.qty.gte(literal(-1)) })
      .column("parent", "INTEGER", { references: { table: "sc_parent", columns: ["id"], onDelete: "setNull", onUpdate: "cascade", deferrable: "initiallyDeferred", name: "fk_parent" } })
      .column("note", "VARCHAR(20)", { null: true })
      .column("price", "DECIMAL(10, 2)")
      .column("big", "UNSIGNED BIG INT")
      .column("extra")
      .primaryKey(["id"], { autoincrement: true, conflict: "replace" })
      .unique(["name", "price"], { conflict: "abort", name: "u_np" })
      .check(ITEMS.qty.lt(literal(1000)), { name: "qty_max" })
      .foreignKey(["big"], { table: "sc_parent", columns: ["id"], onDelete: "restrict", onUpdate: "noAction", match: "SIMPLE", deferrable: "notDeferrable" }),
    createTable("sc_fk")
      .column("a", "INTEGER", { references: { table: "sc_parent", onDelete: "cascade", onUpdate: "setNull", deferrable: "deferrable" } })
      .column("b", "INTEGER", { references: { table: "sc_parent", onDelete: "setDefault", onUpdate: "setDefault", deferrable: "initiallyImmediate" } })
      .column("c", "INTEGER", { references: { table: "sc_parent", onDelete: "noAction", onUpdate: "restrict" } })
      .column("d", "INTEGER", { primaryKey: { order: "desc", conflict: "ignore" } })
      .strict()
      .withoutRowid(),
    createTable("sc_copy").as(select(PARENT.id, PARENT.code).from(PARENT).where(PARENT.id.gt(0))),
    alterTable("sc_items").addColumn("memo", "TEXT", { default: "" }),
    alterTable("sc_items").renameColumn("memo", "memo2"),
    alterTable("sc_items").dropColumn("memo2"),
    alterTable("sc_copy").schema("main").renameTo("sc_copy2"),
    createIndex("sc_idx")
      .unique()
      .ifNotExists()
      .schema("main")
      .on(ITEMS, { column: "name", collate: "NOCASE", order: "asc" }, { column: "qty", order: "desc" })
      .where(ITEMS.qty.gt(literal(0))),
    createIndex("sc_idx2").on(ITEMS, "note"),
    createView("sc_v").ifNotExists().schema("main").columns("n", "q").as(select(ITEMS.name, ITEMS.qty).from(ITEMS).where(ITEMS.qty.gt(literal(1)))),
    createTrigger("sc_tr")
      .ifNotExists()
      .schema("main")
      .after("update")
      .on(ITEMS)
      .of("qty")
      .forEachRow()
      .when((rows) => rows.new.qty.gt(rows.old.qty))
      .begin((t) => [
        t.insertInto(LOG).values({ v: t.new.qty, note: literal("up") }),
        t.update(LOG).set({ note: literal("seen") }).where(LOG.v.eq(t.old.qty)),
        t.deleteFrom(LOG).where(LOG.v.lt(literal(0))),
        select(LOG.v).from(LOG).where(LOG.v.eq(t.new.qty)),
        raise("abort", "too big").when(t.new.qty.gt(literal(500))),
      ]),
    createTrigger("sc_skip")
      .before("insert")
      .on(ITEMS)
      .begin((t) => [raise("ignore").when(t.new.name.eq(literal("skip")))]),
    createTrigger("sc_ro")
      .insteadOf("delete")
      .on(table("sc_v", { n: f.text(), q: f.number() }))
      .begin(() => [raise("fail", "read only")]),
    createTrigger("sc_rb")
      .after("delete")
      .on(LOG)
      .begin((t) => [raise("rollback", "never").when(t.old.v.eq(literal(-999)))]),
    createTable("sc_gen")
      .column("a", "INTEGER")
      .column("b", "TEXT", { default: fn.lower(literal("X")) })
      .column("c", "INTEGER", { generated: mul(GEN.a, literal(2)) })
      .column("d", "INTEGER", { generated: { as: mul(GEN.a, literal(3)), stored: true } })
      .strict(),
    createIndex("sc_gidx").on(GEN, { expr: fn.lower(GEN.b), order: "desc" }, "a").where(GEN.a.gt(literal(0))),
    createVirtualTable("sc_fts").ifNotExists().schema("main").using("fts5", "body", ["tokenize", "porter"]),
    createVirtualTable("sc_stat").using("dbstat"),
    createTrigger("sc_msg")
      .before("insert")
      .on(LOG)
      .begin((t) => [raise("abort", concat(literal("bad v "), cast(t.new.v, "TEXT"), literal(" "), t.new.note)).when(t.new.v.lt(literal(-100)))]),
  ];
}

/** The hand-written twins of dslStatements(), over sh_ names. */
const HAND = [
  "CREATE TABLE sh_parent (id INTEGER PRIMARY KEY ASC ON CONFLICT ABORT AUTOINCREMENT, code TEXT NOT NULL ON CONFLICT FAIL CONSTRAINT u_code UNIQUE DEFAULT 'it''s' COLLATE NOCASE) STRICT",
  "CREATE TABLE sh_log (v INTEGER, note TEXT NULL)",
  "CREATE TABLE IF NOT EXISTS sh_items (id INTEGER, name TEXT UNIQUE ON CONFLICT IGNORE, qty INTEGER NOT NULL ON CONFLICT ROLLBACK CHECK (sh_items.qty >= -1) DEFAULT -1, " +
    "parent INTEGER CONSTRAINT fk_parent REFERENCES sh_parent (id) ON DELETE SET NULL ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED, note VARCHAR(20) NULL, price DECIMAL(10, 2), big UNSIGNED BIG INT, extra, " +
    "PRIMARY KEY (id AUTOINCREMENT) ON CONFLICT REPLACE, CONSTRAINT u_np UNIQUE (name, price) ON CONFLICT ABORT, CONSTRAINT qty_max CHECK (sh_items.qty < 1000), " +
    "FOREIGN KEY (big) REFERENCES sh_parent (id) ON DELETE RESTRICT ON UPDATE NO ACTION MATCH SIMPLE NOT DEFERRABLE)",
  "CREATE TABLE sh_fk (a INTEGER REFERENCES sh_parent ON DELETE CASCADE ON UPDATE SET NULL DEFERRABLE, b INTEGER REFERENCES sh_parent ON DELETE SET DEFAULT ON UPDATE SET DEFAULT DEFERRABLE INITIALLY IMMEDIATE, " +
    "c INTEGER REFERENCES sh_parent ON DELETE NO ACTION ON UPDATE RESTRICT, d INTEGER PRIMARY KEY DESC ON CONFLICT IGNORE) STRICT, WITHOUT ROWID",
  "CREATE TABLE sh_copy AS SELECT sh_parent.id AS id, sh_parent.code AS code FROM sh_parent WHERE sh_parent.id > {:p0}",
  "ALTER TABLE sh_items ADD COLUMN memo TEXT DEFAULT ''",
  "ALTER TABLE sh_items RENAME COLUMN memo TO memo2",
  "ALTER TABLE sh_items DROP COLUMN memo2",
  "ALTER TABLE main.sh_copy RENAME TO sh_copy2",
  "CREATE UNIQUE INDEX IF NOT EXISTS main.sh_idx ON sh_items (name COLLATE NOCASE ASC, qty DESC) WHERE sh_items.qty > 0",
  "CREATE INDEX sh_idx2 ON sh_items (note)",
  "CREATE VIEW IF NOT EXISTS main.sh_v (n, q) AS SELECT sh_items.name AS name, sh_items.qty AS qty FROM sh_items WHERE sh_items.qty > 1",
  "CREATE TRIGGER IF NOT EXISTS main.sh_tr AFTER UPDATE OF qty ON sh_items FOR EACH ROW WHEN new.qty > old.qty BEGIN " +
    "INSERT INTO sh_log (v, note) VALUES (new.qty, 'up'); UPDATE sh_log SET note = 'seen' WHERE sh_log.v = old.qty; DELETE FROM sh_log WHERE sh_log.v < 0; " +
    "SELECT sh_log.v AS v FROM sh_log WHERE sh_log.v = new.qty; SELECT RAISE(ABORT, 'too big') WHERE new.qty > 500; END",
  "CREATE TRIGGER sh_skip BEFORE INSERT ON sh_items BEGIN SELECT RAISE(IGNORE) WHERE new.name = 'skip'; END",
  "CREATE TRIGGER sh_ro INSTEAD OF DELETE ON sh_v BEGIN SELECT RAISE(FAIL, 'read only'); END",
  "CREATE TRIGGER sh_rb AFTER DELETE ON sh_log BEGIN SELECT RAISE(ROLLBACK, 'never') WHERE old.v = -999; END",
  "CREATE TABLE sh_gen (a INTEGER, b TEXT DEFAULT (LOWER('X')), c INTEGER GENERATED ALWAYS AS ((a * 2)) VIRTUAL, d INTEGER GENERATED ALWAYS AS ((a * 3)) STORED) STRICT",
  "CREATE INDEX sh_gidx ON sh_gen ((LOWER(b)) DESC, a) WHERE sh_gen.a > 0",
  "CREATE VIRTUAL TABLE IF NOT EXISTS main.sh_fts USING fts5(body, tokenize='porter')",
  "CREATE VIRTUAL TABLE sh_stat USING dbstat",
  "CREATE TRIGGER sh_msg BEFORE INSERT ON sh_log BEGIN SELECT RAISE(ABORT, ('bad v ' || CAST(new.v AS TEXT) || ' ' || new.note)) WHERE new.v < -100; END",
];

const DROPS = [
  [dropTrigger("sc_tr").ifExists().schema("main"), "DROP TRIGGER IF EXISTS main.sh_tr"],
  [dropView("sc_v").ifExists().schema("main"), "DROP VIEW IF EXISTS main.sh_v"],
  [dropIndex("sc_idx2").ifExists().schema("main"), "DROP INDEX IF EXISTS main.sh_idx2"],
  [dropTable("sc_fk").ifExists().schema("main"), "DROP TABLE IF EXISTS main.sh_fk"],
  [dropIndex("sc_idx"), "DROP INDEX sh_idx"],
  [dropTable("sc_copy2"), "DROP TABLE sh_copy2"],
] as const;

/** Stored schema SQL by object name, for objects whose names start with prefix. */
function schemaOf(app: RawApp, prefix: string): Row {
  const rows = rawRows(app, "SELECT name, sql FROM sqlite_schema WHERE name LIKE {:p} ESCAPE '!' AND sql IS NOT NULL ORDER BY name", { p: `${prefix}!_%` }, { name: "", sql: "" });
  const out: Row = {};
  for (const row of rows) if (row["name"] !== "sc_posts") out[row["name"] as string] = row["sql"];
  return out;
}

const exec = (app: RawApp, sql: string, params: Record<string, unknown> = {}): void => {
  app.db().newQuery(sql).bind(params).execute();
};

function ddlCases(app: App) {
  const schema = createSchemaSql(app);
  const dsl = dslStatements().map((statement) => attempt(() => schema.execute(statement.allowSchemaChange())));
  const hand = HAND.map((sql) => attempt(() => exec(app, sql, sql.includes("{:p0}") ? { p0: 0 } : {})));
  const created = { dsl: schemaOf(app, "sc"), hand: schemaOf(app, "sh") };
  const columns = {
    dsl: rawRows(app, "SELECT name, type, \"notnull\", dflt_value, pk FROM pragma_table_info('sc_items')", {}, { name: "", type: "", notnull: 0, dflt_value: nullString(), pk: 0 }),
    hand: rawRows(app, "SELECT name, type, \"notnull\", dflt_value, pk FROM pragma_table_info('sh_items')", {}, { name: "", type: "", notnull: 0, dflt_value: nullString(), pk: 0 }),
  };
  const behaviour: Row = {};
  for (const prefix of ["sc", "sh"]) {
    behaviour[prefix] = {
      check: attempt(() => exec(app, `INSERT INTO ${prefix}_items (name, qty) VALUES ('neg', -5)`)),
      insert: attempt(() => exec(app, `INSERT INTO ${prefix}_items (name, qty) VALUES ('a', 1), ('a', 2), ('skip', 3)`)),
      update: attempt(() => exec(app, `UPDATE ${prefix}_items SET qty = 7 WHERE name = 'a'`)),
      raise: attempt(() => exec(app, `UPDATE ${prefix}_items SET qty = 600 WHERE name = 'a'`)),
      readOnly: attempt(() => exec(app, `DELETE FROM ${prefix}_v`)),
      items: rawRows(app, `SELECT name, qty FROM ${prefix}_items ORDER BY name`, {}, { name: "", qty: 0 }),
      log: rawRows(app, `SELECT v, note FROM ${prefix}_log ORDER BY v`, {}, { v: 0, note: nullString() }),
      view: rawRows(app, `SELECT n, q FROM ${prefix}_v`, {}, { n: "", q: 0 }),
      fts: attempt(() => exec(app, `INSERT INTO ${prefix}_fts (body) VALUES ('running fast')`)),
      generated: attempt(() => exec(app, `INSERT INTO ${prefix}_gen (a) VALUES (2)`)),
      gen: rawRows(app, `SELECT a, b, c, d FROM ${prefix}_gen`, {}, { a: 0, b: "", c: 0, d: 0 }),
      match: rawRows(app, `SELECT body FROM ${prefix}_fts WHERE ${prefix}_fts MATCH 'run'`, {}, { body: "" }),
      message: attempt(() => exec(app, `INSERT INTO ${prefix}_log (v, note) VALUES ({:v}, {:n})`, { v: -101, n: prefix })),
    };
  }
  const drops = DROPS.map(([statement, sql]) => ({ dsl: attempt(() => schema.execute(statement.allowSchemaChange())), hand: attempt(() => exec(app, sql)) }));
  const dropped = { dsl: Object.keys(schemaOf(app, "sc")), hand: Object.keys(schemaOf(app, "sh")) };
  return { dsl, hand, created, columns, behaviour, drops, dropped };
}

/** TEMP objects live on one connection, so they are created, read and dropped inside one transaction. */
function tempCases(app: App) {
  let out: unknown;
  app.runInTransaction((tx) => {
    const schema = createSchemaSql(tx);
    const run = (statement: SchemaStatement) => attempt(() => schema.execute(statement.allowSchemaChange()));
    const steps = [
      run(createTable("sc_tmp").temp().column("a", "INTEGER")),
      run(createView("sc_tmpv").temp().schema("temp").as(select(LOG.v).from(LOG))),
      run(createTrigger("sc_tmptr").temp().after("insert").on(table("sc_tmp", { a: f.number() })).begin(() => [raise("ignore")])),
    ];
    const temp = rawRows(tx, "SELECT type, name FROM sqlite_temp_schema WHERE name LIKE 'sc!_%' ESCAPE '!' ORDER BY name", {}, { type: "", name: "" });
    const cleanup = [run(dropTrigger("sc_tmptr").schema("temp")), run(dropView("sc_tmpv").schema("temp")), run(dropTable("sc_tmp").schema("temp"))];
    out = { steps, temp, cleanup, transactional: tx.isTransactional() };
  });
  return out;
}

function guardCases(app: App) {
  const schema = createSchemaSql(app);
  const before = Object.keys(schemaOf(app, "sc")).length + Object.keys(schemaOf(app, "idx")).length;
  const results = {
    noOptIn: attempt(() => schema.execute(createTable("sc_nope").column("a"))),
    system: attempt(() => schema.execute(dropTable("_collections").allowSchemaChange())),
    collection: attempt(() => schema.execute(createIndex("sc_posts_idx").on(POSTS, "title").allowSchemaChange())),
    collectionCase: attempt(() => schema.execute(alterTable("SC_POSTS").addColumn("x").allowSchemaChange())),
    collectionIndex: attempt(() => schema.execute(dropIndex("idx_sc_posts_title").allowSchemaChange())),
  };
  const after = Object.keys(schemaOf(app, "sc")).length + Object.keys(schemaOf(app, "idx")).length;
  const posts = rawRows(app, "SELECT name FROM pragma_table_info('sc_posts') ORDER BY cid", {}, { name: "" }).map((row) => row["name"]);
  return { results, before, after, posts };
}

declare const nullString: () => unknown;

export function run(app: App, name: string): unknown {
  try {
    if (name === "ddl") return ddlCases(app);
    if (name === "temp") return tempCases(app);
    if (name === "guards") return guardCases(app);
    return { error: `unknown case ${name}` };
  } catch (error) {
    return { error: String(error) };
  }
}
