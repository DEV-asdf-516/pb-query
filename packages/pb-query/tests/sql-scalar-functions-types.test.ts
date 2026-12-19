import { describe, expectTypeOf, it } from "vitest";
import { f, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { fn, type SqliteType } from "../src/sql.js";

declare const app: JsvmApp;

const T = table("sf_items", { name: f.text(), note: f.text(), score: f.number(), flag: f.bool() });
const OTHER = table("sf_other", { score: f.number() });

describe("scalar function types", () => {
  it("keep the 0.5.0 members' result types [cov:fn.lower/1] [cov:fn.upper/1] [cov:fn.trim/1] [cov:fn.length/1] [cov:fn.substr/2] [cov:fn.substr/3] [cov:fn.replace/3] [cov:fn.abs/1] [cov:fn.round/1] [cov:fn.round/2] [cov:fn.coalesce/-4] [cov:fn.nullif/2]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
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
          fn.coalesce(fn.nullif(T.name, "x"), "y").as("l"),
          fn.nullif(T.name, "x").as("m"),
        )
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<
        { a: string; b: string; c: string; d: number; e: string; g: string; h: string; i: number; j: number; k: number; l: string; m: string | null }[]
      >();
      // @ts-expect-error: abs() takes a number
      fn.abs(T.name);
      // @ts-expect-error: lower() takes text
      fn.lower(T.score);
    };
    void check;
  });

  it("type the text functions by argument count and NULL rule [cov:fn.trim/2] [cov:fn.ltrim/1] [cov:fn.ltrim/2] [cov:fn.rtrim/1] [cov:fn.rtrim/2] [cov:fn.substring/2] [cov:fn.substring/3] [cov:fn.instr/2] [cov:fn.char/-1] [cov:fn.concat/-3] [cov:fn.concat_ws/-4] [cov:fn.unicode/1] [cov:fn.unistr/1] [cov:fn.unistr_quote/1] [cov:fn.soundex/1] [cov:fn.octet_length/1] [cov:fn.hex/1] [cov:fn.unhex/1] [cov:fn.unhex/2] [cov:fn.quote/1] [cov:fn.typeof/1] [cov:fn.glob/2] [cov:fn.like/2] [cov:fn.like/3]", () => {
    const check = () => {
      const maybe = fn.nullif(T.name, "x");
      const rows = createDbx(app)
        .select(
          fn.trim(T.name, "x").as("a"),
          fn.ltrim(maybe).as("b"),
          fn.ltrim(T.name, "x").as("c"),
          fn.rtrim(T.name).as("d"),
          fn.rtrim(T.name, maybe).as("e"),
          fn.substring(T.name, 2).as("g"),
          fn.substring(T.name, T.score, 2).as("h"),
          fn.instr(T.name, "b").as("i"),
          fn.char(72, T.score).as("j"),
          fn.concat(maybe, 1).as("k"),
          fn.concatWs(maybe, T.name).as("l"),
          fn.unicode(T.name).as("m"),
          fn.unistr(T.name).as("n"),
          fn.unistrQuote(maybe).as("o"),
          fn.soundex(maybe).as("p"),
          fn.octetLength(T.name).as("q"),
          fn.hex(maybe).as("r"),
          fn.unhex(T.name).as("s"),
          fn.unhex(T.name, "-").as("t"),
          fn.quote(maybe).as("u"),
          fn.typeof(maybe).as("v"),
          fn.glob("a*", T.name).as("w"),
          fn.like("a%", maybe).as("x"),
          fn.like("a!%", T.name, "!").as("y"),
        )
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<
        {
          a: string;
          b: string | null;
          c: string;
          d: string;
          e: string | null;
          g: string;
          h: string;
          i: number;
          j: string;
          k: string;
          l: string | null;
          m: number | null;
          n: string;
          o: string;
          p: string;
          q: number;
          r: string;
          s: Uint8Array | null;
          t: Uint8Array | null;
          u: string;
          v: SqliteType;
          w: boolean;
          x: boolean | null;
          y: boolean;
        }[]
      >();
      // @ts-expect-error: concat() takes at least one value
      fn.concat();
      // @ts-expect-error: concat_ws() takes a separator and at least one value
      fn.concatWs(",");
      // @ts-expect-error: instr() searches text
      fn.instr(T.score, "1");
      // @ts-expect-error: char() takes code points
      fn.char("a");
      // @ts-expect-error: the function reads a table missing from FROM
      createDbx(app).select(fn.trim(OTHER.score as never, "x").as("a"), fn.unicode(fn.char(OTHER.score)).as("b")).from(T).fetch();
    };
    void check;
  });

  it("type format() and printf() as nullable text, NULL for a NULL format or a conversion SQLite does not know [cov:fn.format/-1] [cov:fn.printf/-1] [cov:fn.format/-1.conv-d] [cov:fn.format/-1.conv-i] [cov:fn.format/-1.conv-u] [cov:fn.format/-1.conv-f] [cov:fn.format/-1.conv-e] [cov:fn.format/-1.conv-upper-e] [cov:fn.format/-1.conv-g] [cov:fn.format/-1.conv-upper-g] [cov:fn.format/-1.conv-x] [cov:fn.format/-1.conv-upper-x] [cov:fn.format/-1.conv-o] [cov:fn.format/-1.conv-s] [cov:fn.format/-1.conv-z] [cov:fn.format/-1.conv-c] [cov:fn.format/-1.conv-p] [cov:fn.format/-1.conv-n] [cov:fn.format/-1.conv-q] [cov:fn.format/-1.conv-upper-q] [cov:fn.format/-1.conv-w] [cov:fn.format/-1.conv-j] [cov:fn.format/-1.conv-upper-j] [cov:fn.format/-1.conv-percent] [cov:fn.format/-1.flag-minus] [cov:fn.format/-1.flag-plus] [cov:fn.format/-1.flag-space] [cov:fn.format/-1.flag-zero] [cov:fn.format/-1.flag-hash] [cov:fn.format/-1.flag-comma] [cov:fn.format/-1.flag-bang] [cov:fn.format/-1.width] [cov:fn.format/-1.width-star] [cov:fn.format/-1.precision] [cov:fn.format/-1.precision-star] [cov:fn.format/-1.length]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.format("%d %i %u %f %e %E %g %G %x %X %o %s %z %c %p %n%q %Q %w %j %J %%", 1, 1, 1, 1.5, 1.5, 1.5, 1.5, 1.5, 255, 255, 8, T.name, "a", "abc", 255, "it's", "it's", 'a"b', 'a"b', 'a"b').as("a"),
          fn.format("%-5d|%+d|% d|%05d|%#x|%,d|%!.3f|%5s|%.2f|%lld|%*d|%.*f", 1, 1, 1, 1, 255, 1234567, 1.5, "a", 1.234, 1, 5, 1, 2, 1.234).as("b"),
          fn.printf("%d", T.score).as("c"),
          fn.format(fn.nullif(T.name, "x"), 1).as("d"),
        )
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ a: string | null; b: string | null; c: string | null; d: string | null }[]>();
      // @ts-expect-error: the format is text
      fn.format(1);
      // @ts-expect-error: format() needs its format
      fn.printf();
    };
    void check;
  });

  it("type if(), iif(), ifnull(), max(), min() and the planner hints by their values [cov:fn.if/-4] [cov:fn.if/-4.two-arg] [cov:fn.if/-4.multi-arg] [cov:fn.iif/-4] [cov:fn.iif/-4.two-arg] [cov:fn.iif/-4.multi-arg] [cov:fn.ifnull/2] [cov:fn.max/-3] [cov:fn.min/-3] [cov:fn.likely/1] [cov:fn.unlikely/1] [cov:fn.likelihood/2]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.if(T.score.gt(1), "y").as("a"),
          fn.if(T.score.gt(1), "y", "n").as("b"),
          fn.if(T.score.eq(1), T.name, T.score.eq(2), "two").as("c"),
          fn.iif(T.score.eq(1), 1, T.score.eq(2), 2, T.score).as("d"),
          fn.iif(T.score.gt(1), T.score).as("e"),
          fn.ifnull(fn.nullif(T.name, "x"), "y").as("g"),
          fn.max(T.score, 1).as("h"),
          fn.min(T.score, fn.nullif(T.score, 0)).as("i"),
          fn.likely(T.flag).as("j"),
          fn.unlikely(T.name).as("k"),
          fn.likelihood(T.flag, 0.25).as("l"),
        )
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<
        {
          a: "y" | null;
          b: "y" | "n";
          c: string | null;
          d: number;
          e: number | null;
          g: string;
          h: number;
          i: number | null;
          j: boolean;
          k: string;
          l: boolean;
        }[]
      >();
      // @ts-expect-error: the values of if() share one kind
      fn.if(T.score.gt(1), "y", 1);
      // @ts-expect-error: iif() takes a value after its condition
      fn.iif(T.score.gt(1));
      // @ts-expect-error: a condition goes before each value
      fn.iif("y", T.score.gt(1));
      // @ts-expect-error: the scalar max() takes two or more values
      fn.max(T.score);
      // @ts-expect-error: the likelihood() probability is a number
      fn.likelihood(T.flag, "0.5");
      // @ts-expect-error: the condition reads a table missing from FROM
      createDbx(app).select(fn.if(OTHER.score.gt(1), "y").as("a")).from(T).fetch();
    };
    void check;
  });

  it("type the math functions as numbers, NULL where the domain ends [cov:fn.acos/1] [cov:fn.acosh/1] [cov:fn.asin/1] [cov:fn.asinh/1] [cov:fn.atan/1] [cov:fn.atan2/2] [cov:fn.atanh/1] [cov:fn.ceil/1] [cov:fn.ceiling/1] [cov:fn.cos/1] [cov:fn.cosh/1] [cov:fn.degrees/1] [cov:fn.exp/1] [cov:fn.floor/1] [cov:fn.ln/1] [cov:fn.log/1] [cov:fn.log/2] [cov:fn.log10/1] [cov:fn.log2/1] [cov:fn.mod/2] [cov:fn.pi/0] [cov:fn.pow/2] [cov:fn.power/2] [cov:fn.radians/1] [cov:fn.sign/1] [cov:fn.sin/1] [cov:fn.sinh/1] [cov:fn.sqrt/1] [cov:fn.tan/1] [cov:fn.tanh/1] [cov:fn.trunc/1]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.acos(T.score).as("acos"),
          fn.acosh(T.score).as("acosh"),
          fn.asin(T.score).as("asin"),
          fn.asinh(T.score).as("asinh"),
          fn.atan(T.score).as("atan"),
          fn.atan2(T.score, 1).as("atan2"),
          fn.atanh(T.score).as("atanh"),
          fn.ceil(T.score).as("ceil"),
          fn.ceiling(T.score).as("ceiling"),
          fn.cos(T.score).as("cos"),
          fn.cosh(T.score).as("cosh"),
          fn.degrees(T.score).as("degrees"),
          fn.exp(T.score).as("exp"),
          fn.floor(T.score).as("floor"),
          fn.ln(T.score).as("ln"),
          fn.log(T.score).as("log1"),
          fn.log(2, T.score).as("log2arg"),
          fn.log10(T.score).as("log10"),
          fn.log2(T.score).as("log2"),
          fn.mod(T.score, 2).as("mod"),
          fn.pi().as("pi"),
          fn.pow(T.score, 2).as("pow"),
          fn.power(T.score, 2).as("power"),
          fn.radians(T.score).as("radians"),
          fn.sign(T.score).as("sign"),
          fn.sin(T.score).as("sin"),
          fn.sinh(T.score).as("sinh"),
          fn.sqrt(T.score).as("sqrt"),
          fn.tan(T.score).as("tan"),
          fn.tanh(T.score).as("tanh"),
          fn.trunc(T.score).as("trunc"),
        )
        .from(T)
        .fetch();
      type Row = (typeof rows)[number];
      expectTypeOf(rows).toBeArray();
      expectTypeOf<Row["asinh"] | Row["atan"] | Row["atan2"] | Row["ceil"] | Row["ceiling"] | Row["cos"] | Row["cosh"]>().toEqualTypeOf<number>();
      expectTypeOf<Row["degrees"] | Row["exp"] | Row["floor"] | Row["pi"] | Row["radians"] | Row["sign"] | Row["sin"] | Row["sinh"]>().toEqualTypeOf<number>();
      expectTypeOf<Row["tan"] | Row["tanh"] | Row["trunc"]>().toEqualTypeOf<number>();
      expectTypeOf<Row["acos"] | Row["acosh"] | Row["asin"] | Row["atanh"] | Row["ln"] | Row["log1"] | Row["log2arg"]>().toEqualTypeOf<number | null>();
      expectTypeOf<Row["log10"] | Row["log2"] | Row["mod"] | Row["pow"] | Row["power"] | Row["sqrt"]>().toEqualTypeOf<number | null>();
      // @ts-expect-error: sqrt() takes a number
      fn.sqrt(T.name);
      // @ts-expect-error: pi() takes no argument
      fn.pi(1);
    };
    void check;
  });

  it("type the miscellaneous functions [cov:fn.random/0] [cov:fn.randomblob/1] [cov:fn.zeroblob/1] [cov:fn.changes/0] [cov:fn.total_changes/0] [cov:fn.last_insert_rowid/0] [cov:fn.subtype/1] [cov:fn.sqlite_version/0] [cov:fn.sqlite_source_id/0] [cov:fn.sqlite_compileoption_get/1] [cov:fn.sqlite_compileoption_used/1] [cov:fn.sqlite_log/2] [cov:fn.sqlite_offset/1]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(
          fn.random().as("a"),
          fn.randomblob(4).as("b"),
          fn.zeroblob(T.score).as("c"),
          fn.changes().as("d"),
          fn.totalChanges().as("e"),
          fn.lastInsertRowid().as("g"),
          fn.subtype(T.name).as("h"),
          fn.sqliteVersion().as("i"),
          fn.sqliteSourceId().as("j"),
          fn.sqliteCompileoptionGet(0).as("k"),
          fn.sqliteCompileoptionUsed("ENABLE_FTS5").as("l"),
          fn.sqliteLog(0, "pb-query").as("m"),
          fn.sqliteOffset(T.name).as("n"),
        )
        .from(T)
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<
        { a: number; b: Uint8Array; c: Uint8Array; d: number; e: number; g: number; h: number; i: string; j: string; k: string | null; l: boolean; m: null; n: number | null }[]
      >();
      // @ts-expect-error: sqlite_offset() reads a stored column
      fn.sqliteOffset(fn.lower(T.name));
      // @ts-expect-error: randomblob() takes a length
      fn.randomblob("4");
      // @ts-expect-error: no member takes a function name
      fn.call("abs", T.score);
    };
    void check;
  });
});
