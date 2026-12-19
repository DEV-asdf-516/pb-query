import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { COMPARISONS, FIXTURES } from "../src/fixtures.js";
import { PRESETS, buildVariants, parseVariants } from "../src/harness.js";

const SQLITE_SYNTAX = FIXTURES.filter((fixture) => fixture.id.startsWith("sx-")).map((fixture) => fixture.id);
const FTS_RECORDS = FIXTURES.filter((fixture) => fixture.id.startsWith("fts-records")).map((fixture) => fixture.id);
const FTS_RECORDS_STAGES = FTS_RECORDS.filter((id) => id.includes("~"));
/** The ids 0.4.0 runs as the manual three-expression path: every non-stage id and the manual expressions stage. */
const MANUAL = [...FTS_RECORDS.filter((id) => !id.includes("~")), "fts-records~exp"];

type Fixture = { run: (...args: unknown[]) => unknown };

/** The fixtures a bundle exports, evaluated as the JSVM runtime requires it; an id missing here is reported unsupported. */
function fixturesOf(code: string): Record<string, Fixture> {
  const module = { exports: {} as { fixtures?: Record<string, Fixture> } };
  new Function("module", "exports", code)(module, module.exports);
  return module.exports.fixtures ?? {};
}
/** Builders that exist only in sources with the native SQLite syntax. */
const NATIVE_BUILDERS = ["function collate(", "function unaryPlus(", "function glob(", "function match("];

describe("perf bundles of the sx-* fixtures (esbuild only, no PocketBase)", () => {
  const bundles: Record<string, string> = {};

  beforeAll(async () => {
    const { hooksDir } = await buildVariants(parseVariants("baseline=git:c823afc,before=git:2fc7ac2,worktree"));
    for (const name of ["baseline", "before", "worktree"]) bundles[name] = await readFile(join(hooksDir, "pbperf", `${name}.js`), "utf8");
  });

  it("catalogues the ten sx-* fixtures as needing an API after 0.1.0", () => {
    expect(SQLITE_SYNTAX).toHaveLength(10);
    for (const id of SQLITE_SYNTAX) expect(FIXTURES.find((fixture) => fixture.id === id)?.since, id).toBe("next");
  });

  it.each(["baseline", "worktree"])("builds the %s bundle with every sx-* fixture id", (name) => {
    for (const id of SQLITE_SYNTAX) expect(bundles[name], `${name} ${id}`).toContain(`"${id}"`);
  });

  it("bundles the native builders only for the source that exports them; 0.4.0 keeps the sql`` versions", () => {
    for (const builder of NATIVE_BUILDERS) {
      expect(bundles.worktree, builder).toContain(builder);
      expect(bundles.baseline, builder).not.toContain(builder);
    }
    expect(bundles.baseline).toContain("COLLATE NOCASE BETWEEN");
  });

  it("bundles the prepared FTS Record path only for the source that exports prepareDbxExp", () => {
    expect(FTS_RECORDS).toHaveLength(9);
    for (const id of FTS_RECORDS) expect(FIXTURES.find((fixture) => fixture.id === id)?.since, id).toBe("next");
    expect(bundles.worktree).toContain("function prepareDbxExp(");
    for (const name of ["baseline", "before"]) expect(bundles[name], name).not.toContain("function prepareDbxExp(");
  });

  it("runs the manual path under the new ids in 0.4.0, none of them before, and the DSL and prepared paths in the working tree", () => {
    const [baseline, before, worktree] = ["baseline", "before", "worktree"].map((name) => fixturesOf(bundles[name] as string)) as [Record<string, Fixture>, ...Record<string, Fixture>[]];
    const source = (fixtures: Record<string, Fixture> | undefined, id: string) => String(fixtures?.[id]?.run);
    expect(FTS_RECORDS.filter((id) => id in baseline)).toEqual(MANUAL);
    // In 0.4.0 every new full search is the run function of sx-search-fts-records itself: the hand-written three-fragment chain.
    for (const id of MANUAL.filter((id) => !id.includes("~"))) expect(baseline[id]?.run, id).toBe(baseline["sx-search-fts-records"]?.run);
    for (const id of ["sx-search-fts-records", "fts-records~exp"]) expect(source(baseline, id), id).toMatch(/MATCH \{:q\}/);
    expect(FTS_RECORDS.filter((id) => id in (before ?? {}))).toEqual([]);
    expect(SQLITE_SYNTAX.filter((id) => !(id in (before ?? {})))).toEqual([]);
    expect(FTS_RECORDS.filter((id) => !(id in (worktree ?? {})))).toEqual([]);
    expect(source(worktree, "fts-records~exp")).toMatch(/MATCH \{:q\}/);
    for (const id of FTS_RECORDS.filter((id) => id !== "fts-records~exp")) expect(source(worktree, id), id).not.toMatch(/MATCH \{:q\}/);
    for (const id of ["fts-records-prepared", "fts-records-prepared-2", "fts-records-prepare-each", "fts-records-prepared-2~bind"]) expect(source(worktree, id), id).toMatch(/\.bind\(/);
    expect(source(worktree, "fts-records-2")).toMatch(/dbxExp/);
    expect(FTS_RECORDS_STAGES).toEqual(["fts-records~build", "fts-records~compile", "fts-records~exp", "fts-records-prepared-2~prepare", "fts-records-prepared-2~bind"]);
  });
});

/** The ids the feature_006 entry adds; the bundle of a source without createContext and prepareDbxExp has none of them. */
const FEATURE_006 = FIXTURES.filter((fixture) => /^(context|port)-/.test(fixture.id)).map((fixture) => fixture.id);

describe("perf bundles of the feature_006 comparisons (esbuild only, no PocketBase)", () => {
  const bundles: Record<string, Record<string, Fixture>> = {};

  beforeAll(async () => {
    const { hooksDir } = await buildVariants(parseVariants("42683cc,before=git:2fc7ac2,worktree"));
    for (const name of ["42683cc", "before", "worktree"]) bundles[name] = fixturesOf(await readFile(join(hooksDir, "pbperf", `${name}.js`), "utf8"));
  });

  it("keeps the existing presets and adds 42683cc as git:42683cc", () => {
    expect(PRESETS).toEqual({ "0.1.0": "git:ee95d33", worktree: "worktree", "vanilla-native": "vanilla", "vanilla-plain": "vanilla", "42683cc": "git:42683cc" });
  });

  it("names only catalogued fixtures and parseable variants in every comparison, with references inside the comparison", () => {
    const ids = FIXTURES.map((fixture) => fixture.id);
    expect(COMPARISONS.map((comparison) => comparison.id)).toEqual(["context-cost", "package-change", "consumer-porting", "fts-path", "record-sql-signature"]);
    for (const comparison of COMPARISONS) {
      expect(comparison.fixtures.filter((id) => !ids.includes(id)), comparison.id).toEqual([]);
      expect(parseVariants(comparison.variants.join(",")).map((variant) => variant.name)).toEqual(comparison.variants);
      if ("variant" in comparison.against) expect(comparison.variants).toContain(comparison.against.variant);
      else for (const [fixture, reference] of Object.entries(comparison.against.fixtures)) expect(comparison.fixtures, comparison.id).toEqual(expect.arrayContaining([fixture, reference]));
    }
  });

  it("marks every consumer-porting fixture synthetic and no other fixture", () => {
    const porting = COMPARISONS.find((comparison) => comparison.id === "consumer-porting")?.fixtures ?? [];
    expect(porting.length).toBeGreaterThan(0);
    expect(FIXTURES.filter((fixture) => fixture.synthetic === true).map((fixture) => fixture.id).sort()).toEqual([...porting].sort());
  });

  it("bundles the feature_006 entry for 42683cc and the working tree, keeping the prepared fixtures, and not for a source before prepareDbxExp", () => {
    for (const name of ["42683cc", "worktree"]) {
      expect(FEATURE_006.filter((id) => !(id in (bundles[name] ?? {}))), name).toEqual([]);
      expect(Object.keys(bundles[name] ?? {}), name).toEqual(expect.arrayContaining(["fts-records-prepared-2", "record-sql-1", "pk"]));
    }
    expect(FEATURE_006.filter((id) => id in (bundles.before ?? {}))).toEqual([]);
  });

  it("runs createRecordSql without $dbx only where the source has that overload", () => {
    expect("record-sql-1-global" in (bundles.worktree ?? {})).toBe(true);
    expect("record-sql-1-global" in (bundles["42683cc"] ?? {})).toBe(false);
    expect(String(bundles.worktree?.["record-sql-1-global"]?.run)).not.toMatch(/dbxOf|ctx\.dbx/);
  });

  it("uses txApp in both transaction paths of the Context comparison", () => {
    for (const id of ["context-tx-per-call", "context-tx-reused"]) expect(String(bundles.worktree?.[id]?.run), id).toMatch(/inTransaction/);
  });
});
