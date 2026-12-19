import { collection, f } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { fn } from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

declare const nullString: () => unknown;
declare const nullInt: () => unknown;
declare const nullFloat: () => unknown;
declare const nullBool: () => unknown;

type App = JsvmApp & RawApp & { runInTransaction(run: (txApp: JsvmApp & RawApp) => void): void };
type Row = Record<string, unknown>;

const T = collection("sf_items", "base", { name: f.text({ required: true }), note: f.text(), score: f.number(), flag: f.bool() });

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

/** Every format() conversion, flag, width, precision and length the manifest names, with its values. */
const FORMATS: readonly (readonly [key: string, format: string, values: readonly (string | number)[]])[] = [
  ["convD", "%d", [1]],
  ["convI", "%i", [1]],
  ["convU", "%u", [1]],
  ["convF", "%f", [1.5]],
  ["convE", "%e", [1.5]],
  ["convUpperE", "%E", [1.5]],
  ["convG", "%g", [1.5]],
  ["convUpperG", "%G", [1.5]],
  ["convX", "%x", [255]],
  ["convUpperX", "%X", [255]],
  ["convO", "%o", [8]],
  ["convS", "%s", ["a"]],
  ["convZ", "%z", ["a"]],
  ["convC", "%c", ["abc"]],
  ["convP", "%p", [255]],
  ["convN", "a%nb", []],
  ["convQ", "%q", ["it's"]],
  ["convUpperQ", "%Q", ["it's"]],
  ["convW", "%w", ['a"b']],
  ["convJ", "%j", ['a"b']],
  ["convUpperJ", "%J", ['a"b']],
  ["convPercent", "100%%", []],
  ["flagMinus", "%-5d|", [1]],
  ["flagPlus", "%+d", [1]],
  ["flagSpace", "% d", [1]],
  ["flagZero", "%05d", [1]],
  ["flagHash", "%#x", [255]],
  ["flagComma", "%,d", [1234567]],
  ["flagBang", "%!.3f", [1.5]],
  ["width", "%5s", ["a"]],
  ["widthStar", "%*d", [5, 1]],
  ["precision", "%.2f", [1.234]],
  ["precisionStar", "%.*f", [2, 1.234]],
  ["length", "%lld", [1]],
];

interface Fetchable {
  from(table: unknown): { where(condition: unknown): { fetch(): unknown } };
}

function cases(app: App) {
  const db = createDbx(app);
  const ann = T.name.eq("ann");
  const hand = (sql: string, params: Row, shape: Row) => () => rawRows(app, sql, params, shape);
  const formatItems = FORMATS.map(([key, format, values]) => fn.format(format, ...values).as(key));
  const formatSql = FORMATS.map(([key, , values], i) => `format({:f${i}}${values.map((_, j) => `, {:v${i}_${j}}`).join("")}) AS ${key}`).join(", ");
  const formatParams: Row = {};
  FORMATS.forEach(([, format, values], i) => {
    formatParams[`f${i}`] = format;
    values.forEach((value, j) => (formatParams[`v${i}_${j}`] = value));
  });
  return {
    legacy: pair(
      () =>
        db
          .select(
            T.name,
            fn.lower(T.name).as("a"),
            fn.upper(T.name).as("b"),
            fn.trim(fn.concat(" ", T.name, " ")).as("c"),
            fn.length(T.name).as("d"),
            fn.substr(T.name, 2).as("e"),
            fn.substr(T.name, 2, 1).as("g"),
            fn.replace(T.name, "n", "N").as("h"),
            fn.abs(T.score).as("i"),
            fn.round(T.score).as("j"),
            fn.round(T.score, 1).as("k"),
            fn.coalesce(fn.nullif(T.note, ""), T.name).as("l"),
            fn.nullif(T.note, "").as("m"),
          )
          .from(T)
          .orderBy(T.name.asc())
          .fetch(),
      hand(
        "SELECT name, lower(name) AS a, upper(name) AS b, trim(concat({:s}, name, {:s})) AS c, length(name) AS d, substr(name, {:two}) AS e, substr(name, {:two}, {:one}) AS g, " +
          "replace(name, {:n}, {:bigN}) AS h, abs(score) AS i, round(score) AS j, round(score, {:one}) AS k, coalesce(nullif(note, ''), name) AS l, nullif(note, '') AS m FROM sf_items ORDER BY name",
        { s: " ", two: 2, one: 1, n: "n", bigN: "N" },
        { name: "", a: "", b: "", c: "", d: 0, e: "", g: "", h: "", i: -0, j: -0, k: -0, l: "", m: nullString() },
      ),
    ),
    text: pair(
      () =>
        db
          .select(
            T.name,
            fn.trim(T.name, "a").as("a"),
            fn.ltrim(fn.concat("  ", T.name)).as("b"),
            fn.ltrim(T.name, "ab").as("c"),
            fn.rtrim(fn.concat(T.name, "  ")).as("d"),
            fn.rtrim(T.name, "bn").as("e"),
            fn.substring(T.name, 2).as("g"),
            fn.substring(T.name, 1, 2).as("h"),
            fn.instr(T.name, "n").as("i"),
          )
          .from(T)
          .where(fn.instr(T.name, "o").eq(0))
          .orderBy(T.name.asc())
          .fetch(),
      hand(
        "SELECT name, trim(name, {:a}) AS a, ltrim(concat({:sp}, name)) AS b, ltrim(name, {:ab}) AS c, rtrim(concat(name, {:sp})) AS d, rtrim(name, {:bn}) AS e, " +
          "substring(name, {:two}) AS g, substring(name, {:one}, {:two}) AS h, instr(name, {:n}) AS i FROM sf_items WHERE instr(name, {:o}) = {:zero} ORDER BY name",
        { a: "a", sp: "  ", ab: "ab", bn: "bn", two: 2, one: 1, n: "n", o: "o", zero: 0 },
        { name: "", a: "", b: "", c: "", d: "", e: "", g: "", h: "", i: 0 },
      ),
    ),
    characters: pair(
      () =>
        db
          .select(
            T.name,
            fn.char().as("a"),
            fn.char(72, 105).as("b"),
            fn.concat(T.name).as("c"),
            fn.concat(T.name, 1, fn.nullif(T.note, "")).as("d"),
            fn.concatWs(",", T.name, fn.nullif(T.note, ""), T.score).as("e"),
            fn.concatWs(fn.nullif(T.name, T.name), T.name).as("g"),
            fn.unicode(T.name).as("h"),
            fn.unicode(fn.substr(T.name, 9)).as("i"),
            fn.unistr(fn.concat("\\u0041", T.name)).as("j"),
            fn.unistrQuote(fn.concat(T.name, "'é")).as("k"),
            fn.soundex(T.name).as("l"),
            fn.octetLength(T.name).as("m"),
          )
          .from(T)
          .orderBy(T.name.asc())
          .fetch(),
      hand(
        "SELECT name, char() AS a, char({:h}, {:i}) AS b, concat(name) AS c, concat(name, {:one}, nullif(note, '')) AS d, concat_ws({:comma}, name, nullif(note, ''), score) AS e, " +
          "concat_ws(nullif(name, name), name) AS g, unicode(name) AS h, unicode(substr(name, {:nine})) AS i, unistr(concat({:esc}, name)) AS j, unistr_quote(concat(name, {:tail})) AS k, " +
          "soundex(name) AS l, octet_length(name) AS m FROM sf_items ORDER BY name",
        { h: 72, i: 105, one: 1, comma: ",", nine: 9, esc: "\\u0041", tail: "'é" },
        { name: "", a: "", b: "", c: "", d: "", e: "", g: nullString(), h: nullInt(), i: nullInt(), j: "", k: "", l: "", m: 0 },
      ),
    ),
    bytes: pair(
      () =>
        db
          .select(
            T.name,
            fn.hex(T.name).as("a"),
            fn.unhex("41-42", "-").as("b"),
            fn.unhex("zz").as("c"),
            fn.unhex(fn.hex(T.name)).as("d"),
            fn.quote(T.score).as("e"),
            fn.quote(fn.nullif(T.name, T.name)).as("g"),
            fn.typeof(T.score).as("h"),
            fn.typeof(fn.nullif(T.name, T.name)).as("i"),
            fn.typeof(fn.zeroblob(1)).as("j"),
          )
          .from(T)
          .orderBy(T.name.asc())
          .fetch(),
      () =>
        hexColumns(
          rawRows(
            app,
            "SELECT name, hex(name) AS a, hex(unhex({:dashed}, {:dash})) AS b, CASE WHEN unhex({:zz}) IS NULL THEN NULL ELSE hex(unhex({:zz})) END AS c, " +
              "CASE WHEN unhex(hex(name)) IS NULL THEN NULL ELSE hex(unhex(hex(name))) END AS d, quote(score) AS e, quote(nullif(name, name)) AS g, typeof(score) AS h, " +
              "typeof(nullif(name, name)) AS i, typeof(zeroblob({:one})) AS j FROM sf_items ORDER BY name",
            { dashed: "41-42", dash: "-", zz: "zz", one: 1 },
            { name: "", a: "", b: nullString(), c: nullString(), d: nullString(), e: "", g: "", h: "", i: "", j: "" },
          ),
          ["b", "c", "d"],
        ),
    ),
    patterns: pair(
      () =>
        db
          .select(
            T.name,
            fn.glob("a*", T.name).as("a"),
            fn.glob(T.name, "ann").as("b"),
            fn.like("A%", T.name).as("c"),
            fn.like("%!%", fn.concat(T.name, "%"), "!").as("d"),
            fn.like("a%", fn.nullif(T.name, T.name)).as("e"),
          )
          .from(T)
          .orderBy(T.name.asc())
          .fetch(),
      hand(
        "SELECT name, glob({:a}, name) AS a, glob(name, {:ann}) AS b, like({:bigA}, name) AS c, like({:pct}, concat(name, {:p}), {:bang}) AS d, like({:a2}, nullif(name, name)) AS e FROM sf_items ORDER BY name",
        { a: "a*", ann: "ann", bigA: "A%", pct: "%!%", p: "%", bang: "!", a2: "a%" },
        { name: "", a: false, b: false, c: false, d: false, e: nullBool() },
      ),
    ),
    formats: pair(
      () =>
        (db.select as unknown as (...items: unknown[]) => Fetchable)
          .apply(db, [...formatItems, fn.printf("%d|%s", T.score, T.name).as("printf"), fn.format(fn.nullif(T.name, T.name), 1).as("nullFormat")])
          .from(T)
          .where(ann)
          .fetch(),
      hand(
        `SELECT ${formatSql}, printf({:pf}, score, name) AS printf, format(nullif(name, name), {:one}) AS nullFormat FROM sf_items WHERE name = {:ann}`,
        { ...formatParams, pf: "%d|%s", one: 1, ann: "ann" },
        { ...Object.fromEntries(FORMATS.map(([key]) => [key, nullString()])), printf: nullString(), nullFormat: nullString() },
      ),
    ),
    conditionals: pair(
      () =>
        db
          .select(
            T.name,
            fn.if(T.score.gt(2), "big").as("a"),
            fn.if(T.score.gt(2), "big", "small").as("b"),
            fn.if(T.score.eq(0.5), "half", T.score.eq(4), T.name).as("c"),
            fn.iif(T.score.eq(0.5), "half", T.score.eq(4), "four", "other").as("d"),
            fn.iif(T.name.ne("ann"), T.score).as("e"),
            fn.ifnull(fn.nullif(T.note, ""), "none").as("g"),
            fn.max(T.score, 2).as("h"),
            fn.min(T.score, 2, 3).as("i"),
            fn.max(T.score, fn.nullif(T.score, 4)).as("j"),
            fn.likely(T.flag).as("k"),
            fn.unlikely(T.flag).as("l"),
            fn.likelihood(T.flag, 0.25).as("m"),
            fn.likelihood(T.score, 1).as("n"),
          )
          .from(T)
          .orderBy(T.name.asc())
          .fetch(),
      hand(
        "SELECT name, if(score > {:two}, {:big}) AS a, if(score > {:two}, {:big}, {:small}) AS b, if(score = {:half}, {:halfText}, score = {:four}, name) AS c, " +
          "iif(score = {:half}, {:halfText}, score = {:four}, {:fourText}, {:other}) AS d, iif(name <> {:ann}, score) AS e, ifnull(nullif(note, ''), {:none}) AS g, " +
          "max(score, {:two}) AS h, min(score, {:two}, {:three}) AS i, max(score, nullif(score, {:four})) AS j, likely(flag) AS k, unlikely(flag) AS l, " +
          "likelihood(flag, 0.25) AS m, likelihood(score, 1.0) AS n FROM sf_items ORDER BY name",
        { two: 2, big: "big", small: "small", half: 0.5, halfText: "half", four: 4, fourText: "four", other: "other", ann: "ann", none: "none", three: 3 },
        { name: "", a: nullString(), b: "", c: nullString(), d: "", e: nullFloat(), g: "", h: -0, i: -0, j: nullFloat(), k: false, l: false, m: false, n: -0 },
      ),
    ),
    likelihoodWhere: pair(
      () => db.select(T.name).from(T).where(fn.likelihood(T.flag, 0.25).eq(true)).fetch(),
      hand("SELECT name FROM sf_items WHERE likelihood(flag, 0.25) = {:t}", { t: true }, { name: "" }),
    ),
    math: pair(
      () =>
        db
          .select(
            T.name,
            fn.acos(T.score).as("acos"),
            fn.acosh(T.score).as("acosh"),
            fn.asin(T.score).as("asin"),
            fn.asinh(T.score).as("asinh"),
            fn.atan(T.score).as("atan"),
            fn.atan2(T.score, 2).as("atan2"),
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
            fn.mod(T.score, 3).as("mod"),
            fn.pi().as("pi"),
            fn.pow(T.score, 2).as("pow"),
            fn.power(2, T.score).as("power"),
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
          .orderBy(T.name.asc())
          .fetch(),
      hand(
        "SELECT name, acos(score) AS acos, acosh(score) AS acosh, asin(score) AS asin, asinh(score) AS asinh, atan(score) AS atan, atan2(score, {:two}) AS atan2, atanh(score) AS atanh, " +
          "ceil(score) AS ceil, ceiling(score) AS ceiling, cos(score) AS cos, cosh(score) AS cosh, degrees(score) AS degrees, exp(score) AS exp, floor(score) AS floor, ln(score) AS ln, " +
          "log(score) AS log1, log({:two}, score) AS log2arg, log10(score) AS log10, log2(score) AS log2, mod(score, {:three}) AS mod, pi() AS pi, pow(score, {:two}) AS pow, " +
          "power({:two}, score) AS power, radians(score) AS radians, sign(score) AS sign, sin(score) AS sin, sinh(score) AS sinh, sqrt(score) AS sqrt, tan(score) AS tan, tanh(score) AS tanh, " +
          "trunc(score) AS trunc FROM sf_items ORDER BY name",
        { two: 2, three: 3 },
        {
          name: "",
          acos: nullFloat(),
          acosh: nullFloat(),
          asin: nullFloat(),
          asinh: -0,
          atan: -0,
          atan2: -0,
          atanh: nullFloat(),
          ceil: -0,
          ceiling: -0,
          cos: -0,
          cosh: -0,
          degrees: -0,
          exp: -0,
          floor: -0,
          ln: nullFloat(),
          log1: nullFloat(),
          log2arg: nullFloat(),
          log10: nullFloat(),
          log2: nullFloat(),
          mod: nullFloat(),
          pi: -0,
          pow: nullFloat(),
          power: nullFloat(),
          radians: -0,
          sign: 0,
          sin: -0,
          sinh: -0,
          sqrt: nullFloat(),
          tan: -0,
          tanh: -0,
          trunc: -0,
        },
      ),
    ),
    library: pair(
      () =>
        db
          .select(
            fn.typeof(fn.random()).as("a"),
            fn.octetLength(fn.randomblob(4)).as("b"),
            fn.zeroblob(2).as("c"),
            fn.subtype(T.name).as("d"),
            fn.sqliteVersion().as("e"),
            fn.sqliteSourceId().as("g"),
            fn.sqliteCompileoptionGet(0).as("h"),
            fn.sqliteCompileoptionGet(100000).as("i"),
            fn.sqliteCompileoptionUsed("ENABLE_FTS5").as("j"),
            fn.sqliteLog(0, "pb-query scalar function test").as("k"),
            fn.sqliteOffset(T.name).as("l"),
          )
          .from(T)
          .where(ann)
          .fetch(),
      () =>
        hexColumns(
          rawRows(
            app,
            "SELECT typeof(random()) AS a, octet_length(randomblob({:four})) AS b, hex(zeroblob({:two})) AS c, subtype(name) AS d, sqlite_version() AS e, sqlite_source_id() AS g, " +
              "sqlite_compileoption_get({:zero}) AS h, sqlite_compileoption_get({:far}) AS i, sqlite_compileoption_used({:fts}) AS j, sqlite_log({:zero}, {:message}) AS k, " +
              "sqlite_offset(name) AS l FROM sf_items WHERE name = {:ann}",
            { four: 4, two: 2, zero: 0, far: 100000, fts: "ENABLE_FTS5", message: "pb-query scalar function test", ann: "ann" },
            { a: "", b: 0, c: "", d: 0, e: "", g: "", h: nullString(), i: nullString(), j: false, k: nullString(), l: nullInt() },
          ),
          ["c"],
        ),
    ),
    randomBlob: attempt(() => {
      const row = db.select(fn.randomblob(4).as("b"), fn.random().as("r")).from(T).where(ann).fetchOne();
      return { blob: row.b instanceof Uint8Array, length: row.b.length, integer: Number.isInteger(row.r) };
    }),
    connection: (() => {
      let result: unknown;
      // One transaction holds one connection, so both reads see the same connection counters.
      app.runInTransaction((txApp) => {
        txApp.db().newQuery("UPDATE sf_items SET note = note WHERE name <> {:ann}").bind({ ann: "ann" }).execute();
        const tx = createDbx(txApp);
        result = pair(
          () => tx.select(fn.changes().as("a"), fn.totalChanges().as("b"), fn.lastInsertRowid().as("c")).from(T).where(ann).fetch(),
          () => rawRows(txApp, "SELECT changes() AS a, total_changes() AS b, last_insert_rowid() AS c FROM sf_items WHERE name = {:ann}", { ann: "ann" }, { a: 0, b: 0, c: 0 }),
        );
      });
      return result;
    })(),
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
