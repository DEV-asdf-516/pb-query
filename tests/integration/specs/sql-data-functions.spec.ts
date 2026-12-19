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
type Cases = Record<"dates" | "now" | "timeValues" | "modifiers" | "formats" | "json" | "valid" | "jsonb" | "arrows" | "aggregates" | "windows", Pair> & {
  blobType: { rows: { b: boolean; g: boolean } };
  unavailable: Record<"median" | "percentile" | "percentileCont" | "percentileDisc", { error: string }>;
};

/** Asserts a DSL/vanilla pair is equal and returns the DSL result. */
function same(pair: Pair): Record<string, unknown>[] {
  expect(pair.pbq).toEqual(pair.hand);
  expect(pair.pbq).toHaveProperty("rows");
  return (pair.pbq as { rows: Record<string, unknown>[] }).rows;
}

const column = (rows: Record<string, unknown>[], key: string) => rows.map((row) => row[key]);

describe("date-time, JSON and aggregate functions against hand-written bound SQL on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let cases: Cases;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-data-functions-hooks-"));
    await bundleHooks(join(hooksSource, "sql-data-functions.ts"), "esbuild", join(bundleDir, "sql-data-functions.js"));
    await copyFile(join(hooksSource, "sql-data-functions-routes.pb.js"), join(bundleDir, "sql-data-functions-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, dev: true });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collections.create({
      name: "df_items",
      type: "base",
      fields: [
        { name: "grp", type: "text", required: true },
        { name: "name", type: "text", required: true },
        { name: "score", type: "number" },
        { name: "doc", type: "text" },
      ],
    });
    for (const [grp, name, score, doc] of [
      ["g1", "a", 3, '{"a":1,"b":[1,2]}'],
      ["g1", "b", 1, '{"a":"x","b":[]}'],
      ["g2", "c", 9, "[1,2,3]"],
    ] as const) {
      await superuser.collection("df_items").create({ grp, name, score, doc });
    }

    const response = await fetch(`${server.url}/api/pb-query-test/sql-data-functions/cases/-`);
    expect(response.status).toBe(200);
    cases = (await response.json()) as Cases;
    expect((cases as { error?: string }).error).toBeUndefined();
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  it("runs date, time, datetime, julianday, unixepoch, timediff and strftime over a value with modifiers [cov:fn.date/-1] [cov:fn.time/-1] [cov:fn.datetime/-1] [cov:fn.julianday/-1] [cov:fn.unixepoch/-1] [cov:fn.timediff/2] [cov:fn.strftime/-1]", () => {
    expect(same(cases.dates)).toEqual([
      { a: "2024-01-02", b: "2024-01-03", c: "03:04:05", d: "04:04:05", e: "2024-01-02 03:04:05", g: 2460311.627835648, h: 1704164645, i: 1704164645.5, j: "+0000-02-00 00:00:00.000", k: "2024-01", l: null },
    ]);
  });

  it("runs the forms without arguments, the current_date/time/timestamp functions and the time value now [cov:fn.date/-1.no-args] [cov:fn.time/-1.no-args] [cov:fn.datetime/-1.no-args] [cov:fn.julianday/-1.no-args] [cov:fn.unixepoch/-1.no-args] [cov:fn.current_date/0] [cov:fn.current_time/0] [cov:fn.current_timestamp/0] [cov:fn.datetime/-1.tv-now]", () => {
    expect(same(cases.now)).toEqual([{ a: "text", b: "text", c: "text", d: "real", e: "integer", g: 10, h: 8, i: 19, j: "text" }]);
  });

  it("reads every time value form [cov:fn.datetime/-1.tv-date] [cov:fn.datetime/-1.tv-date-hm] [cov:fn.datetime/-1.tv-date-hms] [cov:fn.datetime/-1.tv-date-hms-frac] [cov:fn.datetime/-1.tv-t-hm] [cov:fn.datetime/-1.tv-t-hms] [cov:fn.datetime/-1.tv-t-hms-frac] [cov:fn.datetime/-1.tv-hm] [cov:fn.datetime/-1.tv-hms] [cov:fn.datetime/-1.tv-hms-frac] [cov:fn.datetime/-1.tv-number] [cov:fn.datetime/-1.tv-timezone]", () => {
    const [row] = same(cases.timeValues);
    expect(row).toMatchObject({ tvDate: "2024-01-02 00:00:00", tvHm: "2000-01-01 03:04:00", tvNumber: "2024-01-02 00:00:00", tvTimezone: "2024-01-02 07:04:05" });
  });

  it("applies every modifier, and the 3.54 modifiers give NULL on SQLite 3.53.4 [cov:fn.datetime/-1.mod-days] [cov:fn.datetime/-1.mod-hours] [cov:fn.datetime/-1.mod-minutes] [cov:fn.datetime/-1.mod-seconds] [cov:fn.datetime/-1.mod-months] [cov:fn.datetime/-1.mod-years] [cov:fn.datetime/-1.mod-shift-hm] [cov:fn.datetime/-1.mod-shift-hms] [cov:fn.datetime/-1.mod-shift-hms-frac] [cov:fn.datetime/-1.mod-shift-date] [cov:fn.datetime/-1.mod-shift-date-hm] [cov:fn.datetime/-1.mod-shift-date-hms] [cov:fn.datetime/-1.mod-shift-date-hms-frac] [cov:fn.datetime/-1.mod-ceiling] [cov:fn.datetime/-1.mod-floor] [cov:fn.datetime/-1.mod-start-of-month] [cov:fn.datetime/-1.mod-start-of-year] [cov:fn.datetime/-1.mod-start-of-day] [cov:fn.datetime/-1.mod-end-of-month] [cov:fn.datetime/-1.mod-end-of-year] [cov:fn.datetime/-1.mod-end-of-day] [cov:fn.datetime/-1.mod-weekday] [cov:fn.datetime/-1.mod-weekday-negative] [cov:fn.datetime/-1.mod-unixepoch] [cov:fn.datetime/-1.mod-julianday] [cov:fn.datetime/-1.mod-auto] [cov:fn.datetime/-1.mod-localtime] [cov:fn.datetime/-1.mod-utc] [cov:fn.datetime/-1.mod-subsec] [cov:fn.datetime/-1.mod-subsecond]", () => {
    const [row] = same(cases.modifiers);
    expect(row).toMatchObject({
      modMonths: "2024-03-02 03:04:05",
      modCeiling: "2024-03-02 03:04:05",
      modFloor: "2024-02-29 03:04:05",
      modShiftDateHms: "2025-03-05 07:09:11",
      modWeekday: "2024-01-07 03:04:05",
      modSubsec: "2024-01-02 03:04:05.678",
      modEndOfMonth: null,
      modEndOfYear: null,
      modEndOfDay: null,
      modWeekdayNegative: null,
    });
  });

  it("formats with every strftime() conversion [cov:fn.strftime/-1.fmt-d] [cov:fn.strftime/-1.fmt-e] [cov:fn.strftime/-1.fmt-f] [cov:fn.strftime/-1.fmt-upper-f] [cov:fn.strftime/-1.fmt-upper-g] [cov:fn.strftime/-1.fmt-g] [cov:fn.strftime/-1.fmt-upper-h] [cov:fn.strftime/-1.fmt-upper-i] [cov:fn.strftime/-1.fmt-j] [cov:fn.strftime/-1.fmt-upper-j] [cov:fn.strftime/-1.fmt-k] [cov:fn.strftime/-1.fmt-l] [cov:fn.strftime/-1.fmt-m] [cov:fn.strftime/-1.fmt-upper-m] [cov:fn.strftime/-1.fmt-p] [cov:fn.strftime/-1.fmt-upper-p] [cov:fn.strftime/-1.fmt-upper-r] [cov:fn.strftime/-1.fmt-s] [cov:fn.strftime/-1.fmt-upper-s] [cov:fn.strftime/-1.fmt-upper-t] [cov:fn.strftime/-1.fmt-upper-u] [cov:fn.strftime/-1.fmt-u] [cov:fn.strftime/-1.fmt-upper-v] [cov:fn.strftime/-1.fmt-w] [cov:fn.strftime/-1.fmt-upper-w] [cov:fn.strftime/-1.fmt-upper-y] [cov:fn.strftime/-1.fmt-percent]", () => {
    const [row] = same(cases.formats);
    expect(row).toMatchObject({ fmtE: " 2", fmtUpperF: "2024-01-02", fmtS: "1704164645", fmtUpperP: "am", fmtPercent: "%", fmtUpperV: "01" });
  });

  it("builds, edits and reads JSON text [cov:fn.json/1] [cov:fn.json_array/-1] [cov:fn.json_array/-1.empty] [cov:fn.json_object/-1] [cov:fn.json_object/-1.empty] [cov:fn.json_array_insert/-1] [cov:fn.json_insert/-1] [cov:fn.json_replace/-1] [cov:fn.json_set/-1] [cov:fn.json_remove/-1] [cov:fn.json_remove/-1.no-path] [cov:fn.json_patch/2] [cov:fn.json_extract/-1] [cov:fn.json_extract/-1.multi-path] [cov:fn.json_array_length/1] [cov:fn.json_array_length/2] [cov:fn.json_error_position/1] [cov:fn.json_pretty/1] [cov:fn.json_pretty/2] [cov:fn.json_quote/1] [cov:fn.json_type/1] [cov:fn.json_type/2]", () => {
    const rows = same(cases.json);
    expect(rows[0]).toMatchObject({ e: '{"n":"a","s":3}', g: "[1,3,2]", i: '{"a":5,"b":[1,2]}', l: "{}", m: '{"b":[1,2],"z":1}', n: "1", o: "[1,[1,2]]", q: 2, u: '"a"', v: "object", w: "array" });
    expect(column(rows, "p")).toEqual([0, 0, 3]);
    expect(column(rows, "n")).toEqual(["1", "x", null]);
  });

  it("checks JSON with every json_valid() flag [cov:fn.json_valid/1] [cov:fn.json_valid/2] [cov:fn.json_valid/2.flags-1] [cov:fn.json_valid/2.flags-2] [cov:fn.json_valid/2.flags-4] [cov:fn.json_valid/2.flags-8]", () => {
    const rows = same(cases.valid);
    expect(rows[0]).toEqual({ name: "a", a: true, b: true, c: true, d: true, e: true, g: true, h: false });
  });

  it("returns the JSONB functions as Uint8Array [cov:fn.jsonb/1] [cov:fn.jsonb_array/-1] [cov:fn.jsonb_object/-1] [cov:fn.jsonb_array_insert/-1] [cov:fn.jsonb_insert/-1] [cov:fn.jsonb_replace/-1] [cov:fn.jsonb_set/-1] [cov:fn.jsonb_remove/-1] [cov:fn.jsonb_remove/-1.no-path] [cov:fn.jsonb_patch/2] [cov:fn.jsonb_extract/-1] [cov:fn.jsonb_extract/-1.multi-path]", () => {
    const rows = same(cases.jsonb);
    expect(rows[0]?.a).toHaveProperty("bytes");
    expect(column(rows, "n")).toEqual(['{"a":1,"b":[1,2]}', '{"a":"x","b":[]}', "[1,2,3]"]);
    expect(cases.blobType.rows).toEqual({ b: true, g: true });
  });

  it("reads JSON through -> and ->> with a path, a label and an index [cov:fn.->/2] [cov:fn.->/2.label] [cov:fn.->/2.index] [cov:fn.->>/2] [cov:fn.->>/2.label] [cov:fn.->>/2.index]", () => {
    const rows = same(cases.arrows);
    expect(column(rows, "a")).toEqual(["1", '"x"', null]);
    expect(column(rows, "d")).toEqual(["1", "x", null]);
    expect(column(rows, "g")).toEqual([null, null, "2"]);
  });

  it("aggregates with group_concat, string_agg, total and the JSON group functions, ordered ascending and descending [cov:fn.group_concat/1] [cov:fn.group_concat/2] [cov:fn.string_agg/2] [cov:fn.total/1] [cov:fn.json_group_array/1] [cov:fn.json_group_object/2] [cov:fn.jsonb_group_array/1] [cov:fn.jsonb_group_object/2]", () => {
    const rows = same(cases.aggregates);
    expect(rows[0]).toMatchObject({ grp: "g1", a: "a,b", b: "b;a", c: "a,b", d: "a|b", e: "g1", g: 4, h: '["a","b"]', i: '{"a":3,"b":1}', l: 0 });
    expect(rows[1]).toMatchObject({ grp: "g2", a: "c", g: 9, l: 9 });
  });

  it("runs the further aggregates as window functions [cov:fn.group_concat/1.window] [cov:fn.group_concat/2.window] [cov:fn.string_agg/2.window] [cov:fn.total/1.window] [cov:fn.json_group_array/1.window] [cov:fn.json_group_object/2.window] [cov:fn.jsonb_group_array/1.window] [cov:fn.jsonb_group_object/2.window]", () => {
    const rows = same(cases.windows);
    expect(column(rows, "b")).toEqual(["a", "a-b", "a-b-c"]);
    expect(column(rows, "d")).toEqual([3, 4, 13]);
    expect(column(rows, "e")).toEqual(["[3]", "[3,1]", "[3,1,9]"]);
  });

  it("finds no median or percentile function in PocketBase 0.40.6", () => {
    for (const name of ["median", "percentile", "percentile_cont", "percentile_disc"]) {
      const key = name.replace(/_(.)/, (_, c: string) => c.toUpperCase()) as keyof Cases["unavailable"];
      expect(cases.unavailable[key].error).toContain(`no such function: ${name}`);
    }
  });
});
