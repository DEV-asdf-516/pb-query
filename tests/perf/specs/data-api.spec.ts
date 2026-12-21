import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURES } from "../src/fixtures.js";
import { ALLOWED, addCalls, buildVariants, checkPass, compareSignatures, parseVariants, startScale, type Calls, type CheckCell, type Server } from "../src/harness.js";

const DATA_API = FIXTURES.filter(({ id }) => id.startsWith("data-"));
const COMPARED = DATA_API.filter(({ kind }) => kind !== "stage").map(({ id }) => id);
const READS = DATA_API.filter(({ kind }) => kind === "read").map(({ id }) => id);
const STAGES = DATA_API.filter(({ kind }) => kind === "stage").map(({ id }) => id);
const VARIANTS = ["worktree", "vanilla-native", "vanilla-plain"];
/** The calls beyond the hand-written code per fixture, by the case of DES-057 that allows them. A fixture that is not listed makes none. */
const BEYOND_NATIVE: Record<string, Calls[]> = {
  "data-find-token": [ALLOWED.checked(1)],
  "data-expand-1": [ALLOWED.checked(1)],
  // PocketBase takes the collection of the first Record of a list for all of them, so only that one is checked.
  "data-expand-20": [ALLOWED.checked(1)],
  "data-query-expand": [ALLOWED.listStep],
  "data-dynamic-select": [ALLOWED.dynamicFields(2)],
  "data-collection-rules": [ALLOWED.checked(1)],
  "data-access-rule": [ALLOWED.checked(1)],
  "data-build-save": [ALLOWED.checked(1)],
  // load, validate and save.
  "data-load-save": [ALLOWED.checked(3)],
  "data-delete-record": [ALLOWED.checked(1), ALLOWED.isNew],
  "data-unsafe-save": [ALLOWED.checked(1)],
  // hide, fieldsData and getRaw.
  "data-unsafe-read": [ALLOWED.checked(3)],
  // One per call that takes the Record.
  "data-auth-linked-record": [ALLOWED.checked(4)],
  "data-auth-linked-one": [ALLOWED.checked(1)],
  "data-auth-linked-delete": [ALLOWED.checked(4)],
};

/** A statement without the times PocketBase generates; the seeded time stays. */
const masked = (sql: string) => sql.replace(/'\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}Z'/g, (time) => (time === "'2026-01-01 00:00:00.000Z'" ? time : "'<now>'"));

describe("JSVM data API fixtures next to the hand-written PocketBase calls on PocketBase 0.40.6 (small scale, no timing)", () => {
  let server: Server;
  let cells: CheckCell[];
  const cell = (fixture: string, variant: string) => cells.find((c) => c.fixture === fixture && c.variant === variant) as CheckCell;

  beforeAll(async () => {
    const { hooksDir } = await buildVariants(parseVariants([...VARIANTS, "main=git:be0611d"].join(",")));
    server = await startScale("small", hooksDir, true);
    cells = await checkPass(server, "small", [...VARIANTS, "main"], DATA_API.map(({ id }) => id));
  });

  afterAll(async () => {
    await server?.stop();
  });

  it.each(COMPARED)("%s gives the rows, SQL statements and plans of the native calls", (fixture) => {
    const [ours, plain, native] = ["worktree", "vanilla-plain", "vanilla-native"].map((variant) => cell(fixture, variant)) as [CheckCell, CheckCell, CheckCell];
    expect([ours.status, plain.status, native.status]).toEqual(["ok", "ok", "ok"]);
    expect(plain.statements.length).toBeGreaterThan(0);
    expect(ours.statements.map(masked)).toEqual(plain.statements.map(masked));
    expect(native.statements.map(masked)).toEqual(plain.statements.map(masked));
    expect(ours.plans).toEqual(plain.plans);
    expect(compareSignatures(ours.result, plain.result)).toEqual({ status: "ok" });
  });

  it.each(COMPARED)("%s makes the bridge calls of the native calls [api:jsvm.App.findRecordById] [api:jsvm.App.findRecordsByIds] [api:jsvm.App.findAllRecords] [api:jsvm.App.findFirstRecordByData] [api:jsvm.App.findFirstRecordByFilter] [api:jsvm.App.findRecordsByFilter] [api:jsvm.App.countRecords] [api:jsvm.App.findRecordByViewFile] [api:jsvm.App.findAuthRecordByEmail] [api:jsvm.App.findAuthRecordByToken] [api:jsvm.App.expandRecord] [api:jsvm.App.expandRecords] [api:jsvm.App.canAccessRecord] [api:jsvm.App.save] [api:jsvm.App.validate] [api:jsvm.App.delete] [api:jsvm.App.saveNoValidate] [api:jsvm.App.truncateCollection] [api:jsvm.App.findAllExternalAuthsByRecord] [api:jsvm.App.findAllExternalAuthsByCollection] [api:jsvm.App.deleteAllExternalAuthsByRecord] [api:jsvm.App.findAllMFAsByRecord] [api:jsvm.App.findAllMFAsByCollection] [api:jsvm.App.deleteAllMFAsByRecord] [api:jsvm.App.findAllOTPsByRecord] [api:jsvm.App.findAllOTPsByCollection] [api:jsvm.App.deleteAllOTPsByRecord] [api:jsvm.App.findAllAuthOriginsByRecord] [api:jsvm.App.findAllAuthOriginsByCollection] [api:jsvm.App.deleteAllAuthOriginsByRecord] [api:jsvm.App.findFirstExternalAuthByExpr] [api:jsvm.App.findMFAById] [api:jsvm.App.findOTPById] [api:jsvm.App.findAuthOriginById] [api:jsvm.App.findAuthOriginByRecordAndFingerprint] [api:jsvm.App.deleteExpiredMFAs] [api:jsvm.App.deleteExpiredOTPs]", (fixture) => {
    const native = cell(fixture, "vanilla-plain").calls as Calls;
    expect(cell(fixture, "worktree").calls).toEqual(addCalls(native, ...(BEYOND_NATIVE[fixture] ?? [])));
  });

  it.each(READS)("%s finds something to compare", (fixture) => {
    const { result } = cell(fixture, "vanilla-plain");
    const found = result !== null && typeof result === "object" && "written" in result ? (result as unknown as { result: unknown }).result : result;
    expect([null, 0, "[]", "{}"]).not.toContain(Array.isArray(found) ? JSON.stringify(found) : found);
  });

  it("compiles filters and rules without a statement, in pb-query only", () => {
    for (const fixture of STAGES) {
      expect(cell(fixture, "worktree"), fixture).toMatchObject({ status: "ok", statements: [] });
      expect(cell(fixture, "vanilla-plain").status, fixture).toBe("unsupported");
    }
    expect(cell("data-access-rule~compile", "worktree").result).toBe("active = true && owner.tier >= 0");
  });

  it("reports them unsupported for the sources of main, which have no data API", () => {
    expect(DATA_API.filter(({ id }) => cell(id, "main").status !== "unsupported")).toEqual([]);
  });
});
