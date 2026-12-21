import { describe, expect, it } from "vitest";
import { checkMatrix, isRawDsl, taggedEvidence, type MatrixIssue } from "../src/check.js";
import { diffItems } from "../src/extract.js";
import { loadMatrix, type MatrixData, type MatrixEntry } from "../src/load.js";
import { renderReport } from "../src/report.js";
import { scanSource, testRef, type TestCase } from "../src/tests-scan.js";

const committed = loadMatrix();
const copy = (): MatrixData => structuredClone(committed);

function entryOf(data: MatrixData, id: string): MatrixEntry {
  const found = data.matrix.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`no matrix entry ${id}`);
  return found;
}

/** The report is regenerated first, so a mutation is not only seen as a stale report. */
function messagesAbout(data: MatrixData, subject: string, options?: { completionGate?: boolean }): string[] {
  data.report = renderReport(data);
  return checkMatrix(data, options)
    .filter((issue: MatrixIssue) => issue.subject === subject)
    .map((issue) => issue.message);
}

function untag(data: MatrixData, id: string): void {
  data.tests = data.tests.map((test) => ({ ...test, ids: test.ids.filter((tag) => tag !== id) }));
}

/** Without the entry and its tags, which would name an unknown ID once the entry is supported. */
function without(data: MatrixData, id: string): MatrixData {
  untag(data, id);
  data.matrix = data.matrix.filter((entry) => entry.id !== id);
  return data;
}

const OVERLOAD = "sdk.RecordService.authRefresh#2";
/** An entry that runs a request, rebuilt with its own evidence so that later support of it does not change these tests. */
const FIXTURE = "sdk.RecordService.getList";

const tagged = (kind: TestCase["kind"], file: string): TestCase => ({ file, kind, title: `fixture ${kind}`, ids: [FIXTURE] });
const runtimeTest = tagged("runtime", "tests/integration/specs/fixture.spec.ts");

function withFullEvidence(data: MatrixData): MatrixEntry {
  untag(data, FIXTURE);
  data.tests.push(tagged("type", "packages/pb-query/tests/fixture-types.test.ts"), tagged("unit", "packages/pb-query/tests/fixture.test.ts"), runtimeTest);
  const entry = entryOf(data, FIXTURE);
  delete entry.reason;
  entry.dsl = "createRecords(pb).from().fetchPage()";
  entry.status = "SUPPORTED_VERIFIED";
  entry.evidence = { ...taggedEvidence(data.tests, FIXTURE), performance: [testRef(runtimeTest)] };
  return entry;
}

describe("checkMatrix on mutated copies of the committed data", () => {
  it("names a removed entry", () => {
    const id = "filter.macro.now";
    expect(messagesAbout(without(copy(), id), id)).toEqual([`snapshot item ${id} has no matrix entry`, `baseline ID ${id} is missing from the matrix`]);
  });

  it("names a missing overload even when the other overload has an entry", () => {
    const data = without(copy(), OVERLOAD);
    expect(entryOf(data, "sdk.RecordService.authRefresh#1")).toBeDefined();
    expect(messagesAbout(data, OVERLOAD)).toContain(`snapshot item ${OVERLOAD} has no matrix entry`);
  });

  it("names an ID of the baseline that is gone from the snapshot and the matrix", () => {
    const id = "query.sort.random";
    const data = without(copy(), id);
    data.sources.grammar = data.sources.grammar.filter((item) => item.id !== id);
    expect(messagesAbout(data, id)).toEqual([`baseline ID ${id} is missing from the matrix`]);
  });

  it("names a duplicate ID, an ID of an unknown area and an entry without a snapshot item", () => {
    const data = copy();
    data.matrix.push(structuredClone(entryOf(data, FIXTURE)), { ...structuredClone(entryOf(data, FIXTURE)), id: "other.thing" });
    expect(messagesAbout(data, FIXTURE)).toContain(`duplicate matrix ID ${FIXTURE}`);
    expect(messagesAbout(data, "other.thing")).toEqual(expect.arrayContaining(["other.thing has no known area prefix", "other.thing names no snapshot item of sources/"]));
  });

  it("names the unknown ID of a tagged test", () => {
    const data = copy();
    data.tests.push({ ...runtimeTest, ids: ["sdk.unknown"] });
    expect(messagesAbout(data, "sdk.unknown")).toEqual([`${testRef(runtimeTest)} is tagged with the unknown ID sdk.unknown`]);
  });

  it("names the overload by which the installed SDK differs from the snapshot", () => {
    const changed = copy();
    changed.installedSdk.items = changed.installedSdk.items.map((item) => (item.id === OVERLOAD ? { ...item, signature: "authRefresh(): void;" } : item));
    expect(messagesAbout(changed, OVERLOAD)).toEqual([`SDK snapshot differs from the installed declarations: ${OVERLOAD} is declared as authRefresh(): void;`]);

    const added = copy();
    added.installedSdk.items.push({ id: "sdk.RecordService.added", signature: "added(): void;" });
    expect(messagesAbout(added, "sdk.RecordService.added")).toHaveLength(1);

    const reinstalled = copy();
    reinstalled.installedSdk.integrity = "sha512-other";
    expect(messagesAbout(reinstalled, "sources/meta.json")).toHaveLength(1);
  });

  it("names an entry whose text differs from its snapshot item", () => {
    const data = copy();
    entryOf(data, OVERLOAD).native = "authRefresh(): void;";
    expect(messagesAbout(data, OVERLOAD)).toEqual([expect.stringContaining(`${OVERLOAD} differs from its snapshot item`)]);
  });

  it("names a stale report", () => {
    const data = copy();
    data.report = `${data.report}\n`;
    expect(checkMatrix(data).map(({ subject }) => subject)).toEqual(["REPORT.md"]);
  });

  it("accepts a move out of scope only with an exclusion of the goal and a recorded user decision that covers it", () => {
    const data = copy();
    const entry = entryOf(data, FIXTURE);
    entry.status = "OUT_OF_SCOPE";
    expect(messagesAbout(data, FIXTURE)).toEqual([`${FIXTURE} left the scope without a user decision`, `${FIXTURE} is OUT_OF_SCOPE with no exclusion of the goal`]);
    entry.exclusion = "설정";
    entry.userDecision = "UD-000";
    expect(messagesAbout(data, FIXTURE)).toEqual([
      `${FIXTURE} left the scope without a user decision`,
      `${FIXTURE} names the user decision UD-000, which sources/user-decisions.json does not record`,
    ]);
    entry.userDecision = "UD-004";
    expect(messagesAbout(data, FIXTURE)).toEqual([`${FIXTURE} left the scope without a user decision`, `${FIXTURE} names the user decision UD-004, which does not cover it`]);
    data.userDecisions.push({ id: "UD-900", recordedAt: "2026-12-20T00:00:00+0900", decision: "fixture", scope: "in", entries: [FIXTURE] });
    entry.userDecision = "UD-900";
    expect(messagesAbout(data, FIXTURE)).toEqual([`${FIXTURE} left the scope without a user decision`, `${FIXTURE} is OUT_OF_SCOPE, but the user decision UD-900 moved it into scope`]);
    data.userDecisions.at(-1)!.scope = "out";
    expect(messagesAbout(data, FIXTURE)).toEqual([]);
  });

  it("keeps an entry that a user decision moved into scope there, with or without its reference to the decision", () => {
    const TRUNCATE = "jsvm.App.truncateCollection";
    for (const reference of ["UD-004", undefined]) {
      const data = copy();
      const entry = entryOf(data, TRUNCATE);
      entry.status = "OUT_OF_SCOPE";
      entry.exclusion = "설정";
      if (reference === undefined) delete entry.userDecision;
      else entry.userDecision = reference;
      const messages = checkMatrix(data, { completionGate: true }).map(({ message }) => message);
      expect(messages).toContainEqual(
        reference === undefined ? `${TRUNCATE} no longer names the user decision UD-004, which covers it` : `${TRUNCATE} is OUT_OF_SCOPE, but the user decision UD-004 moved it into scope`,
      );
    }
  });
});

describe("status rules", () => {
  it("accept full evidence, and the completion gate passes only for that entry", () => {
    const data = copy();
    withFullEvidence(data);
    expect(messagesAbout(data, FIXTURE, { completionGate: true })).toEqual([]);

    const open = entryOf(data, FIXTURE);
    open.status = "UNVERIFIED";
    open.reason = "not run";
    expect(messagesAbout(data, FIXTURE)).toEqual([]);
    expect(messagesAbout(data, FIXTURE, { completionGate: true })).toEqual([`${FIXTURE} is UNVERIFIED: not run`]);
  });

  it.each(["type", "unit", "runtime"] as const)("refuse support without a tagged %s test", (kind) => {
    const data = copy();
    const entry = withFullEvidence(data);
    data.tests = data.tests.filter((test) => test.kind !== kind || !test.ids.includes(FIXTURE));
    entry.evidence = { ...entry.evidence, ...taggedEvidence(data.tests, FIXTURE) };
    expect(messagesAbout(data, FIXTURE)).toContain(`${FIXTURE} is SUPPORTED_VERIFIED with no [api:${FIXTURE}] ${kind} test`);
  });

  it("refuse support without a call-count test, or with one that is not tagged", () => {
    const data = copy();
    const entry = withFullEvidence(data);
    entry.evidence.performance = [];
    expect(messagesAbout(data, FIXTURE)).toEqual([`${FIXTURE} is SUPPORTED_VERIFIED with no call-count test`]);
    entry.evidence.performance = ["tests/integration/specs/fixture.spec.ts#other"];
    expect(messagesAbout(data, FIXTURE)).toHaveLength(1);
  });

  it("refuse support of a combination native refuses without its native error", () => {
    const id = "query.sort.refused-value";
    const data = copy();
    const entry = entryOf(data, id);
    data.tests = data.tests.map((test) => ({ ...test, ids: test.ids.filter((tag) => tag !== id) }));
    data.tests.push(...(["type", "unit", "runtime"] as const).map((kind) => ({ ...runtimeTest, kind, ids: [id] })));
    Object.assign(entry, { status: "SUPPORTED_VERIFIED", dsl: "orderBy()", evidence: { ...taggedEvidence(data.tests, id), performance: [] } });
    expect(messagesAbout(data, id)).toEqual([]);
    delete entry.nativeError;
    expect(messagesAbout(data, id)).toEqual([`${id} is SUPPORTED_VERIFIED with no native error`]);
  });

  it("refuse support through a raw string, the filter tag or the sql tag", () => {
    const data = copy();
    withFullEvidence(data).dsl = "filter`...`";
    expect(messagesAbout(data, FIXTURE)).toHaveLength(1);
    expect(["sql`...`", "sql", '"title = 1"', "filter"].every(isRawDsl)).toBe(true);
    expect(["createRecordSql(app)", "field.eq()", "createUnsafeRecords(app).getRaw()"].some(isRawDsl)).toBe(false);
  });

  it("refuse recorded evidence that differs from the tagged tests and missing related tests", () => {
    const data = copy();
    const entry = withFullEvidence(data);
    entry.evidence.type = [];
    entry.relatedTests = ["packages/pb-query/tests/gone.test.ts#gone"];
    expect(messagesAbout(data, FIXTURE)).toHaveLength(2);
  });

  it("require a reason for open entries, an entry point for PARTIAL and none for MISSING", () => {
    const data = copy();
    const entry = withFullEvidence(data);
    entry.status = "MISSING";
    expect(messagesAbout(data, FIXTURE)).toHaveLength(2);
    entry.status = "PARTIAL";
    entry.dsl = null;
    expect(messagesAbout(data, FIXTURE)).toEqual([`${FIXTURE} is PARTIAL with no DSL entry`, `${FIXTURE} is PARTIAL with no reason`]);
  });
});

describe("snapshot and test scans", () => {
  it("diffItems names removed, added and changed items of the JSVM snapshot", () => {
    const [first, second, ...rest] = committed.sources.jsvm;
    if (first === undefined || second === undefined) throw new Error("empty JSVM snapshot");
    const actual = [{ ...second, signature: "changed(): void;" }, ...rest, { id: "jsvm.App.added", signature: "added(): void;" }];
    expect(diffItems(committed.sources.jsvm, actual).map(({ id }) => id)).toEqual([first.id, "jsvm.App.added", second.id]);
  });

  it("refuses a call-count reference to a test that runs no real requests", () => {
    const data = copy();
    const entry = data.matrix.find(({ evidence }) => evidence.performance.length > 0)!;
    const typeOnly = data.tests.find((test) => test.kind === "type" && test.ids.includes(entry.id)) ?? data.tests.find((test) => test.kind === "type")!;
    if (!typeOnly.ids.includes(entry.id)) typeOnly.ids.push(entry.id);
    entry.evidence.performance = [testRef(typeOnly)];
    expect(checkMatrix(data).map(({ message }) => message)).toContainEqual(
      `${entry.id} names the call-count test ${testRef(typeOnly)}, which is a type test and counts no real requests`,
    );
  });

  it("scanSource reads tags of it and test titles, each included, and leaves skipped tests out", () => {
    const source = [
      'it("a [api:sdk.a] [cov:x]", () => {});',
      'test.each([1])("b %s [api:sdk.b][api:sdk.c]", () => {});',
      'it.skip("c [api:sdk.d]", () => {});',
      'describe.skip("group", () => { it("d [api:sdk.e]", () => {}); });',
      'it.skipIf(true)("g [api:sdk.g]", () => {});',
      'it.runIf(false)("h [api:sdk.h]", () => {});',
      'it.fails("i [api:sdk.i]", () => {});',
      'describe.runIf(false)("group", () => { it("j [api:sdk.j]", () => {}); });',
      'it("k [api:sdk.k]", { skip: true }, () => {});',
      'test("l [api:sdk.l]", { todo: true }, () => {});',
      'it("m [api:sdk.m]", { fails: true }, () => {});',
      'describe("group", { skip: true }, () => { it("n [api:sdk.n]", () => {}); });',
      'it("o [api:sdk.o]", { ...options }, () => {});',
      'it("p [api:sdk.p]", options, () => {});',
      'it("q [api:sdk.q]", () => {}, { skip: true });',
      'it("r [api:sdk.r]", { skip: false, timeout: 5 }, () => {}, 1000);',
      'it("s [api:sdk.s]");',
      'it("t [api:sdk.t]", { ["skip"]: true }, () => {});',
      'it("u [api:sdk.u]", { [key]: true }, () => {});',
      'it("v [api:sdk.v]", { ["timeout"]: 5 }, function () {});',
      'suite.skip("group", () => { it("w [api:sdk.w]", () => {}); });',
      'suite.skipIf(true)("group", () => { it("x [api:sdk.x]", () => {}); });',
      'it("y [api:sdk.y]", (ctx) => { ctx.skip(); });',
      'it("z [api:sdk.z]", ({ skip }) => { skip(); });',
      'it("aa [api:sdk.aa]", (ctx) => { const { skip } = ctx; skip(); });',
      'it("ab [api:sdk.ab]", (ctx) => { helper(ctx); });',
      'it("ac [api:sdk.ac]", (ctx) => { ctx["skip"](); });',
      'it("ad [api:sdk.ad]", ({ task }) => { void task; });',
      'it("ae [api:sdk.ae]", (ctx) => { void ctx.task; });',
      'suite("group", () => { it("af [api:sdk.af]", () => {}); });',
      'it.each([1])("ag %s [api:sdk.ag]", (row) => { use(row); });',
      'it.for([1])("ah %s [api:sdk.ah]", (row, ctx) => { use(row); ctx.skip(); });',
      'it.for([1])("ai %s [api:sdk.ai]", (row, { task }) => { use(row, task); });',
      "// it(\"e [api:sdk.f]\")",
    ].join("\n");
    expect(scanSource("f.test.ts", "unit", source).map(({ title, ids }) => ({ title, ids }))).toEqual([
      { title: "a", ids: ["sdk.a"] },
      { title: "b %s", ids: ["sdk.b", "sdk.c"] },
      { title: "r", ids: ["sdk.r"] },
      { title: "v", ids: ["sdk.v"] },
      { title: "ad", ids: ["sdk.ad"] },
      { title: "ae", ids: ["sdk.ae"] },
      { title: "af", ids: ["sdk.af"] },
      { title: "ag %s", ids: ["sdk.ag"] },
      { title: "ai %s", ids: ["sdk.ai"] },
    ]);
  });
});
