import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Outcome = { rows?: unknown } | { error: string };
type Up = { k: string; n: number; m: number };
type State = { up: Up[]; log: { id: number; note: string; n: number }[] };
type Side = { outcome: Outcome; state: State };
type Pair = { pbq: Side; hand: Side };

/** Asserts the DSL statement left the same state and gave the same result as the hand-written one; returns the DSL side. */
function same(pair: Pair): Side {
  expect(pair.pbq).toEqual(pair.hand);
  return pair.pbq;
}

const ok = (side: Side) => expect(side.outcome).not.toHaveProperty("error");

describe("SQL DML, upsert and RETURNING against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  const route = async <T>(name: string): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/sql-dml/${name}/-`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T & { error?: string };
    expect(body.error).toBeUndefined();
    return body;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-dml-hooks-"));
    await bundleHooks(join(hooksSource, "sql-dml.ts"), "esbuild", join(bundleDir, "sql-dml.js"));
    await copyFile(join(hooksSource, "sql-dml-routes.pb.js"), join(bundleDir, "sql-dml-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });
    expect(await route<{ n: number }>("setup")).toEqual({ n: 3 });
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("inserts DEFAULT VALUES and expression cells over several rows, execute() returning nothing [cov:syntax.insert-stmt.default-values] [cov:syntax.insert-stmt.multi-row-values]", async () => {
    const cases = await route<Record<"defaultValues" | "expressionRows", Pair>>("insert");
    const defaults = same(cases.defaultValues);
    expect(defaults.outcome).toEqual({ rows: true });
    expect(defaults.state.log).toEqual([
      { id: 1, note: "none", n: 7 },
      { id: 2, note: "none", n: 7 },
    ]);
    const rows = same(cases.expressionRows);
    ok(rows);
    expect(rows.state.up).toContainEqual({ k: "d", n: 5, m: 40 });
    expect(rows.state.up).toContainEqual({ k: "E", n: 6, m: 5 });
  });

  it("handles conflicts with INSERT OR ABORT, FAIL, IGNORE, REPLACE, ROLLBACK and REPLACE INTO [cov:syntax.insert-stmt.or-abort] [cov:syntax.insert-stmt.or-fail] [cov:syntax.insert-stmt.or-ignore] [cov:syntax.insert-stmt.or-replace] [cov:syntax.insert-stmt.or-rollback] [cov:syntax.insert-stmt.replace]", async () => {
    const cases = await route<{ modes: Pair[]; replace: Pair }>("insert");
    const [abort, fail, ignore, replace, rollback] = cases.modes.map(same) as [Side, Side, Side, Side, Side];
    for (const failed of [abort, fail, rollback]) expect(failed.outcome).toHaveProperty("error", expect.stringMatching(/UNIQUE constraint failed: dml_up\.k/));
    // ABORT and ROLLBACK undo the statement; FAIL keeps the row written before the conflict.
    expect(abort.state.up.map((row) => row.k)).toEqual(["a", "b", "c"]);
    expect(rollback.state.up.map((row) => row.k)).toEqual(["a", "b", "c"]);
    expect(fail.state.up.map((row) => row.k)).toEqual(["a", "b", "c", "x"]);
    expect(ignore.state.up).toContainEqual({ k: "a", n: 1, m: 10 });
    expect(ignore.state.up).toContainEqual({ k: "x", n: 9, m: 90 });
    expect(replace.state.up).toContainEqual({ k: "a", n: 8, m: 80 });
    // REPLACE deletes both the row with k = 'b' and the one holding m = 30.
    expect(same(cases.replace).state.up).toEqual([
      { k: "a", n: 1, m: 10 },
      { k: "b", n: 7, m: 30 },
    ]);
  });

  it("upserts with several ON CONFLICT clauses, a target WHERE, excluded, DO UPDATE WHERE and a last clause without target [cov:syntax.insert-stmt.values-upsert] [cov:syntax.upsert-clause.do-nothing] [cov:syntax.upsert-clause.target-do-nothing] [cov:syntax.upsert-clause.do-update] [cov:syntax.upsert-clause.do-update-where] [cov:syntax.upsert-clause.excluded] [cov:syntax.upsert-clause.target-where] [cov:syntax.upsert-clause.multiple-clauses] [cov:syntax.upsert-clause.last-without-target]", async () => {
    const cases = await route<Record<"upsert", Pair>>("insert");
    const upsert = same(cases.upsert);
    ok(upsert);
    expect(upsert.state.up).toEqual([
      { k: "a", n: 6, m: 11 },
      { k: "b", n: 2, m: 20 },
      { k: "c", n: 3, m: 30 },
      { k: "new", n: 1, m: 99 },
    ]);
  });

  it("upserts with a DO UPDATE row-value assignment from excluded [cov:syntax.upsert-clause.row-value-set] [cov:syntax.column-name-list.row-assignment]", async () => {
    const cases = await route<Record<"upsertRow", Pair>>("insert");
    const upsert = same(cases.upsertRow);
    ok(upsert);
    expect(upsert.state.up).toEqual([
      { k: "a", n: 6, m: 11 },
      { k: "b", n: 2, m: 20 },
      { k: "c", n: 3, m: 30 },
      { k: "new", n: 1, m: 99 },
    ]);
  });

  it("handles conflicts with UPDATE OR ABORT, FAIL, IGNORE, REPLACE and ROLLBACK [cov:syntax.update-stmt.or-abort] [cov:syntax.update-stmt.or-fail] [cov:syntax.update-stmt.or-ignore] [cov:syntax.update-stmt.or-replace] [cov:syntax.update-stmt.or-rollback]", async () => {
    const cases = await route<{ orModes: Pair[] }>("update");
    const [abort, fail, ignore, replace, rollback] = cases.orModes.map(same) as [Side, Side, Side, Side, Side];
    for (const failed of [abort, fail, rollback]) expect(failed.outcome).toHaveProperty("error", expect.stringMatching(/UNIQUE constraint failed: dml_up\.m/));
    const before = [
      { k: "a", n: 1, m: 10 },
      { k: "b", n: 2, m: 20 },
      { k: "c", n: 3, m: 30 },
    ];
    for (const kept of [abort, fail, rollback]) expect(kept.state.up).toEqual(before);
    ok(ignore);
    expect(ignore.state.up).toEqual(before);
    ok(replace);
    // REPLACE deletes b for a, then a for c, which keeps m = 20.
    expect(replace.state.up).toEqual([{ k: "c", n: 3, m: 20 }]);
  });

  it("upserts from INSERT ... SELECT and through a target alias [cov:syntax.insert-stmt.select-upsert] [cov:syntax.insert-stmt.alias]", async () => {
    const cases = await route<Record<"upsertSelect" | "upsertAlias", Pair>>("insert");
    expect(same(cases.upsertSelect).state.up).toEqual([
      { k: "a", n: 5, m: 10 },
      { k: "b", n: -1, m: 20 },
      { k: "c", n: 3, m: 30 },
      { k: "z", n: 9, m: 109 },
    ]);
    expect(same(cases.upsertAlias).state.up).toContainEqual({ k: "a", n: 11, m: 10 });
  });

  it("updates FROM a derived table and a join, with row-value SET [cov:syntax.update-stmt.from] [cov:syntax.update-stmt.from-join] [cov:syntax.update-stmt.row-value] [cov:syntax.column-name-list.row-assignment]", async () => {
    const cases = await route<Record<"from" | "fromJoin" | "setRow", Pair>>("update");
    expect(same(cases.from).state.up).toEqual([
      { k: "a", n: 5, m: 10 },
      { k: "b", n: 2, m: 20 },
      { k: "c", n: 3, m: 30 },
    ]);
    expect(same(cases.fromJoin).state.up).toEqual([
      { k: "a", n: 1, m: 15 },
      { k: "b", n: 2, m: 19 },
      { k: "c", n: 3, m: 30 },
    ]);
    expect(same(cases.setRow).state.up).toEqual([
      { k: "a", n: 100, m: 11 },
      { k: "b", n: -1, m: 999 },
      { k: "c", n: 3, m: 30 },
    ]);
  });

  it("updates and deletes through a target alias, INDEXED BY and NOT INDEXED, and every row only with allRows() [cov:syntax.qualified-table-name.alias] [cov:syntax.qualified-table-name.indexed-by] [cov:syntax.qualified-table-name.not-indexed] [cov:syntax.update-stmt.update] [cov:syntax.delete-stmt.delete] [cov:syntax.delete-stmt.qualified-name]", async () => {
    const cases = await route<Record<"aliasHint" | "allRows" | "deleteAll", Pair>>("update");
    expect(same(cases.aliasHint).state.up).toEqual([
      { k: "a", n: 1, m: 10 },
      { k: "b", n: 2, m: 25 },
    ]);
    expect(same(cases.allRows).state.up.map((row) => row.n)).toEqual([0, 0, 0]);
    expect(same(cases.deleteAll).state.up).toEqual([]);
  });

  it("starts INSERT, UPDATE and DELETE with WITH and WITH RECURSIVE [cov:syntax.insert-stmt.with] [cov:syntax.update-stmt.with] [cov:syntax.delete-stmt.with] [cov:syntax.insert-stmt.recursive] [cov:syntax.update-stmt.recursive] [cov:syntax.delete-stmt.recursive]", async () => {
    const cases = await route<Record<"delete" | "update" | "insertRecursive" | "updateRecursive" | "deleteRecursive", Pair>>("with");
    expect(same(cases.delete).state.up.map((row) => row.k)).toEqual(["a", "c"]);
    expect(same(cases.update).state.up).toContainEqual({ k: "b", n: -1, m: 20 });
    expect(same(cases.insertRecursive).state.log.map((row) => row.n)).toEqual([1, 2, 3]);
    expect(same(cases.updateRecursive).state.up).toContainEqual({ k: "c", n: 3, m: 0 });
    expect(same(cases.deleteRecursive).state.up).toEqual([]);
  });

  it("reads RETURNING rows of INSERT, UPDATE, DELETE and upsert with fetch, fetchFirst and fetchOne [cov:syntax.insert-stmt.returning] [cov:syntax.update-stmt.returning] [cov:syntax.delete-stmt.returning] [cov:syntax.returning-clause.alias] [cov:syntax.returning-clause.expr] [cov:syntax.returning-clause.star]", async () => {
    const cases = await route<Record<"insert" | "update" | "delete" | "upsert" | "fetchFirst", Pair>>("returning");
    expect(same(cases.insert).outcome).toEqual({
      rows: [
        { k: "d", next: 5 },
        { k: "e", next: 6 },
      ],
    });
    const updated = same(cases.update).outcome as { rows: Up[] };
    expect([...updated.rows].sort((a, b) => a.k.localeCompare(b.k))).toEqual([
      { k: "a", n: 11, m: 10 },
      { k: "c", n: 13, m: 30 },
    ]);
    expect(same(cases.delete).outcome).toEqual({ rows: { old: 3, bytes: true, b: [99] } });
    expect(same(cases.upsert).outcome).toEqual({
      rows: [
        { k: "a", n: 9 },
        { k: "q", n: 1 },
      ],
    });
    expect(same(cases.fetchFirst).outcome).toEqual({ rows: null });
  });

  it("refuses empty or always-true WHERE and protected targets of every INSERT form before writing", async () => {
    type Guards = Record<"noWhere" | "alwaysTrue" | "fromNoWhere" | "replaceAuth" | "upsertAuth" | "orReplaceAuth", Side> & { before: State; users: { n: number } };
    const cases = await route<Guards>("guards");
    for (const name of ["noWhere", "alwaysTrue", "fromNoWhere"] as const) {
      expect(cases[name].outcome).toHaveProperty("error", expect.stringMatching(/has no condition|always true/));
      expect(cases[name].state).toEqual(cases.before);
    }
    for (const name of ["replaceAuth", "upsertAuth", "orReplaceAuth"] as const) {
      expect(cases[name].outcome).toHaveProperty("error", expect.stringMatching(/SQL writes to users are blocked/));
    }
    expect(cases.users).toEqual({ n: 0 });
  });

  it("inserts and upserts into a schema-qualified table [cov:syntax.insert-stmt.schema-qualified]", async () => {
    const cases = await route<Record<"insert", Pair>>("schema");
    const insert = same(cases.insert);
    ok(insert);
    expect(insert.state.up).toEqual([
      { k: "a", n: 6, m: 10 },
      { k: "b", n: 2, m: 20 },
      { k: "c", n: 3, m: 30 },
      { k: "x", n: 7, m: 70 },
    ]);
  });

  it("updates and deletes a schema-qualified table with schema-qualified columns and RETURNING, under the same guards as the table [cov:syntax.qualified-table-name.schema] [cov:syntax.delete-stmt.qualified-name]", async () => {
    type Schema = Record<"update" | "deleteReturning" | "baseCollection" | "noWhere" | "allRows" | "authAllowed", Pair> & { authBlocked: { error: string } };
    const cases = await route<Schema>("schema");
    expect(same(cases.update).state.up).toEqual([
      { k: "a", n: 11, m: 10 },
      { k: "b", n: 2, m: 20 },
      { k: "c", n: 13, m: 30 },
    ]);
    const deleted = same(cases.deleteReturning);
    expect(deleted.outcome).toEqual({
      rows: [
        { k: "b", n: 2 },
        { k: "c", n: 3 },
      ],
    });
    expect(deleted.state.up).toEqual([{ k: "a", n: 1, m: 10 }]);
    expect(same(cases.baseCollection).state.up).toContainEqual({ k: "b", n: 2, m: 99 });
    const noWhere = same(cases.noWhere);
    expect(noWhere.outcome).toHaveProperty("error", expect.stringMatching(/has no condition/));
    expect(noWhere.state.up).toHaveLength(3);
    expect(same(cases.allRows).state.up).toEqual([]);
    expect(cases.authBlocked.error).toMatch(/SQL writes to users are blocked/);
    ok(same(cases.authAllowed));
  });

  it("runs one statement per call: over the bound-parameter limit the INSERT fails with the SQLite error and writes nothing", async () => {
    const cases = await route<{ over: Outcome; afterOver: { n: number }; at: Outcome; afterAt: { n: number } }>("limit");
    expect(cases.over).toHaveProperty("error", expect.stringMatching(/too many SQL variables/));
    expect(cases.afterOver).toEqual({ n: 0 });
    expect(cases.at).not.toHaveProperty("error");
    expect(cases.afterAt).toEqual({ n: 32766 });
  });
});
