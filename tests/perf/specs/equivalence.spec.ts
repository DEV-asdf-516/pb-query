import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURES, RECORD_OPERATIONS, SELECT_STAGED } from "../src/fixtures.js";
import { buildVariants, checkPass, compareSignatures, parseVariants, startScale, type CheckCell, type Server } from "../src/harness.js";

const VARIANTS = ["0.1.0", "worktree", "vanilla-native", "vanilla-plain"];
const PB_QUERY = ["0.1.0", "worktree"];
const NULLABLE = new Set(FIXTURES.filter((fixture) => fixture.nullable).map((fixture) => fixture.id));
/** 0.1.0 cells whose statements legitimately differ: 0.1.0 runs the pre-fix query and vanilla the fixed one. */
const PRE_FIX_STATEMENTS: Record<string, string> = {
  // DES-015: create() now finds the collection with findCachedCollectionByNameOrId (no _collections SELECT); 0.1.0 still queries it.
  "0.1.0 record-create": "one extra _collections SELECT",
};
const NEXT = new Set(FIXTURES.filter((fixture) => fixture.since === "next").map((fixture) => fixture.id));
const COMPARED = FIXTURES.filter((fixture) => fixture.kind !== "stage" && fixture.kind !== "floor").map((fixture) => fixture.id);
/** The FTS Record comparison ids, run besides the main pass by 0.4.0 (manual path) and the pre-prepare source. */
const FTS_RECORDS = FIXTURES.filter((fixture) => fixture.id.startsWith("fts-records")).map((fixture) => fixture.id);
const FTS_RECORD_SEARCHES = ["sx-search-fts-records", ...FTS_RECORDS.filter((id) => !id.includes("~"))];
const OLDER = ["0.4.0", "before"];
/** The input cycle of the FTS Record searches: sxFtsQuery and sxKind repeat after 90 operations. */
const FTS_CYCLE = 90;

describe("perf fixtures: pb-query and vanilla dbx are equivalent on PocketBase 0.40.6 (small scale, no timing)", () => {
  let server: Server;
  let cells: CheckCell[];
  let olderCells: CheckCell[];
  const cell = (fixture: string, variant: string) => cells.find((c) => c.fixture === fixture && c.variant === variant) as CheckCell;

  beforeAll(async () => {
    const { hooksDir } = await buildVariants(parseVariants([...VARIANTS, "0.4.0=git:c823afc", "before=git:2fc7ac2"].join(",")));
    server = await startScale("small", hooksDir, true);
    cells = await checkPass(server, "small", VARIANTS, FIXTURES.map((fixture) => fixture.id));
    olderCells = await checkPass(server, "small", OLDER, FTS_RECORDS);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("runs every vanilla fixture with the same statements and plans in native-only and plain-object form", () => {
    for (const fixture of COMPARED) {
      const native = cell(fixture, "vanilla-native");
      const plain = cell(fixture, "vanilla-plain");
      expect(native.status, fixture).toBe("ok");
      expect(plain.statements.length, fixture).toBe(native.statements.length);
      expect(plain.plans, fixture).toEqual(native.plans);
      expect(native.statements.length, fixture).toBeGreaterThan(0);
    }
  });

  it("runs the primary-key lookup as exactly one statement in every variant", () => {
    for (const variant of VARIANTS) expect(cell("pk", variant).statements, variant).toHaveLength(1);
  });

  it.each(PB_QUERY)("%s matches vanilla rows, statement counts and plans; only pre-D1 nullable scans may differ", (variant) => {
    for (const fixture of COMPARED) {
      const actual = cell(fixture, variant);
      if (actual.status === "unsupported") continue;
      const vanilla = cell(fixture, "vanilla-plain");
      if (PRE_FIX_STATEMENTS[`${variant} ${fixture}`] === undefined) {
        expect(actual.statements.length, `${fixture} statement count`).toBe(vanilla.statements.length);
        expect(actual.plans, `${fixture} plans`).toEqual(vanilla.plans);
      } else {
        expect(actual.statements.length, `${fixture} statement count`).toBe(vanilla.statements.length + 1);
      }
      const comparison = compareSignatures(actual.result, vanilla.result);
      expect(comparison.status, `${fixture}: ${"detail" in comparison ? comparison.detail : ""}`).not.toBe("mismatch");
      if (comparison.status === "differing") expect(NULLABLE.has(fixture), `${fixture} differs but is not a nullable fixture`).toBe(true);
    }
  });

  it("lists the fixtures 0.1.0 cannot express and marks its nullable results as differing, not equal", () => {
    const unsupported = COMPARED.filter((fixture) => cell(fixture, "0.1.0").status === "unsupported");
    expect(unsupported).toEqual(COMPARED.filter((fixture) => NEXT.has(fixture)));
    const differing = COMPARED.filter((fixture) => {
      const actual = cell(fixture, "0.1.0");
      return actual.status === "ok" && compareSignatures(actual.result, cell(fixture, "vanilla-plain").result).status === "differing";
    });
    expect(differing).toEqual([...NULLABLE]);
  });

  it("runs every fixture, including the post-0.1.0 API fixtures, in the working tree", () => {
    expect(COMPARED.filter((fixture) => cell(fixture, "worktree").status === "unsupported")).toEqual([]);
  });

  it("returns primitive nullable results from the working tree (D1 fixed), equal to vanilla", () => {
    for (const fixture of NULLABLE) {
      const comparison = compareSignatures(cell(fixture, "worktree").result, cell(fixture, "vanilla-plain").result);
      expect(comparison.status, `${fixture}: ${"detail" in comparison ? comparison.detail : ""}`).toBe("ok");
    }
  });

  it("writes the same 20 rows x 7 columns through values(), jsonRows and both hand-written statements", () => {
    const written = (fixture: string, variant: string) => (cell(fixture, variant).result as { written: string[] }).written;
    const expected = written("bulk-insert-bind", "vanilla-plain");
    expect(expected).toHaveLength(20);
    expect(JSON.parse(expected[3] as string)).toEqual(["b00000000000003", "i00000000000004", "like", 3, "integer", '{"n":3,"tags":["a","b"]}', "2026-01-01 00:00:00.000Z", "2026-01-01 00:00:00.000Z"]);
    for (const variant of ["worktree", "vanilla-native", "vanilla-plain"]) {
      expect(written("bulk-insert-bind", variant), variant).toEqual(expected);
      expect(written("json-rows-insert-7", variant), variant).toEqual(expected);
    }
  });

  it("gives the equal-work bulk control the same statement text as values()", () => {
    expect(cell("bulk-insert-bind", "vanilla-plain").statements).toEqual(cell("bulk-insert-bind", "worktree").statements);
    expect(cell("json-rows-insert-7", "vanilla-plain").statements).toEqual(cell("json-rows-insert-7", "worktree").statements);
  });

  it("runs views-20 as two statements with the rows and plans of vanilla in 0.1.0 and the working tree", () => {
    const vanilla = cell("views-20", "vanilla-plain");
    expect(vanilla.statements).toHaveLength(2);
    for (const variant of PB_QUERY) {
      const actual = cell("views-20", variant);
      expect(actual.statements, variant).toHaveLength(2);
      expect(actual.plans, variant).toEqual(vanilla.plans);
      expect(compareSignatures(actual.result, vanilla.result), variant).toEqual({ status: "ok" });
    }
    expect((vanilla.result as { items: unknown[] }).items).toHaveLength(20);
  });

  it.each(SELECT_STAGED.map(({ id }) => id))("%s~exec runs the compiled statements of the full fixture into the same scan models", (fixture) => {
    const exec = cell(`${fixture}~exec`, "worktree");
    const full = cell(fixture, "worktree");
    expect(exec.statements).toEqual(full.statements);
    expect(exec.counters).toEqual(full.counters);
  });

  it.each(SELECT_STAGED.map(({ id }) => id))("%s~slots builds the scan shapes of both queries from the variant's own slots", (fixture) => {
    expect(cell(`${fixture}~slots`, "worktree").result).toEqual([{ shape: { id: "", views: -0 } }, { shape: { item: "", n: 0 } }]);
  });

  it.each(RECORD_OPERATIONS.flatMap((operation) => [`record-${operation}`, `record-${operation}-wide`]))("%s-native and -none skip the result conversion and make the native calls of vanilla", (fixture) => {
    // update() of a loaded Record reads its collection once, to check it.
    const check = fixture.startsWith("record-save") ? 1 : 0;
    const plain = cell(fixture, "worktree");
    expect(plain.counters?.fieldReads).toBeGreaterThan(0);
    for (const mode of ["native", "none"]) {
      const { status, counters, statements, result } = cell(`${fixture}-${mode}`, "worktree");
      const vanilla = cell(`${fixture}-${mode}`, "vanilla-plain");
      expect(status, mode).toBe("ok");
      expect(counters, mode).toEqual({ ...vanilla.counters, recordReads: check });
      expect(vanilla.counters, mode).toMatchObject({ recordReads: 0, fieldReads: 0 });
      expect(statements.length, mode).toBe(plain.statements.length);
      expect(result, mode).toMatchObject({ result: mode === "none" ? { $undefined: true } : { $native: expect.stringContaining('"collectionName"') }, written: expect.any(String) });
    }
  });

  it("runs the manual path under the new FTS Record ids in 0.4.0 like vanilla and reports them unsupported before prepareDbxExp", () => {
    const older = (fixture: string, variant: string) => olderCells.find((c) => c.fixture === fixture && c.variant === variant) as CheckCell;
    for (const fixture of FTS_RECORDS) {
      const manual = !fixture.includes("~") || fixture === "fts-records~exp";
      expect(older(fixture, "0.4.0").status, `0.4.0 ${fixture}`).toBe(manual ? "ok" : "unsupported");
      expect(older(fixture, "before").status, `before ${fixture}`).toBe("unsupported");
      if (fixture.includes("~") || !manual) continue;
      const vanilla = cell(fixture, "vanilla-plain");
      expect(older(fixture, "0.4.0").statements.length, fixture).toBe(vanilla.statements.length);
      expect(older(fixture, "0.4.0").plans, fixture).toEqual(vanilla.plans);
      expect(compareSignatures(older(fixture, "0.4.0").result, vanilla.result), fixture).toEqual({ status: "ok" });
    }
  });

  it("returns the vanilla Records from every FTS Record search for each input of the 90-operation cycle", async () => {
    const vanilla0 = cell("sx-search-fts-records", "vanilla-plain").result as unknown[];
    expect(vanilla0.length).toBeGreaterThan(0);
    for (const fixture of FTS_RECORD_SEARCHES) {
      expect(cell(fixture, "worktree").statements.length, fixture).toBe(1);
      expect(compareSignatures(cell(fixture, "worktree").result, cell(fixture, "vanilla-plain").result), fixture).toEqual({ status: "ok" });
    }
    let found = 0;
    for (let i = 1; i < FTS_CYCLE; i++) {
      const pass = await checkPass(server, "small", ["worktree", "vanilla-plain"], FTS_RECORD_SEARCHES, i);
      for (const fixture of FTS_RECORD_SEARCHES) {
        const [ours, vanilla] = ["worktree", "vanilla-plain"].map((variant) => pass.find((c) => c.fixture === fixture && c.variant === variant) as CheckCell);
        expect(compareSignatures(ours?.result, vanilla?.result), `${fixture} i=${i}`).toEqual({ status: "ok" });
        if (fixture === "sx-search-fts-records") found += (vanilla?.result as unknown[]).length;
      }
    }
    expect(found).toBeGreaterThan(0);
  }, 300_000);

  it("keeps stage cells pb-query only and free of extra statements", () => {
    for (const fixture of FIXTURES.filter((f) => f.kind === "stage").map((f) => f.id)) {
      expect(cell(fixture, "vanilla-native").status, fixture).toBe("unsupported");
      for (const variant of PB_QUERY) {
        const stage = cell(fixture, variant);
        const lacksApi = variant === "0.1.0" && NEXT.has(fixture);
        expect(stage.status, `${variant} ${fixture}`).toBe(lacksApi ? "unsupported" : "ok");
        if (lacksApi) continue;
        const full = fixture.split("~")[0] as string;
        const executes = fixture.endsWith("~prebuilt") || fixture.endsWith("~exec");
        expect(stage.statements.length, `${variant} ${fixture}`).toBe(executes ? cell(full, variant).statements.length : 0);
      }
    }
  });
});
