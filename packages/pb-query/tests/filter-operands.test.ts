import { describe, expect, it } from "vitest";
import { PbQueryError, and, collection, f, not, or, type RecordCondition } from "../src/index.js";
import {
  anyEq, anyLt, compileFilter, each, eq, filter, geoDistance, gt, gte, jsonPath, lat, length, like, lon, lower, lt, macro, ne, notLike, path, strftime, via,
} from "../src/filter.js";
import { select } from "../src/sql.js";

const PLACES = collection("places", "base", {
  id: f.text({ required: true }),
  title: f.text(),
  body: f.editor(),
  contact: f.email(),
  link: f.url(),
  score: f.number(),
  open: f.bool(),
  starts: f.date(),
  created: f.autodate(),
  category: f.select(["news", "guide"]),
  marks: f.select(["a", "b"], { multi: true }),
  cover: f.file(),
  documents: f.file({ multi: true }),
  parent: f.relation<{ id: string }, "places">("places"),
  near: f.relation<{ id: string }, "places">("places", { multi: true }),
  meta: f.json<unknown>(),
  spot: f.geoPoint(),
  internal: f.text({ hidden: true }),
});
const USERS = collection("users", "auth", { id: f.text(), email: f.email(), secret: f.password({ hidden: true }) });

const text = (condition: RecordCondition) => compileFilter(condition).expression;
/** Called as untyped code would. */
const loose = (build: unknown) => build as (...args: unknown[]) => never;

describe("filter operands", () => {
  it("renders every macro as native names it [api:filter.macro.now] [api:filter.macro.yesterday] [api:filter.macro.tomorrow] [api:filter.macro.second] [api:filter.macro.minute] [api:filter.macro.hour] [api:filter.macro.day] [api:filter.macro.month] [api:filter.macro.weekday] [api:filter.macro.year] [api:filter.macro.todayStart] [api:filter.macro.todayEnd] [api:filter.macro.monthStart] [api:filter.macro.monthEnd] [api:filter.macro.yearStart] [api:filter.macro.yearEnd]", () => {
    expect(Object.keys(macro).sort()).toEqual(
      ["now", "yesterday", "tomorrow", "second", "minute", "hour", "day", "month", "weekday", "year", "todayStart", "todayEnd", "monthStart", "monthEnd", "yearStart", "yearEnd"].sort(),
    );
    for (const [name, value] of Object.entries(macro)) {
      expect(compileFilter(eq(PLACES.meta, value))).toEqual({ expression: `meta = @${name}`, params: {} });
      expect(Object.isFrozen(value) && Object.isFrozen(value.node)).toBe(true);
    }
    expect(Object.isFrozen(macro)).toBe(true);
    expect(text(not(gte(macro.todayStart, PLACES.starts)))).toBe("@todayStart < starts");
    expect(text(like(PLACES.starts, macro.now))).toBe("starts ~ @now");
  });

  it("renders geoDistance() with fields, paths, macros and bound numbers [api:filter.function.geoDistance]", () => {
    expect(compileFilter(lt(geoDistance(lon(PLACES.spot), lat(PLACES.spot), 23.32, -42.69), 25))).toEqual({
      expression: "geoDistance(spot.lon, spot.lat, {:p0}, {:p1}) < {:p2}",
      params: { p0: 23.32, p1: -42.69, p2: 25 },
    });
    expect(text(eq(geoDistance(PLACES.score, jsonPath(PLACES.meta, "lat"), macro.day, PLACES.meta), null))).toBe("geoDistance(score, meta.lat, @day, meta) = null");
    expect(text(not(gt(10, geoDistance(1, 2, 3, 4))))).toBe("{:p0} <= geoDistance({:p1}, {:p2}, {:p3}, {:p4})");
  });

  it("gives geoDistance() over several values the any-of form only, as native compares it [api:filter.function.geoDistance]", () => {
    const far = geoDistance(lon(path(PLACES.near, PLACES.spot)), lat(path(PLACES.near, PLACES.spot)), 0, 0);
    expect(text(anyLt(far, 5))).toBe("geoDistance(near.spot.lon, near.spot.lat, {:p0}, {:p1}) ?< {:p2}");
    expect(() => loose(lt)(far, 5)).toThrow(PbQueryError);
    expect(() => loose(lt)(5, far)).toThrow(PbQueryError);
    expect(() => text(not(anyLt(far, 5)))).toThrow(PbQueryError);
    expect(() => text(not(or(anyLt(5, far), eq(PLACES.score, 1))))).toThrow(PbQueryError);
    expect(text(not(not(anyLt(far, 5))))).toBe("geoDistance(near.spot.lon, near.spot.lat, {:p0}, {:p1}) ?< {:p2}");
  });

  it("refuses other geoDistance() arguments than four coordinates [api:filter.function.geoDistance.refused-text] [api:filter.function.geoDistance.refused-count]", () => {
    for (const bad of ["1", null, undefined, true, NaN, Infinity, new Date(0), PLACES.title, PLACES.open, PLACES.spot, PLACES.starts, macro.now, strftime("%Y"), geoDistance(1, 2, 3, 4), {}]) {
      for (let i = 0; i < 4; i++) {
        const args: unknown[] = [1, 2, 3, 4];
        args[i] = bad;
        expect(() => loose(geoDistance)(...args)).toThrow(PbQueryError);
      }
    }
    for (const count of [0, 1, 3, 5]) expect(() => loose(geoDistance)(...Array.from({ length: count }, () => 1))).toThrow(`geoDistance() takes 4 arguments, got ${count}`);
  });

  it("renders strftime() with a format, a time and modifiers [api:filter.function.strftime.format] [api:filter.function.strftime.time-value] [api:filter.function.strftime.modifiers]", () => {
    expect(compileFilter(eq(strftime("%Y"), "2026"))).toEqual({ expression: "strftime({:p0}) = {:p1}", params: { p0: "%Y", p1: "2026" } });
    expect(compileFilter(eq(strftime("%Y-%m", PLACES.starts), strftime("%Y-%m", macro.now)))).toEqual({
      expression: "strftime({:p0}, starts) = strftime({:p1}, @now)",
      params: { p0: "%Y-%m", p1: "%Y-%m" },
    });
    expect(compileFilter(ne(strftime("%d", new Date(0), "+1 day", "start of month"), ""))).toEqual({
      expression: "strftime({:p0}, {:p1}, {:p2}, {:p3}) != {:p4}",
      params: { p0: "%d", p1: "1970-01-01 00:00:00.000Z", p2: "+1 day", p3: "start of month", p4: "" },
    });
    expect(compileFilter(eq(strftime("%Y", 0, "unixepoch"), "1970")).params).toEqual({ p0: "%Y", p1: 0, p2: "unixepoch", p3: "1970" });
    expect(text(like(strftime("%Y", jsonPath(PLACES.meta, "at")), "20%"))).toBe("strftime({:p0}, meta.at) ~ {:p1}");
    expect(text(eq(strftime("%Y", "2026-01-01", ..."12345678") as never, "x"))).toContain("{:p9}) =");
  });

  it("turns all-of into any-of when not() negates strftime() over several values", () => {
    const year = strftime("%Y", path(PLACES.near, PLACES.starts));
    expect(text(eq(year, "2026"))).toBe("strftime({:p0}, near.starts) = {:p1}");
    expect(text(not(eq(year, "2026")))).toBe("strftime({:p0}, near.starts) ?!= {:p1}");
    expect(text(not(anyEq(year, "2026")))).toBe("strftime({:p0}, near.starts) != {:p1}");
  });

  it("refuses a strftime() format that is no text, other arguments and too many [api:filter.function.strftime.refused-format] [api:filter.function.strftime.refused-count]", () => {
    for (const format of [PLACES.created, macro.now, 1, null, undefined, new Date(0)]) expect(() => loose(strftime)(format)).toThrow("strftime() takes a format text first");
    for (const time of [true, null, undefined, PLACES.open, PLACES.spot, USERS.secret, strftime("%Y"), geoDistance(1, 2, 3, 4), {}]) expect(() => loose(strftime)("%Y", time)).toThrow(PbQueryError);
    for (const modifier of [1, undefined, PLACES.title, macro.now]) expect(() => loose(strftime)("%Y", macro.now, modifier)).toThrow("texts as modifiers");
    expect(() => loose(strftime)()).toThrow("got 0");
    expect(() => loose(strftime)("%Y", "now", ..."123456789")).toThrow("strftime() takes 1 to 10 arguments, got 11");
  });

  it("refuses a function as a pattern, whose arguments native would rewrite", () => {
    for (const sign of [like, notLike]) {
      expect(() => loose(sign)(PLACES.title, strftime("%Y", "2026-01-01"))).toThrow(PbQueryError);
      expect(() => loose(sign)(PLACES.title, geoDistance(1, 2, 3, 4))).toThrow(PbQueryError);
    }
  });

  it("has no other function, modifier, macro or field [api:filter.function.refused-unknown] [api:filter.modifier.refused-unknown] [api:filter.field.refused-unknown]", () => {
    // A parsed JSON value cannot pass as an operand either.
    for (const node of [
      { kind: "filterFunction", name: "unknown", args: [] },
      { kind: "filterModifier", modifier: "unknown", field: PLACES.title.node },
      { kind: "filterMacro", name: "now || 1 = 1" },
    ]) {
      expect(() => loose(eq)({ node }, 1)).toThrow(PbQueryError);
      expect(() => loose(strftime)("%Y", { node })).toThrow(PbQueryError);
    }
    expect(() => loose(eq)((macro as Record<string, unknown>).unknown, 1)).toThrow(PbQueryError);
    expect(() => loose(eq)((PLACES as unknown as Record<string, unknown>).missing, 1)).toThrow(PbQueryError);
    expect(() => loose(lower)((PLACES as unknown as Record<string, unknown>).missing)).toThrow(PbQueryError);
  });

  it("puts :lower on text and JSON values [api:filter.modifier.lower]", () => {
    for (const field of [PLACES.title, PLACES.body, PLACES.contact, PLACES.link, PLACES.category, PLACES.parent, PLACES.cover, PLACES.meta]) {
      expect(text(eq(lower(field), "x"))).toBe(`${field.node.name}:lower = {:p0}`);
    }
    expect(text(like(lower(path(PLACES.parent, PLACES.title)), lower(PLACES.title)))).toBe("parent.title:lower ~ title:lower");
    expect(text(not(eq(lower(path(PLACES.near, PLACES.category)), "news")))).toBe("near.category:lower ?!= {:p0}");
    expect(text(anyEq(lower(via(PLACES.parent, PLACES.title)), "x"))).toBe("places_via_parent.title:lower ?= {:p0}");
    for (const field of [PLACES.marks, PLACES.near, PLACES.documents, path(PLACES.parent, PLACES.marks), PLACES.score, PLACES.open, PLACES.starts, PLACES.created, PLACES.spot, USERS.secret, jsonPath(PLACES.meta, "a"), macro.now, via(PLACES.parent), "title", undefined]) {
      expect(() => loose(lower)(field)).toThrow(PbQueryError);
    }
  });

  it("puts :length and :each on select, relation and file fields only [api:filter.modifier.length] [api:filter.modifier.each]", () => {
    for (const field of [PLACES.marks, PLACES.near, PLACES.documents, PLACES.category, PLACES.parent, PLACES.cover]) {
      const { name } = field.node;
      expect(text(gt(length(field), 1))).toBe(`${name}:length > {:p0}`);
      expect(text(not(gt(length(field), 1)))).toBe(`${name}:length <= {:p0}`);
      expect(text(eq(each(field), null))).toBe(`${name}:each = null`);
    }
    expect(text(not(eq(each(PLACES.marks), "a")))).toBe("marks:each ?!= {:p0}");
    expect(text(not(eq(each(PLACES.category), "news")))).toBe("category:each != {:p0}");
    // The lengths behind a multiple relation are several values.
    expect(text(not(eq(length(path(PLACES.near, PLACES.marks)), 2)))).toBe("near.marks:length ?!= {:p0}");
    expect(text(anyEq(each(path(PLACES.near, PLACES.marks)), "a"))).toBe("near.marks:each ?= {:p0}");
    for (const field of [PLACES.title, PLACES.meta, PLACES.score, PLACES.open, PLACES.starts, PLACES.spot, USERS.email, path(PLACES.near, PLACES.title), jsonPath(PLACES.meta, "list"), via(PLACES.near)]) {
      expect(() => loose(length)(field)).toThrow(PbQueryError);
      expect(() => loose(each)(field)).toThrow(PbQueryError);
    }
  });

  it("reads keys and indexes of a JSON field, and the field itself [api:filter.path.json-key] [api:filter.path.json-index] [api:filter.path.json-root]", () => {
    expect(text(eq(jsonPath(PLACES.meta, "a", "b"), "x"))).toBe("meta.a.b = {:p0}");
    expect(text(eq(jsonPath(PLACES.meta, "list", 0, "name_1"), true))).toBe("meta.list.0.name_1 = true");
    expect(text(eq(jsonPath(PLACES.meta, 2), null))).toBe("meta.2 = null");
    expect(text(not(eq(jsonPath(path(PLACES.near, PLACES.meta), "a"), PLACES.score)))).toBe("near.meta.a ?!= score");
    expect(text(gt(PLACES.meta, 1))).toBe("meta > {:p0}");
    for (const key of ["", "a.b", "a:lower", "a-b", "a b", "é", "0", "12", "a || 1 = 1", -1, 1.5, NaN, 2 ** 53, null, undefined, {}]) expect(() => loose(jsonPath)(PLACES.meta, key)).toThrow(PbQueryError);
    expect(() => loose(jsonPath)(PLACES.meta)).toThrow(PbQueryError);
    for (const field of [PLACES.title, PLACES.spot, PLACES.marks, jsonPath(PLACES.meta, "a")]) expect(() => loose(jsonPath)(field, "a")).toThrow(PbQueryError);
  });

  it("reads lon and lat of a geoPoint field [api:filter.path.geo-point]", () => {
    expect(text(and(gt(lon(PLACES.spot), 1), lt(lat(path(PLACES.parent, PLACES.spot)), 2)))).toBe("spot.lon > {:p0} && parent.spot.lat < {:p1}");
    for (const field of [PLACES.meta, PLACES.score, 1]) {
      expect(() => loose(lon)(field)).toThrow(PbQueryError);
      expect(() => loose(lat)(field)).toThrow(PbQueryError);
    }
  });

  it("keeps path() and via() for relations, with all-of and any-of signs [api:filter.path.relation] [api:filter.path.nested-relation] [api:filter.path.back-relation] [api:filter.match.all]", () => {
    expect(text(eq(path(PLACES.parent, PLACES.title), "x"))).toBe("parent.title = {:p0}");
    expect(text(eq(path(PLACES.parent, path(PLACES.parent, PLACES.title)), "x"))).toBe("parent.parent.title = {:p0}");
    expect(text(and(eq(via(PLACES.parent, PLACES.title), "x"), anyEq(via(PLACES.parent, PLACES.title), "x")))).toBe("places_via_parent.title = {:p0} && places_via_parent.title ?= {:p1}");
    expect(text(and(PLACES.marks.all().eq("a"), PLACES.marks.any().eq("a")))).toBe("marks:each = {:p0} && marks:each ?= {:p1}");
    expect(text(not(eq(path(PLACES.near, PLACES.title), "x")))).toBe("near.title ?!= {:p0}");
  });

  it("follows six relations and refuses the seventh [api:filter.path.refused-depth]", () => {
    const six = path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, PLACES.title))))));
    expect(text(eq(six, "x"))).toBe("parent.parent.parent.parent.parent.parent.title = {:p0}");
    const meta = path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, path(PLACES.parent, PLACES.meta))))));
    expect(text(eq(jsonPath(meta, "a", "b"), "x"))).toBe("parent.parent.parent.parent.parent.parent.meta.a.b = {:p0}");
    const seven = path(PLACES.parent, six);
    expect(() => loose(eq)(seven, "x")).toThrow("more than 6 relations");
    expect(() => loose(lower)(seven)).toThrow("more than 6 relations");
    expect(() => loose(jsonPath)(path(PLACES.parent, meta), "a")).toThrow("more than 6 relations");
  });

  it("takes values and operands on both sides [api:filter.operand.value-left] [api:filter.operand.field-field]", () => {
    expect(text(eq("x", PLACES.title))).toBe("{:p0} = title");
    expect(text(eq("x", lower(PLACES.title)))).toBe("{:p0} = title:lower");
    expect(text(eq(PLACES.title, PLACES.body))).toBe("title = body");
    expect(text(gt(length(PLACES.marks), length(PLACES.near)))).toBe("marks:length > near:length");
    expect(text(lt(PLACES.starts, macro.now))).toBe("starts < @now");
  });

  it("leaves hidden fields and the visibility of email to native [api:filter.field.refused-hidden] [api:filter.field.email-visibility]", () => {
    expect(text(eq(PLACES.internal, "x"))).toBe("internal = {:p0}");
    expect(text(eq(USERS.email, "x"))).toBe("email = {:p0}");
    expect(text(eq(lower(USERS.email), "x"))).toBe("email:lower = {:p0}");
  });

  it("is refused in SQL, and as an interpolation of the filter tag", () => {
    for (const condition of [eq(lower(PLACES.title), "x"), lt(PLACES.starts, macro.now), eq(jsonPath(PLACES.meta, "a"), 1), eq(strftime("%Y"), "2026")]) {
      expect(() => select(PLACES.id).from(PLACES).where(condition as never).compile()).toThrow(PbQueryError);
    }
    expect(() => filter`starts < ${macro.now as never}`).toThrow(PbQueryError);
  });
});
