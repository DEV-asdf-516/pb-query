import { describe, expectTypeOf, it } from "vitest";
import { collection, f, not, type RecordCondition } from "../src/index.js";
import type { ReadOf } from "../src/sdk.js";
import { anyEq, anyLt, each, eq, geoDistance, gt, jsonPath, lat, length, like, lon, lower, lt, macro, ne, path, recordQuery, strftime, via } from "../src/filter.js";
import { fn, select } from "../src/sql.js";

const PLACES = collection("places", "base", {
  id: f.text({ required: true }),
  title: f.text(),
  body: f.editor(),
  score: f.number(),
  open: f.bool(),
  starts: f.date(),
  category: f.select(["news", "guide"]),
  marks: f.select(["a", "b"], { multi: true }),
  documents: f.file({ multi: true }),
  parent: f.relation<{ id: string }, "places">("places"),
  near: f.relation<{ id: string }, "places">("places", { multi: true }),
  meta: f.json<unknown>(),
  typed: f.json<{ list: { name: string }[]; size?: { width: number }; tags: string[] } | null>(),
  spot: f.geoPoint(),
  internal: f.text({ hidden: true }),
});
const USERS = collection("users", "auth", { id: f.text(), email: f.email(), secret: f.password({ hidden: true }), place: f.relation<{ id: string }, "places">("places") });
type Places = RecordCondition<"places">;

describe("filter operand types", () => {
  it("compare an optional single select with the empty value it reads, and a required one only with its choices", () => {
    const REQUIRED = collection("kinds", "base", { id: f.text(), kind: f.select(["a", "b"], { required: true }) });
    const check = (row: ReadOf<typeof PLACES>) => {
      expectTypeOf(eq(PLACES.category, "")).toEqualTypeOf<Places>();
      expectTypeOf(eq(PLACES.category, row.category)).toEqualTypeOf<Places>();
      expectTypeOf(eq(REQUIRED.kind, "a")).toEqualTypeOf<RecordCondition<"kinds">>();
      // @ts-expect-error: a required select is never empty
      eq(REQUIRED.kind, "");
      // @ts-expect-error: no choice of the select
      eq(PLACES.category, "other");
    };
    void check;
  });

  it("compare date macros like dates [api:filter.macro.now] [api:filter.macro.yesterday] [api:filter.macro.tomorrow] [api:filter.macro.todayStart] [api:filter.macro.todayEnd] [api:filter.macro.monthStart] [api:filter.macro.monthEnd] [api:filter.macro.yearStart] [api:filter.macro.yearEnd]", () => {
    for (const date of [macro.now, macro.yesterday, macro.tomorrow, macro.todayStart, macro.todayEnd, macro.monthStart, macro.monthEnd, macro.yearStart, macro.yearEnd]) {
      expectTypeOf(lt(PLACES.starts, date)).toEqualTypeOf<Places>();
      expectTypeOf(gt(date, PLACES.starts)).toEqualTypeOf<Places>();
      expectTypeOf(gt(date, new Date(0))).toEqualTypeOf<RecordCondition<never>>();
      const check = () => {
        // @ts-expect-error: a date is no number
        lt(PLACES.score, date);
        // @ts-expect-error: a number is no date
        gt(date, 1);
      };
      void check;
    }
  });

  it("compare the other macros like numbers [api:filter.macro.second] [api:filter.macro.minute] [api:filter.macro.hour] [api:filter.macro.day] [api:filter.macro.month] [api:filter.macro.weekday] [api:filter.macro.year]", () => {
    for (const number of [macro.second, macro.minute, macro.hour, macro.day, macro.month, macro.weekday, macro.year]) {
      expectTypeOf(eq(PLACES.score, number)).toEqualTypeOf<Places>();
      expectTypeOf(lt(number, 5)).toEqualTypeOf<RecordCondition<never>>();
      const check = () => {
        // @ts-expect-error: a number is no date
        lt(PLACES.starts, number);
        // @ts-expect-error: strftime() gives text, which never equals a number
        eq(strftime("%Y"), number);
      };
      void check;
    }
  });

  it("take four coordinates for geoDistance() [api:filter.function.geoDistance] [api:filter.function.geoDistance.refused-text] [api:filter.function.geoDistance.refused-count]", () => {
    expectTypeOf(lt(geoDistance(lon(PLACES.spot), lat(PLACES.spot), 1, 2), 5)).toEqualTypeOf<Places>();
    expectTypeOf(lt(geoDistance(1, 2, 3, 4), 5)).toEqualTypeOf<RecordCondition<never>>();
    expectTypeOf(lt(geoDistance(PLACES.score, PLACES.meta, jsonPath(PLACES.meta, "lon"), macro.day), PLACES.score)).toEqualTypeOf<Places>();
    const far = geoDistance(lon(path(PLACES.near, PLACES.spot)), lat(path(PLACES.near, PLACES.spot)), 1, 2);
    expectTypeOf(anyLt(far, 5)).toEqualTypeOf<Places>();
    const scores = geoDistance(1, 2, path(PLACES.near, PLACES.score), 3);
    expectTypeOf(anyLt(scores, 5)).toEqualTypeOf<Places>();
    expectTypeOf(lt(geoDistance(1, 2, path(PLACES.parent, PLACES.score), PLACES.score), 5)).toEqualTypeOf<Places>();
    const check = () => {
      // @ts-expect-error: text is no coordinate
      geoDistance("1", 2, 3, 4);
      // @ts-expect-error: a text field is no coordinate
      geoDistance(PLACES.title, 2, 3, 4);
      // @ts-expect-error: a date macro is no coordinate
      geoDistance(1, 2, 3, macro.now);
      // @ts-expect-error: the point itself is no coordinate
      geoDistance(PLACES.spot, 2, 3, 4);
      // @ts-expect-error: functions cannot be nested
      geoDistance(geoDistance(1, 2, 3, 4), 2, 3, 4);
      // @ts-expect-error: three arguments
      geoDistance(1, 2, 3);
      // @ts-expect-error: five arguments
      geoDistance(1, 2, 3, 4, 5);
      // @ts-expect-error: a distance is a number
      lt(geoDistance(1, 2, 3, 4), "5");
      // @ts-expect-error: several distances compare as any-of only
      lt(far, 5);
      // @ts-expect-error: a number behind a multiple relation has several values
      lt(scores, 5);
      // @ts-expect-error: also as the right side
      lt(5, scores);
      // @ts-expect-error: a number behind a back-relation has several values
      lt(geoDistance(via(PLACES.parent, PLACES.score), 2, 3, 4), 5);
      // @ts-expect-error: several distances compare as any-of only
      eq(5, far);
    };
    void check;
  });

  it("take a format, a time and text modifiers for strftime() [api:filter.function.strftime.format] [api:filter.function.strftime.time-value] [api:filter.function.strftime.modifiers] [api:filter.function.strftime.refused-format] [api:filter.function.strftime.refused-count]", () => {
    expectTypeOf(eq(strftime("%Y"), "2026")).toEqualTypeOf<RecordCondition<never>>();
    expectTypeOf(eq(strftime("%Y", PLACES.starts), strftime("%Y", macro.now))).toEqualTypeOf<Places>();
    expectTypeOf(eq(strftime("%Y", path(PLACES.near, PLACES.starts), "+1 day", "start of month"), PLACES.title)).toEqualTypeOf<Places>();
    expectTypeOf(like(strftime("%Y", jsonPath(PLACES.meta, "at")), "20%")).toEqualTypeOf<Places>();
    void [strftime("%Y", 0, "unixepoch"), strftime("%Y", new Date(0)), strftime("%Y", "now", "1", "2", "3", "4", "5", "6", "7", "8")];
    const check = () => {
      // @ts-expect-error: the format is text
      strftime(PLACES.starts);
      // @ts-expect-error: the format is required
      strftime();
      // @ts-expect-error: a boolean is no time
      strftime("%Y", PLACES.open);
      // @ts-expect-error: functions cannot be nested
      strftime("%Y", strftime("%Y"));
      // @ts-expect-error: modifiers are text
      strftime("%Y", macro.now, 1);
      // @ts-expect-error: modifiers are text, not fields
      strftime("%Y", macro.now, PLACES.title);
      // @ts-expect-error: more than ten arguments
      strftime("%Y", "now", "1", "2", "3", "4", "5", "6", "7", "8", "9");
      // @ts-expect-error: the result is text
      eq(strftime("%Y"), 2026);
      // @ts-expect-error: a function is no pattern
      like(PLACES.title, strftime("%Y"));
    };
    void check;
  });

  it("allow :lower on one text [api:filter.modifier.lower]", () => {
    expectTypeOf(eq(lower(PLACES.title), "x")).toEqualTypeOf<Places>();
    expectTypeOf(like(lower(PLACES.category), "new%")).toEqualTypeOf<Places>();
    expectTypeOf(eq(lower(PLACES.meta), lower(PLACES.body))).toEqualTypeOf<Places>();
    expectTypeOf(anyEq(lower(path(PLACES.near, PLACES.title)), "x")).toEqualTypeOf<Places>();
    const check = () => {
      // @ts-expect-error: a multiple field
      lower(PLACES.marks);
      // @ts-expect-error: a number
      lower(PLACES.score);
      // @ts-expect-error: a boolean
      lower(PLACES.open);
      // @ts-expect-error: a date
      lower(PLACES.starts);
      // @ts-expect-error: a point
      lower(PLACES.spot);
      // @ts-expect-error: a password
      lower(USERS.secret);
      // @ts-expect-error: PocketBase reads a modifier behind a JSON path as part of the key
      lower(jsonPath(PLACES.meta, "a"));
      // @ts-expect-error: a back-relation without a field
      lower(via(PLACES.parent));
      // @ts-expect-error: the lower text is text
      eq(lower(PLACES.title), 1);
    };
    void check;
  });

  it("allow :length and :each on select, relation and file fields [api:filter.modifier.length] [api:filter.modifier.each] [api:filter.modifier.refused-unknown]", () => {
    expectTypeOf(gt(length(PLACES.marks), 1)).toEqualTypeOf<Places>();
    expectTypeOf(eq(length(PLACES.parent), PLACES.score)).toEqualTypeOf<Places>();
    expectTypeOf(eq(length(path(PLACES.parent, PLACES.documents)), 0)).toEqualTypeOf<Places>();
    expectTypeOf(eq(each(PLACES.marks), "a")).toEqualTypeOf<Places>();
    expectTypeOf(anyEq(each(path(PLACES.near, PLACES.marks)), "a")).toEqualTypeOf<Places>();
    const check = () => {
      // @ts-expect-error: PocketBase ignores :length on text
      length(PLACES.title);
      // @ts-expect-error: PocketBase ignores :length on JSON
      length(PLACES.meta);
      // @ts-expect-error: PocketBase ignores :each on JSON
      each(PLACES.meta);
      // @ts-expect-error: PocketBase ignores :each on numbers
      each(PLACES.score);
      // @ts-expect-error: PocketBase ignores :length on text behind a multiple relation
      length(path(PLACES.near, PLACES.title));
      // @ts-expect-error: a length is a number
      eq(length(PLACES.marks), "1");
      // @ts-expect-error: not one of the select's values
      eq(each(PLACES.marks), "c");
      // @ts-expect-error: no such modifier
      void PLACES.title.unknown;
    };
    void check;
  });

  it("know the keys of a typed JSON field and take any key of an untyped one [api:filter.path.json-key] [api:filter.path.json-index] [api:filter.path.json-root]", () => {
    expectTypeOf(eq(jsonPath(PLACES.meta, "a", 0, "b"), "x")).toEqualTypeOf<Places>();
    expectTypeOf(gt(jsonPath(PLACES.meta, "a"), PLACES.score)).toEqualTypeOf<Places>();
    expectTypeOf(eq(jsonPath(PLACES.typed, "list", 0, "name"), "x")).toEqualTypeOf<Places>();
    expectTypeOf(eq(jsonPath(PLACES.typed, "size", "width"), 1)).toEqualTypeOf<Places>();
    expectTypeOf(anyEq(jsonPath(path(PLACES.near, PLACES.typed), "tags", 1), null)).toEqualTypeOf<Places>();
    expectTypeOf(eq(PLACES.meta, true)).toEqualTypeOf<Places>();
    expectTypeOf(ne(PLACES.meta, null)).toEqualTypeOf<Places>();
    const check = () => {
      // @ts-expect-error: no such key
      jsonPath(PLACES.typed, "lists");
      // @ts-expect-error: no such key in an element
      jsonPath(PLACES.typed, "list", 0, "title");
      // @ts-expect-error: an array takes an index
      jsonPath(PLACES.typed, "list", "name");
      // @ts-expect-error: a key or an index is required
      jsonPath(PLACES.meta);
      // @ts-expect-error: not a JSON field
      jsonPath(PLACES.title, "a");
      // @ts-expect-error: lon() and lat() read a point
      jsonPath(PLACES.spot, "lon");
    };
    void check;
  });

  it("read lon and lat of geoPoint fields as numbers [api:filter.path.geo-point]", () => {
    expectTypeOf(gt(lon(PLACES.spot), 1)).toEqualTypeOf<Places>();
    expectTypeOf(eq(lat(path(USERS.place, PLACES.spot)), PLACES.score)).toEqualTypeOf<RecordCondition<"users" | "places">>();
    const check = () => {
      // @ts-expect-error: not a point
      lon(PLACES.meta);
      // @ts-expect-error: not a point
      lat(PLACES.score);
      // @ts-expect-error: a latitude is a number
      eq(lat(PLACES.spot), "1");
    };
    void check;
  });

  it("belong to the collection their relation starts from, up to six relations [api:filter.path.relation] [api:filter.path.nested-relation] [api:filter.path.back-relation] [api:filter.path.refused-depth] [api:filter.match.all]", () => {
    expectTypeOf(eq(path(USERS.place, PLACES.title), "x")).toEqualTypeOf<RecordCondition<"users">>();
    expectTypeOf(eq(path(USERS.place, path(PLACES.parent, PLACES.title)), "x")).toEqualTypeOf<RecordCondition<"users">>();
    expectTypeOf(eq(via(USERS.place, USERS.email), "x")).toEqualTypeOf<Places>();
    expectTypeOf(PLACES.marks.all().eq("a")).toEqualTypeOf<Places>();
    const six = path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, PLACES.title))))));
    expectTypeOf(eq(six, "x")).toEqualTypeOf<Places>();
    expectTypeOf(eq(lower(six), "x")).toEqualTypeOf<Places>();
    const check = () => {
      const seven = path(PLACES.parent, six);
      // @ts-expect-error: seven relations
      eq(seven, "x");
      // @ts-expect-error: seven relations
      lower(seven);
      // @ts-expect-error: no single value
      eq(via(PLACES.parent), "x");
      // @ts-expect-error: a field of another collection than the relation's target
      path(USERS.place, USERS.email);
    };
    void check;
  });

  it("stay on both sides in their query and out of SQL [api:filter.operand.value-left] [api:filter.operand.field-field]", () => {
    expectTypeOf(eq("x", lower(PLACES.title))).toEqualTypeOf<Places>();
    expectTypeOf(eq(1, length(PLACES.marks))).toEqualTypeOf<Places>();
    expectTypeOf(eq(PLACES.title, PLACES.body)).toEqualTypeOf<Places>();
    const check = () => {
      recordQuery().from(PLACES).where(not(lt(PLACES.starts, macro.now)));
      // @ts-expect-error: an operand of another collection
      recordQuery().from(USERS).where(eq(lower(PLACES.title), "x"));
      // @ts-expect-error: a filter operand in SQL
      select(PLACES.id).from(PLACES).where(eq(lower(PLACES.title), "x"));
      // @ts-expect-error: a filter operand in an SQL expression
      fn.lower(macro.now);
      // @ts-expect-error: a filter operand in a field method
      PLACES.title.eq(lower(PLACES.title));
    };
    void check;
  });

  it("have no unknown field, function or macro, and leave hidden fields to native [api:filter.field.refused-unknown] [api:filter.function.refused-unknown] [api:filter.field.refused-hidden] [api:filter.field.email-visibility]", () => {
    // A superuser can filter by a hidden field, so the type accepts it.
    expectTypeOf(eq(PLACES.internal, "x")).toEqualTypeOf<Places>();
    expectTypeOf(eq(USERS.email, "x")).toEqualTypeOf<RecordCondition<"users">>();
    const check = () => {
      // @ts-expect-error: no such field
      eq(PLACES.missing, 1);
      // @ts-expect-error: no such macro
      eq(macro.unknown, 1);
      // @ts-expect-error: an object is no operand
      eq({ node: { kind: "filterFunction", name: "unknown", args: [] } }, 1);
    };
    void check;
  });
});
