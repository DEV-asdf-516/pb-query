import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

type Outcome = { rows: Record<string, unknown>[] } | { error: string };
type Pair = { pbq: Outcome; hand: Outcome };
type Cases = Record<"legacy" | "text" | "characters" | "bytes" | "patterns" | "formats" | "conditionals" | "likelihoodWhere" | "math" | "library" | "connection", Pair> & {
  randomBlob: { rows: { blob: boolean; length: number; integer: boolean } };
};

/** Asserts a DSL/vanilla pair is equal and returns the DSL result. */
function same(pair: Pair): Record<string, unknown>[] {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: Record<string, unknown>[] }).rows;
}

const column = (rows: Record<string, unknown>[], key: string) => rows.map((row) => row[key]);

describe("scalar, math and miscellaneous functions against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let cases: Cases;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-scalar-functions-hooks-"));
    await bundleHooks(join(hooksSource, "sql-scalar-functions.ts"), "esbuild", join(bundleDir, "sql-scalar-functions.js"));
    await copyFile(join(hooksSource, "sql-scalar-functions-routes.pb.js"), join(bundleDir, "sql-scalar-functions-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "sf_items",
      type: "base",
      fields: [
        { name: "name", type: "text", required: true },
        { name: "note", type: "text" },
        { name: "score", type: "number" },
        { name: "flag", type: "bool" },
      ],
    });
    for (const [name, note, score, flag] of [
      ["ann", "x", 0.5, true],
      ["bob", "", 4, false],
      ["cy", "", -2, false],
    ] as const) {
      await superuser.collection("sf_items").create({ name, note, score, flag });
    }

    const response = await fetch(`${server.url}/api/pb-query-test/sql-scalar-functions/cases/-`);
    expect(response.status).toBe(200);
    cases = (await response.json()) as Cases;
    expect((cases as { error?: string }).error).toBeUndefined();
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("keeps the 0.5.0 members' results [cov:fn.lower/1] [cov:fn.upper/1] [cov:fn.trim/1] [cov:fn.length/1] [cov:fn.substr/2] [cov:fn.substr/3] [cov:fn.replace/3] [cov:fn.abs/1] [cov:fn.round/1] [cov:fn.round/2] [cov:fn.coalesce/-4] [cov:fn.nullif/2]", () => {
    const rows = same(cases.legacy);
    expect(rows[0]).toEqual({ name: "ann", a: "ann", b: "ANN", c: "ann", d: 3, e: "nn", g: "n", h: "aNN", i: 0.5, j: 1, k: 0.5, l: "x", m: "x" });
    expect(column(rows, "m")).toEqual(["x", null, null]);
  });

  it("runs the trim, substring and search forms [cov:fn.trim/2] [cov:fn.ltrim/1] [cov:fn.ltrim/2] [cov:fn.rtrim/1] [cov:fn.rtrim/2] [cov:fn.substring/2] [cov:fn.substring/3] [cov:fn.instr/2]", () => {
    const rows = same(cases.text);
    expect(rows).toEqual([
      { name: "ann", a: "nn", b: "ann", c: "nn", d: "ann", e: "a", g: "nn", h: "an", i: 2 },
      { name: "cy", a: "cy", b: "cy", c: "cy", d: "cy", e: "cy", g: "y", h: "cy", i: 0 },
    ]);
  });

  it("runs char, concat, concat_ws and the character functions, NULL where SQLite gives it [cov:fn.char/-1] [cov:fn.concat/-3] [cov:fn.concat_ws/-4] [cov:fn.unicode/1] [cov:fn.unistr/1] [cov:fn.unistr_quote/1] [cov:fn.soundex/1] [cov:fn.octet_length/1]", () => {
    const rows = same(cases.characters);
    expect(rows[0]).toMatchObject({ a: "", b: "Hi", c: "ann", d: "ann1x", e: "ann,x,0.5", g: null, h: 97, i: null, j: "Aann", m: 3 });
    expect(column(rows, "e")).toEqual(["ann,x,0.5", "bob,4", "cy,-2"]);
  });

  it("runs hex, unhex, quote and typeof, unhex() returning bytes or null [cov:fn.hex/1] [cov:fn.unhex/1] [cov:fn.unhex/2] [cov:fn.quote/1] [cov:fn.typeof/1]", () => {
    const rows = same(cases.bytes);
    expect(rows[0]).toEqual({ name: "ann", a: "616E6E", b: { bytes: [65, 66] }, c: null, d: { bytes: [97, 110, 110] }, e: "0.5", g: "NULL", h: "real", i: "null", j: "blob" });
  });

  it("runs glob() and like() with the pattern first [cov:fn.glob/2] [cov:fn.like/2] [cov:fn.like/3]", () => {
    const rows = same(cases.patterns);
    expect(column(rows, "a")).toEqual([true, false, false]);
    expect(column(rows, "b")).toEqual([true, false, false]);
    expect(column(rows, "c")).toEqual([true, false, false]);
    expect(column(rows, "d")).toEqual([true, true, true]);
    expect(column(rows, "e")).toEqual([null, null, null]);
  });

  it("runs format() and printf() with every conversion, flag, width, precision and length [cov:fn.format/-1] [cov:fn.printf/-1] [cov:fn.format/-1.conv-d] [cov:fn.format/-1.conv-i] [cov:fn.format/-1.conv-u] [cov:fn.format/-1.conv-f] [cov:fn.format/-1.conv-e] [cov:fn.format/-1.conv-upper-e] [cov:fn.format/-1.conv-g] [cov:fn.format/-1.conv-upper-g] [cov:fn.format/-1.conv-x] [cov:fn.format/-1.conv-upper-x] [cov:fn.format/-1.conv-o] [cov:fn.format/-1.conv-s] [cov:fn.format/-1.conv-z] [cov:fn.format/-1.conv-c] [cov:fn.format/-1.conv-p] [cov:fn.format/-1.conv-n] [cov:fn.format/-1.conv-q] [cov:fn.format/-1.conv-upper-q] [cov:fn.format/-1.conv-w] [cov:fn.format/-1.conv-j] [cov:fn.format/-1.conv-upper-j] [cov:fn.format/-1.conv-percent] [cov:fn.format/-1.flag-minus] [cov:fn.format/-1.flag-plus] [cov:fn.format/-1.flag-space] [cov:fn.format/-1.flag-zero] [cov:fn.format/-1.flag-hash] [cov:fn.format/-1.flag-comma] [cov:fn.format/-1.flag-bang] [cov:fn.format/-1.width] [cov:fn.format/-1.width-star] [cov:fn.format/-1.precision] [cov:fn.format/-1.precision-star] [cov:fn.format/-1.length]", () => {
    const [row] = same(cases.formats);
    expect(row).toMatchObject({
      convD: "1",
      convF: "1.500000",
      convX: "ff",
      convUpperX: "FF",
      convO: "10",
      convN: "ab",
      convQ: "it''s",
      convUpperQ: "'it''s'",
      convW: 'a""b',
      convPercent: "100%",
      flagMinus: "1    |",
      flagPlus: "+1",
      flagZero: "00001",
      flagHash: "0xff",
      flagComma: "1,234,567",
      width: "    a",
      widthStar: "    1",
      precision: "1.23",
      precisionStar: "1.23",
      length: "1",
      convJ: null,
      convUpperJ: null,
      printf: "0|ann",
      nullFormat: null,
    });
  });

  it("runs if() and iif() with two, three and more arguments, ifnull, the scalar max and min and the planner hints [cov:fn.if/-4] [cov:fn.if/-4.two-arg] [cov:fn.if/-4.multi-arg] [cov:fn.iif/-4] [cov:fn.iif/-4.two-arg] [cov:fn.iif/-4.multi-arg] [cov:fn.ifnull/2] [cov:fn.max/-3] [cov:fn.min/-3] [cov:fn.likely/1] [cov:fn.unlikely/1] [cov:fn.likelihood/2]", () => {
    const rows = same(cases.conditionals);
    expect(column(rows, "a")).toEqual([null, "big", null]);
    expect(column(rows, "b")).toEqual(["small", "big", "small"]);
    expect(column(rows, "c")).toEqual(["half", "bob", null]);
    expect(column(rows, "d")).toEqual(["half", "four", "other"]);
    expect(column(rows, "e")).toEqual([null, 4, -2]);
    expect(column(rows, "g")).toEqual(["x", "none", "none"]);
    expect(column(rows, "h")).toEqual([2, 4, 2]);
    expect(column(rows, "i")).toEqual([0.5, 2, -2]);
    expect(column(rows, "j")).toEqual([0.5, null, -2]);
    expect(column(rows, "m")).toEqual([true, false, false]);
    expect(same(cases.likelihoodWhere)).toEqual([{ name: "ann" }]);
  });

  it("runs the math functions, NULL outside their domain [cov:fn.acos/1] [cov:fn.acosh/1] [cov:fn.asin/1] [cov:fn.asinh/1] [cov:fn.atan/1] [cov:fn.atan2/2] [cov:fn.atanh/1] [cov:fn.ceil/1] [cov:fn.ceiling/1] [cov:fn.cos/1] [cov:fn.cosh/1] [cov:fn.degrees/1] [cov:fn.exp/1] [cov:fn.floor/1] [cov:fn.ln/1] [cov:fn.log/1] [cov:fn.log/2] [cov:fn.log10/1] [cov:fn.log2/1] [cov:fn.mod/2] [cov:fn.pi/0] [cov:fn.pow/2] [cov:fn.power/2] [cov:fn.radians/1] [cov:fn.sign/1] [cov:fn.sin/1] [cov:fn.sinh/1] [cov:fn.sqrt/1] [cov:fn.tan/1] [cov:fn.tanh/1] [cov:fn.trunc/1]", () => {
    const rows = same(cases.math);
    expect(rows[0]?.acos).toBeCloseTo(Math.acos(0.5), 12);
    expect(column(rows, "acos").slice(1)).toEqual([null, null]);
    expect(rows[0]?.sqrt).toBeCloseTo(Math.sqrt(0.5), 12);
    expect(column(rows, "sqrt").slice(1)).toEqual([2, null]);
    expect(rows[1]?.ln).toBeCloseTo(Math.log(4), 12);
    expect(rows[2]?.ln).toBeNull();
    expect(column(rows, "log2arg")).toEqual([-1, 2, null]);
    expect(column(rows, "ceil")).toEqual([1, 4, -2]);
    expect(column(rows, "sign")).toEqual([1, 1, -1]);
    expect(column(rows, "mod")).toEqual([0.5, 1, -2]);
    expect(rows[0]?.pi).toBe(Math.PI);
  });

  it("runs random, randomblob, zeroblob and the library functions [cov:fn.random/0] [cov:fn.randomblob/1] [cov:fn.zeroblob/1] [cov:fn.subtype/1] [cov:fn.sqlite_version/0] [cov:fn.sqlite_source_id/0] [cov:fn.sqlite_compileoption_get/1] [cov:fn.sqlite_compileoption_used/1] [cov:fn.sqlite_log/2] [cov:fn.sqlite_offset/1]", () => {
    const [row] = same(cases.library);
    expect(row).toMatchObject({ a: "integer", b: 4, c: { bytes: [0, 0] }, d: 0, e: "3.53.4", i: null, j: true, k: null });
    expect(typeof row?.l).toBe("number");
    expect(cases.randomBlob.rows).toEqual({ blob: true, length: 4, integer: true });
  });

  it("reads the connection counters inside one transaction [cov:fn.changes/0] [cov:fn.total_changes/0] [cov:fn.last_insert_rowid/0]", () => {
    const [row] = same(cases.connection);
    expect(row?.a).toBe(2);
  });
});
