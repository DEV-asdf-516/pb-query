import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InvalidIdentifierError, PbQueryError, UnsafeWriteError, alias, f, table } from "../src/index.js";
import { compileDdlExpression } from "../src/compiler/sql.js";
import { createSchemaSql, type JsvmSchemaApp } from "../src/jsvm.js";
import {
  alterTable,
  cast,
  compileSchema,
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
  value,
} from "../src/sql.js";

const ITEMS = table("sc_items", { id: f.number(), name: f.text(), qty: f.number(), parent: f.number() });
const LOG = table("sc_log", { v: f.number(), note: f.text() });

describe("CREATE TABLE", () => {
  it("compiles columns with types, column constraints and table options [cov:syntax.create-table-stmt.table] [cov:syntax.create-table-stmt.if-not-exists] [cov:syntax.column-def.typed] [cov:syntax.column-def.name-only] [cov:syntax.column-def.constraints] [cov:syntax.type-name.name] [cov:syntax.type-name.one-number] [cov:syntax.type-name.two-numbers] [cov:syntax.type-name.multi-word] [cov:syntax.column-constraint.primary-key] [cov:syntax.column-constraint.primary-key-order] [cov:syntax.column-constraint.primary-key-conflict] [cov:syntax.column-constraint.autoincrement] [cov:syntax.column-constraint.not-null] [cov:syntax.column-constraint.null] [cov:syntax.column-constraint.unique] [cov:syntax.column-constraint.check] [cov:syntax.column-constraint.default-literal] [cov:syntax.column-constraint.default-signed-number] [cov:syntax.signed-number.minus] [cov:syntax.column-constraint.collate] [cov:syntax.column-constraint.named] [cov:syntax.table-options.strict] [cov:syntax.table-options.without-rowid] [cov:syntax.table-options.combined] [cov:syntax.create-table-stmt.table-options]", () => {
    const statement = createTable("sc_items")
      .ifNotExists()
      .column("id", "INTEGER", { primaryKey: { autoincrement: true } })
      .column("name", "VARCHAR(20)", { notNull: { conflict: "fail" }, unique: { name: "u_name" }, collate: "NOCASE", default: "it's" })
      .column("qty", "DECIMAL(10, 2)", { check: ITEMS.qty.gte(literal(0)), default: -1, null: true })
      .column("parent", "UNSIGNED BIG INT")
      .column("extra");
    expect(statement.compile()).toEqual({
      sql:
        "CREATE TABLE IF NOT EXISTS [[sc_items]] ([[id]] INTEGER PRIMARY KEY AUTOINCREMENT, [[name]] VARCHAR(20) NOT NULL ON CONFLICT FAIL CONSTRAINT [[u_name]] UNIQUE DEFAULT 'it''s' COLLATE NOCASE, " +
        "[[qty]] DECIMAL(10, 2) NULL CHECK ([[sc_items.qty]] >= 0) DEFAULT -1, [[parent]] UNSIGNED BIG INT, [[extra]])",
      params: {},
    });
    expect(createTable("t").column("a", "INTEGER", { primaryKey: { order: "desc", conflict: "replace" } }).strict().withoutRowid().compile().sql).toBe(
      "CREATE TABLE [[t]] ([[a]] INTEGER PRIMARY KEY DESC ON CONFLICT REPLACE) STRICT, WITHOUT ROWID",
    );
    expect(compileSchema(statement.node).kind).toBe("ddl");
  });

  it("compiles table constraints, foreign keys and conflict clauses [cov:syntax.create-table-stmt.table-constraints] [cov:syntax.table-constraint.primary-key] [cov:syntax.table-constraint.primary-key-autoincrement] [cov:syntax.table-constraint.primary-key-conflict] [cov:syntax.table-constraint.unique] [cov:syntax.table-constraint.unique-conflict] [cov:syntax.table-constraint.check] [cov:syntax.table-constraint.foreign-key] [cov:syntax.table-constraint.named] [cov:syntax.column-constraint.references] [cov:syntax.foreign-key-clause.references] [cov:syntax.foreign-key-clause.references-columns] [cov:syntax.foreign-key-clause.on-delete-cascade] [cov:syntax.foreign-key-clause.on-delete-set-null] [cov:syntax.foreign-key-clause.on-delete-set-default] [cov:syntax.foreign-key-clause.on-delete-restrict] [cov:syntax.foreign-key-clause.on-delete-no-action] [cov:syntax.foreign-key-clause.on-update-cascade] [cov:syntax.foreign-key-clause.on-update-set-null] [cov:syntax.foreign-key-clause.on-update-set-default] [cov:syntax.foreign-key-clause.on-update-restrict] [cov:syntax.foreign-key-clause.on-update-no-action] [cov:syntax.foreign-key-clause.match] [cov:syntax.foreign-key-clause.deferrable] [cov:syntax.foreign-key-clause.deferrable-initially-deferred] [cov:syntax.foreign-key-clause.deferrable-initially-immediate] [cov:syntax.foreign-key-clause.not-deferrable] [cov:syntax.conflict-clause.rollback] [cov:syntax.conflict-clause.abort] [cov:syntax.conflict-clause.fail] [cov:syntax.conflict-clause.ignore] [cov:syntax.conflict-clause.replace]", () => {
    const statement = createTable("sc_items")
      .column("id", "INTEGER")
      .column("name", "TEXT", { unique: { conflict: "ignore" } })
      .column("qty", "INTEGER", { notNull: { conflict: "rollback" } })
      .column("parent", "INTEGER", { references: { table: "sc_items", columns: ["id"], onDelete: "setNull", onUpdate: "cascade", deferrable: "initiallyDeferred", name: "fk_parent" } })
      .primaryKey(["id"], { autoincrement: true, conflict: "abort" })
      .unique(["name", "qty"], { conflict: "replace", name: "u_name_qty" })
      .check(ITEMS.qty.lt(literal(100)), { name: "qty_max" })
      .foreignKey(["parent"], { table: "sc_log", columns: ["v"], onDelete: "restrict", onUpdate: "noAction", match: "SIMPLE", deferrable: "notDeferrable" });
    expect(statement.compile().sql).toBe(
      "CREATE TABLE [[sc_items]] ([[id]] INTEGER, [[name]] TEXT UNIQUE ON CONFLICT IGNORE, [[qty]] INTEGER NOT NULL ON CONFLICT ROLLBACK, " +
        "[[parent]] INTEGER CONSTRAINT [[fk_parent]] REFERENCES [[sc_items]] ([[id]]) ON DELETE SET NULL ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED, " +
        "PRIMARY KEY ([[id]] AUTOINCREMENT) ON CONFLICT ABORT, CONSTRAINT [[u_name_qty]] UNIQUE ([[name]], [[qty]]) ON CONFLICT REPLACE, CONSTRAINT [[qty_max]] CHECK ([[sc_items.qty]] < 100), " +
        "FOREIGN KEY ([[parent]]) REFERENCES [[sc_log]] ([[v]]) ON DELETE RESTRICT ON UPDATE NO ACTION MATCH [[SIMPLE]] NOT DEFERRABLE)",
    );
    const fk = (onDelete: "setDefault" | "noAction" | "cascade", onUpdate: "setNull" | "setDefault" | "restrict", deferrable: "deferrable" | "initiallyImmediate") =>
      createTable("t").column("a", "INTEGER", { references: { table: "u", onDelete, onUpdate, deferrable } }).compile().sql;
    expect(fk("setDefault", "setNull", "deferrable")).toBe("CREATE TABLE [[t]] ([[a]] INTEGER REFERENCES [[u]] ON DELETE SET DEFAULT ON UPDATE SET NULL DEFERRABLE)");
    expect(fk("noAction", "setDefault", "initiallyImmediate")).toBe(
      "CREATE TABLE [[t]] ([[a]] INTEGER REFERENCES [[u]] ON DELETE NO ACTION ON UPDATE SET DEFAULT DEFERRABLE INITIALLY IMMEDIATE)",
    );
    expect(fk("cascade", "restrict", "deferrable")).toContain("ON DELETE CASCADE ON UPDATE RESTRICT");
  });

  it("compiles TEMP, schema-qualified and AS SELECT tables, binding the query's values [cov:syntax.create-table-stmt.temp] [cov:syntax.create-table-stmt.schema-qualified] [cov:syntax.create-table-stmt.as-select]", () => {
    expect(createTable("t").temp().column("a").compile().sql).toBe("CREATE TEMP TABLE [[t]] ([[a]])");
    expect(createTable("t").schema("main").column("a").compile().sql).toBe("CREATE TABLE [[main.t]] ([[a]])");
    expect(createTable("t").as(select(ITEMS.name).from(ITEMS).where(ITEMS.qty.gt(5))).compile()).toEqual({
      sql: "CREATE TABLE [[t]] AS SELECT [[sc_items.name]] AS [[name]] FROM {{sc_items}} WHERE [[sc_items.qty]] > {:p0}",
      params: { p0: 5 },
    });
    expect(() => createTable("t").temp().schema("main").column("a").compile()).toThrow(PbQueryError);
    expect(() => createTable("t").column("a").as(select(ITEMS.name).from(ITEMS))).toThrow(/takes its columns from the query/);
    expect(() => createTable("t").compile()).toThrow(/needs at least one column/);
  });

  it("compiles generated columns, DEFAULT (expr) and expression indexes with unqualified columns and no parameters [cov:syntax.column-constraint.generated-virtual] [cov:syntax.column-constraint.generated-stored] [cov:syntax.column-constraint.default-expr] [cov:syntax.indexed-column.expr] [cov:syntax.create-index-stmt.expression]", () => {
    const GEN = table("sc_gen", { a: f.number(), b: f.text() });
    expect(
      createTable("sc_gen")
        .column("a", "INTEGER")
        .column("b", "TEXT", { default: fn.lower(literal("X")) })
        .column("c", "INTEGER", { generated: mul(GEN.a, literal(2)) })
        .column("d", "INTEGER", { generated: { as: mul(GEN.a, literal(3)), stored: true, name: "g_d" } })
        .strict()
        .compile(),
    ).toEqual({
      sql: "CREATE TABLE [[sc_gen]] ([[a]] INTEGER, [[b]] TEXT DEFAULT (LOWER('X')), [[c]] INTEGER GENERATED ALWAYS AS (([[a]] * 2)) VIRTUAL, [[d]] INTEGER CONSTRAINT [[g_d]] GENERATED ALWAYS AS (([[a]] * 3)) STORED) STRICT",
      params: {},
    });
    expect(createIndex("sc_gidx").on(GEN, { expr: fn.lower(GEN.b), order: "desc" }, "a").where(GEN.a.gt(literal(0))).compile().sql).toBe(
      "CREATE INDEX [[sc_gidx]] ON [[sc_gen]] ((LOWER([[b]])) DESC, [[a]]) WHERE [[sc_gen.a]] > 0",
    );
    expect(compileDdlExpression(mul(GEN.a, literal(2)).node)).toBe("([[a]] * 2)");
    expect(() => compileDdlExpression(mul(GEN.a, 2).node)).toThrow(new PbQueryError("A DDL expression cannot bind values: SQLite stores it as text, so write values with literal()"));
    expect(() => createTable("sc_gen").column("c", "INTEGER", { generated: mul(GEN.a, 2) })).toThrow(/cannot bind values/);
    expect(() => createTable("sc_gen").column("c", "INTEGER", { generated: mul(ITEMS.qty, literal(2)) as never })).toThrow(/reads sc_items.qty, not a column of sc_gen/);
    expect(() => createTable("t").column("c", "TEXT", { default: fn.lower(GEN.b) as never })).toThrow(/DEFAULT \(expr\) cannot read the column b/);
    expect(() => createIndex("i").on(GEN, { expr: fn.lower(ITEMS.name) as never })).toThrow(/not a column of sc_gen/);
  });

  it("refuses bound values, bad names and types where SQLite stores the text", () => {
    expect(() => createTable("sc_items").column("a", "INTEGER", { check: ITEMS.qty.gt(1) })).toThrow(
      new PbQueryError("CHECK cannot bind values: SQLite stores it as text, so write values with literal()"),
    );
    expect(() => createTable("sc_items").check(ITEMS.name.eq("x"))).toThrow(PbQueryError);
    expect(() => createTable("t").column("a", "INT); DROP TABLE x; --")).toThrow(/Invalid column type/);
    expect(() => createTable("t;").column("a")).toThrow(InvalidIdentifierError);
    expect(() => createTable("t").column("a", "TEXT", { default: "{:p0}" })).toThrow(PbQueryError);
    expect(() => createTable("t").column("a", "TEXT", { collate: "UNICODE" as never })).toThrow(/collate must be one of BINARY, NOCASE, RTRIM/);
    expect(() => createTable("t").column("a").column("a")).toThrow(/already has the column a/);
    expect(() => createTable("t").primaryKey(["a", "b"], { autoincrement: true })).toThrow(/AUTOINCREMENT/);
  });
});

describe("ALTER, INDEX, VIEW, VIRTUAL TABLE and DROP", () => {
  it("compiles ALTER TABLE actions [cov:syntax.alter-table-stmt.rename-table] [cov:syntax.alter-table-stmt.rename-column] [cov:syntax.alter-table-stmt.add-column] [cov:syntax.alter-table-stmt.drop-column] [cov:syntax.alter-table-stmt.schema-qualified]", () => {
    expect(alterTable("sc_items").renameTo("sc_things").compile().sql).toBe("ALTER TABLE [[sc_items]] RENAME TO [[sc_things]]");
    expect(alterTable("sc_items").schema("main").renameColumn("qty", "quantity").compile().sql).toBe("ALTER TABLE [[main.sc_items]] RENAME COLUMN [[qty]] TO [[quantity]]");
    expect(alterTable("sc_items").addColumn("note", "TEXT", { default: "" }).compile().sql).toBe("ALTER TABLE [[sc_items]] ADD COLUMN [[note]] TEXT DEFAULT ''");
    expect(alterTable("sc_items").dropColumn("note").compile().sql).toBe("ALTER TABLE [[sc_items]] DROP COLUMN [[note]]");
  });

  it("compiles indexes with collations, orders and a partial WHERE [cov:syntax.create-index-stmt.index] [cov:syntax.create-index-stmt.unique] [cov:syntax.create-index-stmt.if-not-exists] [cov:syntax.create-index-stmt.multi-column] [cov:syntax.create-index-stmt.partial] [cov:syntax.create-index-stmt.schema-qualified] [cov:syntax.indexed-column.column] [cov:syntax.indexed-column.collate] [cov:syntax.indexed-column.asc] [cov:syntax.indexed-column.desc]", () => {
    const partial = createIndex("sc_idx")
      .unique()
      .ifNotExists()
      .schema("main")
      .on(ITEMS, { column: "name", collate: "NOCASE", order: "asc" }, { column: "qty", order: "desc" })
      .where(ITEMS.qty.gt(literal(0)));
    expect(partial.compile()).toEqual({
      sql: "CREATE UNIQUE INDEX IF NOT EXISTS [[main.sc_idx]] ON [[sc_items]] ([[name]] COLLATE NOCASE ASC, [[qty]] DESC) WHERE [[sc_items.qty]] > 0",
      params: {},
    });
    expect(createIndex("sc_idx2").on(ITEMS, "name").compile().sql).toBe("CREATE INDEX [[sc_idx2]] ON [[sc_items]] ([[name]])");
    expect(() => createIndex("i").on(ITEMS, "nope" as never)).toThrow(/nope is not a field of sc_items/);
    expect(() => createIndex("i").on(alias(ITEMS, "x"), "name")).toThrow(/not the alias x/);
    expect(() => createIndex("i").on(ITEMS, "name").where(ITEMS.qty.gt(0))).toThrow(PbQueryError);
  });

  it("compiles views with column lists over literal-only queries [cov:syntax.create-view-stmt.view] [cov:syntax.create-view-stmt.if-not-exists] [cov:syntax.create-view-stmt.temp] [cov:syntax.create-view-stmt.column-list] [cov:syntax.create-view-stmt.schema-qualified]", () => {
    const query = select(ITEMS.name, ITEMS.qty).from(ITEMS).where(ITEMS.qty.gt(literal(1)));
    expect(createView("sc_v").ifNotExists().schema("main").columns("n", "q").as(query).compile().sql).toBe(
      "CREATE VIEW IF NOT EXISTS [[main.sc_v]] ([[n]], [[q]]) AS SELECT [[sc_items.name]] AS [[name]], [[sc_items.qty]] AS [[qty]] FROM {{sc_items}} WHERE [[sc_items.qty]] > 1",
    );
    expect(createView("sc_v").temp().as(query).compile().sql).toMatch(/^CREATE TEMP VIEW \[\[sc_v\]\] AS SELECT/);
    expect(() => createView("sc_v").as(select(ITEMS.name).from(ITEMS).where(ITEMS.qty.gt(1)))).toThrow(/A view cannot bind values/);
    expect(() => createView("sc_v").as(select(literal(new Uint8Array([1])).as("b")))).toThrow(/BLOB column b/);
  });

  it("compiles virtual tables with module arguments [cov:syntax.create-virtual-table-stmt.virtual-table] [cov:syntax.create-virtual-table-stmt.if-not-exists] [cov:syntax.create-virtual-table-stmt.module-arguments] [cov:syntax.create-virtual-table-stmt.no-arguments] [cov:syntax.create-virtual-table-stmt.schema-qualified]", () => {
    expect(createVirtualTable("sc_fts").ifNotExists().schema("main").using("fts5", "body", ["tokenize", "porter"]).compile().sql).toBe(
      "CREATE VIRTUAL TABLE IF NOT EXISTS [[main.sc_fts]] USING fts5([[body]], tokenize='porter')",
    );
    expect(createVirtualTable("sc_stat").using("dbstat").compile().sql).toBe("CREATE VIRTUAL TABLE [[sc_stat]] USING dbstat");
    expect(() => createVirtualTable("v").using("fts5", "body); DROP TABLE x; --")).toThrow(InvalidIdentifierError);
  });

  it("compiles DROP statements [cov:syntax.drop-table-stmt.drop] [cov:syntax.drop-table-stmt.if-exists] [cov:syntax.drop-table-stmt.schema-qualified] [cov:syntax.drop-index-stmt.drop] [cov:syntax.drop-index-stmt.if-exists] [cov:syntax.drop-index-stmt.schema-qualified] [cov:syntax.drop-view-stmt.drop] [cov:syntax.drop-view-stmt.if-exists] [cov:syntax.drop-view-stmt.schema-qualified] [cov:syntax.drop-trigger-stmt.drop] [cov:syntax.drop-trigger-stmt.if-exists] [cov:syntax.drop-trigger-stmt.schema-qualified]", () => {
    expect(dropTable("t").ifExists().schema("main").compile().sql).toBe("DROP TABLE IF EXISTS [[main.t]]");
    expect(dropIndex("i").schema("main").compile().sql).toBe("DROP INDEX [[main.i]]");
    expect(dropView("v").ifExists().schema("main").compile().sql).toBe("DROP VIEW IF EXISTS [[main.v]]");
    expect(dropTrigger("tr").ifExists().schema("temp").compile().sql).toBe("DROP TRIGGER IF EXISTS [[temp.tr]]");
  });
});

describe("CREATE TRIGGER and raise()", () => {
  it("compiles timing, events, WHEN and a body over new/old rows [cov:syntax.create-trigger-stmt.trigger] [cov:syntax.create-trigger-stmt.before] [cov:syntax.create-trigger-stmt.after] [cov:syntax.create-trigger-stmt.instead-of] [cov:syntax.create-trigger-stmt.insert] [cov:syntax.create-trigger-stmt.update] [cov:syntax.create-trigger-stmt.update-of] [cov:syntax.create-trigger-stmt.delete] [cov:syntax.create-trigger-stmt.for-each-row] [cov:syntax.create-trigger-stmt.when] [cov:syntax.create-trigger-stmt.new-old] [cov:syntax.create-trigger-stmt.body-insert] [cov:syntax.create-trigger-stmt.body-update] [cov:syntax.create-trigger-stmt.body-delete] [cov:syntax.create-trigger-stmt.body-select] [cov:syntax.create-trigger-stmt.if-not-exists] [cov:syntax.create-trigger-stmt.temp] [cov:syntax.create-trigger-stmt.schema-qualified] [cov:syntax.raise-function.abort] [cov:syntax.raise-function.fail] [cov:syntax.raise-function.ignore] [cov:syntax.expr.raise] [cov:syntax.raise-function.rollback]", () => {
    const update = createTrigger("sc_tr")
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
        raise("abort", "too big").when(t.new.qty.gt(literal(1000))),
      ]);
    expect(update.compile()).toEqual({
      sql:
        "CREATE TRIGGER IF NOT EXISTS [[main.sc_tr]] AFTER UPDATE OF [[qty]] ON [[sc_items]] FOR EACH ROW WHEN [[new.qty]] > [[old.qty]] BEGIN " +
        "INSERT INTO {{sc_log}} ([[v]], [[note]]) VALUES ([[new.qty]], 'up'); UPDATE {{sc_log}} SET [[note]] = 'seen' WHERE [[sc_log.v]] = [[old.qty]]; " +
        "DELETE FROM {{sc_log}} WHERE [[sc_log.v]] < 0; SELECT [[sc_log.v]] AS [[v]] FROM {{sc_log}} WHERE [[sc_log.v]] = [[new.qty]]; SELECT RAISE(ABORT, 'too big') WHERE [[new.qty]] > 1000; END",
      params: {},
    });
    expect(
      createTrigger("a")
        .temp()
        .before("insert")
        .on(ITEMS)
        .begin(() => [raise("ignore")])
        .compile().sql,
    ).toBe("CREATE TEMP TRIGGER [[a]] BEFORE INSERT ON [[sc_items]] BEGIN SELECT RAISE(IGNORE); END");
    expect(
      createTrigger("b")
        .insteadOf("delete")
        .on(ITEMS)
        .begin((t) => [raise("fail", "no").when(t.old.id.gt(literal(0))), raise("rollback", "x")])
        .compile().sql,
    ).toBe("CREATE TRIGGER [[b]] INSTEAD OF DELETE ON [[sc_items]] BEGIN SELECT RAISE(FAIL, 'no') WHERE [[old.id]] > 0; SELECT RAISE(ROLLBACK, 'x'); END");
  });

  it("compiles UPDATE OR <mode> in a trigger body over new/old rows and refuses a bound value as the body's update does [cov:syntax.update-stmt.or-abort] [cov:syntax.update-stmt.or-fail] [cov:syntax.update-stmt.or-ignore] [cov:syntax.update-stmt.or-replace] [cov:syntax.update-stmt.or-rollback]", () => {
    const on = createTrigger("t").after("update").on(ITEMS);
    for (const mode of ["abort", "fail", "ignore", "replace", "rollback"] as const) {
      expect(on.begin((t) => [t.updateOr(mode, LOG).set({ v: t.new.qty }).where(LOG.v.eq(t.old.qty))]).compile().sql).toBe(
        `CREATE TRIGGER [[t]] AFTER UPDATE ON [[sc_items]] BEGIN UPDATE OR ${mode.toUpperCase()} {{sc_log}} SET [[v]] = [[new.qty]] WHERE [[sc_log.v]] = [[old.qty]]; END`,
      );
    }
    expect(() => on.begin((t) => [t.updateOr("ignore", LOG).set({ v: 1 }).where(LOG.v.eq(t.old.qty))])).toThrow(/A trigger body statement cannot bind values/);
    expect(() => on.begin((t) => [t.updateOr("ignore", LOG).set({ v: t.new.qty })])).toThrow(UnsafeWriteError);
    expect(() => on.begin((t) => [t.updateOr("merge" as never, LOG) as never])).toThrow(/updateOr\(\) mode must be/);
  });

  it("compiles a computed raise() message unbound with its new/old qualifiers, and a string message as before [cov:syntax.raise-function.message-expr]", () => {
    const statement = createTrigger("t")
      .before("insert")
      .on(ITEMS)
      .begin((t) => [raise("abort", concat(literal("bad qty "), cast(t.new.qty, "TEXT"), literal(" for "), t.new.name)).when(t.new.qty.lt(literal(0)))]);
    expect(statement.compile()).toEqual({
      sql: "CREATE TRIGGER [[t]] BEFORE INSERT ON [[sc_items]] BEGIN SELECT RAISE(ABORT, ('bad qty ' || CAST([[new.qty]] AS TEXT) || ' for ' || [[new.name]])) WHERE [[new.qty]] < 0; END",
      params: {},
    });
    expect(createTrigger("t").after("delete").on(ITEMS).begin((t) => [raise("fail", concat(t.old.name, literal("!")))]).compile().sql).toBe(
      "CREATE TRIGGER [[t]] AFTER DELETE ON [[sc_items]] BEGIN SELECT RAISE(FAIL, ([[old.name]] || '!')); END",
    );
    expect(createTrigger("t").after("delete").on(ITEMS).begin(() => [raise("fail", "it's")]).compile().sql).toBe(
      "CREATE TRIGGER [[t]] AFTER DELETE ON [[sc_items]] BEGIN SELECT RAISE(FAIL, 'it''s'); END",
    );
  });

  it("refuses a raise() message expression that binds a value [cov:syntax.raise-function.message-expr]", () => {
    const on = createTrigger("t").before("insert").on(ITEMS);
    expect(() => on.begin((t) => [raise("abort", concat("bad ", t.new.name))])).toThrow(PbQueryError);
    expect(() => on.begin((t) => [raise("abort", concat("bad ", t.new.name))])).toThrow(/cannot bind values/);
    expect(() => (raise as (a: string, m: unknown) => unknown)("abort", 5)).toThrow(/needs a message/);
  });

  it("refuses raise() outside a trigger body, bound values, foreign writes and forms SQLite refuses inside triggers", () => {
    expect(() => (select as (...items: unknown[]) => unknown)(raise("ignore"))).toThrow(new PbQueryError("raise() is usable only as a statement of a createTrigger() body"));
    expect(() => select(ITEMS.id).from(ITEMS).where(ITEMS.qty.eq(raise("abort", "x") as never))).toThrow(PbQueryError);
    const on = createTrigger("t").after("insert").on(ITEMS);
    expect(() => on.begin((t) => [t.insertInto(LOG).values({ v: 1, note: "x" })])).toThrow(/A trigger body statement cannot bind values/);
    expect(() => on.begin(() => [{ compile: () => ({ sql: "DROP TABLE sc_items", params: {} }) }])).toThrow(/takes writes from its begin\(\) argument/);
    const l = alias(LOG, "l");
    expect(() => on.begin((t) => [t.deleteFrom(l).where(l.v.eq(t.new.qty))])).toThrow(/cannot alias its target/);
    expect(() => on.begin((t) => [t.deleteFrom(LOG)])).toThrow(UnsafeWriteError);
    expect(() => on.begin(() => [select(value(1).as("one"))])).toThrow(/A trigger body cannot bind values/);
    expect(() => on.when(() => ITEMS.qty.gt(1) as never)).toThrow(/A trigger WHEN cannot bind values/);
    expect(() => (on as unknown as { of(c: string): unknown }).of("qty")).toThrow(/UPDATE triggers only/);
    expect(() => raise("abort", "{:p0}")).toThrow(PbQueryError);
    expect(() => (raise as (a: string) => unknown)("abort")).toThrow(/needs a message/);
  });
});

describe("schema statements as values", () => {
  it("freeze every step, branch independently and compile deterministically", () => {
    const base = createTable("t").column("a", "INTEGER");
    const strict = base.strict();
    expect(Object.isFrozen(base)).toBe(true);
    expect(Object.isFrozen(base.node)).toBe(true);
    expect(Object.isFrozen(base.node.statement)).toBe(true);
    expect(base.compile().sql).toBe("CREATE TABLE [[t]] ([[a]] INTEGER)");
    expect(strict.compile().sql).toBe("CREATE TABLE [[t]] ([[a]] INTEGER) STRICT");
    expect(base.allowSchemaChange()).not.toBe(base);
    expect(base.node.allowSchemaChange).toBeUndefined();
    expect(base.allowSchemaChange().node.allowSchemaChange).toBe(true);
    expect(base.compile()).toEqual(createTable("t").column("a", "INTEGER").compile());
  });
});

describe("createSchemaSql", () => {
  type Call = { sql: string; params: Record<string, unknown>; run: "all" | "execute" };
  const globals = globalThis as unknown as Record<string, unknown>;
  const names = ["DynamicModel", "arrayOf", "nullString", "nullInt", "nullFloat", "nullBool"];

  beforeEach(() => {
    globals["DynamicModel"] = function () {};
    globals["arrayOf"] = () => [];
    for (const name of names.slice(2)) globals[name] = () => ({});
  });
  afterEach(() => {
    for (const name of names) delete globals[name];
  });

  /** An app whose lookup returns the given names; every query is recorded. */
  function fakeApp(owned: string[] = []) {
    const calls: Call[] = [];
    const app = {
      isTransactional: () => false,
      db: () => ({
        newQuery: (sql: string) => ({
          bind: (params: Record<string, unknown>) => ({
            all: (rows: Record<string, unknown>[]) => {
              calls.push({ sql, params, run: "all" });
              rows.push(...owned.map((n) => ({ n })));
            },
            execute: () => {
              calls.push({ sql, params, run: "execute" });
            },
          }),
        }),
      }),
    } as unknown as JsvmSchemaApp;
    return { app, calls };
  }

  it("runs an opted-in statement after one bound lookup of its targets", () => {
    const { app, calls } = fakeApp();
    createSchemaSql(app).execute(createIndex("sc_idx").on(ITEMS, "name").allowSchemaChange());
    expect(calls).toEqual([
      {
        sql:
          "SELECT [[n]] FROM (SELECT {:t0} AS [[n]] UNION ALL SELECT {:t1} AS [[n]] UNION ALL SELECT [[tbl_name]] FROM [[sqlite_schema]] WHERE [[name]] COLLATE NOCASE IN ({:t0}, {:t1})) " +
          "WHERE substr([[n]], 1, 1) = '_' OR [[n]] COLLATE NOCASE IN (SELECT [[name]] FROM [[_collections]])",
        params: { t0: "sc_idx", t1: "sc_items" },
        run: "all",
      },
      { sql: "CREATE INDEX [[sc_idx]] ON [[sc_items]] ([[name]])", params: {}, run: "execute" },
    ]);
  });

  it("refuses a missing opt-in and _ targets with no query, and a collection target after the lookup only", () => {
    const { app, calls } = fakeApp(["posts"]);
    const schema = createSchemaSql(app);
    expect(() => schema.execute(createTable("sc_t").column("a"))).toThrow(new UnsafeWriteError("Schema statements run only after allowSchemaChange()"));
    expect(() => schema.execute(dropTable("_collections").allowSchemaChange())).toThrow(UnsafeWriteError);
    expect(() => schema.execute(alterTable("sc_t").renameTo("_x").allowSchemaChange())).toThrow(/cannot target _x/);
    expect(calls).toEqual([]);
    expect(() => schema.execute(dropIndex("idx_posts").allowSchemaChange())).toThrow(/cannot target posts: it is a PocketBase collection/);
    expect(calls.map((call) => call.run)).toEqual(["all"]);
    expect(() => schema.execute({ node: { statement: { kind: "select" } } } as never)).toThrow(PbQueryError);
  });
});
