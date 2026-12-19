import { describe, expectTypeOf, it } from "vitest";
import { f, table } from "../src/index.js";
import { createSchemaSql, type JsvmSchemaApp } from "../src/jsvm.js";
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
  type CompiledSql,
  type SchemaStatement,
} from "../src/sql.js";

declare const app: JsvmSchemaApp;

const ITEMS = table("sc_items", { id: f.number(), name: f.text(), qty: f.number() });
const LOG = table("sc_log", { v: f.number(), note: f.text() });

describe("CREATE TABLE and ALTER TABLE types", () => {
  it("type column and table constraints over the table's own columns [cov:syntax.create-table-stmt.table] [cov:syntax.create-table-stmt.if-not-exists] [cov:syntax.column-def.typed] [cov:syntax.column-def.name-only] [cov:syntax.column-def.constraints] [cov:syntax.type-name.name] [cov:syntax.type-name.one-number] [cov:syntax.type-name.two-numbers] [cov:syntax.type-name.multi-word] [cov:syntax.column-constraint.primary-key] [cov:syntax.column-constraint.primary-key-order] [cov:syntax.column-constraint.primary-key-conflict] [cov:syntax.column-constraint.autoincrement] [cov:syntax.column-constraint.not-null] [cov:syntax.column-constraint.null] [cov:syntax.column-constraint.unique] [cov:syntax.column-constraint.check] [cov:syntax.column-constraint.default-literal] [cov:syntax.column-constraint.default-signed-number] [cov:syntax.signed-number.minus] [cov:syntax.column-constraint.collate] [cov:syntax.column-constraint.named] [cov:syntax.table-options.strict] [cov:syntax.table-options.without-rowid] [cov:syntax.table-options.combined] [cov:syntax.create-table-stmt.table-options] [cov:syntax.create-table-stmt.temp] [cov:syntax.create-table-stmt.schema-qualified] [cov:syntax.create-table-stmt.as-select]", () => {
    const check = () => {
      const created = createTable("sc_items")
        .ifNotExists()
        .temp()
        .column("id", "INTEGER", { primaryKey: { order: "asc", conflict: "abort", autoincrement: true } })
        .column("name", "VARCHAR(20)", { notNull: true, unique: { name: "u" }, collate: "NOCASE", default: "x", check: ITEMS.name.ne(literal("")) })
        .column("qty", "DECIMAL(10, 2)", { null: true, default: -1 })
        .column("extra")
        .strict()
        .withoutRowid();
      expectTypeOf(created).toMatchTypeOf<SchemaStatement>();
      expectTypeOf(created.compile()).toEqualTypeOf<CompiledSql>();
      createTable("t").schema("main").as(select(ITEMS.name).from(ITEMS));
      // @ts-expect-error: CHECK reads only the created table's columns
      createTable("other").column("a", "INTEGER", { check: ITEMS.qty.gt(literal(0)) });
      // @ts-expect-error: collations are BINARY, NOCASE and RTRIM
      createTable("t").column("a", "TEXT", { collate: "UNICODE" });
      // @ts-expect-error: a default is a literal value
      createTable("t").column("a", "TEXT", { default: ITEMS.name });
      // @ts-expect-error: CTAS takes a query without outer references
      createTable("t").as(select(ITEMS.name).from(LOG));
    };
    void check;
  });

  it("type table constraints and foreign keys [cov:syntax.create-table-stmt.table-constraints] [cov:syntax.table-constraint.primary-key] [cov:syntax.table-constraint.primary-key-autoincrement] [cov:syntax.table-constraint.primary-key-conflict] [cov:syntax.table-constraint.unique] [cov:syntax.table-constraint.unique-conflict] [cov:syntax.table-constraint.check] [cov:syntax.table-constraint.foreign-key] [cov:syntax.table-constraint.named] [cov:syntax.column-constraint.references] [cov:syntax.foreign-key-clause.references] [cov:syntax.foreign-key-clause.references-columns] [cov:syntax.foreign-key-clause.on-delete-cascade] [cov:syntax.foreign-key-clause.on-delete-set-null] [cov:syntax.foreign-key-clause.on-delete-set-default] [cov:syntax.foreign-key-clause.on-delete-restrict] [cov:syntax.foreign-key-clause.on-delete-no-action] [cov:syntax.foreign-key-clause.on-update-cascade] [cov:syntax.foreign-key-clause.on-update-set-null] [cov:syntax.foreign-key-clause.on-update-set-default] [cov:syntax.foreign-key-clause.on-update-restrict] [cov:syntax.foreign-key-clause.on-update-no-action] [cov:syntax.foreign-key-clause.match] [cov:syntax.foreign-key-clause.deferrable] [cov:syntax.foreign-key-clause.deferrable-initially-deferred] [cov:syntax.foreign-key-clause.deferrable-initially-immediate] [cov:syntax.foreign-key-clause.not-deferrable] [cov:syntax.conflict-clause.rollback] [cov:syntax.conflict-clause.abort] [cov:syntax.conflict-clause.fail] [cov:syntax.conflict-clause.ignore] [cov:syntax.conflict-clause.replace]", () => {
    const check = () => {
      createTable("sc_items")
        .column("id", "INTEGER", { notNull: { conflict: "rollback" }, unique: { conflict: "ignore" } })
        .column("parent", "INTEGER", { references: { table: "sc_items", columns: ["id"], onDelete: "cascade", onUpdate: "setNull", deferrable: "initiallyDeferred" } })
        .primaryKey(["id"], { autoincrement: true, conflict: "fail", name: "pk" })
        .unique(["parent"], { conflict: "replace" })
        .check(ITEMS.qty.lt(literal(100)))
        .foreignKey(["parent"], { table: "sc_log", columns: ["v"], onDelete: "setDefault", onUpdate: "restrict", match: "SIMPLE", deferrable: "notDeferrable" });
      createTable("t").column("a", "INTEGER", { references: { table: "u", onDelete: "noAction", onUpdate: "cascade", deferrable: "deferrable" } });
      createTable("t").column("a", "INTEGER", { references: { table: "u", onDelete: "restrict", onUpdate: "noAction", deferrable: "initiallyImmediate" } });
      createTable("t").column("a", "INTEGER", { references: { table: "u", onDelete: "setNull", onUpdate: "setDefault" } });
      // @ts-expect-error: unknown foreign key action
      createTable("t").column("a", "INTEGER", { references: { table: "u", onDelete: "drop" } });
      // @ts-expect-error: unknown conflict action
      createTable("t").primaryKey(["a"], { conflict: "skip" });
      // @ts-expect-error: a table constraint list is never empty
      createTable("t").unique([]);
    };
    void check;
  });

  it("type ALTER TABLE actions [cov:syntax.alter-table-stmt.rename-table] [cov:syntax.alter-table-stmt.rename-column] [cov:syntax.alter-table-stmt.add-column] [cov:syntax.alter-table-stmt.drop-column] [cov:syntax.alter-table-stmt.schema-qualified]", () => {
    const check = () => {
      expectTypeOf(alterTable("sc_items").schema("main").renameTo("x")).toEqualTypeOf<SchemaStatement>();
      alterTable("sc_items").renameColumn("qty", "quantity");
      alterTable("sc_items").addColumn("note", "TEXT", { check: ITEMS.qty.gt(literal(0)) });
      alterTable("sc_items").dropColumn("note");
      // @ts-expect-error: an added CHECK reads only the altered table
      alterTable("other").addColumn("note", "TEXT", { check: ITEMS.qty.gt(literal(0)) });
    };
    void check;
  });
});

describe("DDL expression types", () => {
  it("type generated columns and expression indexes over the table and DEFAULT (expr) over no column [cov:syntax.column-constraint.generated-virtual] [cov:syntax.column-constraint.generated-stored] [cov:syntax.column-constraint.default-expr] [cov:syntax.indexed-column.expr] [cov:syntax.create-index-stmt.expression]", () => {
    const check = () => {
      createTable("sc_items")
        .column("a", "INTEGER", { generated: mul(ITEMS.qty, literal(2)) })
        .column("b", "INTEGER", { generated: { as: mul(ITEMS.qty, literal(3)), stored: true } })
        .column("c", "TEXT", { default: fn.lower(literal("X")) });
      createIndex("i").on(ITEMS, { expr: fn.lower(ITEMS.name), order: "desc" });
      // @ts-expect-error: a generated column reads only the created table
      createTable("other").column("a", "INTEGER", { generated: mul(ITEMS.qty, literal(2)) });
      // @ts-expect-error: DEFAULT (expr) reads no column
      createTable("sc_items").column("c", "TEXT", { default: fn.lower(ITEMS.name) });
      // @ts-expect-error: an index expression reads only the indexed table
      createIndex("i").on(ITEMS, { expr: fn.lower(LOG.note) });
    };
    void check;
  });
});

describe("index, view, virtual table and drop types", () => {
  it("type indexed columns by the table's fields and the WHERE by its alias [cov:syntax.create-index-stmt.index] [cov:syntax.create-index-stmt.unique] [cov:syntax.create-index-stmt.if-not-exists] [cov:syntax.create-index-stmt.multi-column] [cov:syntax.create-index-stmt.partial] [cov:syntax.create-index-stmt.schema-qualified] [cov:syntax.indexed-column.column] [cov:syntax.indexed-column.collate] [cov:syntax.indexed-column.asc] [cov:syntax.indexed-column.desc]", () => {
    const check = () => {
      createIndex("i").unique().ifNotExists().schema("main").on(ITEMS, "name", { column: "qty", order: "desc", collate: "BINARY" }, { column: "id", order: "asc" }).where(ITEMS.qty.gt(literal(0)));
      // @ts-expect-error: nope is not a field of sc_items
      createIndex("i").on(ITEMS, "nope");
      // @ts-expect-error: the WHERE reads only the indexed table
      createIndex("i").on(ITEMS, "name").where(LOG.v.gt(literal(0)));
      // @ts-expect-error: an index needs a column
      createIndex("i").on(ITEMS);
    };
    void check;
  });

  it("type views over queries without outer references [cov:syntax.create-view-stmt.view] [cov:syntax.create-view-stmt.if-not-exists] [cov:syntax.create-view-stmt.temp] [cov:syntax.create-view-stmt.column-list] [cov:syntax.create-view-stmt.schema-qualified]", () => {
    const check = () => {
      createView("v").temp().ifNotExists().schema("temp").columns("n").as(select(ITEMS.name).from(ITEMS));
      // @ts-expect-error: the view query reads sc_log outside its FROM
      createView("v").as(select(LOG.v).from(ITEMS));
    };
    void check;
  });

  it("type virtual tables and drops [cov:syntax.create-virtual-table-stmt.virtual-table] [cov:syntax.create-virtual-table-stmt.if-not-exists] [cov:syntax.create-virtual-table-stmt.module-arguments] [cov:syntax.create-virtual-table-stmt.no-arguments] [cov:syntax.create-virtual-table-stmt.schema-qualified] [cov:syntax.drop-table-stmt.drop] [cov:syntax.drop-table-stmt.if-exists] [cov:syntax.drop-table-stmt.schema-qualified] [cov:syntax.drop-index-stmt.drop] [cov:syntax.drop-index-stmt.if-exists] [cov:syntax.drop-index-stmt.schema-qualified] [cov:syntax.drop-view-stmt.drop] [cov:syntax.drop-view-stmt.if-exists] [cov:syntax.drop-view-stmt.schema-qualified] [cov:syntax.drop-trigger-stmt.drop] [cov:syntax.drop-trigger-stmt.if-exists] [cov:syntax.drop-trigger-stmt.schema-qualified]", () => {
    const check = () => {
      createVirtualTable("f").ifNotExists().schema("main").using("fts5", "body", ["tokenize", "porter"]);
      createVirtualTable("s").using("dbstat");
      expectTypeOf(dropTable("t").ifExists().schema("main")).toMatchTypeOf<SchemaStatement>();
      dropIndex("i").ifExists().schema("main");
      dropView("v").ifExists().schema("main");
      dropTrigger("t").ifExists().schema("main");
      // @ts-expect-error: an option value is a literal value
      createVirtualTable("f").using("fts5", ["tokenize", ITEMS.name]);
    };
    void check;
  });
});

describe("trigger types", () => {
  it("type new and old by the event, the body writes over them and raise() [cov:syntax.create-trigger-stmt.trigger] [cov:syntax.create-trigger-stmt.before] [cov:syntax.create-trigger-stmt.after] [cov:syntax.create-trigger-stmt.instead-of] [cov:syntax.create-trigger-stmt.insert] [cov:syntax.create-trigger-stmt.update] [cov:syntax.create-trigger-stmt.update-of] [cov:syntax.create-trigger-stmt.delete] [cov:syntax.create-trigger-stmt.for-each-row] [cov:syntax.create-trigger-stmt.when] [cov:syntax.create-trigger-stmt.new-old] [cov:syntax.create-trigger-stmt.body-insert] [cov:syntax.create-trigger-stmt.body-update] [cov:syntax.create-trigger-stmt.body-delete] [cov:syntax.create-trigger-stmt.body-select] [cov:syntax.create-trigger-stmt.if-not-exists] [cov:syntax.create-trigger-stmt.temp] [cov:syntax.create-trigger-stmt.schema-qualified] [cov:syntax.raise-function.abort] [cov:syntax.raise-function.fail] [cov:syntax.raise-function.ignore] [cov:syntax.expr.raise] [cov:syntax.raise-function.rollback]", () => {
    const check = () => {
      createTrigger("t")
        .temp()
        .ifNotExists()
        .schema("temp")
        .after("update")
        .on(ITEMS)
        .of("qty")
        .forEachRow()
        .when((rows) => rows.new.qty.gt(rows.old.qty))
        .begin((t) => [
          t.insertInto(LOG).values({ v: t.new.qty, note: literal("up") }),
          t.update(LOG).set({ v: t.old.qty }).where(LOG.v.eq(t.new.qty)),
          t.deleteFrom(LOG).where(LOG.v.eq(t.old.qty)),
          select(LOG.v).from(LOG).where(LOG.v.eq(t.new.qty)),
          raise("abort", "no").when(t.new.qty.lt(literal(0))),
          raise("ignore"),
        ]);
      createTrigger("b").before("insert").on(ITEMS).begin((t) => [raise("fail", "x").when(t.new.qty.lt(literal(0)))]);
      createTrigger("c").insteadOf("delete").on(ITEMS).begin((t) => [raise("rollback", "x").when(t.old.qty.lt(literal(0)))]);
      // @ts-expect-error: an INSERT trigger has no old row
      createTrigger("d").after("insert").on(ITEMS).when((rows) => rows.old.qty.gt(literal(0)));
      // @ts-expect-error: a DELETE trigger has no new row
      createTrigger("d").after("delete").on(ITEMS).begin((t) => [raise("abort", "x").when(t.new.qty.gt(literal(0)))]);
      // @ts-expect-error: OF columns belong to UPDATE triggers
      createTrigger("d").after("insert").on(ITEMS).of("qty");
      // @ts-expect-error: raise() needs a message except for ignore
      raise("abort");
      // @ts-expect-error: raise() is no select item
      select(raise("ignore"));
      // @ts-expect-error: a body needs a statement
      createTrigger("d").after("insert").on(ITEMS).begin(() => []);
    };
    void check;
  });
});

describe("trigger UPDATE OR and raise() message types", () => {
  it("type the body's updateOr() over new/old like its update() [cov:syntax.update-stmt.or-abort] [cov:syntax.update-stmt.or-fail] [cov:syntax.update-stmt.or-ignore] [cov:syntax.update-stmt.or-replace] [cov:syntax.update-stmt.or-rollback]", () => {
    const check = () => {
      createTrigger("t")
        .after("update")
        .on(ITEMS)
        .begin((t) => [t.updateOr("replace", LOG).set({ v: t.new.qty }).where(LOG.v.eq(t.old.qty))]);
      // @ts-expect-error: no such conflict mode
      createTrigger("t").after("update").on(ITEMS).begin((t) => [t.updateOr("merge", LOG).set({ v: t.new.qty }).allRows()]);
      // @ts-expect-error: an INSERT trigger has no old row
      createTrigger("t").after("insert").on(ITEMS).begin((t) => [t.updateOr("ignore", LOG).set({ v: t.old.qty }).allRows()]);
    };
    void check;
  });

  it("type a computed raise() message over the trigger's rows only [cov:syntax.raise-function.message-expr]", () => {
    const check = () => {
      createTrigger("t")
        .before("insert")
        .on(ITEMS)
        .begin((t) => [raise("abort", concat(literal("bad qty "), cast(t.new.qty, "TEXT"))).when(t.new.qty.lt(literal(0)))]);
      createTrigger("t").after("delete").on(ITEMS).begin((t) => [raise("fail", concat(t.old.name, literal("!")))]);
      // @ts-expect-error: the message reads a table other than the trigger's rows
      createTrigger("t").before("insert").on(ITEMS).begin(() => [raise("abort", LOG.note)]);
      // @ts-expect-error: a DELETE trigger has no new row
      createTrigger("t").before("delete").on(ITEMS).begin((t) => [raise("abort", t.new.name)]);
      // @ts-expect-error: the message is text
      createTrigger("t").before("insert").on(ITEMS).begin((t) => [raise("abort", t.new.qty)]);
      // @ts-expect-error: ignore takes no message
      raise("ignore", LOG.note);
    };
    void check;
  });
});

describe("createSchemaSql types", () => {
  it("takes schema statements only", () => {
    const check = () => {
      const schema = createSchemaSql(app);
      schema.execute(createTable("t").column("a").allowSchemaChange());
      // @ts-expect-error: a select is not a schema statement
      schema.execute(select(ITEMS.name).from(ITEMS));
    };
    void check;
  });
});
