import { describe, expect, it } from "vitest";
import { PbQueryError, f, table } from "../src/index.js";
import { compileCondition, prepareCondition } from "../src/compiler/sql.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { fn, param, select, type AliasedExpr } from "../src/sql.js";

type Model = Record<string, unknown>;

const T = table("sf_items", { name: f.text(), note: f.text(), score: f.number(), flag: f.bool() });
const N = "[[sf_items.name]]";
const O = "[[sf_items.note]]";
const S = "[[sf_items.score]]";

/** The select of one aliased item over sf_items. */
const one = (item: AliasedExpr) => (select(item).from(T) as unknown as { compile(): { sql: string; params: Record<string, unknown> } }).compile();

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

describe("scalar functions: the 0.5.0 members", () => {
  it("compile lower, upper, trim, length, substr, replace, abs, round, coalesce and nullif as before [cov:fn.lower/1] [cov:fn.upper/1] [cov:fn.trim/1] [cov:fn.length/1] [cov:fn.substr/2] [cov:fn.substr/3] [cov:fn.replace/3] [cov:fn.abs/1] [cov:fn.round/1] [cov:fn.round/2] [cov:fn.coalesce/-4] [cov:fn.nullif/2]", () => {
    const query = select(
      fn.lower(T.name).as("a"),
      fn.upper(T.name).as("b"),
      fn.trim(T.name).as("c"),
      fn.length(T.name).as("d"),
      fn.substr(T.name, 2).as("e"),
      fn.substr(T.name, 2, 3).as("g"),
      fn.replace(T.name, "a", "b").as("h"),
      fn.abs(T.score).as("i"),
      fn.round(T.score).as("j"),
      fn.round(T.score, 1).as("k"),
      fn.coalesce(T.note, T.name, "x").as("l"),
      fn.nullif(T.name, "x").as("m"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql:
        `SELECT LOWER(${N}) AS [[a]], UPPER(${N}) AS [[b]], TRIM(${N}) AS [[c]], LENGTH(${N}) AS [[d]], SUBSTR(${N}, {:p0}) AS [[e]], ` +
        `SUBSTR(${N}, {:p1}, {:p2}) AS [[g]], REPLACE(${N}, {:p3}, {:p4}) AS [[h]], ABS(${S}) AS [[i]], ROUND(${S}) AS [[j]], ROUND(${S}, {:p5}) AS [[k]], ` +
        `COALESCE(${O}, ${N}, {:p6}) AS [[l]], NULLIF(${N}, {:p7}) AS [[m]] FROM {{sf_items}}`,
      params: { p0: 2, p1: 2, p2: 3, p3: "a", p4: "b", p5: 1, p6: "x", p7: "x" },
    });
  });
});

describe("scalar functions: text", () => {
  it("compile the trim, substring and search forms per argument count [cov:fn.trim/2] [cov:fn.ltrim/1] [cov:fn.ltrim/2] [cov:fn.rtrim/1] [cov:fn.rtrim/2] [cov:fn.substring/2] [cov:fn.substring/3] [cov:fn.instr/2]", () => {
    const query = select(
      fn.trim(T.name, "x").as("a"),
      fn.ltrim(T.name).as("b"),
      fn.ltrim(T.name, "x").as("c"),
      fn.rtrim(T.name).as("d"),
      fn.rtrim(T.name, "x").as("e"),
      fn.substring(T.name, 2).as("g"),
      fn.substring(T.name, T.score, 2).as("h"),
      fn.instr(T.name, "b").as("i"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql:
        `SELECT TRIM(${N}, {:p0}) AS [[a]], LTRIM(${N}) AS [[b]], LTRIM(${N}, {:p1}) AS [[c]], RTRIM(${N}) AS [[d]], RTRIM(${N}, {:p2}) AS [[e]], ` +
        `SUBSTRING(${N}, {:p3}) AS [[g]], SUBSTRING(${N}, ${S}, {:p4}) AS [[h]], INSTR(${N}, {:p5}) AS [[i]] FROM {{sf_items}}`,
      params: { p0: "x", p1: "x", p2: "x", p3: 2, p4: 2, p5: "b" },
    });
  });

  it("compile char, concat, concat_ws and the character functions [cov:fn.char/-1] [cov:fn.concat/-3] [cov:fn.concat_ws/-4] [cov:fn.unicode/1] [cov:fn.unistr/1] [cov:fn.unistr_quote/1] [cov:fn.soundex/1] [cov:fn.octet_length/1]", () => {
    const query = select(
      fn.char().as("a"),
      fn.char(72, T.score).as("b"),
      fn.concat(T.name).as("c"),
      fn.concat(T.name, 1, T.note).as("d"),
      fn.concatWs(",", T.name, T.note).as("e"),
      fn.unicode(T.name).as("g"),
      fn.unistr(T.name).as("h"),
      fn.unistrQuote(T.name).as("i"),
      fn.soundex(T.name).as("j"),
      fn.octetLength(T.name).as("k"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql:
        `SELECT CHAR() AS [[a]], CHAR({:p0}, ${S}) AS [[b]], CONCAT(${N}) AS [[c]], CONCAT(${N}, {:p1}, ${O}) AS [[d]], CONCAT_WS({:p2}, ${N}, ${O}) AS [[e]], ` +
        `UNICODE(${N}) AS [[g]], UNISTR(${N}) AS [[h]], UNISTR_QUOTE(${N}) AS [[i]], SOUNDEX(${N}) AS [[j]], OCTET_LENGTH(${N}) AS [[k]] FROM {{sf_items}}`,
      params: { p0: 72, p1: 1, p2: "," },
    });
  });

  it("compile hex, unhex, quote and typeof, reading unhex() as a BLOB that keeps NULL [cov:fn.hex/1] [cov:fn.unhex/1] [cov:fn.unhex/2] [cov:fn.quote/1] [cov:fn.typeof/1]", () => {
    expect(one(fn.hex(T.name).as("v")).sql).toBe(`SELECT HEX(${N}) AS [[v]] FROM {{sf_items}}`);
    expect(one(fn.unhex(T.name).as("v")).sql).toBe(`SELECT CASE WHEN UNHEX(${N}) IS NULL THEN NULL ELSE hex(UNHEX(${N})) END AS [[v]] FROM {{sf_items}}`);
    expect(one(fn.unhex(T.name, "-").as("v"))).toEqual({
      sql: `SELECT CASE WHEN UNHEX(${N}, {:p0}) IS NULL THEN NULL ELSE hex(UNHEX(${N}, {:p0})) END AS [[v]] FROM {{sf_items}}`,
      params: { p0: "-" },
    });
    expect(one(fn.quote(T.score).as("v")).sql).toBe(`SELECT QUOTE(${S}) AS [[v]] FROM {{sf_items}}`);
    expect(one(fn.typeof(T.score).as("v")).sql).toBe(`SELECT TYPEOF(${S}) AS [[v]] FROM {{sf_items}}`);
  });

  it("compile glob() and like() in SQL argument order, pattern first [cov:fn.glob/2] [cov:fn.like/2] [cov:fn.like/3]", () => {
    const query = select(fn.glob("a*", T.name).as("a"), fn.like("a%", T.name).as("b"), fn.like("a!%", T.name, "!").as("c")).from(T);
    expect(query.compile()).toEqual({
      sql: `SELECT GLOB({:p0}, ${N}) AS [[a]], LIKE({:p1}, ${N}) AS [[b]], LIKE({:p2}, ${N}, {:p3}) AS [[c]] FROM {{sf_items}}`,
      params: { p0: "a*", p1: "a%", p2: "a!%", p3: "!" },
    });
  });
});

describe("scalar functions: format and printf", () => {
  it("compile format() and printf() with the format string and values bound [cov:fn.format/-1] [cov:fn.printf/-1]", () => {
    const query = select(fn.format("%d-%s", T.score, T.name).as("a"), fn.printf("%d", 1).as("b"), fn.format(T.name).as("c")).from(T);
    expect(query.compile()).toEqual({
      sql: `SELECT FORMAT({:p0}, ${S}, ${N}) AS [[a]], PRINTF({:p1}, {:p2}) AS [[b]], FORMAT(${N}) AS [[c]] FROM {{sf_items}}`,
      params: { p0: "%d-%s", p1: "%d", p2: 1 },
    });
  });

  it("bind every conversion, flag, width, precision and length of the format string unchanged [cov:fn.format/-1.conv-d] [cov:fn.format/-1.conv-i] [cov:fn.format/-1.conv-u] [cov:fn.format/-1.conv-f] [cov:fn.format/-1.conv-e] [cov:fn.format/-1.conv-upper-e] [cov:fn.format/-1.conv-g] [cov:fn.format/-1.conv-upper-g] [cov:fn.format/-1.conv-x] [cov:fn.format/-1.conv-upper-x] [cov:fn.format/-1.conv-o] [cov:fn.format/-1.conv-s] [cov:fn.format/-1.conv-z] [cov:fn.format/-1.conv-c] [cov:fn.format/-1.conv-p] [cov:fn.format/-1.conv-n] [cov:fn.format/-1.conv-q] [cov:fn.format/-1.conv-upper-q] [cov:fn.format/-1.conv-w] [cov:fn.format/-1.conv-j] [cov:fn.format/-1.conv-upper-j] [cov:fn.format/-1.conv-percent] [cov:fn.format/-1.flag-minus] [cov:fn.format/-1.flag-plus] [cov:fn.format/-1.flag-space] [cov:fn.format/-1.flag-zero] [cov:fn.format/-1.flag-hash] [cov:fn.format/-1.flag-comma] [cov:fn.format/-1.flag-bang] [cov:fn.format/-1.width] [cov:fn.format/-1.width-star] [cov:fn.format/-1.precision] [cov:fn.format/-1.precision-star] [cov:fn.format/-1.length]", () => {
    const query = select(fn.format("%-5d|%+d|% d|%05d|%#x|%,d|%!.3f|%5s|%.2f|%lld|%n%%", 1, 1, 1, 1, 255, 1234567, 1.5, "a", 1.234, 1).as("a"), fn.format("%*d|%.*f", 5, 1, 2, 1.234).as("b")).from(T);
    expect(query.compile()).toEqual({
      sql: "SELECT FORMAT({:p0}, {:p1}, {:p2}, {:p3}, {:p4}, {:p5}, {:p6}, {:p7}, {:p8}, {:p9}, {:p10}) AS [[a]], FORMAT({:p11}, {:p12}, {:p13}, {:p14}, {:p15}) AS [[b]] FROM {{sf_items}}",
      params: {
        p0: "%-5d|%+d|% d|%05d|%#x|%,d|%!.3f|%5s|%.2f|%lld|%n%%",
        p1: 1,
        p2: 1,
        p3: 1,
        p4: 1,
        p5: 255,
        p6: 1234567,
        p7: 1.5,
        p8: "a",
        p9: 1.234,
        p10: 1,
        p11: "%*d|%.*f",
        p12: 5,
        p13: 1,
        p14: 2,
        p15: 1.234,
      },
    });
    const conversions = select(fn.format("%d %i %u %f %e %E %g %G %x %X %o %s %z %c %p %q %Q %w %j %J", 1, 1, 1, 1.5, 1.5, 1.5, 1.5, 1.5, 255, 255, 8, "a", "a", "abc", 255, "it's", "it's", 'a"b', 'a"b', 'a"b').as("c")).from(T);
    expect(conversions.compile().params.p0).toBe("%d %i %u %f %e %E %g %G %x %X %o %s %z %c %p %q %Q %w %j %J");
    expect(Object.keys(conversions.compile().params)).toHaveLength(21);
  });
});

describe("scalar functions: conditional and planner hints", () => {
  it("compile if() and iif() with conditions at the even positions and an optional else value [cov:fn.if/-4] [cov:fn.if/-4.two-arg] [cov:fn.if/-4.multi-arg] [cov:fn.iif/-4] [cov:fn.iif/-4.two-arg] [cov:fn.iif/-4.multi-arg]", () => {
    const query = select(
      fn.if(T.score.gt(1), "y").as("a"),
      fn.if(T.score.gt(1), "y", "n").as("b"),
      fn.if(T.score.eq(1), "one", T.score.eq(2), T.name).as("c"),
      fn.iif(T.score.eq(1), "one", T.score.eq(2), "two", "other").as("d"),
      fn.iif(T.name.ne("a"), T.score).as("e"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql:
        `SELECT IF(${S} > {:p0}, {:p1}) AS [[a]], IF(${S} > {:p2}, {:p3}, {:p4}) AS [[b]], IF(${S} = {:p5}, {:p6}, ${S} = {:p7}, ${N}) AS [[c]], ` +
        `IIF(${S} = {:p8}, {:p9}, ${S} = {:p10}, {:p11}, {:p12}) AS [[d]], IIF(${N} <> {:p13}, ${S}) AS [[e]] FROM {{sf_items}}`,
      params: { p0: 1, p1: "y", p2: 1, p3: "y", p4: "n", p5: 1, p6: "one", p7: 2, p8: 1, p9: "one", p10: 2, p11: "two", p12: "other", p13: "a" },
    });
  });

  it("reject if() and iif() values of different kinds and a call without a value", () => {
    expect(() => fn.if(T.score.gt(1), "y", 1 as never)).toThrow(PbQueryError);
    expect(() => fn.iif(T.score.gt(1), T.score, T.score.eq(2), T.name as never)).toThrow(/values must all be NUMERIC values, got TEXT/);
    expect(() => (fn.if as unknown as (c: unknown) => unknown)(T.score.gt(1))).toThrow(PbQueryError);
  });

  it("compile ifnull, the multi-argument max and min and the planner hints [cov:fn.ifnull/2] [cov:fn.max/-3] [cov:fn.min/-3] [cov:fn.likely/1] [cov:fn.unlikely/1] [cov:fn.likelihood/2]", () => {
    const query = select(
      fn.ifnull(T.note, "x").as("a"),
      fn.max(T.score, 1).as("b"),
      fn.min(T.score, 1, 2).as("c"),
      fn.likely(T.flag).as("d"),
      fn.unlikely(T.flag).as("e"),
      fn.likelihood(T.flag, 0.25).as("g"),
      fn.likelihood(T.flag, 1).as("h"),
      fn.likelihood(T.flag, 0).as("i"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql:
        `SELECT IFNULL(${O}, {:p0}) AS [[a]], MAX(${S}, {:p1}) AS [[b]], MIN(${S}, {:p2}, {:p3}) AS [[c]], LIKELY([[sf_items.flag]]) AS [[d]], ` +
        "UNLIKELY([[sf_items.flag]]) AS [[e]], LIKELIHOOD([[sf_items.flag]], 0.25) AS [[g]], LIKELIHOOD([[sf_items.flag]], 1.0) AS [[h]], LIKELIHOOD([[sf_items.flag]], 0.0) AS [[i]] FROM {{sf_items}}",
      params: { p0: "x", p1: 1, p2: 1, p3: 2 },
    });
  });

  it.each([[-0.1], [1.5], [Number.NaN], ["0.5"]])("reject the likelihood() probability %s", (probability) => {
    expect(() => fn.likelihood(T.flag, probability as number)).toThrow(/probability between 0.0 and 1.0/);
  });
});

describe("scalar functions: math", () => {
  it("compile the math functions [cov:fn.acos/1] [cov:fn.acosh/1] [cov:fn.asin/1] [cov:fn.asinh/1] [cov:fn.atan/1] [cov:fn.atan2/2] [cov:fn.atanh/1] [cov:fn.ceil/1] [cov:fn.ceiling/1] [cov:fn.cos/1] [cov:fn.cosh/1] [cov:fn.degrees/1] [cov:fn.exp/1] [cov:fn.floor/1] [cov:fn.ln/1] [cov:fn.log/1] [cov:fn.log/2] [cov:fn.log10/1] [cov:fn.log2/1] [cov:fn.mod/2] [cov:fn.pi/0] [cov:fn.pow/2] [cov:fn.power/2] [cov:fn.radians/1] [cov:fn.sign/1] [cov:fn.sin/1] [cov:fn.sinh/1] [cov:fn.sqrt/1] [cov:fn.tan/1] [cov:fn.tanh/1] [cov:fn.trunc/1]", () => {
    const unary = {
      ACOS: fn.acos,
      ACOSH: fn.acosh,
      ASIN: fn.asin,
      ASINH: fn.asinh,
      ATAN: fn.atan,
      ATANH: fn.atanh,
      CEIL: fn.ceil,
      CEILING: fn.ceiling,
      COS: fn.cos,
      COSH: fn.cosh,
      DEGREES: fn.degrees,
      EXP: fn.exp,
      FLOOR: fn.floor,
      LN: fn.ln,
      LOG10: fn.log10,
      LOG2: fn.log2,
      RADIANS: fn.radians,
      SIGN: fn.sign,
      SIN: fn.sin,
      SINH: fn.sinh,
      SQRT: fn.sqrt,
      TAN: fn.tan,
      TANH: fn.tanh,
      TRUNC: fn.trunc,
    };
    for (const [name, build] of Object.entries(unary)) {
      expect(one(build(T.score).as("v")).sql).toBe(`SELECT ${name}(${S}) AS [[v]] FROM {{sf_items}}`);
    }
    const query = select(
      fn.atan2(T.score, 2).as("a"),
      fn.log(T.score).as("b"),
      fn.log(2, T.score).as("c"),
      fn.mod(T.score, 3).as("d"),
      fn.pi().as("e"),
      fn.pow(T.score, 2).as("g"),
      fn.power(2, T.score).as("h"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql: `SELECT ATAN2(${S}, {:p0}) AS [[a]], LOG(${S}) AS [[b]], LOG({:p1}, ${S}) AS [[c]], MOD(${S}, {:p2}) AS [[d]], PI() AS [[e]], POW(${S}, {:p3}) AS [[g]], POWER({:p4}, ${S}) AS [[h]] FROM {{sf_items}}`,
      params: { p0: 2, p1: 2, p2: 3, p3: 2, p4: 2 },
    });
  });
});

describe("scalar functions: miscellaneous", () => {
  it("compile random, randomblob and zeroblob, reading the blobs through hex() [cov:fn.random/0] [cov:fn.randomblob/1] [cov:fn.zeroblob/1]", () => {
    const query = select(fn.random().as("a"), fn.randomblob(4).as("b"), fn.zeroblob(T.score).as("c")).from(T);
    expect(query.compile()).toEqual({
      sql: `SELECT RANDOM() AS [[a]], hex(RANDOMBLOB({:p0})) AS [[b]], hex(ZEROBLOB(${S})) AS [[c]] FROM {{sf_items}}`,
      params: { p0: 4 },
    });
  });

  it("compile the connection and library functions [cov:fn.changes/0] [cov:fn.total_changes/0] [cov:fn.last_insert_rowid/0] [cov:fn.subtype/1] [cov:fn.sqlite_version/0] [cov:fn.sqlite_source_id/0] [cov:fn.sqlite_compileoption_get/1] [cov:fn.sqlite_compileoption_used/1] [cov:fn.sqlite_log/2] [cov:fn.sqlite_offset/1]", () => {
    const query = select(
      fn.changes().as("a"),
      fn.totalChanges().as("b"),
      fn.lastInsertRowid().as("c"),
      fn.subtype(T.name).as("d"),
      fn.sqliteVersion().as("e"),
      fn.sqliteSourceId().as("g"),
      fn.sqliteCompileoptionGet(0).as("h"),
      fn.sqliteCompileoptionUsed("ENABLE_FTS5").as("i"),
      fn.sqliteLog(0, "pb-query").as("j"),
      fn.sqliteOffset(T.name).as("k"),
    ).from(T);
    expect(query.compile()).toEqual({
      sql:
        `SELECT CHANGES() AS [[a]], TOTAL_CHANGES() AS [[b]], LAST_INSERT_ROWID() AS [[c]], SUBTYPE(${N}) AS [[d]], SQLITE_VERSION() AS [[e]], SQLITE_SOURCE_ID() AS [[g]], ` +
        `SQLITE_COMPILEOPTION_GET({:p0}) AS [[h]], SQLITE_COMPILEOPTION_USED({:p1}) AS [[i]], SQLITE_LOG({:p2}, {:p3}) AS [[j]], SQLITE_OFFSET(${N}) AS [[k]] FROM {{sf_items}}`,
      params: { p0: 0, p1: "ENABLE_FTS5", p2: 0, p3: "pb-query" },
    });
  });

  it("add no member that takes a function name, nor load_extension", () => {
    expect(Object.keys(fn)).not.toContain("call");
    expect(Object.keys(fn)).not.toContain("loadExtension");
    expect(Object.keys(fn)).not.toContain("match");
  });
});

describe("scalar functions: scanning, freezing, determinism and prepared conditions", () => {
  it("scan each result by its type and NULL rule (sf_items columns are NOT NULL)", () => {
    const shapes = shapesOf((db) =>
      db
        .select(
          fn.typeof(T.note).as("a"),
          fn.unicode(T.name).as("b"),
          fn.sign(T.score).as("c"),
          fn.glob("a*", T.name).as("d"),
          fn.concat(T.note).as("e"),
          fn.concatWs(",", T.note).as("g"),
          fn.sqrt(T.score).as("h"),
          fn.pi().as("i"),
          fn.zeroblob(2).as("j"),
          fn.if(T.score.gt(1), 1).as("k"),
          fn.if(T.score.gt(1), 1, 2).as("l"),
          fn.ifnull(T.note, "x").as("m"),
          fn.hex(T.note).as("n"),
        )
        .from(T)
        .fetch(),
    );
    expect(shapes).toEqual([
      {
        a: "",
        b: { null: "int" },
        c: 0,
        d: false,
        e: "",
        g: "",
        h: { null: "float" },
        i: -0,
        j: "",
        k: { null: "float" },
        l: -0,
        m: "",
        n: "",
      },
    ]);
  });

  it("freeze every built node and compile the same input to the same SQL and parameters", () => {
    const build = () => fn.iif(T.score.gt(1), fn.format("%d", T.score), fn.concatWs("-", T.name, fn.char(65)));
    const first = build();
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.node)).toBe(true);
    expect(Object.isFrozen(first.node.kind === "fn" ? first.node.args : null)).toBe(true);
    expect(Object.isFrozen(fn.likelihood(T.flag, 0.5).node)).toBe(true);
    expect(one(first.as("v"))).toEqual(one(build().as("v")));
    expect(Object.isFrozen(fn)).toBe(true);
  });

  it("compile through compileCondition and prepareCondition to the same SQL, parameters apart from slot names and errors", () => {
    const cases: [(v: unknown) => { node: never }, unknown, unknown][] = [
      [(v) => fn.abs(T.score).gt(v as never) as never, param.number("a"), 1],
      [(v) => fn.instr(T.name, "b").eq(v as never) as never, param.int("i"), 2],
      [(v) => fn.concatWs("-", T.name, T.note).in([v, "x"] as never) as never, param.text("c"), "a-b"],
      [(v) => fn.iif(T.score.gt(1), "y", "n").eq(v as never) as never, param.text("f"), "y"],
      [(v) => fn.format("%d", T.score).between(v as never, "9") as never, param.text("m"), "1"],
      [(v) => fn.mod(T.score, 2).ne(v as never) as never, param.int("d"), 0],
    ];
    for (const [build, slot, plainValue] of cases) {
      const plain = compileCondition(build(plainValue).node, "s");
      const prepared = prepareCondition(build(slot).node, "s");
      expect(prepared.sql).toBe(plain.sql);
      const params = Object.fromEntries([...prepared.fixed, ...prepared.slotParams.map(([name]) => [name, plainValue] as const)]);
      expect(params).toEqual(plain.params);
    }
    const slot = param.text("x");
    expect(() => fn.concat(slot as never)).toThrow(PbQueryError);
    expect(() => fn.if(T.score.gt(1), slot as never)).toThrow(PbQueryError);
  });
});
