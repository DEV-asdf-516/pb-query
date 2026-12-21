import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CASES, id, type Outcome, type Sides } from "../hooks/jsvm-finders.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;
const NO_ROWS = "GoError: sql: no rows in result set";

interface Run {
  bundler: string;
  mode: "direct" | "transaction";
  results: { [name: string]: Sides };
  /** The statements each side of a case logged. */
  statements: { [marker: string]: string[] };
}

describe("native finders next to the calls of PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  const runs: Run[] = [];

  /** The log of a server in --dev mode, split at the markers of the hook. */
  const statementsSince = (start: number): Run["statements"] => {
    const statements: Run["statements"] = {};
    let current: string[] = [];
    for (const line of server.output().slice(start).split("\n")) {
      const sql = /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1];
      if (sql === undefined) continue;
      const marker = /^SELECT 'jf:(.+)'$/.exec(sql)?.[1];
      if (marker === undefined) current.push(sql);
      else statements[marker] = current = [];
    }
    return statements;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-jsvm-finders-hooks-"));
    await Promise.all(BUNDLERS.map((bundler) => bundleHooks(join(hooksSource, "jsvm-finders.ts"), bundler, join(bundleDir, `jsvm-finders-${bundler}.js`))));
    await copyFile(join(hooksSource, "jsvm-finders-routes.pb.js"), join(bundleDir, "jsvm-finders-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir, dev: true });
    const pb = new PocketBase(server.url);
    await pb.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const owner = await pb.collection("accounts").create({ email: "ann@example.test", password: "pb-query-test", passwordConfirm: "pb-query-test", name: 'A"nn' });
    for (const title of ["one", "three"]) await pb.collection("labels").create({ title });
    // Stored in another order than that of their IDs.
    const items = [
      { id: id(3), title: "three", score: 3, active: true, state: "review", owner: owner.id },
      { id: id(1), title: "one", score: 1, active: true, state: "draft", owner: owner.id, marks: ["c", "a"], meta: { n: 1 }, place: { lon: 12.5, lat: 41.9 }, cover: new File(["one"], "one.txt") },
      { id: id(4), title: "four", score: 4, active: false, state: "review" },
      { id: id(2), title: "two", score: 2, active: true, state: "live", starts: "2026-01-02 03:04:05.000Z", cover: new File(["two"], "two.txt") },
    ];
    for (const item of items) await pb.collection("items").create({ ...item, slug: item.title });

    for (const bundler of BUNDLERS) {
      for (const mode of ["direct", "transaction"] as const) {
        const start = server.output().length;
        const results = await pb.send<Run["results"]>(`/api/pb-query-test/jsvm-finders/${bundler}/${mode}`, { method: "GET" });
        await vi.waitFor(() => expect(server.output().slice(start)).toMatch(new RegExp(`jf:done:${mode}.*\\n`)), { timeout: 10_000 });
        runs.push({ bundler, mode, results, statements: statementsSince(start) });
      }
    }
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  /** The outcome of a case, which is the native one in both bundles, direct and in a transaction. */
  const outcomeOf = (name: string, mode: Run["mode"] = "direct"): Outcome => {
    expect(runs).toHaveLength(4);
    for (const run of runs) {
      const { native, pbq } = run.results[name] as Sides;
      expect(pbq.error, `${name} ${run.bundler} ${run.mode}`).toBe(native.error);
      expect(pbq.result, `${name} ${run.bundler} ${run.mode}`).toEqual(native.result);
    }
    return runs.find((run) => run.mode === mode)?.results[name]?.pbq as Outcome;
  };
  /** The titles of a result of saved native Records. */
  const titlesOf = (name: string, mode?: Run["mode"]): string[] => {
    const { result, error } = outcomeOf(name, mode);
    expect(error, name).toBeUndefined();
    return [result].flat().map((shown) => {
      const { record, isNew, data } = shown as { record: string; isNew: boolean; data: { title: string } };
      expect({ record, isNew }, name).toEqual({ record: name.endsWith("-view") ? "item_stats" : "items", isNew: false });
      return data.title;
    });
  };
  const sortedTitlesOf = (name: string, mode?: Run["mode"]) => titlesOf(name, mode).sort();
  const errorOf = (name: string): string => {
    const { result, error } = outcomeOf(name);
    expect(result, name).toBeUndefined();
    return error as string;
  };

  it("finds a record by its ID, or fails like native [api:jsvm.App.findRecordById] [api:jsvm.findRecordById.not-found]", () => {
    expect(titlesOf("id")).toEqual(["one"]);
    expect(titlesOf("id-view")).toEqual(["one"]);
    expect(errorOf("id-missing")).toBe(NO_ROWS);
    expect(errorOf("id-collection")).toBe(NO_ROWS);
  });

  it("applies the filters of findById [api:jsvm.findRecordById.filters]", () => {
    expect(titlesOf("id-condition")).toEqual(["one"]);
    expect(titlesOf("id-filters")).toEqual(["one"]);
    expect(errorOf("id-condition-fails")).toBe(NO_ROWS);
    expect(errorOf("id-throws")).toContain("stop");
  });

  it("finds records by IDs once each in native order [api:jsvm.App.findRecordsByIds] [api:jsvm.findRecordsByIds.order]", () => {
    expect(sortedTitlesOf("ids")).toEqual(["one", "three"]);
    expect(outcomeOf("ids-none").result).toEqual([]);
    expect(outcomeOf("ids-missing").result).toEqual([]);
    expect(errorOf("ids-collection")).toBe(NO_ROWS);
  });

  it("orders, limits and offsets in the filters of findByIds [api:jsvm.findRecordsByIds.filters]", () => {
    expect(titlesOf("ids-filters")).toEqual(["three"]);
    expect(errorOf("ids-throws")).toContain("stop");
  });

  it("finds all records by SQL conditions [api:jsvm.App.findAllRecords] [api:jsvm.findAllRecords.expressions]", () => {
    expect(sortedTitlesOf("all")).toEqual(["four", "one", "three", "two"]);
    expect(sortedTitlesOf("all", "transaction")).toEqual(["five", "four", "one", "three", "two"]);
    expect(sortedTitlesOf("all-expressions")).toEqual(["three", "two"]);
    expect(sortedTitlesOf("all-subquery")).toEqual(["one", "three"]);
    expect(sortedTitlesOf("all-view")).toEqual(["four", "one", "three", "two"]);
    expect(outcomeOf("all-none").result).toEqual([]);
    expect(errorOf("all-collection")).toMatch(/^GoError/);
  });

  it("finds the first record by a field value [api:jsvm.App.findFirstRecordByData]", () => {
    const found = ["data-text", "data-number", "data-bool", "data-select", "data-date"].flatMap((name) => titlesOf(name));
    expect(found).toEqual(["two", "three", "four", "two", "two"]);
    expect(errorOf("data-missing")).toBe(NO_ROWS);
    expect(errorOf("data-collection")).toBe(NO_ROWS);
  });

  it("passes on the native error of a field the collection does not have [api:jsvm.findFirstRecordByData.refused-field]", () => {
    expect(errorOf("data-field")).toContain("invalid or missing field gone");
  });

  it("finds the first record by a Record condition, or fails like native [api:jsvm.App.findFirstRecordByFilter] [api:jsvm.findFirstRecordByFilter.not-found]", () => {
    expect(["three", "four"]).toContain(titlesOf("first")[0]);
    expect(titlesOf("first-empty")).toHaveLength(1);
    expect(errorOf("first-missing")).toBe(NO_ROWS);
    expect(errorOf("first-field")).toContain("gone");
  });

  it("finds records by a Record condition with bound values [api:jsvm.App.findRecordsByFilter] [api:jsvm.findRecordsByFilter.params] [api:jsvm.findRecordsByFilter.empty-filter]", () => {
    expect(sortedTitlesOf("filter-params")).toEqual(["one", "three"]);
    expect(titlesOf("filter-empty")).toHaveLength(4);
    expect(outcomeOf("filter-none").result).toEqual([]);
    expect(errorOf("filter-collection")).toBe(NO_ROWS);
  });

  it("sorts, limits and offsets like native [api:jsvm.findRecordsByFilter.sort] [api:jsvm.findRecordsByFilter.limit] [api:jsvm.findRecordsByFilter.offset]", () => {
    expect(titlesOf("filter-sort")).toEqual(["three", "two", "one", "four"]);
    expect(titlesOf("filter-sort", "transaction")).toEqual(["five", "three", "two", "one", "four"]);
    expect(titlesOf("filter-limit")).toEqual(["four", "three"]);
    expect(titlesOf("filter-offset")).toEqual(["three", "two"]);
  });

  it("counts records by SQL conditions [api:jsvm.App.countRecords] [api:jsvm.countRecords.expressions]", () => {
    expect(["count", "count-expressions", "count-none"].map((name) => outcomeOf(name).result)).toEqual([4, 2, 0]);
    expect(outcomeOf("count", "transaction").result).toBe(5);
    expect(errorOf("count-collection")).toMatch(/^GoError/);
  });

  it("finds the record behind a file of a view [api:jsvm.App.findRecordByViewFile]", () => {
    expect(titlesOf("view-file")).toEqual(["one"]);
    expect(errorOf("view-file-missing")).toBe(NO_ROWS);
    expect(errorOf("view-file-base")).toContain("not a view collection");
  });

  it("reads one and all Records of a record query [api:jsvm.App.recordQuery] [api:jsvm.recordQuery.one] [api:jsvm.recordQuery.all]", () => {
    expect(titlesOf("query-one")).toEqual(["two"]);
    expect(titlesOf("query-all")).toEqual(["three", "two"]);
    expect(outcomeOf("query-none").result).toEqual([]);
  });

  it("reads selected columns as plain objects with the native values", () => {
    expect(outcomeOf("columns-id").result).toEqual({ id: id(1), title: "one", score: 1, marks: ["c", "a"], meta: { n: 1 }, place: { lon: 12.5, lat: 41.9 } });
    expect((outcomeOf("columns-ids").result as { title: string }[]).map(({ title }) => title)).toEqual(["three", "two"]);
    expect(errorOf("columns-id-missing")).toBe(NO_ROWS);
  });

  it("makes the same app call and SQL statements as native [api:jsvm.App.findRecordById] [api:jsvm.findRecordById.not-found] [api:jsvm.findRecordById.filters] [api:jsvm.App.findRecordsByIds] [api:jsvm.findRecordsByIds.filters] [api:jsvm.findRecordsByIds.order] [api:jsvm.App.findAllRecords] [api:jsvm.findAllRecords.expressions] [api:jsvm.App.findFirstRecordByData] [api:jsvm.findFirstRecordByData.refused-field] [api:jsvm.App.findFirstRecordByFilter] [api:jsvm.findFirstRecordByFilter.not-found] [api:jsvm.App.findRecordsByFilter] [api:jsvm.findRecordsByFilter.sort] [api:jsvm.findRecordsByFilter.limit] [api:jsvm.findRecordsByFilter.offset] [api:jsvm.findRecordsByFilter.params] [api:jsvm.findRecordsByFilter.empty-filter] [api:jsvm.App.countRecords] [api:jsvm.countRecords.expressions] [api:jsvm.App.findRecordByViewFile] [api:jsvm.App.recordQuery] [api:jsvm.recordQuery.one] [api:jsvm.recordQuery.all]", () => {
    expect(runs).toHaveLength(4);
    for (const { results, statements } of runs) {
      for (const name of Object.keys(CASES)) {
        const { native, pbq } = results[name] as Sides;
        expect(pbq.calls, name).toHaveLength(1);
        expect(pbq.calls, name).toEqual(native.calls);
        expect(statements[`${name}:native`], name).toBeDefined();
        expect(statements[`${name}:pbq`], name).toEqual(statements[`${name}:native`]);
      }
      expect(statements["id:pbq"]).toEqual([expect.stringContaining(id(1))]);
      expect(statements["ids-filters:pbq"]).toHaveLength(1);
    }
  });

  it("saves the Record a finder returned without another find and refuses a partial one", async () => {
    for (const bundler of BUNDLERS) {
      const response = await fetch(`${server.url}/api/pb-query-test/jsvm-finders/${bundler}/writes`);
      expect(await response.json()).toEqual({
        same: true,
        stored: "changed",
        calls: ["findRecordById", "save"],
        partial: { frozen: true, keys: ["id", "title"] },
        refused: [expect.stringMatching(/^PbQueryError: .*partial records cannot be updated/), expect.stringMatching(/^PbQueryError: .*partial records cannot be deleted/)],
        refusedCalls: [],
      });
    }
  });
});
