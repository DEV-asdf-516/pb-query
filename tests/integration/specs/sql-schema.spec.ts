import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Row = Record<string, unknown>;
type Outcome = { rows: unknown } | { error: string };
type Ddl = {
  dsl: Outcome[];
  hand: Outcome[];
  created: { dsl: Row; hand: Row };
  columns: { dsl: Row[]; hand: Row[] };
  behaviour: Record<"sc" | "sh", Record<string, unknown>>;
  drops: { dsl: Outcome; hand: Outcome }[];
  dropped: { dsl: string[]; hand: string[] };
};

/** Stored DDL without identifier quotes, with the hand-written sh_ names read as sc_. */
const normalized = (schema: Row) => Object.fromEntries(Object.entries(schema).map(([name, sql]) => [name.replace(/^sh_/, "sc_"), String(sql).replace(/["`]/g, "").replace(/\bsh_/g, "sc_")]));

describe("DDL through createSchemaSql against hand-written DDL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let ddl: Ddl;
  let temp: Record<string, unknown>;
  let guards: Record<string, unknown>;

  const route = async <T>(name: string): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/sql-schema/${name}/-`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T & { error?: string };
    expect(body.error).toBeUndefined();
    return body;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-schema-hooks-"));
    await bundleHooks(join(hooksSource, "sql-schema.ts"), "esbuild", join(bundleDir, "sql-schema.js"));
    await copyFile(join(hooksSource, "sql-schema-routes.pb.js"), join(bundleDir, "sql-schema-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });
    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "sc_posts",
      type: "base",
      fields: [{ name: "title", type: "text" }],
      indexes: ["CREATE INDEX idx_sc_posts_title ON sc_posts (title)"],
    });
    guards = await route("guards");
    ddl = await route("ddl");
    temp = await route("temp");
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("creates tables, columns, constraints and options that SQLite stores as the hand-written DDL and enforces alike [cov:syntax.create-table-stmt.table] [cov:syntax.create-table-stmt.if-not-exists] [cov:syntax.column-def.typed] [cov:syntax.column-def.name-only] [cov:syntax.column-def.constraints] [cov:syntax.type-name.name] [cov:syntax.type-name.one-number] [cov:syntax.type-name.two-numbers] [cov:syntax.type-name.multi-word] [cov:syntax.column-constraint.primary-key] [cov:syntax.column-constraint.primary-key-order] [cov:syntax.column-constraint.primary-key-conflict] [cov:syntax.column-constraint.autoincrement] [cov:syntax.column-constraint.not-null] [cov:syntax.column-constraint.null] [cov:syntax.column-constraint.unique] [cov:syntax.column-constraint.check] [cov:syntax.column-constraint.default-literal] [cov:syntax.column-constraint.default-signed-number] [cov:syntax.signed-number.minus] [cov:syntax.column-constraint.collate] [cov:syntax.column-constraint.named] [cov:syntax.table-options.strict] [cov:syntax.table-options.without-rowid] [cov:syntax.table-options.combined] [cov:syntax.create-table-stmt.table-options] [cov:syntax.create-table-stmt.table-constraints] [cov:syntax.table-constraint.primary-key] [cov:syntax.table-constraint.primary-key-autoincrement] [cov:syntax.table-constraint.primary-key-conflict] [cov:syntax.table-constraint.unique] [cov:syntax.table-constraint.unique-conflict] [cov:syntax.table-constraint.check] [cov:syntax.table-constraint.foreign-key] [cov:syntax.table-constraint.named] [cov:syntax.column-constraint.references] [cov:syntax.foreign-key-clause.references] [cov:syntax.foreign-key-clause.references-columns] [cov:syntax.foreign-key-clause.on-delete-cascade] [cov:syntax.foreign-key-clause.on-delete-set-null] [cov:syntax.foreign-key-clause.on-delete-set-default] [cov:syntax.foreign-key-clause.on-delete-restrict] [cov:syntax.foreign-key-clause.on-delete-no-action] [cov:syntax.foreign-key-clause.on-update-cascade] [cov:syntax.foreign-key-clause.on-update-set-null] [cov:syntax.foreign-key-clause.on-update-set-default] [cov:syntax.foreign-key-clause.on-update-restrict] [cov:syntax.foreign-key-clause.on-update-no-action] [cov:syntax.foreign-key-clause.match] [cov:syntax.foreign-key-clause.deferrable] [cov:syntax.foreign-key-clause.deferrable-initially-deferred] [cov:syntax.foreign-key-clause.deferrable-initially-immediate] [cov:syntax.foreign-key-clause.not-deferrable] [cov:syntax.conflict-clause.rollback] [cov:syntax.conflict-clause.abort] [cov:syntax.conflict-clause.fail] [cov:syntax.conflict-clause.ignore] [cov:syntax.conflict-clause.replace] [cov:syntax.create-table-stmt.temp] [cov:syntax.create-table-stmt.schema-qualified] [cov:syntax.create-table-stmt.as-select]", () => {
    const ok = { rows: null };
    expect(ddl.dsl).toEqual(ddl.hand);
    expect(ddl.dsl.every((outcome) => "rows" in outcome)).toBe(true);
    expect(normalized(ddl.created.dsl)).toEqual(normalized(ddl.created.hand));
    expect(ddl.columns.dsl).toEqual(ddl.columns.hand);
    expect(ddl.columns.dsl.find((column) => column["name"] === "qty")).toEqual({ name: "qty", type: "INTEGER", notnull: 1, dflt_value: "-1", pk: 0 });
    for (const prefix of ["sc", "sh"] as const) {
      const behaviour = ddl.behaviour[prefix] as Record<string, unknown>;
      expect((behaviour["check"] as { error: string }).error).toMatch(/CHECK constraint failed/);
      expect(behaviour["insert"]).toEqual(ok);
      expect(behaviour["items"]).toEqual([{ name: "a", qty: 7 }]);
    }
  });

  it("alters tables, the result matching the hand-written ALTER TABLE [cov:syntax.alter-table-stmt.rename-table] [cov:syntax.alter-table-stmt.rename-column] [cov:syntax.alter-table-stmt.add-column] [cov:syntax.alter-table-stmt.drop-column] [cov:syntax.alter-table-stmt.schema-qualified]", () => {
    expect(Object.keys(ddl.created.dsl)).toContain("sc_copy2");
    expect(String(ddl.created.dsl["sc_items"])).not.toContain("memo");
    expect(normalized(ddl.created.dsl)["sc_copy2"]).toEqual(normalized(ddl.created.hand)["sc_copy2"]);
  });

  it("creates unique, multi-column and partial indexes [cov:syntax.create-index-stmt.index] [cov:syntax.create-index-stmt.unique] [cov:syntax.create-index-stmt.if-not-exists] [cov:syntax.create-index-stmt.multi-column] [cov:syntax.create-index-stmt.partial] [cov:syntax.create-index-stmt.schema-qualified] [cov:syntax.indexed-column.column] [cov:syntax.indexed-column.collate] [cov:syntax.indexed-column.asc] [cov:syntax.indexed-column.desc]", () => {
    expect(normalized(ddl.created.dsl)["sc_idx"]).toBe("CREATE UNIQUE INDEX sc_idx ON sc_items (name COLLATE NOCASE ASC, qty DESC) WHERE sc_items.qty > 0");
    expect(normalized(ddl.created.dsl)["sc_idx2"]).toBe("CREATE INDEX sc_idx2 ON sc_items (note)");
  });

  it("creates views with column lists, also TEMP inside a transaction [cov:syntax.create-view-stmt.view] [cov:syntax.create-view-stmt.if-not-exists] [cov:syntax.create-view-stmt.temp] [cov:syntax.create-view-stmt.column-list] [cov:syntax.create-view-stmt.schema-qualified]", () => {
    expect((ddl.behaviour.sc as Record<string, unknown>)["view"]).toEqual([{ n: "a", q: 7 }]);
    expect(temp["transactional"]).toBe(true);
    expect(temp["steps"]).toEqual([{ rows: null }, { rows: null }, { rows: null }]);
    expect(temp["temp"]).toEqual([
      { type: "table", name: "sc_tmp" },
      { type: "trigger", name: "sc_tmptr" },
      { type: "view", name: "sc_tmpv" },
    ]);
    expect(temp["cleanup"]).toEqual([{ rows: null }, { rows: null }, { rows: null }]);
  });

  it("creates triggers whose WHEN, body writes, SELECT and raise() act like the hand-written ones [cov:syntax.create-trigger-stmt.trigger] [cov:syntax.create-trigger-stmt.before] [cov:syntax.create-trigger-stmt.after] [cov:syntax.create-trigger-stmt.instead-of] [cov:syntax.create-trigger-stmt.insert] [cov:syntax.create-trigger-stmt.update] [cov:syntax.create-trigger-stmt.update-of] [cov:syntax.create-trigger-stmt.delete] [cov:syntax.create-trigger-stmt.for-each-row] [cov:syntax.create-trigger-stmt.when] [cov:syntax.create-trigger-stmt.new-old] [cov:syntax.create-trigger-stmt.body-insert] [cov:syntax.create-trigger-stmt.body-update] [cov:syntax.create-trigger-stmt.body-delete] [cov:syntax.create-trigger-stmt.body-select] [cov:syntax.create-trigger-stmt.if-not-exists] [cov:syntax.create-trigger-stmt.temp] [cov:syntax.create-trigger-stmt.schema-qualified] [cov:syntax.raise-function.abort] [cov:syntax.raise-function.fail] [cov:syntax.raise-function.ignore] [cov:syntax.expr.raise] [cov:syntax.raise-function.rollback]", () => {
    for (const prefix of ["sc", "sh"] as const) {
      const behaviour = ddl.behaviour[prefix] as Record<string, unknown>;
      expect(behaviour["update"]).toEqual({ rows: null });
      expect(behaviour["log"]).toEqual([{ v: 7, note: "up" }]);
      expect((behaviour["raise"] as { error: string }).error).toMatch(/too big/);
      expect((behaviour["readOnly"] as { error: string }).error).toMatch(/read only/);
    }
    expect(normalized(ddl.created.dsl)["sc_skip"]).toBe("CREATE TRIGGER sc_skip BEFORE INSERT ON sc_items BEGIN SELECT RAISE(IGNORE) WHERE new.name = 'skip'; END");
    expect(normalized(ddl.created.dsl)["sc_rb"]).toBe(normalized(ddl.created.hand)["sc_rb"]);
  });

  it("creates a trigger whose RAISE message is computed from the new row, failing the insert with that message as the hand-written trigger does [cov:syntax.raise-function.message-expr]", () => {
    expect(ddl.behaviour["sc"]["message"]).toEqual({ error: expect.stringMatching(/bad v -101 sc/) });
    expect(ddl.behaviour["sh"]["message"]).toEqual({ error: expect.stringMatching(/bad v -101 sh/) });
    expect(normalized(ddl.created.dsl)["sc_msg"]).toBe(
      "CREATE TRIGGER sc_msg BEFORE INSERT ON sc_log BEGIN SELECT RAISE(ABORT, ('bad v ' || CAST(new.v AS TEXT) || ' ' || new.note)) WHERE new.v < -100; END",
    );
  });

  it("creates generated columns, DEFAULT (expr) and an expression partial index that compute like the hand-written DDL [cov:syntax.column-constraint.generated-virtual] [cov:syntax.column-constraint.generated-stored] [cov:syntax.column-constraint.default-expr] [cov:syntax.indexed-column.expr] [cov:syntax.create-index-stmt.expression]", () => {
    for (const prefix of ["sc", "sh"] as const) {
      const behaviour = ddl.behaviour[prefix] as Record<string, unknown>;
      expect(behaviour["generated"]).toEqual({ rows: null });
      expect(behaviour["gen"]).toEqual([{ a: 2, b: "x", c: 4, d: 6 }]);
    }
    expect(normalized(ddl.created.dsl)["sc_gidx"]).toBe("CREATE INDEX sc_gidx ON sc_gen ((LOWER(b)) DESC, a) WHERE sc_gen.a > 0");
    expect(normalized(ddl.created.dsl)["sc_gen"]).toBe(normalized(ddl.created.hand)["sc_gen"]);
  });

  it("creates FTS5 and dbstat virtual tables [cov:syntax.create-virtual-table-stmt.virtual-table] [cov:syntax.create-virtual-table-stmt.if-not-exists] [cov:syntax.create-virtual-table-stmt.module-arguments] [cov:syntax.create-virtual-table-stmt.no-arguments] [cov:syntax.create-virtual-table-stmt.schema-qualified]", () => {
    expect((ddl.behaviour.sc as Record<string, unknown>)["match"]).toEqual([{ body: "running fast" }]);
    expect(Object.keys(ddl.created.dsl)).toEqual(expect.arrayContaining(["sc_fts", "sc_stat"]));
  });

  it("drops tables, indexes, views and triggers [cov:syntax.drop-table-stmt.drop] [cov:syntax.drop-table-stmt.if-exists] [cov:syntax.drop-table-stmt.schema-qualified] [cov:syntax.drop-index-stmt.drop] [cov:syntax.drop-index-stmt.if-exists] [cov:syntax.drop-index-stmt.schema-qualified] [cov:syntax.drop-view-stmt.drop] [cov:syntax.drop-view-stmt.if-exists] [cov:syntax.drop-view-stmt.schema-qualified] [cov:syntax.drop-trigger-stmt.drop] [cov:syntax.drop-trigger-stmt.if-exists] [cov:syntax.drop-trigger-stmt.schema-qualified]", () => {
    expect(ddl.drops).toEqual(ddl.drops.map(() => ({ dsl: { rows: null }, hand: { rows: null } })));
    expect(ddl.dropped.dsl.map((name) => name.replace(/^sc_/, ""))).toEqual(ddl.dropped.hand.map((name) => name.replace(/^sh_/, "")));
    expect(ddl.dropped.dsl).not.toEqual(expect.arrayContaining(["sc_tr", "sc_v", "sc_idx", "sc_idx2", "sc_fk", "sc_copy2"]));
  });

  it("refuses a missing opt-in, _ names and PocketBase collections, their indexes included, without changing the schema", () => {
    const results = guards["results"] as Record<string, { error: string }>;
    expect(results["noOptIn"]?.error).toBe("Schema statements run only after allowSchemaChange()");
    expect(results["system"]?.error).toMatch(/cannot target _collections/);
    expect(results["collection"]?.error).toMatch(/cannot target sc_posts: it is a PocketBase collection/);
    expect(results["collectionCase"]?.error).toMatch(/cannot target SC_POSTS/);
    expect(results["collectionIndex"]?.error).toMatch(/cannot target sc_posts/);
    expect(guards["after"]).toBe(guards["before"]);
    expect(guards["posts"]).toEqual(["id", "title"]);
  });
});
