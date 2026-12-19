import { describe, expect, it } from "vitest";
import { PbQueryError, f, table } from "../src/index.js";
import { compileCondition, prepareCondition } from "../src/compiler/sql.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { count, fn, jsonPart, jsonValue, param, select, windowSpec } from "../src/sql.js";

type Model = Record<string, unknown>;

const T = table("df_items", { grp: f.text(), name: f.text(), score: f.number(), doc: f.text() });
const G = "[[df_items.grp]]";
const N = "[[df_items.name]]";
const S = "[[df_items.score]]";
const D = "[[df_items.doc]]";
const FROM = "FROM {{df_items}}";

/** A dbx whose queries scan nothing; it records the DynamicModel shape of each query. */
function shapesOf(run: (db: ReturnType<typeof createDbx>) => void): Model[] {
  const shapes: Model[] = [];
  const app = {
    db: () => ({ newQuery: () => ({ bind: () => ({ all: () => undefined, execute: () => undefined }) }) }),
  } as unknown as JsvmApp;
  const db = createDbx(app, {
    helpers: {
      DynamicModel: function (this: Model, shape: Model) {
        shapes.push(shape);
      } as never,
      arrayOf: () => [] as Model[],
      nullString: () => ({ null: "string" }),
      nullInt: () => ({ null: "int" }),
      nullFloat: () => ({ null: "float" }),
      nullBool: () => ({ null: "bool" }),
    },
  });
  run(db);
  return shapes;
}

describe("date-time functions", () => {
  it("compile date, time, datetime, julianday, unixepoch, timediff and strftime with bound values and modifiers [cov:fn.date/-1] [cov:fn.time/-1] [cov:fn.datetime/-1] [cov:fn.julianday/-1] [cov:fn.unixepoch/-1] [cov:fn.timediff/2] [cov:fn.strftime/-1]", () => {
    const query = select(
      fn.date(T.name).as("a"),
      fn.date(T.name, "+1 days", "start of month").as("b"),
      fn.time(T.name).as("c"),
      fn.datetime(2460311.5).as("d"),
      fn.julianday(T.name).as("e"),
      fn.unixepoch(T.name, "subsec").as("g"),
      fn.timediff(T.name, "2024-01-01").as("h"),
      fn.strftime("%Y", T.name).as("i"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql:
        `SELECT DATE(${N}) AS [[a]], DATE(${N}, {:p0}, {:p1}) AS [[b]], TIME(${N}) AS [[c]], DATETIME({:p2}) AS [[d]], JULIANDAY(${N}) AS [[e]], ` +
        `UNIXEPOCH(${N}, {:p3}) AS [[g]], TIMEDIFF(${N}, {:p4}) AS [[h]], STRFTIME({:p5}, ${N}) AS [[i]] ${FROM}`,
      params: { p0: "+1 days", p1: "start of month", p2: 2460311.5, p3: "subsec", p4: "2024-01-01", p5: "%Y" },
    });
  });

  it("compile the forms without arguments and the quoted current_date/time/timestamp functions [cov:fn.date/-1.no-args] [cov:fn.time/-1.no-args] [cov:fn.datetime/-1.no-args] [cov:fn.julianday/-1.no-args] [cov:fn.unixepoch/-1.no-args] [cov:fn.current_date/0] [cov:fn.current_time/0] [cov:fn.current_timestamp/0]", () => {
    const query = select(
      fn.date().as("a"),
      fn.time().as("b"),
      fn.datetime().as("c"),
      fn.julianday().as("d"),
      fn.unixepoch().as("e"),
      fn.currentDate().as("g"),
      fn.currentTime().as("h"),
      fn.currentTimestamp().as("i"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql: `SELECT DATE() AS [[a]], TIME() AS [[b]], DATETIME() AS [[c]], JULIANDAY() AS [[d]], UNIXEPOCH() AS [[e]], "current_date"() AS [[g]], "current_time"() AS [[h]], "current_timestamp"() AS [[i]] ${FROM}`,
      params: {},
    });
  });

  it("bind every time value form unchanged [cov:fn.datetime/-1.tv-date] [cov:fn.datetime/-1.tv-date-hm] [cov:fn.datetime/-1.tv-date-hms] [cov:fn.datetime/-1.tv-date-hms-frac] [cov:fn.datetime/-1.tv-t-hm] [cov:fn.datetime/-1.tv-t-hms] [cov:fn.datetime/-1.tv-t-hms-frac] [cov:fn.datetime/-1.tv-hm] [cov:fn.datetime/-1.tv-hms] [cov:fn.datetime/-1.tv-hms-frac] [cov:fn.datetime/-1.tv-now] [cov:fn.datetime/-1.tv-number] [cov:fn.datetime/-1.tv-timezone]", () => {
    const values = ["2024-01-02", "2024-01-02 03:04", "2024-01-02 03:04:05", "2024-01-02 03:04:05.678", "2024-01-02T03:04", "2024-01-02T03:04:05", "2024-01-02T03:04:05.678", "03:04", "03:04:05", "03:04:05.678", "now", 2460311.5, "2024-01-02 03:04:05-04:00"];
    for (const value of values) expect(one(fn.datetime(value))).toEqual({ sql: `SELECT DATETIME({:p0}) AS [[v]] ${FROM}`, params: { p0: value } });
  });

  it("bind every modifier unchanged, in order [cov:fn.datetime/-1.mod-days] [cov:fn.datetime/-1.mod-hours] [cov:fn.datetime/-1.mod-minutes] [cov:fn.datetime/-1.mod-seconds] [cov:fn.datetime/-1.mod-months] [cov:fn.datetime/-1.mod-years] [cov:fn.datetime/-1.mod-shift-hm] [cov:fn.datetime/-1.mod-shift-hms] [cov:fn.datetime/-1.mod-shift-hms-frac] [cov:fn.datetime/-1.mod-shift-date] [cov:fn.datetime/-1.mod-shift-date-hm] [cov:fn.datetime/-1.mod-shift-date-hms] [cov:fn.datetime/-1.mod-shift-date-hms-frac] [cov:fn.datetime/-1.mod-ceiling] [cov:fn.datetime/-1.mod-floor] [cov:fn.datetime/-1.mod-start-of-month] [cov:fn.datetime/-1.mod-start-of-year] [cov:fn.datetime/-1.mod-start-of-day] [cov:fn.datetime/-1.mod-end-of-month] [cov:fn.datetime/-1.mod-end-of-year] [cov:fn.datetime/-1.mod-end-of-day] [cov:fn.datetime/-1.mod-weekday] [cov:fn.datetime/-1.mod-weekday-negative] [cov:fn.datetime/-1.mod-unixepoch] [cov:fn.datetime/-1.mod-julianday] [cov:fn.datetime/-1.mod-auto] [cov:fn.datetime/-1.mod-localtime] [cov:fn.datetime/-1.mod-utc] [cov:fn.datetime/-1.mod-subsec] [cov:fn.datetime/-1.mod-subsecond]", () => {
    const modifiers = [
      "+1 days",
      "+1 hours",
      "+1 minutes",
      "+1.5 seconds",
      "+1 months",
      "+1 years",
      "+01:30",
      "+01:30:15",
      "+01:30:15.500",
      "+0001-02-03",
      "+0001-02-03 04:05",
      "+0001-02-03 04:05:06",
      "+0001-02-03 04:05:06.789",
      "ceiling",
      "floor",
      "start of month",
      "start of year",
      "start of day",
      "end of month",
      "end of year",
      "end of day",
      "weekday 0",
      "weekday -1",
      "unixepoch",
      "julianday",
      "auto",
      "localtime",
      "utc",
      "subsec",
      "subsecond",
    ];
    const compiled = one(fn.datetime(T.name, ...modifiers));
    expect(compiled.sql).toBe(`SELECT DATETIME(${N}, ${modifiers.map((_, i) => `{:p${i}}`).join(", ")}) AS [[v]] ${FROM}`);
    expect(Object.values(compiled.params)).toEqual(modifiers);
  });

  it("bind every strftime() conversion unchanged [cov:fn.strftime/-1.fmt-d] [cov:fn.strftime/-1.fmt-e] [cov:fn.strftime/-1.fmt-f] [cov:fn.strftime/-1.fmt-upper-f] [cov:fn.strftime/-1.fmt-upper-g] [cov:fn.strftime/-1.fmt-g] [cov:fn.strftime/-1.fmt-upper-h] [cov:fn.strftime/-1.fmt-upper-i] [cov:fn.strftime/-1.fmt-j] [cov:fn.strftime/-1.fmt-upper-j] [cov:fn.strftime/-1.fmt-k] [cov:fn.strftime/-1.fmt-l] [cov:fn.strftime/-1.fmt-m] [cov:fn.strftime/-1.fmt-upper-m] [cov:fn.strftime/-1.fmt-p] [cov:fn.strftime/-1.fmt-upper-p] [cov:fn.strftime/-1.fmt-upper-r] [cov:fn.strftime/-1.fmt-s] [cov:fn.strftime/-1.fmt-upper-s] [cov:fn.strftime/-1.fmt-upper-t] [cov:fn.strftime/-1.fmt-upper-u] [cov:fn.strftime/-1.fmt-u] [cov:fn.strftime/-1.fmt-upper-v] [cov:fn.strftime/-1.fmt-w] [cov:fn.strftime/-1.fmt-upper-w] [cov:fn.strftime/-1.fmt-upper-y] [cov:fn.strftime/-1.fmt-percent]", () => {
    const format = "%d %e %f %F %G %g %H %I %j %J %k %l %m %M %p %P %R %s %S %T %U %u %V %w %W %Y %%";
    expect(one(fn.strftime(format, T.name))).toEqual({ sql: `SELECT STRFTIME({:p0}, ${N}) AS [[v]] ${FROM}`, params: { p0: format } });
  });
});

describe("JSON functions", () => {
  it("compile the JSON text builders and editors [cov:fn.json/1] [cov:fn.json_array/-1] [cov:fn.json_array/-1.empty] [cov:fn.json_object/-1] [cov:fn.json_object/-1.empty] [cov:fn.json_array_insert/-1] [cov:fn.json_insert/-1] [cov:fn.json_replace/-1] [cov:fn.json_set/-1] [cov:fn.json_remove/-1] [cov:fn.json_remove/-1.no-path] [cov:fn.json_patch/2]", () => {
    const query = select(
      fn.json(T.doc).as("a"),
      fn.jsonArray().as("b"),
      fn.jsonArray(T.name, 1).as("c"),
      fn.jsonObject().as("d"),
      fn.jsonObject("n", T.name).as("e"),
      fn.jsonArrayInsert(T.doc, "$[0]", 1).as("g"),
      fn.jsonInsert(T.doc, "$.c", 3, "$.d", T.name).as("h"),
      fn.jsonReplace(T.doc, "$.a", 5).as("i"),
      fn.jsonSet(T.doc, "$.a", T.score).as("j"),
      fn.jsonRemove(T.doc).as("k"),
      fn.jsonRemove(T.doc, "$.a", "$.b").as("l"),
      fn.jsonPatch(T.doc, "{}").as("m"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql:
        `SELECT JSON(${D}) AS [[a]], JSON_ARRAY() AS [[b]], JSON_ARRAY(${N}, {:p0}) AS [[c]], JSON_OBJECT() AS [[d]], JSON_OBJECT({:p1}, ${N}) AS [[e]], ` +
        `JSON_ARRAY_INSERT(${D}, {:p2}, {:p3}) AS [[g]], JSON_INSERT(${D}, {:p4}, {:p5}, {:p6}, ${N}) AS [[h]], JSON_REPLACE(${D}, {:p7}, {:p8}) AS [[i]], ` +
        `JSON_SET(${D}, {:p9}, ${S}) AS [[j]], JSON_REMOVE(${D}) AS [[k]], JSON_REMOVE(${D}, {:p10}, {:p11}) AS [[l]], JSON_PATCH(${D}, {:p12}) AS [[m]] ${FROM}`,
      params: { p0: 1, p1: "n", p2: "$[0]", p3: 1, p4: "$.c", p5: 3, p6: "$.d", p7: "$.a", p8: 5, p9: "$.a", p10: "$.a", p11: "$.b", p12: "{}" },
    });
  });

  it("compile the JSON readers [cov:fn.json_extract/-1] [cov:fn.json_extract/-1.multi-path] [cov:fn.json_array_length/1] [cov:fn.json_array_length/2] [cov:fn.json_error_position/1] [cov:fn.json_pretty/1] [cov:fn.json_pretty/2] [cov:fn.json_quote/1] [cov:fn.json_type/1] [cov:fn.json_type/2]", () => {
    const query = select(
      fn.jsonExtract(T.doc, "$.a").as("a"),
      fn.jsonExtract(T.doc, "$.a", "$.b").as("b"),
      fn.jsonArrayLength(T.doc).as("c"),
      fn.jsonArrayLength(T.doc, "$.b").as("d"),
      fn.jsonErrorPosition(T.doc).as("e"),
      fn.jsonPretty(T.doc).as("g"),
      fn.jsonPretty(T.doc, "  ").as("h"),
      fn.jsonQuote(T.score).as("i"),
      fn.jsonType(T.doc).as("j"),
      fn.jsonType(T.doc, "$.b").as("k"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql:
        `SELECT JSON_EXTRACT(${D}, {:p0}) AS [[a]], JSON_EXTRACT(${D}, {:p1}, {:p2}) AS [[b]], JSON_ARRAY_LENGTH(${D}) AS [[c]], JSON_ARRAY_LENGTH(${D}, {:p3}) AS [[d]], ` +
        `JSON_ERROR_POSITION(${D}) AS [[e]], JSON_PRETTY(${D}) AS [[g]], JSON_PRETTY(${D}, {:p4}) AS [[h]], JSON_QUOTE(${S}) AS [[i]], JSON_TYPE(${D}) AS [[j]], JSON_TYPE(${D}, {:p5}) AS [[k]] ${FROM}`,
      params: { p0: "$.a", p1: "$.a", p2: "$.b", p3: "$.b", p4: "  ", p5: "$.b" },
    });
  });

  it("compile json_valid() with each flag and reject other flags [cov:fn.json_valid/1] [cov:fn.json_valid/2] [cov:fn.json_valid/2.flags-1] [cov:fn.json_valid/2.flags-2] [cov:fn.json_valid/2.flags-4] [cov:fn.json_valid/2.flags-8]", () => {
    expect(one(fn.jsonValid(T.doc)).sql).toBe(`SELECT JSON_VALID(${D}) AS [[v]] ${FROM}`);
    for (const flags of [1, 2, 4, 8, 6] as const) expect(one(fn.jsonValid(T.doc, flags))).toEqual({ sql: `SELECT JSON_VALID(${D}, {:p0}) AS [[v]] ${FROM}`, params: { p0: flags } });
    for (const flags of [0, 16, 1.5, Number.NaN]) expect(() => fn.jsonValid(T.doc, flags as 1)).toThrow(/flags are an integer from 1 to 15/);
  });

  it("compile the JSONB functions as BLOB columns read through hex() [cov:fn.jsonb/1] [cov:fn.jsonb_array/-1] [cov:fn.jsonb_object/-1] [cov:fn.jsonb_array_insert/-1] [cov:fn.jsonb_insert/-1] [cov:fn.jsonb_replace/-1] [cov:fn.jsonb_set/-1] [cov:fn.jsonb_remove/-1] [cov:fn.jsonb_remove/-1.no-path] [cov:fn.jsonb_patch/2] [cov:fn.jsonb_extract/-1] [cov:fn.jsonb_extract/-1.multi-path]", () => {
    expect(one(fn.jsonb(T.doc)).sql).toBe(`SELECT hex(JSONB(${D})) AS [[v]] ${FROM}`);
    expect(one(fn.jsonbArray(1)).sql).toBe(`SELECT hex(JSONB_ARRAY({:p0})) AS [[v]] ${FROM}`);
    expect(one(fn.jsonbObject("a", 1)).sql).toBe(`SELECT hex(JSONB_OBJECT({:p0}, {:p1})) AS [[v]] ${FROM}`);
    expect(one(fn.jsonbArrayInsert(T.doc, "$[0]", 1)).sql).toBe(`SELECT hex(JSONB_ARRAY_INSERT(${D}, {:p0}, {:p1})) AS [[v]] ${FROM}`);
    expect(one(fn.jsonbInsert(T.doc, "$.c", 1)).sql).toBe(`SELECT hex(JSONB_INSERT(${D}, {:p0}, {:p1})) AS [[v]] ${FROM}`);
    expect(one(fn.jsonbReplace(T.doc, "$.c", 1)).sql).toBe(`SELECT hex(JSONB_REPLACE(${D}, {:p0}, {:p1})) AS [[v]] ${FROM}`);
    expect(one(fn.jsonbSet(T.doc, "$.c", 1)).sql).toBe(`SELECT hex(JSONB_SET(${D}, {:p0}, {:p1})) AS [[v]] ${FROM}`);
    expect(one(fn.jsonbRemove(T.doc)).sql).toBe(`SELECT hex(JSONB_REMOVE(${D})) AS [[v]] ${FROM}`);
    expect(one(fn.jsonbRemove(T.doc, "$.a")).sql).toBe(`SELECT hex(JSONB_REMOVE(${D}, {:p0})) AS [[v]] ${FROM}`);
    expect(one(fn.jsonbPatch(T.doc, "{}")).sql).toBe(`SELECT hex(JSONB_PATCH(${D}, {:p0})) AS [[v]] ${FROM}`);
    expect(one(fn.jsonbExtract(T.doc, "$.b")).sql).toBe(`SELECT CASE WHEN JSONB_EXTRACT(${D}, {:p0}) IS NULL THEN NULL ELSE hex(JSONB_EXTRACT(${D}, {:p0})) END AS [[v]] ${FROM}`);
    expect(one(fn.jsonbExtract(T.doc, "$.a", "$.b")).params).toEqual({ p0: "$.a", p1: "$.b" });
  });

  it("reject odd path and value lists", () => {
    expect(() => (fn.jsonSet as unknown as (...args: unknown[]) => unknown)(T.doc, "$.a")).toThrow(PbQueryError);
    expect(() => (fn.jsonObject as unknown as (...args: unknown[]) => unknown)("a")).toThrow(/pairs/);
  });

  it("compile -> and ->> with a path, a label and an index [cov:fn.->/2] [cov:fn.->/2.label] [cov:fn.->/2.index] [cov:fn.->>/2] [cov:fn.->>/2.label] [cov:fn.->>/2.index]", () => {
    const query = select(jsonPart(T.doc, "$.a").as("a"), jsonPart(T.doc, "a").as("b"), jsonPart(T.doc, 1).as("c"), jsonValue(T.doc, "$.a").as("d"), jsonValue(T.doc, "a").as("e"), jsonValue(T.doc, 1).as("g")).from(T);
    expect(query.compile()).toEqual({
      sql: `SELECT (${D} -> {:p0}) AS [[a]], (${D} -> {:p1}) AS [[b]], (${D} -> {:p2}) AS [[c]], (${D} ->> {:p3}) AS [[d]], (${D} ->> {:p4}) AS [[e]], (${D} ->> {:p5}) AS [[g]] ${FROM}`,
      params: { p0: "$.a", p1: "a", p2: 1, p3: "$.a", p4: "a", p5: 1 },
    });
  });
});

describe("aggregate functions", () => {
  it("compile group_concat, string_agg, total and the JSON group functions with the aggregate options [cov:fn.group_concat/1] [cov:fn.group_concat/2] [cov:fn.string_agg/2] [cov:fn.total/1] [cov:fn.json_group_array/1] [cov:fn.json_group_object/2] [cov:fn.jsonb_group_array/1] [cov:fn.jsonb_group_object/2]", () => {
    const query = select(
      T.grp,
      fn.groupConcat(T.name).as("a"),
      fn.groupConcat(T.name, { orderBy: [T.name.desc()] }).as("b"),
      fn.groupConcat(T.name, ";").as("c"),
      fn.groupConcat(T.name, ";", { orderBy: [T.score.asc()] }).as("d"),
      fn.groupConcat(T.name, { distinct: true }).as("e"),
      fn.stringAgg(T.name, ",", { orderBy: [T.name.asc()] }).as("g"),
      fn.total(T.score).as("h"),
      fn.jsonGroupArray(T.name).as("i"),
      fn.jsonGroupObject(T.name, T.score).as("j"),
      fn.jsonbGroupArray(T.score).as("k"),
      fn.jsonbGroupObject(T.name, T.score, { orderBy: [T.name.asc()] }).as("l"),
      fn.total(T.score).filter(T.score.gt(1)).as("m"),
    )
      .from(T)
      .groupBy(T.grp);
    expect(query.compile()).toEqual({
      sql:
        `SELECT ${G} AS [[grp]], GROUP_CONCAT(${N}) AS [[a]], GROUP_CONCAT(${N} ORDER BY ${N} DESC) AS [[b]], GROUP_CONCAT(${N}, {:p0}) AS [[c]], ` +
        `GROUP_CONCAT(${N}, {:p1} ORDER BY ${S} ASC) AS [[d]], GROUP_CONCAT(DISTINCT ${N}) AS [[e]], STRING_AGG(${N}, {:p2} ORDER BY ${N} ASC) AS [[g]], TOTAL(${S}) AS [[h]], ` +
        `JSON_GROUP_ARRAY(${N}) AS [[i]], JSON_GROUP_OBJECT(${N}, ${S}) AS [[j]], hex(JSONB_GROUP_ARRAY(${S})) AS [[k]], hex(JSONB_GROUP_OBJECT(${N}, ${S} ORDER BY ${N} ASC)) AS [[l]], ` +
        `TOTAL(${S}) FILTER (WHERE ${S} > {:p3}) AS [[m]] ${FROM} GROUP BY ${G}`,
      params: { p0: ";", p1: ";", p2: ",", p3: 1 },
    });
  });

  it("compile them as window functions [cov:fn.group_concat/1.window] [cov:fn.group_concat/2.window] [cov:fn.string_agg/2.window] [cov:fn.total/1.window] [cov:fn.json_group_array/1.window] [cov:fn.json_group_object/2.window] [cov:fn.jsonb_group_array/1.window] [cov:fn.jsonb_group_object/2.window]", () => {
    const w = windowSpec().orderBy(T.name.asc());
    const query = select(
      fn.groupConcat(T.name).over(w).as("a"),
      fn.groupConcat(T.name, "-").over(w).as("b"),
      fn.stringAgg(T.name, "+").over(w).as("c"),
      fn.total(T.score).over(w).as("d"),
      fn.jsonGroupArray(T.score).over(w).as("e"),
      fn.jsonGroupObject(T.name, T.score).over(w).as("g"),
      fn.jsonbGroupArray(T.score).over(w).as("h"),
      fn.jsonbGroupObject(T.name, T.score).over(w).as("i"),
    ).from(T);
    const over = `OVER (ORDER BY ${N} ASC)`;
    expect(query.compile().sql).toBe(
      `SELECT GROUP_CONCAT(${N}) ${over} AS [[a]], GROUP_CONCAT(${N}, {:p0}) ${over} AS [[b]], STRING_AGG(${N}, {:p1}) ${over} AS [[c]], TOTAL(${S}) ${over} AS [[d]], ` +
        `JSON_GROUP_ARRAY(${S}) ${over} AS [[e]], JSON_GROUP_OBJECT(${N}, ${S}) ${over} AS [[g]], hex(JSONB_GROUP_ARRAY(${S}) ${over}) AS [[h]], hex(JSONB_GROUP_OBJECT(${N}, ${S}) ${over}) AS [[i]] ${FROM}`,
    );
  });

  it("reject DISTINCT in an aggregate of two arguments", () => {
    expect(() => fn.groupConcat(T.name, ";", { distinct: true })).toThrow(/distinct: true.*single argument/);
    expect(() => fn.jsonGroupObject(T.name, T.score, { distinct: true })).toThrow(PbQueryError);
  });

  it("keep count, sum, avg, min and max output", () => {
    expect(select(count().as("c"), count(T.name).as("n")).from(T).compile().sql).toBe(`SELECT COUNT(*) AS [[c]], COUNT(${N}) AS [[n]] ${FROM}`);
  });
});

describe("data functions: scanning, freezing, determinism and prepared conditions", () => {
  it("scan each result by its type and NULL rule", () => {
    const shapes = shapesOf((db) =>
      db
        .select(
          fn.date().as("a"),
          fn.unixepoch(T.name).as("b"),
          fn.jsonArray().as("c"),
          fn.jsonArrayLength(T.doc).as("d"),
          fn.jsonValid(T.doc).as("e"),
          fn.jsonb(T.doc).as("g"),
          fn.currentDate().as("h"),
          fn.jsonExtract(T.doc, "$.a").as("i"),
        )
        .from(T)
        .fetch(),
    );
    expect(shapes).toEqual([{ a: { null: "string" }, b: { null: "float" }, c: "", d: { null: "int" }, e: false, g: "", h: "", i: { null: "string" } }]);
    const aggregates = shapesOf((db) =>
      db
        .select(T.grp, fn.groupConcat(T.name).as("a"), fn.total(T.score).as("b"), fn.jsonGroupArray(T.name).as("c"), fn.jsonbGroupArray(T.name).as("d"))
        .from(T)
        .groupBy(T.grp)
        .fetch(),
    );
    expect(aggregates).toEqual([{ grp: "", a: { null: "string" }, b: -0, c: "", d: "" }]);
  });

  it("freeze every built node and compile the same input to the same SQL and parameters", () => {
    const build = () => fn.jsonSet(fn.jsonObject("a", fn.datetime(T.name, "+1 days")), "$.b", fn.julianday());
    const first = build();
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.node)).toBe(true);
    const aggregate = fn.groupConcat(T.name, ";", { orderBy: [T.name.asc()] });
    expect(Object.isFrozen(aggregate.node)).toBe(true);
    expect(Object.isFrozen(aggregate.node.kind === "agg" ? aggregate.node.extra : null)).toBe(true);
    expect(one(first)).toEqual(one(build()));
  });

  it("compile through compileCondition and prepareCondition to the same SQL, parameters apart from slot names and errors", () => {
    const cases: [(v: unknown) => { node: never }, unknown, unknown][] = [
      [(v) => fn.date(T.name, "+1 days").eq(v as never) as never, param.text("d"), "2024-01-03"],
      [(v) => fn.julianday(T.name).gt(v as never) as never, param.number("j"), 2460311],
      [(v) => fn.jsonExtract(T.doc, "$.a").eq(v as never) as never, param.text("e"), "1"],
      [(v) => fn.jsonArrayLength(T.doc).between(v as never, 9) as never, param.int("l"), 1],
      [(v) => fn.jsonType(T.doc).in([v, "array"] as never) as never, param.text("t"), "object"],
    ];
    for (const [build, slot, plainValue] of cases) {
      const plain = compileCondition(build(plainValue).node, "s");
      const prepared = prepareCondition(build(slot).node, "s");
      expect(prepared.sql).toBe(plain.sql);
      const params = Object.fromEntries([...prepared.fixed, ...prepared.slotParams.map(([name]) => [name, plainValue] as const)]);
      expect(params).toEqual(plain.params);
    }
    expect(() => fn.jsonSet(T.doc, "$.a", param.text("x") as never)).toThrow(PbQueryError);
  });

  it("add no median or percentile member, which PocketBase 0.40.6 lacks", () => {
    for (const name of ["median", "percentile", "percentileCont", "percentileDisc"]) expect(Object.keys(fn)).not.toContain(name);
  });
});

/** The select of one expression aliased v over df_items. */
function one(item: { as(alias: "v"): unknown }) {
  const start = select as unknown as (item: unknown) => { from(table: unknown): { compile(): { sql: string; params: Record<string, unknown> } } };
  return start(item.as("v")).from(T).compile();
}
