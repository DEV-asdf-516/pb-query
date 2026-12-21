import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { run as runHook } from "../hooks/jsvm-writes.js";
import { bundleHooks } from "../support/bundle.js";
import { startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));

type Side = Parameters<typeof runHook>[2];
interface Compared {
  error: string;
  isNew: boolean | null;
  calls: string[];
  sameObject: boolean;
  events: string;
  state: Record<string, unknown>[];
}

/** IDs, times and bound new IDs differ between two runs of the same operation. */
// A full UPDATE also writes the values each record draws at random.
const normalized = (sql: string) =>
  sql
    .replace(/\d{4}-\d\d-\d\d[ T][\d:.]+Z/g, "<time>")
    .replace(/'[a-z0-9]{15}'/g, "'<id>'")
    .replace(/`(slug|password|tokenKey)`='[^']*'/g, "`$1`='<random>'");
const isWrite = (sql: string) => /^(INSERT|UPDATE|DELETE)/.test(sql);
const STORED = { title: "one", score: 7, category: "news", marks: ["a", "c"], meta: { n: 1 }, place: { lon: 12.5, lat: 41.9 } };

describe.each(["esbuild", "vite"] as const)("native Records built, loaded, validated and saved on PocketBase 0.40.6 (%s)", (bundler) => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  /** A case's result and the statements it logged between its markers. */
  const run = async <T = Compared>(name: string, side: Side = "pbq", outcome = "direct"): Promise<{ body: T; statements: string[] }> => {
    const start = server.output().length;
    const response = await fetch(`${server.url}/api/pb-query-test/jsvm-writes/${bundler}/${name}/${side}/${outcome}`, { method: "POST" });
    const text = await response.text();
    expect(response.status, `${name}: ${text}`).toBe(200);
    if (name === "again" || name === "setBack" || name === "builder") return { body: JSON.parse(text) as T, statements: [] };
    await vi.waitFor(() => expect(server.output().slice(start)).toMatch(/jw_done.*\n/), { timeout: 10_000 });
    const logged = server.output().slice(start).split("\n").flatMap((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1] ?? []);
    const at = (marker: string) => logged.findIndex((sql) => sql.includes(marker));
    return { body: JSON.parse(text) as T, statements: logged.slice(at("jw_start") + 1, at("jw_done")).map(normalized) };
  };

  /** Runs a case on both sides, expects them equal and returns the pb-query one. */
  const equal = async <T = Compared>(name: string, outcome = "direct") => {
    const native = await run<T>(name, "native", outcome);
    const pbq = await run<T>(name, "pbq", outcome);
    expect(pbq.body, name).toEqual(native.body);
    expect(pbq.statements, name).toEqual(native.statements);
    return pbq;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-jsvm-writes-hooks-"));
    await bundleHooks(join(hooksSource, "jsvm-writes.ts"), bundler, join(bundleDir, `jsvm-writes-${bundler}.js`));
    await copyFile(join(hooksSource, "jsvm-writes-routes.pb.js"), join(bundleDir, "jsvm-writes-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir, dev: true });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  describe.each(["direct", "commit", "rollback", "nested"])("%s", (outcome) => {
    const undone = outcome === "rollback" || outcome === "nested";
    const transactional = String(outcome !== "direct");

    it("inserts a built Record, the same object, with one save", async () => {
      const { body, statements } = await equal("build-save", outcome);
      expect(body).toMatchObject({ calls: ["save"], sameObject: true, isNew: undone, error: undone ? "Error: roll back" : "" });
      expect(body.events).toBe(`validate ${transactional};create ${transactional};${undone ? "not created" : "created"};`);
      expect(body.state).toEqual(undone ? [] : [expect.objectContaining({ ...STORED, internal: "created one" })]);
      expect(statements.filter(isWrite)).toEqual([expect.stringMatching(/^INSERT INTO `items`/)]);
    });

    it("validates and loads a built Record before it is saved", async () => {
      const { body } = await equal("build-validate-save", outcome);
      expect(body).toMatchObject({ calls: ["validate", "save"], sameObject: true });
      expect(body.state).toEqual(undone ? [] : [expect.objectContaining({ title: "two", score: 10 })]);
    });

    it("writes nothing for a Record that is only built", async () => {
      const { body, statements } = await equal("build-only", outcome);
      expect(body).toMatchObject({ calls: [], events: "", isNew: true, state: [] });
      expect(statements.filter(isWrite)).toEqual([]);
    });

    it.each([
      ["validate-invalid", "validate", "title"],
      ["save-invalid", "save", "title"],
      ["validate-hook", "validate", "the hook refuses this title"],
      ["save-hook", "save", "the hook refuses this title"],
    ])("%s throws the native error and stores nothing", async (name, call, message) => {
      const { body, statements } = await equal(name, outcome);
      expect(body.calls).toEqual([call]);
      expect(body.error.toLowerCase()).toContain(message);
      expect(body.state).toEqual([]);
      expect(statements.filter(isWrite)).toEqual([]);
    });

    it("saves what was loaded on a stored Record, without another find", async () => {
      const { body, statements } = await equal("load-save", outcome);
      expect(body).toMatchObject({ calls: ["findRecordById", "validate", "save"], sameObject: true, isNew: false });
      expect(body.state).toEqual([expect.objectContaining(undone ? STORED : { title: "loaded", score: 0, category: "", marks: ["d"], meta: { n: 2 }, place: { lon: 1, lat: 2 } })]);
      expect(statements.filter(isWrite)).toHaveLength(1);
      const modified = await equal("load-modifiers", outcome);
      expect(modified.body.state).toEqual([expect.objectContaining(undone ? STORED : { score: 5, marks: ["c", "b"] })]);
    });

    it("updates changed columns only, so unread and concurrently changed ones stay", async () => {
      const subset = await equal("save-subset", outcome);
      const [update = ""] = subset.statements.filter(isWrite);
      expect(update).toContain("`title`='subset'");
      expect(update).not.toMatch(/`(score|category|marks|meta|place)`/);
      expect(subset.body.state).toEqual([expect.objectContaining(undone ? STORED : { ...STORED, title: "subset" })]);
      const concurrent = await equal("save-concurrent", outcome);
      expect(concurrent.body.state).toEqual([expect.objectContaining(undone ? STORED : { ...STORED, title: "concurrent", score: 99 })]);
      const unchanged = await equal("save-unchanged", outcome);
      expect(unchanged.body).toMatchObject({ calls: ["findRecordById", "save"], state: [expect.objectContaining(STORED)] });
    });

    it("stores the last values when one Record is saved twice", async () => {
      const twice = await equal("save-twice", outcome);
      expect(twice.body.state).toEqual([expect.objectContaining(undone ? STORED : { ...STORED, title: "again" })]);
      const built = await equal("build-save-twice", outcome);
      expect(built.body.state).toEqual(undone ? [] : [expect.objectContaining({ title: "again", score: 8, category: "guide" })]);
    });
  });

  it("makes the calls and statements of native validate, save and transactions [api:jsvm.App.validate] [api:jsvm.App.save] [api:jsvm.App.runInTransaction] [api:jsvm.runInTransaction.commit] [api:jsvm.runInTransaction.rollback]", async () => {
    const committed = await equal("build-validate-save", "commit");
    expect(committed.body.calls).toEqual(["validate", "save"]);
    expect(committed.body.state).toHaveLength(1);
    expect(committed.statements.filter(isWrite)).toHaveLength(1);
    const lost = await equal("build-validate-save", "rollback");
    expect(lost.body.state).toEqual([]);
    expect(lost.body.isNew).toBe(true);
  });

  it("inserts a whole Record again after its transaction was rolled back", async () => {
    const { body } = await equal<{ error: string; isNew: boolean; before: number; after: boolean; state: unknown[] }>("again");
    expect(body).toEqual({ error: "Error: roll back", isNew: true, before: 0, after: false, state: [expect.objectContaining({ ...STORED, title: "again" })] });
  });

  it("stores values that a later save of the same Record sets back or clears, as a plain native save does outside transactions", async () => {
    const native = (await run<Record<string, unknown>>("setBack", "native")).body;
    const pbq = (await run<Record<string, unknown>>("setBack")).body;
    const first = { title: "one", score: 7, category: "news", marks: ["a", "c"], meta: { n: 1 }, state: "review" };
    const changed = { ...first, title: "there", marks: ["d"], meta: { n: 2 }, state: "live" };
    const cleared = { ...first, score: 0, category: "" };
    const same = {
      "update-back": first,
      "save-back": first,
      "by-id-back": first,
      "built-cleared": cleared,
      "created-cleared": cleared,
      "rolled-back": first,
      "rolled-back-saved": changed,
    };
    // Both save as app.save does: a full Record writes every column, a subset clears the columns it did not read unless the caller set ignoreUnchangedFields(true).
    const expected = { ...same, "back-in-transaction": first, "back-after-commit": first, "subset-back": { ...cleared, marks: [], meta: null }, "subset-kept": { ...first, title: "there" } };
    expect(native).toEqual(expected);
    expect(pbq).toEqual(expected);
  });

  it("keeps the writes of a nested call whose error is caught, as native does without savepoints [api:jsvm.runInTransaction.nested] [api:jsvm.App.runInTransaction] [api:jsvm.App.isTransactional]", async () => {
    const { body, statements } = await equal<Record<string, unknown>>("nested");
    const rows = (name: string) => [`${name}-after`, `${name}-before`, `${name}-inner`];
    expect(body).toEqual({
      outside: false,
      inside: [true, true],
      lost: { inner: "Error: inner", rows: rows("lost") },
      kept: { inner: "Error: inner", rows: rows("kept") },
      errors: ["Error: outer", ""],
      stored: rows("kept"),
    });
    expect(statements.filter(isWrite)).toHaveLength(6);
    expect(statements.join("\n")).not.toMatch(/SAVEPOINT/i);
  });

  it("refuses targets that are no native Record of a writable collection before any call or statement", async () => {
    const { body, statements } = await run<{ errors: Record<string, string[]>; calls: string[]; unchanged: boolean }>("refused");
    const each = (message: string, operations = ["load", "validate", "save"]) => operations.map((operation) => expect.stringMatching(new RegExp(`^PbQueryError: ${operation}\\(\\).*${message}`)));
    expect(body.errors).toEqual({
      another: each("belongs to labels, not items"),
      plain: each("partial records cannot be"),
      partial: each("partial records cannot be"),
      "no-collection": each("no collection"),
      null: each("partial records cannot be"),
      view: each("view records cannot be", ["build", "load", "validate", "save"]),
    });
    expect(body).toMatchObject({ calls: [], unchanged: true });
    expect(statements.filter(isWrite)).toEqual([]);
  });

  it("deletes a Record with the native call and statements [api:jsvm.App.delete]", async () => {
    const { body, statements } = await equal("delete", "commit");
    expect(body).toMatchObject({ calls: ["findRecordById", "delete"], sameObject: true, events: "delete true;", state: [] });
    expect(statements.filter(isWrite).length).toBeGreaterThan(0);
  });

  it("leaves the native members of the app as they are, with the same statements [api:jsvm.App.concurrentDB] [api:jsvm.App.nonconcurrentDB] [api:jsvm.App.modelQuery] [api:jsvm.App.txInfo] [api:jsvm.App.saveWithContext] [api:jsvm.App.deleteWithContext] [api:jsvm.App.validateWithContext]", async () => {
    const { body, statements } = await equal<string[]>("members");
    const [invalid, ...rest] = body;
    expect(invalid).not.toBe("");
    expect(rest).toEqual(["false 1 1 1", "1", "0 false true", invalid, "false 1 1 1", "1", "0 true false", "complete "]);
    expect(statements.filter(isWrite).length).toBeGreaterThan(3);
  });

  it("queries the database builder of the app it was created from [api:jsvm.App.db]", async () => {
    expect((await equal<string[]>("builder")).body).toEqual(["in the transaction"]);
  });
});
