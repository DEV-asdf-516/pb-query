import { describe, expectTypeOf, it } from "vitest";
import { f, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { fn, jsonPart, jsonValue, windowSpec, type JsonType } from "../src/sql.js";

declare const app: JsvmApp;

const T = table("df_items", { grp: f.text(), name: f.text(), score: f.number(), doc: f.text() });
const OTHER = table("df_other", { name: f.text() });

describe("date-time function types", () => {
  it("type date, time, datetime, julianday, unixepoch, timediff and strftime as nullable results of a value [cov:fn.date/-1] [cov:fn.time/-1] [cov:fn.datetime/-1] [cov:fn.julianday/-1] [cov:fn.unixepoch/-1] [cov:fn.timediff/2] [cov:fn.strftime/-1]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.date(T.name, "+1 days").as("a"),
          fn.time(T.name).as("b"),
          fn.datetime(2460311.5).as("c"),
          fn.julianday(T.name).as("d"),
          fn.unixepoch(T.score, "unixepoch").as("e"),
          fn.timediff(T.name, "2024-01-01").as("g"),
          fn.strftime("%Y", T.name).as("h"),
        )
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ a: string | null; b: string | null; c: string | null; d: number | null; e: number | null; g: string | null; h: string | null }[]>();
      // @ts-expect-error: a modifier is text
      fn.datetime(T.name, 1);
      // @ts-expect-error: timediff() takes two values
      fn.timediff(T.name);
    };
    void check;
  });

  it("type the forms without arguments and the current_date/time/timestamp functions as text or numbers [cov:fn.date/-1.no-args] [cov:fn.time/-1.no-args] [cov:fn.datetime/-1.no-args] [cov:fn.julianday/-1.no-args] [cov:fn.unixepoch/-1.no-args] [cov:fn.current_date/0] [cov:fn.current_time/0] [cov:fn.current_timestamp/0]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.date().as("a"),
          fn.time().as("b"),
          fn.datetime().as("c"),
          fn.julianday().as("d"),
          fn.unixepoch().as("e"),
          fn.currentDate().as("g"),
          fn.currentTime().as("h"),
          fn.currentTimestamp().as("i"),
        )
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ a: string; b: string; c: string; d: number; e: number; g: string; h: string; i: string }[]>();
      // @ts-expect-error: current_date() takes no argument
      fn.currentDate(T.name);
    };
    void check;
  });

  it("take every time value form [cov:fn.datetime/-1.tv-date] [cov:fn.datetime/-1.tv-date-hm] [cov:fn.datetime/-1.tv-date-hms] [cov:fn.datetime/-1.tv-date-hms-frac] [cov:fn.datetime/-1.tv-t-hm] [cov:fn.datetime/-1.tv-t-hms] [cov:fn.datetime/-1.tv-t-hms-frac] [cov:fn.datetime/-1.tv-hm] [cov:fn.datetime/-1.tv-hms] [cov:fn.datetime/-1.tv-hms-frac] [cov:fn.datetime/-1.tv-now] [cov:fn.datetime/-1.tv-number] [cov:fn.datetime/-1.tv-timezone]", () => {
    const check = () => {
      for (const value of ["2024-01-02", "2024-01-02 03:04", "2024-01-02T03:04:05.678", "03:04:05.678", "now", "2024-01-02 03:04:05-04:00"]) {
        expectTypeOf(fn.datetime(value)).toEqualTypeOf(fn.datetime("2024-01-02"));
      }
      expectTypeOf(createDbx(app).select(fn.datetime(2460311.5).as("n")).from(T).fetch()).toEqualTypeOf<{ n: string | null }[]>();
      // @ts-expect-error: a time value is text or a number
      fn.datetime(true);
    };
    void check;
  });

  it("take every modifier as a text argument [cov:fn.datetime/-1.mod-days] [cov:fn.datetime/-1.mod-hours] [cov:fn.datetime/-1.mod-minutes] [cov:fn.datetime/-1.mod-seconds] [cov:fn.datetime/-1.mod-months] [cov:fn.datetime/-1.mod-years] [cov:fn.datetime/-1.mod-shift-hm] [cov:fn.datetime/-1.mod-shift-hms] [cov:fn.datetime/-1.mod-shift-hms-frac] [cov:fn.datetime/-1.mod-shift-date] [cov:fn.datetime/-1.mod-shift-date-hm] [cov:fn.datetime/-1.mod-shift-date-hms] [cov:fn.datetime/-1.mod-shift-date-hms-frac] [cov:fn.datetime/-1.mod-ceiling] [cov:fn.datetime/-1.mod-floor] [cov:fn.datetime/-1.mod-start-of-month] [cov:fn.datetime/-1.mod-start-of-year] [cov:fn.datetime/-1.mod-start-of-day] [cov:fn.datetime/-1.mod-end-of-month] [cov:fn.datetime/-1.mod-end-of-year] [cov:fn.datetime/-1.mod-end-of-day] [cov:fn.datetime/-1.mod-weekday] [cov:fn.datetime/-1.mod-weekday-negative] [cov:fn.datetime/-1.mod-unixepoch] [cov:fn.datetime/-1.mod-julianday] [cov:fn.datetime/-1.mod-auto] [cov:fn.datetime/-1.mod-localtime] [cov:fn.datetime/-1.mod-utc] [cov:fn.datetime/-1.mod-subsec] [cov:fn.datetime/-1.mod-subsecond]", () => {
    const check = () => {
      const moved = fn.datetime(T.name, "+1 days", "+1.5 seconds", "+01:30:15.500", "+0001-02-03 04:05:06.789", "ceiling", "start of month", "end of month", "weekday -1", "localtime", "subsec");
      expectTypeOf(createDbx(app).select(moved.as("m")).from(T).fetch()).toEqualTypeOf<{ m: string | null }[]>();
      expectTypeOf(createDbx(app).select(fn.unixepoch(T.score, "auto", "subsecond").as("u")).from(T).fetch()).toEqualTypeOf<{ u: number | null }[]>();
    };
    void check;
  });

  it("take every strftime() conversion in the format [cov:fn.strftime/-1.fmt-d] [cov:fn.strftime/-1.fmt-e] [cov:fn.strftime/-1.fmt-f] [cov:fn.strftime/-1.fmt-upper-f] [cov:fn.strftime/-1.fmt-upper-g] [cov:fn.strftime/-1.fmt-g] [cov:fn.strftime/-1.fmt-upper-h] [cov:fn.strftime/-1.fmt-upper-i] [cov:fn.strftime/-1.fmt-j] [cov:fn.strftime/-1.fmt-upper-j] [cov:fn.strftime/-1.fmt-k] [cov:fn.strftime/-1.fmt-l] [cov:fn.strftime/-1.fmt-m] [cov:fn.strftime/-1.fmt-upper-m] [cov:fn.strftime/-1.fmt-p] [cov:fn.strftime/-1.fmt-upper-p] [cov:fn.strftime/-1.fmt-upper-r] [cov:fn.strftime/-1.fmt-s] [cov:fn.strftime/-1.fmt-upper-s] [cov:fn.strftime/-1.fmt-upper-t] [cov:fn.strftime/-1.fmt-upper-u] [cov:fn.strftime/-1.fmt-u] [cov:fn.strftime/-1.fmt-upper-v] [cov:fn.strftime/-1.fmt-w] [cov:fn.strftime/-1.fmt-upper-w] [cov:fn.strftime/-1.fmt-upper-y] [cov:fn.strftime/-1.fmt-percent]", () => {
    const check = () => {
      const formatted = fn.strftime("%d %e %f %F %G %g %H %I %j %J %k %l %m %M %p %P %R %s %S %T %U %u %V %w %W %Y %%", T.name);
      expectTypeOf(createDbx(app).select(formatted.as("s")).from(T).fetch()).toEqualTypeOf<{ s: string | null }[]>();
      // @ts-expect-error: the format is a string
      fn.strftime(1, T.name);
    };
    void check;
  });
});

describe("JSON function types", () => {
  it("type the JSON text functions [cov:fn.json/1] [cov:fn.json_array/-1] [cov:fn.json_array/-1.empty] [cov:fn.json_object/-1] [cov:fn.json_object/-1.empty] [cov:fn.json_array_insert/-1] [cov:fn.json_insert/-1] [cov:fn.json_replace/-1] [cov:fn.json_set/-1] [cov:fn.json_remove/-1] [cov:fn.json_remove/-1.no-path] [cov:fn.json_patch/2] [cov:fn.json_extract/-1] [cov:fn.json_extract/-1.multi-path] [cov:fn.json_array_length/1] [cov:fn.json_array_length/2] [cov:fn.json_error_position/1] [cov:fn.json_pretty/1] [cov:fn.json_pretty/2] [cov:fn.json_quote/1] [cov:fn.json_type/1] [cov:fn.json_type/2]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.json(T.doc).as("a"),
          fn.jsonArray().as("b"),
          fn.jsonArray(T.name, 1).as("c"),
          fn.jsonObject().as("d"),
          fn.jsonObject("n", T.name, "s", T.score).as("e"),
          fn.jsonArrayInsert(T.doc, "$[0]", 1).as("g"),
          fn.jsonInsert(T.doc, "$.c", 3).as("h"),
          fn.jsonReplace(T.doc, "$.a", 5, "$.b", T.name).as("i"),
          fn.jsonSet(T.doc, "$.a", T.score).as("j"),
          fn.jsonRemove(T.doc).as("k"),
          fn.jsonRemove(T.doc, "$.a", "$.b").as("l"),
          fn.jsonPatch(T.doc, "{}").as("m"),
          fn.jsonExtract(T.doc, "$.a").as("n"),
          fn.jsonExtract(T.doc, "$.a", "$.b").as("o"),
          fn.jsonArrayLength(T.doc).as("p"),
          fn.jsonArrayLength(T.doc, "$.b").as("q"),
          fn.jsonErrorPosition(T.doc).as("r"),
          fn.jsonPretty(T.doc).as("s"),
          fn.jsonPretty(T.doc, "  ").as("t"),
          fn.jsonQuote(T.score).as("u"),
          fn.jsonType(T.doc).as("v"),
          fn.jsonType(T.doc, "$.b").as("w"),
        )
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<
        {
          a: string;
          b: string;
          c: string;
          d: string;
          e: string;
          g: string;
          h: string;
          i: string;
          j: string;
          k: string;
          l: string;
          m: string;
          n: string | null;
          o: string | null;
          p: number | null;
          q: number | null;
          r: number;
          s: string;
          t: string;
          u: string;
          v: JsonType | null;
          w: JsonType | null;
        }[]
      >();
      // @ts-expect-error: json_set() takes path and value pairs
      fn.jsonSet(T.doc, "$.a");
      // @ts-expect-error: json_object() takes key and value pairs
      fn.jsonObject("a", 1, "b");
      // @ts-expect-error: json_extract() takes a path
      fn.jsonExtract(T.doc);
      // @ts-expect-error: the JSON reads a table missing from FROM
      createDbx(app).select(fn.json(OTHER.name).as("j")).from(T).fetch();
    };
    void check;
  });

  it("type json_valid() flags [cov:fn.json_valid/1] [cov:fn.json_valid/2] [cov:fn.json_valid/2.flags-1] [cov:fn.json_valid/2.flags-2] [cov:fn.json_valid/2.flags-4] [cov:fn.json_valid/2.flags-8]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(fn.jsonValid(T.doc).as("a"), fn.jsonValid(T.doc, 1).as("b"), fn.jsonValid(T.doc, 2).as("c"), fn.jsonValid(T.doc, 4).as("d"), fn.jsonValid(T.doc, 8).as("e"))
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ a: boolean; b: boolean; c: boolean; d: boolean; e: boolean }[]>();
      // @ts-expect-error: the flags are 1 to 15
      fn.jsonValid(T.doc, 16);
    };
    void check;
  });

  it("type the JSONB functions as Uint8Array [cov:fn.jsonb/1] [cov:fn.jsonb_array/-1] [cov:fn.jsonb_object/-1] [cov:fn.jsonb_array_insert/-1] [cov:fn.jsonb_insert/-1] [cov:fn.jsonb_replace/-1] [cov:fn.jsonb_set/-1] [cov:fn.jsonb_remove/-1] [cov:fn.jsonb_remove/-1.no-path] [cov:fn.jsonb_patch/2] [cov:fn.jsonb_extract/-1] [cov:fn.jsonb_extract/-1.multi-path]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.jsonb(T.doc).as("a"),
          fn.jsonbArray(1).as("b"),
          fn.jsonbObject("a", 1).as("c"),
          fn.jsonbArrayInsert(T.doc, "$[0]", 1).as("d"),
          fn.jsonbInsert(T.doc, "$.c", 1).as("e"),
          fn.jsonbReplace(T.doc, "$.c", 1).as("g"),
          fn.jsonbSet(T.doc, "$.c", 1).as("h"),
          fn.jsonbRemove(T.doc).as("i"),
          fn.jsonbRemove(T.doc, "$.a").as("j"),
          fn.jsonbPatch(T.doc, "{}").as("k"),
          fn.jsonbExtract(T.doc, "$.b").as("l"),
          fn.jsonbExtract(T.doc, "$.a", "$.b").as("m"),
          fn.json(fn.jsonb(T.doc)).as("n"),
        )
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<
        {
          a: Uint8Array;
          b: Uint8Array;
          c: Uint8Array;
          d: Uint8Array;
          e: Uint8Array;
          g: Uint8Array;
          h: Uint8Array;
          i: Uint8Array;
          j: Uint8Array;
          k: Uint8Array;
          l: Uint8Array | null;
          m: Uint8Array | null;
          n: string;
        }[]
      >();
    };
    void check;
  });

  it("type -> and ->> as nullable text [cov:fn.->/2] [cov:fn.->/2.label] [cov:fn.->/2.index] [cov:fn.->>/2] [cov:fn.->>/2.label] [cov:fn.->>/2.index]", () => {
    const check = () => {
      const rows = createDbx(app).select(jsonPart(T.doc, "$.a").as("a"), jsonPart(T.doc, "a").as("b"), jsonValue(T.doc, 1).as("c")).from(T).fetch();
      expectTypeOf(rows).toEqualTypeOf<{ a: string | null; b: string | null; c: string | null }[]>();
      // @ts-expect-error: the path is a string or an index
      jsonValue(T.doc, true);
    };
    void check;
  });
});

describe("aggregate function types", () => {
  it("type group_concat, string_agg, total and the JSON group functions [cov:fn.group_concat/1] [cov:fn.group_concat/2] [cov:fn.string_agg/2] [cov:fn.total/1] [cov:fn.json_group_array/1] [cov:fn.json_group_object/2] [cov:fn.jsonb_group_array/1] [cov:fn.jsonb_group_object/2]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          T.grp,
          fn.groupConcat(T.name, { orderBy: [T.name.desc()] }).as("a"),
          fn.groupConcat(T.name, ";").as("b"),
          fn.stringAgg(T.name, ",", { orderBy: [T.score.asc()] }).as("c"),
          fn.total(T.score).as("d"),
          fn.jsonGroupArray(T.name).as("e"),
          fn.jsonGroupObject(T.name, T.score).as("g"),
          fn.jsonbGroupArray(T.score).as("h"),
          fn.jsonbGroupObject(T.name, T.score).as("i"),
        )
        .from(T)
        .groupBy(T.grp)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ grp: string; a: string | null; b: string | null; c: string | null; d: number; e: string; g: string; h: Uint8Array; i: Uint8Array }[]>();
      // @ts-expect-error: total() takes numbers
      fn.total(T.name);
      // @ts-expect-error: string_agg() takes a separator
      fn.stringAgg(T.name);
      // @ts-expect-error: the aggregate orders by a table missing from FROM
      createDbx(app).select(fn.groupConcat(T.name, { orderBy: [OTHER.name.asc()] }).as("a")).from(T).fetch();
    };
    void check;
  });

  it("type them as window functions [cov:fn.group_concat/1.window] [cov:fn.group_concat/2.window] [cov:fn.string_agg/2.window] [cov:fn.total/1.window] [cov:fn.json_group_array/1.window] [cov:fn.json_group_object/2.window] [cov:fn.jsonb_group_array/1.window] [cov:fn.jsonb_group_object/2.window]", () => {
    const check = () => {
      const w = windowSpec().orderBy(T.name.asc());
      const rows = createDbx(app)
        .select(
          fn.groupConcat(T.name).over(w).as("a"),
          fn.groupConcat(T.name, "-").over(w).as("b"),
          fn.stringAgg(T.name, "+").over(w).as("c"),
          fn.total(T.score).over(w).as("d"),
          fn.jsonGroupArray(T.score).over(w).as("e"),
          fn.jsonGroupObject(T.name, T.score).over(w).as("g"),
          fn.jsonbGroupArray(T.score).over(w).as("h"),
          fn.jsonbGroupObject(T.name, T.score).over(w).as("i"),
        )
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ a: string | null; b: string | null; c: string | null; d: number; e: string; g: string; h: Uint8Array; i: Uint8Array }[]>();
      // @ts-expect-error: a window aggregate is no WHERE operand
      createDbx(app).select(T.name).from(T).where(fn.total(T.score).over(w).gt(1)).fetch();
    };
    void check;
  });
});
