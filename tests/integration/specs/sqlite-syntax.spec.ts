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
  { title: "Alpha Song", kind: "a", released: "2024-01-01 00:00:00.000Z", score: 5, owner: "Ann" },
  { title: "alpha remix", kind: "b", released: "2024-02-01 00:00:00.000Z", score: 12, owner: "bob" },
  { title: "Beta Tune", kind: "a", released: "2024-03-01 00:00:00.000Z", score: 0, owner: "" },
  { title: "Gamma", kind: "c", released: "2024-04-01 00:00:00.000Z", score: 7, owner: "Émile" },
  { title: "delta 42", kind: "a", released: "2024-05-01 00:00:00.000Z", score: 42, owner: "user1" },
  { title: 'Zeta\'s "quote"', kind: "b", released: "2024-06-01 00:00:00.000Z", score: 3, owner: "" },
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
    server = await startPocketBase({ hooksDir: bundleDir });

    const superuser = new PocketBase(server.url);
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

  it("matches vanilla COLLATE results: NOCASE equality, IN, BETWEEN, non-ASCII, BINARY, RTRIM, LEFT JOIN NULL, ORDER BY and GROUP BY", async () => {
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

  it("matches vanilla GLOB and NOT GLOB results with the pattern passed unchanged, NULL rows excluded and a collated range", async () => {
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

  it("matches vanilla FTS5 table and column MATCH, joins, aliases, subqueries, errors and the native Record join", async () => {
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

  it("matches vanilla unary plus results, types and the text-affinity comparison", async () => {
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

  it("refuses a protected write with the new expressions before any statement runs", async () => {
    const result = await route<{ refused?: { name: string; message: string }; unchanged: boolean }>("protected-write");
    expect(result.refused?.name).toBe("UnsafeWriteError");
    expect(result.unchanged).toBe(true);
  });
});
