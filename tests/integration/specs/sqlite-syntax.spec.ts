import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pinned from "../pocketbase.json" with { type: "json" };
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Outcome = { rows: unknown } | { error: string };
type Pair = { pbq: Outcome; hand: Outcome };
type PlanCase = { pbq: string[]; hand: string[]; rows?: Pair };

const HANDLES = ["Ann", "bob", "Carl", "Dan  ", "Émile", "émile", "user1", "User22", "user333", "zed"];
const ENTRIES = [
  { title: "Alpha Song", kind: "a", released: "2024-01-01 00:00:00.000Z", score: 5, owner: "Ann", secret: "s1" },
  { title: "alpha remix", kind: "b", released: "2024-02-01 00:00:00.000Z", score: 12, owner: "bob", secret: "s2" },
  { title: "Beta Tune", kind: "a", released: "2024-03-01 00:00:00.000Z", score: 0, owner: "", secret: "s3" },
  { title: "Gamma", kind: "c", released: "2024-04-01 00:00:00.000Z", score: 7, owner: "Émile", secret: "s4" },
  { title: "delta 42", kind: "a", released: "2024-05-01 00:00:00.000Z", score: 42, owner: "user1", secret: "s5" },
  { title: 'Zeta\'s "quote"', kind: "b", released: "2024-06-01 00:00:00.000Z", score: 3, owner: "", secret: "s6" },
];

/**
 * Rows the 90-input FTS cycle ("Song 10" to "Song 99", kinds a, b, c in turn) finds: "Song 10" at input 0, both "Song 42"
 * rows at input 32 and "Song 99" at input 89. "Song 11" has another kind than input 1. Added for that test only.
 */
const SONGS = [
  { title: "Song 10", kind: "a", secret: "s7" },
  { title: "Song 11", kind: "a", secret: "s8" },
  { title: "Song 42", kind: "c", secret: "s9" },
  { title: "Song 42 live", kind: "c", secret: "s10" },
  { title: "Song 99", kind: "c", secret: "s11" },
];

/** Asserts a DSL/vanilla pair is equal and returns the DSL outcome. */
function same(pair: Pair): Outcome {
  expect(pair.pbq).toEqual(pair.hand);
  return pair.pbq;
}

const rowsOf = (outcome: Outcome) => {
  expect(outcome).toHaveProperty("rows");
  return (outcome as { rows: Record<string, unknown>[] }).rows;
};

describe("SQLite syntax (collate, glob, FTS5 match, unary plus, between) against vanilla SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let superuser: PocketBase;

  const route = async <T>(name: string, arg = "-"): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/sqlite-syntax/${name}/${arg}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as T & { error?: string };
    expect(body.error).toBeUndefined();
    return body;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sqlite-syntax-hooks-"));
    await bundleHooks(join(hooksSource, "sqlite-syntax.ts"), "esbuild", join(bundleDir, "sqlite-syntax.js"));
    await copyFile(join(hooksSource, "sqlite-syntax-routes.pb.js"), join(bundleDir, "sqlite-syntax-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const handles = await superuser.collections.create({
      name: "sx_handles",
      type: "base",
      fields: [{ name: "handle", type: "text", required: true }],
      indexes: ["CREATE UNIQUE INDEX idx_sx_handles_handle ON sx_handles (handle COLLATE NOCASE)"],
    });
    const entries = await superuser.collections.create({
      name: "sx_entries",
      type: "base",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "kind", type: "select", values: ["a", "b", "c"], maxSelect: 1 },
        { name: "released", type: "date" },
        { name: "score", type: "number" },
        { name: "owner", type: "relation", collectionId: handles.id, maxSelect: 1 },
        { name: "secret", type: "text", hidden: true },
      ],
      indexes: [
        "CREATE INDEX idx_sx_entries_title ON sx_entries (title COLLATE NOCASE)",
        "CREATE INDEX idx_sx_entries_kind ON sx_entries (kind, released DESC, id DESC)",
      ],
    });
    await superuser.collections.create({
      name: "sx_parts",
      type: "base",
      fields: [
        { name: "entry", type: "relation", collectionId: entries.id, maxSelect: 1 },
        { name: "lanes", type: "number" },
        { name: "level", type: "number" },
      ],
      indexes: ["CREATE INDEX idx_sx_parts_entry ON sx_parts (entry, lanes, level)"],
    });

    const handleIds = new Map<string, string>();
    for (const handle of HANDLES) handleIds.set(handle, (await superuser.collection("sx_handles").create({ handle })).id);
    for (const entry of ENTRIES) {
      const created = await superuser.collection("sx_entries").create({ ...entry, owner: handleIds.get(entry.owner) ?? "" });
      for (const [lanes, level] of [
        [4, 3],
        [4, 8],
        [7, 12],
      ] as const) {
        await superuser.collection("sx_parts").create({ entry: created.id, lanes, level: level + entry.score % 3 });
      }
    }
    expect(await route<{ n: number }>("setup")).toEqual({ n: ENTRIES.length });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("records the PocketBase version, sqlite_version() and FTS5 availability", async () => {
    const env = await route<{ version: string; fts5: number }>("env");
    console.info(`PocketBase ${pinned.version}, SQLite ${env.version}, FTS5 ${env.fts5 === 1 ? "available" : "missing"}`);
    expect(pinned.version).toBe("0.40.6");
    expect(env.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(env.fts5).toBe(1);
  });

  it("matches vanilla COLLATE results: NOCASE equality, IN, BETWEEN, non-ASCII, BINARY, RTRIM, LEFT JOIN NULL, ORDER BY and GROUP BY [cov:syntax.expr.collate] [cov:collation.nocase] [cov:collation.binary] [cov:collation.rtrim] [cov:syntax.expr.between] [cov:syntax.expr.in-list] [cov:syntax.expr.not-in-list]", async () => {
    const result = await route<Record<string, Pair>>("collate");
    const handles = (name: string) => rowsOf(same(result[name] as Pair)).map((row) => row.handle);
    expect(handles("eq")).toEqual(["Ann"]);
    expect(handles("nonAscii")).toEqual(["Émile"]);
    expect(handles("in")).toEqual(["Ann", "User22", "bob", "émile"]);
    expect(handles("notIn")).toHaveLength(HANDLES.length - 2);
    expect(handles("between")).toEqual(["bob", "Carl"]);
    expect(handles("notBetween")).toEqual(["Ann", "User22", "user1", "user333", "zed", "Émile", "émile"]);
    expect(handles("binary")).toEqual(["Ann"]);
    expect(handles("rtrim")).toEqual(["Dan  "]);
    expect(handles("orderBy")[0]).toBe("émile");
    const leftJoin = rowsOf(same(result.leftJoin as Pair));
    expect(leftJoin.filter((row) => row.owner === null)).toHaveLength(2);
    expect(leftJoin.find((row) => row.title === "Alpha Song")).toEqual({ title: "Alpha Song", owner: "Ann" });
    expect(rowsOf(same(result.groupBy as Pair))).toHaveLength(ENTRIES.length);
  });

  it("matches vanilla GLOB and NOT GLOB results with the pattern passed unchanged, NULL rows excluded and a collated range [cov:syntax.expr.glob] [cov:syntax.expr.not-glob]", async () => {
    const result = await route<{ patterns: { pattern: string; glob: Pair; notGlob: Pair }[]; nullOwner: Pair; withRange: Pair }>("glob");
    const byPattern = new Map(result.patterns.map((entry) => [entry.pattern, entry]));
    for (const entry of result.patterns) {
      const matched = rowsOf(same(entry.glob));
      expect(matched.length + rowsOf(same(entry.notGlob)).length).toBe(HANDLES.length);
    }
    const globbed = (pattern: string) => rowsOf((byPattern.get(pattern) as { glob: Pair }).glob.pbq).map((row) => row.handle);
    expect(globbed("user[0-9]")).toEqual(["user1"]);
    expect(globbed("user[0-9][0-9][0-9]")).toEqual(["user333"]);
    expect(globbed("?nn")).toEqual(["Ann"]);
    expect(globbed("ann")).toEqual([]);
    expect(globbed("*' OR '1'='1")).toEqual([]);
    expect(rowsOf(same(result.nullOwner))).toHaveLength(ENTRIES.length - 2);
    expect(rowsOf(same(result.withRange)).map((row) => row.handle)).toEqual(["user1", "User22", "user333"]);
  });

  it("matches vanilla FTS5 table and column MATCH, joins, aliases, subqueries, errors and the native Record join [cov:syntax.expr.match] [cov:module.fts5.match-table] [cov:module.fts5.match-column]", async () => {
    type Fts = { queries: { q: string; table: Pair; column: Pair }[]; records: { pbq: unknown; hand: unknown } } & Record<string, Pair>;
    const result = await route<Fts>("fts");
    for (const entry of result.queries) {
      same(entry.table);
      same(entry.column);
    }
    const byQuery = new Map(result.queries.map((entry) => [entry.q, entry]));
    expect(rowsOf((byQuery.get("alpha") as { table: Pair }).table.pbq).map((row) => row.title)).toEqual(["Alpha Song", "alpha remix"]);
    expect(rowsOf((byQuery.get('"alpha song"') as { table: Pair }).table.pbq)).toHaveLength(1);
    expect(rowsOf((byQuery.get('"zeta\'s"') as { table: Pair }).table.pbq)).toHaveLength(1);
    expect((byQuery.get("alpha AND") as { table: Pair }).table.pbq).toHaveProperty("error");
    expect(rowsOf(same(result.join as Pair))).toHaveLength(2);
    expect(rowsOf(same(result.alias as Pair))).toHaveLength(2);
    expect(rowsOf(same(result.nested as Pair)).map((row) => row.title)).toEqual(["Beta Tune", 'Zeta\'s "quote"']);
    expect(rowsOf(same(result.selfJoin as Pair))).toEqual([{ title: "Alpha Song" }]);
    expect(same(result.underNot as Pair)).toHaveProperty("error");
    expect(same(result.underOr as Pair)).toHaveProperty("error");
    expect(result.records.pbq).toEqual(result.records.hand);
    expect(result.records.pbq).toEqual([expect.objectContaining({ collectionName: "sx_entries", title: "Alpha Song", kind: "a" })]);
  });

  it("matches vanilla unary plus results, types and the text-affinity comparison [cov:syntax.expr.unary-plus]", async () => {
    const result = await route<Record<string, Pair>>("unary-plus");
    const typed = rowsOf(same(result.types as Pair));
    expect(typed.find((row) => row.t === "Alpha Song")).toEqual({ t: "Alpha Song", s: 5, h: "Ann" });
    expect(typed.filter((row) => row.h === null)).toHaveLength(2);
    expect(rowsOf(same(result.affinityPlain as Pair))).toEqual([{ n: 1 }]);
    expect(rowsOf(same(result.affinityPlus as Pair))).toEqual([{ n: 0 }]);
  });

  it.each(["plain", "analyzed"])("plans every consumer shape like its vanilla SQL (%s)", async (phase) => {
    const result = await route<Record<string, PlanCase>>("plans", phase);
    for (const [name, shape] of Object.entries(result)) {
      expect({ name, plan: shape.pbq }).toEqual({ name, plan: shape.hand });
      if (shape.rows !== undefined) same(shape.rows);
    }
    const kindPlain = result.kindPlain as PlanCase;
    const kindPlus = result.kindPlus as PlanCase;
    expect(kindPlus.pbq.join("\n") !== kindPlain.pbq.join("\n")).toBe(kindPlus.hand.join("\n") !== kindPlain.hand.join("\n"));
    expect(kindPlain.pbq.join("\n")).toContain("idx_sx_entries_kind (kind=?)");
    expect(kindPlus.pbq.join("\n")).not.toContain("kind=?");
    expect((result.ftsJoin as PlanCase).pbq.join("\n")).toContain("VIRTUAL TABLE INDEX");
  });

  it("runs the FTS Record search as hand SQL, dbxExp 3/2 and prepared 3/2 with equal Records, errors, statements and plans", async () => {
    type Search = { records: Record<string, unknown>[]; secrets: string[] };
    type Result = {
      outcomes: { q: string; kind: string; paths: Record<string, { rows: Search } | { error: string }> }[];
      shapes: Record<string, { sql: string; plan: string[] }>;
    };
    const created: string[] = [];
    for (const song of SONGS) created.push((await superuser.collection("sx_entries").create(song)).id);
    try {
      expect(await route<{ n: number }>("setup")).toEqual({ n: ENTRIES.length + SONGS.length });
      const result = await route<Result>("prepared-fts");
      expect(result.outcomes).toHaveLength(8 * 3 + 90);
      const lastEnd = `SELECT 'pbqfts-end-${result.outcomes.length - 1}-prepared2'`;
      const deadline = Date.now() + 10_000;
      while (!server.output().includes(lastEnd)) {
        expect(Date.now()).toBeLessThan(deadline);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const logged = server.output().split("\n");
      // Statements PocketBase --dev logged between the two markers of one path; the dev log is the only observer of executed statements.
      const statementsOf = (index: number, path: string) => {
        const begin = logged.findIndex((line) => line.endsWith(`SELECT 'pbqfts-begin-${index}-${path}'`));
        const end = logged.findIndex((line, at) => at > begin && line.endsWith(`SELECT 'pbqfts-end-${index}-${path}'`));
        expect({ index, path, markers: begin >= 0 && end > begin }).toEqual({ index, path, markers: true });
        return logged.slice(begin + 1, end).filter((line) => /^\[[\d.]+ms\] /.test(line));
      };
      const statementCounts = (index: number) => Object.fromEntries(["hand", "dsl3", "dsl2", "prepared3", "prepared2"].map((path) => [path, statementsOf(index, path).length]));
      // The SQLite error is compared without the echoed statement, whose identifier quoting and parameter names differ.
      const outcomeOf = (outcome: { rows: Search } | { error: string } | undefined) =>
        outcome !== undefined && "error" in outcome ? { error: outcome.error.split("; failed query:")[0] } : outcome;
      let errors = 0;
      let found = 0;
      for (const [index, { q, kind, paths }] of result.outcomes.entries()) {
        const counts = statementCounts(index);
        expect({ q, kind, counts }).toEqual({ q, kind, counts: { hand: counts.hand, dsl3: counts.hand, dsl2: counts.hand, prepared3: counts.hand, prepared2: counts.hand } });
        const hand = paths.hand as { rows: Search } | { error: string };
        for (const path of ["dsl3", "dsl2", "prepared3", "prepared2"]) {
          expect({ q, kind, path, outcome: outcomeOf(paths[path]) }).toEqual({ q, kind, path, outcome: outcomeOf(hand) });
        }
        if ("error" in hand) errors++;
        else {
          expect({ q, kind, hand: counts.hand }).toEqual({ q, kind, hand: 1 });
          found += hand.rows.records.length;
          for (const [i, record] of hand.rows.records.entries()) {
            expect(record).not.toHaveProperty("secret");
            expect(hand.rows.secrets[i]).toBe([...ENTRIES, ...SONGS].find((entry) => entry.title === record.title)?.secret);
          }
        }
      }
      expect(errors).toBeGreaterThan(0);
      expect(found).toBeGreaterThan(0);
      const alpha = result.outcomes.find((entry) => entry.q === "alpha" && entry.kind === "a")?.paths.prepared2 as { rows: Search };
      expect(alpha.rows.records).toEqual([expect.objectContaining({ collectionName: "sx_entries", title: "Alpha Song", kind: "a" })]);
      const shapes = result.shapes;
      for (const path of ["dsl3", "dsl2", "prepared3", "prepared2"]) expect({ path, plan: shapes[path]?.plan }).toEqual({ path, plan: shapes.hand?.plan });
      expect(shapes.prepared3?.sql).toBe(shapes.dsl3?.sql);
      expect(shapes.prepared2?.sql).toBe(shapes.dsl2?.sql);
      // Inside the 90-input cycle: the hits of the dedicated rows, distinct ids across inputs and empty results for the rest.
      const cycleIds = new Set<string>();
      let empty = 0;
      for (const [j, { q, kind, paths }] of result.outcomes.slice(8 * 3).entries()) {
        expect(paths.hand).toHaveProperty("rows");
        const records = (paths.hand as { rows: Search }).rows.records;
        const expected = SONGS.filter((song) => song.title.startsWith(`Song ${10 + j}`) && song.kind === kind).map((song) => song.title);
        expect({ q, kind, titles: records.map((record) => record.title).sort() }).toEqual({ q, kind, titles: expected.sort() });
        if (records.length === 0) empty++;
        for (const record of records) cycleIds.add(record.id as string);
      }
      expect(cycleIds.size).toBe(4);
      expect(empty).toBe(87);
    } finally {
      for (const id of created) await superuser.collection("sx_entries").delete(id);
      expect(await route<{ n: number }>("setup")).toEqual({ n: ENTRIES.length });
    }
  });

  it("binds COLLATE, GLOB, BETWEEN and IN slots and folds always-true or() plans, MATCH included, like their literal twins", async () => {
    type Filtered = { rows: Outcome; plan: string[] };
    type Twin = { pbq: Filtered; hand: Filtered };
    const result = await route<{ shapes: Record<string, Twin>; keptOr: Record<string, Twin>; keptOrSql: string; ftsOr: Record<string, Twin> }>("prepared-shapes");
    const ids = (outcome: Outcome) => rowsOf(outcome).map((row) => row.id);
    for (const [name, twin] of Object.entries(result.shapes)) {
      expect({ name, rows: twin.pbq.rows, plan: twin.pbq.plan }).toEqual({ name, rows: twin.hand.rows, plan: twin.hand.plan });
      expect({ name, found: ids(twin.pbq.rows).length > 0 }).toEqual({ name, found: true });
    }
    for (const [name, twin] of Object.entries(result.keptOr)) expect({ name, ids: ids(twin.pbq.rows) }).toEqual({ name, ids: ids(twin.hand.rows) });
    const keptOr = result.keptOr as Record<string, Twin>;
    expect(ids((keptOr.plain as Twin).pbq.rows)).toHaveLength(ENTRIES.length);
    expect(ids((keptOr.exists as Twin).pbq.rows)).toHaveLength(ENTRIES.length);
    expect(ids((keptOr.underAnd as Twin).pbq.rows)).toHaveLength(ENTRIES.filter((entry) => entry.score > 4).length);
    expect(ids((keptOr.underNot as Twin).pbq.rows)).toEqual([]);
    expect(result.keptOrSql).toBe("1 = 1");
    for (const [name, twin] of Object.entries(result.ftsOr)) {
      expect({ name, rows: twin.pbq.rows, plan: twin.pbq.plan }).toEqual({ name, rows: twin.hand.rows, plan: twin.hand.plan });
    }
    expect(ids((result.ftsOr.matchFirst as Twin).pbq.rows)).toHaveLength(ENTRIES.length);
    expect(ids((result.ftsOr.matchLast as Twin).pbq.rows)).toHaveLength(ENTRIES.length);
    expect(ids((result.ftsOr.underAnd as Twin).pbq.rows)).toHaveLength(ENTRIES.filter((entry) => entry.kind === "a").length);
    expect(ids((result.ftsOr.underNot as Twin).pbq.rows)).toEqual([]);
  });

  it("reads a row written inside runInTransaction through the same plans with txApp, and not through app after the rollback", async () => {
    const result = await route<{ before: string[]; inside: string[]; rolledBack: boolean; after: string[] }>("prepared-tx");
    expect(result).toEqual({ before: [], inside: ["Omega Transaction"], rolledBack: true, after: [] });
  });

  it("rebinds one module-level prepared plan per request without leaking values, keys, prefixes or the transaction's rows", async () => {
    type Rebind = {
      sql: string;
      slots: string[];
      refused: { wrongKey: string; missingKey: string; wrongType: string };
      params: Record<string, unknown>;
      found: string[];
      samePrefix: string[];
      twoPrefixes: string[];
      inside: { txApp: string[]; app: string[] };
      rolledBack: boolean;
      after: string[];
    };
    const results: Rebind[] = [];
    for (const value of ["Ann", "bob", "Carl"]) results.push(await route<Rebind>("rebind", value));
    const [first] = results as [Rebind];
    results.forEach((result, index) => {
      const value = ["Ann", "bob", "Carl"][index] as string;
      expect(result.sql).toBe(first.sql);
      expect(result.slots).toEqual(["handle"]);
      expect(result.refused).toEqual({
        wrongKey: '"other" is not a slot of this prepared condition',
        missingKey: "param() slot handle is missing",
        wrongType: "param() slot handle must be a string, got 1",
      });
      // Only this request's value is bound, after the refused bindings of the same request and the earlier requests.
      expect(Object.values(result.params)).toEqual([value]);
      expect(result.found).toEqual([value]);
      // Two bindings of one plan share its parameter names, so the later value fills both; another prefix keeps them apart.
      expect(result.samePrefix).toEqual(["zed"]);
      expect(result.twoPrefixes).toEqual([]);
      // The plan runs on the app it is given: txApp sees the row written in the transaction, the outer app does not.
      expect(result.inside).toEqual({ txApp: [`${value}-tx`], app: [] });
      expect(result.rolledBack).toBe(true);
      expect(result.after).toEqual([]);
    });
  });

  it("refuses a protected write with the new expressions before any statement runs", async () => {
    const result = await route<{ refused?: { name: string; message: string }; unchanged: boolean }>("protected-write");
    expect(result.refused?.name).toBe("UnsafeWriteError");
    expect(result.unchanged).toBe(true);
  });
});
