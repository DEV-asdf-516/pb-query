import { collection, f } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { fn, jsonPart, jsonValue, windowSpec } from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

declare const nullString: () => unknown;
declare const nullFloat: () => unknown;
declare const nullInt: () => unknown;

type App = JsvmApp & RawApp;
type Row = Record<string, unknown>;

const T = collection("df_items", "base", { grp: f.text({ required: true }), name: f.text({ required: true }), score: f.number(), doc: f.text() });

/** A DSL row as JSON: a Uint8Array becomes { bytes } after the hook checked its type, so the spec sees it was one. */
function bytesJson(rows: unknown): unknown {
  return (rows as Row[]).map((row) => {
    const out: Row = {};
    for (const key of Object.keys(row)) {
      const value = row[key];
      out[key] = value instanceof Uint8Array ? { bytes: Array.from(value) } : value;
    }
    return out;
  });
}

/** Hand-written hex() columns as the same { bytes } form; NULL stays null. */
function hexColumns(rows: Row[], keys: readonly string[]): Row[] {
  return rows.map((row) => {
    const out: Row = { ...row };
    for (const key of keys) {
      const hex = row[key];
      if (hex === null) continue;
      const bytes: number[] = [];
      for (let i = 0; i < (hex as string).length; i += 2) bytes.push(parseInt((hex as string).slice(i, i + 2), 16));
      out[key] = { bytes };
    }
    return out;
  });
}

const pair = (pbq: () => unknown, hand: () => unknown) => ({ pbq: attempt(() => bytesJson(pbq())), hand: attempt(hand) });

interface Fetchable {
  from(table: unknown): { where(condition: unknown): { fetch(): unknown } };
}

const T0 = "2024-01-02 03:04:05";

/** Every time value form the manifest names. */
const TIME_VALUES: readonly (readonly [key: string, value: string | number])[] = [
  ["tvDate", "2024-01-02"],
  ["tvDateHm", "2024-01-02 03:04"],
  ["tvDateHms", "2024-01-02 03:04:05"],
  ["tvDateHmsFrac", "2024-01-02 03:04:05.678"],
  ["tvTHm", "2024-01-02T03:04"],
  ["tvTHms", "2024-01-02T03:04:05"],
  ["tvTHmsFrac", "2024-01-02T03:04:05.678"],
  ["tvHm", "03:04"],
  ["tvHms", "03:04:05"],
  ["tvHmsFrac", "03:04:05.678"],
  ["tvNumber", 2460311.5],
  ["tvTimezone", "2024-01-02 03:04:05-04:00"],
];

/** Every modifier the manifest names, with the value it moves. */
const MODIFIERS: readonly (readonly [key: string, value: string | number, modifiers: readonly string[]])[] = [
  ["modDays", T0, ["+1 days"]],
  ["modHours", T0, ["+1 hours"]],
  ["modMinutes", T0, ["+1 minutes"]],
  ["modSeconds", T0, ["+1.5 seconds"]],
  ["modMonths", "2024-01-31 03:04:05", ["+1 months"]],
  ["modYears", T0, ["+1 years"]],
  ["modShiftHm", T0, ["+01:30"]],
  ["modShiftHms", T0, ["+01:30:15"]],
  ["modShiftHmsFrac", T0, ["+01:30:15.500"]],
  ["modShiftDate", T0, ["+0001-02-03"]],
  ["modShiftDateHm", T0, ["+0001-02-03 04:05"]],
  ["modShiftDateHms", T0, ["+0001-02-03 04:05:06"]],
  ["modShiftDateHmsFrac", T0, ["+0001-02-03 04:05:06.789"]],
  ["modCeiling", "2024-01-31 03:04:05", ["+1 months", "ceiling"]],
  ["modFloor", "2024-01-31 03:04:05", ["+1 months", "floor"]],
  ["modStartOfMonth", T0, ["start of month"]],
  ["modStartOfYear", T0, ["start of year"]],
  ["modStartOfDay", T0, ["start of day"]],
  ["modEndOfMonth", T0, ["end of month"]],
  ["modEndOfYear", T0, ["end of year"]],
  ["modEndOfDay", T0, ["end of day"]],
  ["modWeekday", T0, ["weekday 0"]],
  ["modWeekdayNegative", T0, ["weekday -1"]],
  ["modUnixepoch", 1704164645, ["unixepoch"]],
  ["modJulianday", 2460311.5, ["julianday"]],
  ["modAuto", 1704164645, ["auto"]],
  ["modLocaltime", T0, ["localtime"]],
  ["modUtc", T0, ["utc"]],
  ["modSubsec", "2024-01-02 03:04:05.678", ["subsec"]],
  ["modSubsecond", "2024-01-02 03:04:05.678", ["subsecond"]],
];

/** Every strftime() conversion the manifest names. */
const FORMATS: readonly (readonly [key: string, format: string])[] = [
  ["fmtD", "%d"],
  ["fmtE", "%e"],
  ["fmtF", "%f"],
  ["fmtUpperF", "%F"],
  ["fmtUpperG", "%G"],
  ["fmtG", "%g"],
  ["fmtUpperH", "%H"],
  ["fmtUpperI", "%I"],
  ["fmtJ", "%j"],
  ["fmtUpperJ", "%J"],
  ["fmtK", "%k"],
  ["fmtL", "%l"],
  ["fmtM", "%m"],
  ["fmtUpperM", "%M"],
  ["fmtP", "%p"],
  ["fmtUpperP", "%P"],
  ["fmtUpperR", "%R"],
  ["fmtS", "%s"],
  ["fmtUpperS", "%S"],
  ["fmtUpperT", "%T"],
  ["fmtUpperU", "%U"],
  ["fmtU", "%u"],
  ["fmtUpperV", "%V"],
  ["fmtW", "%w"],
  ["fmtUpperW", "%W"],
  ["fmtUpperY", "%Y"],
  ["fmtPercent", "%%"],
];

/** The SELECT list and parameters of a generated list of function calls over bound values. */
function generated(rows: readonly (readonly [key: string, ...values: readonly unknown[]])[], call: (i: number, values: readonly unknown[]) => string) {
  const params: Row = {};
  const items = rows.map(([key, ...values], i) => {
    values.flat().forEach((value, j) => (params[`v${i}_${j}`] = value));
    return `${call(i, values.flat())} AS ${key}`;
  });
  return { sql: items.join(", "), params };
}

const ph = (i: number, values: readonly unknown[]) => values.map((_, j) => `{:v${i}_${j}}`).join(", ");

function cases(app: App) {
  const db = createDbx(app);
  const select = (items: unknown[]) => (db.select as unknown as (...items: unknown[]) => Fetchable).apply(db, items);
  const first = T.name.eq("a");
  const hand = (sql: string, params: Row, shape: Row) => () => rawRows(app, sql, params, shape);
  const tv = generated(TIME_VALUES, (i, values) => `datetime(${ph(i, values)})`);
  const mods = generated(MODIFIERS, (i, values) => `datetime(${ph(i, values)})`);
  const fmts = generated(
    FORMATS.map(([key, format]) => [key, format, T0] as const),
    (i, values) => `strftime(${ph(i, values)})`,
  );
  const shapeOf = (keys: readonly (readonly [string, ...unknown[]])[]) => Object.fromEntries(keys.map(([key]) => [key, nullString()]));
  const byName = () => windowSpec().orderBy(T.name.asc());
  return {
    dates: pair(
      () =>
        db
          .select(
            fn.date(T0).as("a"),
            fn.date(T0, "+1 days").as("b"),
            fn.time(T0).as("c"),
            fn.time(T0, "+1 hours").as("d"),
            fn.datetime(T0).as("e"),
            fn.julianday(T0).as("g"),
            fn.unixepoch(T0).as("h"),
            fn.unixepoch("2024-01-02 03:04:05.5", "subsec").as("i"),
            fn.timediff("2024-03-01", "2024-01-01").as("j"),
            fn.strftime("%Y-%m", T0).as("k"),
            fn.datetime("nonsense").as("l"),
          )
          .from(T)
          .where(first)
          .fetch(),
      hand(
        "SELECT date({:t}) AS a, date({:t}, {:d}) AS b, time({:t}) AS c, time({:t}, {:h}) AS d, datetime({:t}) AS e, julianday({:t}) AS g, unixepoch({:t}) AS h, " +
          "unixepoch({:frac}, {:subsec}) AS i, timediff({:mar}, {:jan}) AS j, strftime({:ym}, {:t}) AS k, datetime({:bad}) AS l FROM df_items WHERE name = {:a}",
        { t: T0, d: "+1 days", h: "+1 hours", frac: "2024-01-02 03:04:05.5", subsec: "subsec", mar: "2024-03-01", jan: "2024-01-01", ym: "%Y-%m", bad: "nonsense", a: "a" },
        { a: nullString(), b: nullString(), c: nullString(), d: nullString(), e: nullString(), g: nullFloat(), h: nullFloat(), i: nullFloat(), j: nullString(), k: nullString(), l: nullString() },
      ),
    ),
    now: pair(
      () =>
        db
          .select(
            fn.typeof(fn.date()).as("a"),
            fn.typeof(fn.time()).as("b"),
            fn.typeof(fn.datetime()).as("c"),
            fn.typeof(fn.julianday()).as("d"),
            fn.typeof(fn.unixepoch()).as("e"),
            fn.length(fn.currentDate()).as("g"),
            fn.length(fn.currentTime()).as("h"),
            fn.length(fn.currentTimestamp()).as("i"),
            fn.typeof(fn.datetime("now")).as("j"),
          )
          .from(T)
          .where(first)
          .fetch(),
      hand(
        'SELECT typeof(date()) AS a, typeof(time()) AS b, typeof(datetime()) AS c, typeof(julianday()) AS d, typeof(unixepoch()) AS e, length("current_date"()) AS g, ' +
          'length("current_time"()) AS h, length("current_timestamp"()) AS i, typeof(datetime({:now})) AS j FROM df_items WHERE name = {:a}',
        { now: "now", a: "a" },
        { a: "", b: "", c: "", d: "", e: "", g: 0, h: 0, i: 0, j: "" },
      ),
    ),
    timeValues: pair(
      () =>
        select(TIME_VALUES.map(([key, value]) => fn.datetime(value).as(key)))
          .from(T)
          .where(first)
          .fetch(),
      hand(`SELECT ${tv.sql} FROM df_items WHERE name = {:a}`, { ...tv.params, a: "a" }, shapeOf(TIME_VALUES)),
    ),
    modifiers: pair(
      () =>
        select(MODIFIERS.map(([key, value, modifiers]) => fn.datetime(value, ...modifiers).as(key)))
          .from(T)
          .where(first)
          .fetch(),
      hand(`SELECT ${mods.sql} FROM df_items WHERE name = {:a}`, { ...mods.params, a: "a" }, shapeOf(MODIFIERS)),
    ),
    formats: pair(
      () =>
        select(FORMATS.map(([key, format]) => fn.strftime(format, T0).as(key)))
          .from(T)
          .where(first)
          .fetch(),
      hand(`SELECT ${fmts.sql} FROM df_items WHERE name = {:a}`, { ...fmts.params, a: "a" }, shapeOf(FORMATS)),
    ),
    json: pair(
      () =>
        db
          .select(
            T.name,
            fn.json(T.doc).as("a"),
            fn.jsonArray().as("b"),
            fn.jsonArray(T.name, T.score, fn.json(T.doc)).as("c"),
            fn.jsonObject().as("d"),
            fn.jsonObject("n", T.name, "s", T.score).as("e"),
            fn.jsonArrayInsert("[1,2]", "$[1]", T.score).as("g"),
            fn.jsonInsert(T.doc, "$.c", 3).as("h"),
            fn.jsonReplace(T.doc, "$.a", 5, "$.z", 6).as("i"),
            fn.jsonSet(T.doc, "$.a", T.name).as("j"),
            fn.jsonRemove(T.doc).as("k"),
            fn.jsonRemove(T.doc, "$.a", "$.b").as("l"),
            fn.jsonPatch(T.doc, '{"z":1,"a":null}').as("m"),
            fn.jsonExtract(T.doc, "$.a").as("n"),
            fn.jsonExtract(T.doc, "$.a", "$.b").as("o"),
            fn.jsonArrayLength(T.doc).as("p"),
            fn.jsonArrayLength(T.doc, "$.b").as("q"),
            fn.jsonErrorPosition(fn.concat(T.doc, "}")).as("r"),
            fn.jsonPretty(T.doc).as("s"),
            fn.jsonPretty(T.doc, "  ").as("t"),
            fn.jsonQuote(T.name).as("u"),
            fn.jsonType(T.doc).as("v"),
            fn.jsonType(T.doc, "$.b").as("w"),
          )
          .from(T)
          .orderBy(T.name.asc())
          .fetch(),
      hand(
        "SELECT name, json(doc) AS a, json_array() AS b, json_array(name, score, json(doc)) AS c, json_object() AS d, json_object({:n}, name, {:s}, score) AS e, " +
          "json_array_insert({:arr}, {:p1}, score) AS g, json_insert(doc, {:pc}, {:three}) AS h, json_replace(doc, {:pa}, {:five}, {:pz}, {:six}) AS i, json_set(doc, {:pa}, name) AS j, " +
          "json_remove(doc) AS k, json_remove(doc, {:pa}, {:pb}) AS l, json_patch(doc, {:patch}) AS m, json_extract(doc, {:pa}) AS n, json_extract(doc, {:pa}, {:pb}) AS o, " +
          "json_array_length(doc) AS p, json_array_length(doc, {:pb}) AS q, json_error_position(concat(doc, {:brace})) AS r, json_pretty(doc) AS s, json_pretty(doc, {:indent}) AS t, " +
          "json_quote(name) AS u, json_type(doc) AS v, json_type(doc, {:pb}) AS w FROM df_items ORDER BY name",
        { n: "n", s: "s", arr: "[1,2]", p1: "$[1]", pc: "$.c", three: 3, pa: "$.a", five: 5, pz: "$.z", six: 6, pb: "$.b", patch: '{"z":1,"a":null}', brace: "}", indent: "  " },
        {
          name: "",
          a: "",
          b: "",
          c: "",
          d: "",
          e: "",
          g: nullString(),
          h: "",
          i: "",
          j: "",
          k: "",
          l: "",
          m: "",
          n: nullString(),
          o: nullString(),
          p: nullInt(),
          q: nullInt(),
          r: 0,
          s: "",
          t: "",
          u: "",
          v: nullString(),
          w: nullString(),
        },
      ),
    ),
    valid: pair(
      () =>
        db
          .select(
            T.name,
            fn.jsonValid(T.doc).as("a"),
            fn.jsonValid(T.doc, 1).as("b"),
            fn.jsonValid("{a:1}", 2).as("c"),
            fn.jsonValid(fn.jsonb(T.doc), 4).as("d"),
            fn.jsonValid(fn.jsonb(T.doc), 8).as("e"),
            fn.jsonValid(T.doc, 6).as("g"),
            fn.jsonValid("{a:1}").as("h"),
          )
          .from(T)
          .orderBy(T.name.asc())
          .fetch(),
      hand(
        "SELECT name, json_valid(doc) AS a, json_valid(doc, {:one}) AS b, json_valid({:json5}, {:two}) AS c, json_valid(jsonb(doc), {:four}) AS d, json_valid(jsonb(doc), {:eight}) AS e, " +
          "json_valid(doc, {:six}) AS g, json_valid({:json5}) AS h FROM df_items ORDER BY name",
        { one: 1, json5: "{a:1}", two: 2, four: 4, eight: 8, six: 6 },
        { name: "", a: false, b: false, c: false, d: false, e: false, g: false, h: false },
      ),
    ),
    jsonb: pair(
      () =>
        db
          .select(
            T.name,
            fn.jsonb(T.doc).as("a"),
            fn.jsonbArray(T.name, 1).as("b"),
            fn.jsonbObject("n", T.name).as("c"),
            fn.jsonbArrayInsert("[1,2]", "$[0]", 0).as("d"),
            fn.jsonbInsert(T.doc, "$.c", 3).as("e"),
            fn.jsonbReplace(T.doc, "$.a", 5).as("g"),
            fn.jsonbSet(T.doc, "$.a", 7).as("h"),
            fn.jsonbRemove(T.doc).as("i"),
            fn.jsonbRemove(T.doc, "$.a").as("j"),
            fn.jsonbPatch(T.doc, '{"z":1}').as("k"),
            fn.jsonbExtract(T.doc, "$.b").as("l"),
            fn.jsonbExtract(T.doc, "$.a", "$.b").as("m"),
            fn.json(fn.jsonb(T.doc)).as("n"),
          )
          .from(T)
          .orderBy(T.name.asc())
          .fetch(),
      () =>
        hexColumns(
          rawRows(
            app,
            "SELECT name, hex(jsonb(doc)) AS a, hex(jsonb_array(name, {:one})) AS b, hex(jsonb_object({:n}, name)) AS c, hex(jsonb_array_insert({:arr}, {:p0}, {:zero})) AS d, " +
              "hex(jsonb_insert(doc, {:pc}, {:three})) AS e, hex(jsonb_replace(doc, {:pa}, {:five})) AS g, hex(jsonb_set(doc, {:pa}, {:seven})) AS h, hex(jsonb_remove(doc)) AS i, " +
              "hex(jsonb_remove(doc, {:pa})) AS j, hex(jsonb_patch(doc, {:patch})) AS k, " +
              "CASE WHEN jsonb_extract(doc, {:pb}) IS NULL THEN NULL ELSE hex(jsonb_extract(doc, {:pb})) END AS l, " +
              "CASE WHEN jsonb_extract(doc, {:pa}, {:pb}) IS NULL THEN NULL ELSE hex(jsonb_extract(doc, {:pa}, {:pb})) END AS m, json(jsonb(doc)) AS n FROM df_items ORDER BY name",
            { one: 1, n: "n", arr: "[1,2]", p0: "$[0]", zero: 0, pc: "$.c", three: 3, pa: "$.a", five: 5, seven: 7, patch: '{"z":1}', pb: "$.b" },
            { name: "", a: "", b: "", c: "", d: "", e: "", g: "", h: "", i: "", j: "", k: "", l: nullString(), m: nullString(), n: "" },
          ),
          ["a", "b", "c", "d", "e", "g", "h", "i", "j", "k", "l", "m"],
        ),
    ),
    arrows: pair(
      () =>
        db
          .select(
            T.name,
            jsonPart(T.doc, "$.a").as("a"),
            jsonPart(T.doc, "a").as("b"),
            jsonPart(T.doc, 1).as("c"),
            jsonValue(T.doc, "$.a").as("d"),
            jsonValue(T.doc, "a").as("e"),
            jsonValue(T.doc, 1).as("g"),
          )
          .from(T)
          .orderBy(T.name.asc())
          .fetch(),
      hand(
        "SELECT name, doc -> {:pa} AS a, doc -> {:a} AS b, doc -> {:one} AS c, doc ->> {:pa} AS d, doc ->> {:a} AS e, doc ->> {:one} AS g FROM df_items ORDER BY name",
        { pa: "$.a", a: "a", one: 1 },
        { name: "", a: nullString(), b: nullString(), c: nullString(), d: nullString(), e: nullString(), g: nullString() },
      ),
    ),
    aggregates: pair(
      () =>
        db
          .select(
            T.grp,
            fn.groupConcat(T.name, { orderBy: [T.name.asc()] }).as("a"),
            fn.groupConcat(T.name, ";", { orderBy: [T.name.desc()] }).as("b"),
            fn.stringAgg(T.name, ",", { orderBy: [T.name.asc()] }).as("c"),
            fn.stringAgg(T.name, "|", { orderBy: [T.score.desc()] }).as("d"),
            fn.groupConcat(T.grp, { distinct: true }).as("e"),
            fn.total(T.score).as("g"),
            fn.jsonGroupArray(T.name, { orderBy: [T.name.asc()] }).as("h"),
            fn.jsonGroupObject(T.name, T.score, { orderBy: [T.name.asc()] }).as("i"),
            fn.jsonbGroupArray(T.score, { orderBy: [T.name.asc()] }).as("j"),
            fn.jsonbGroupObject(T.name, T.score, { orderBy: [T.name.asc()] }).as("k"),
            fn.total(T.score).filter(T.score.gt(5)).as("l"),
          )
          .from(T)
          .groupBy(T.grp)
          .orderBy(T.grp.asc())
          .fetch(),
      () =>
        hexColumns(
          rawRows(
            app,
            "SELECT grp, group_concat(name ORDER BY name) AS a, group_concat(name, {:semi} ORDER BY name DESC) AS b, string_agg(name, {:comma} ORDER BY name) AS c, " +
              "string_agg(name, {:bar} ORDER BY score DESC) AS d, group_concat(DISTINCT grp) AS e, total(score) AS g, json_group_array(name ORDER BY name) AS h, " +
              "json_group_object(name, score ORDER BY name) AS i, hex(jsonb_group_array(score ORDER BY name)) AS j, hex(jsonb_group_object(name, score ORDER BY name)) AS k, " +
              "total(score) FILTER (WHERE score > {:five}) AS l FROM df_items GROUP BY grp ORDER BY grp",
            { semi: ";", comma: ",", bar: "|", five: 5 },
            { grp: "", a: nullString(), b: nullString(), c: nullString(), d: nullString(), e: nullString(), g: -0, h: "", i: "", j: "", k: "", l: -0 },
          ),
          ["j", "k"],
        ),
    ),
    windows: pair(
      () =>
        db
          .select(
            T.name,
            fn.groupConcat(T.name).over(byName()).as("a"),
            fn.groupConcat(T.name, "-").over(byName()).as("b"),
            fn.stringAgg(T.name, "+").over(byName()).as("c"),
            fn.total(T.score).over(byName()).as("d"),
            fn.jsonGroupArray(T.score).over(byName()).as("e"),
            fn.jsonGroupObject(T.name, T.score).over(byName()).as("g"),
            fn.jsonbGroupArray(T.score).over(byName()).as("h"),
            fn.jsonbGroupObject(T.name, T.score).over(byName()).as("i"),
          )
          .from(T)
          .orderBy(T.name.asc())
          .fetch(),
      () =>
        hexColumns(
          rawRows(
            app,
            "SELECT name, group_concat(name) OVER (ORDER BY name) AS a, group_concat(name, {:dash}) OVER (ORDER BY name) AS b, string_agg(name, {:plus}) OVER (ORDER BY name) AS c, " +
              "total(score) OVER (ORDER BY name) AS d, json_group_array(score) OVER (ORDER BY name) AS e, json_group_object(name, score) OVER (ORDER BY name) AS g, " +
              "hex(jsonb_group_array(score) OVER (ORDER BY name)) AS h, hex(jsonb_group_object(name, score) OVER (ORDER BY name)) AS i FROM df_items ORDER BY name",
            { dash: "-", plus: "+" },
            { name: "", a: nullString(), b: nullString(), c: nullString(), d: -0, e: "", g: "", h: "", i: "" },
          ),
          ["h", "i"],
        ),
    ),
    blobType: attempt(() => {
      const row = db.select(fn.jsonb(T.doc).as("b"), fn.jsonbGroupArray(T.score).as("g")).from(T).where(first).fetchOne();
      return { b: row.b instanceof Uint8Array, g: row.g instanceof Uint8Array };
    }),
    unavailable: {
      median: attempt(() => rawRows(app, "SELECT median(score) AS m FROM df_items", {}, { m: nullFloat() })),
      percentile: attempt(() => rawRows(app, "SELECT percentile(score, 50) AS m FROM df_items", {}, { m: nullFloat() })),
      percentileCont: attempt(() => rawRows(app, "SELECT percentile_cont(score, 0.5) AS m FROM df_items", {}, { m: nullFloat() })),
      percentileDisc: attempt(() => rawRows(app, "SELECT percentile_disc(score, 0.5) AS m FROM df_items", {}, { m: nullFloat() })),
    },
  };
}

export function run(app: App, name: string): unknown {
  try {
    if (name === "cases") return cases(app);
    return { error: `unknown case ${name}` };
  } catch (error) {
    return { error: String(error) };
  }
}
