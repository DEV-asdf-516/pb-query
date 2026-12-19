import { describe, expect, it } from "vitest";
import { PbQueryError, alias, f, table } from "../src/index.js";
import { compileCondition, compileQuery, prepareCondition } from "../src/compiler/sql.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import {
  add,
  bitAnd,
  bitNot,
  bitOr,
  caseOf,
  caseWhen,
  collate,
  concat,
  currentDate,
  currentTime,
  currentTimestamp,
  fn,
  is,
  isDistinctFrom,
  isNot,
  isNotDistinctFrom,
  jsonPart,
  jsonValue,
  like,
  literal,
  mod,
  mul,
  notExists,
  notLike,
  param,
  row,
  select,
  shiftLeft,
  shiftRight,
  sub,
  unaryPlus,
  value,
  values,
} from "../src/sql.js";
import { POSTS } from "./schema-fixture.js";

type Model = Record<string, unknown>;

const ITEMS = table("items", { ref: f.text(), score: f.number(), size: f.number({ required: true }), doc: f.text() });
const I2 = alias(ITEMS, "i2");

/** A dbx whose every query scans the given rows; the DynamicModel shapes and the executed SQL are recorded. */
function fakeDbx(rows: Model[] = []) {
  const shapes: Model[] = [];
  const executed: { sql: string; params: Model }[] = [];
  const app = {
    db: () => ({
      newQuery: (sql: string) => ({
        bind: (params: Model) => ({
          all: (out: Model[]) => {
            executed.push({ sql, params });
            out.push(...rows);
          },
          execute: () => executed.push({ sql, params }),
        }),
      }),
    }),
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
  return { db, shapes, executed };
}

describe("arithmetic, bitwise and concatenation operators", () => {
  it("render % with every composite operand parenthesized, bind plain values and make the column nullable [cov:syntax.expr.modulo]", () => {
    const query = select(mod(ITEMS.size, 3).as("m"), mod(add(ITEMS.size, 1), sub(ITEMS.size, 2)).as("n")).from(ITEMS);
    expect(query.compile()).toEqual({
      sql: "SELECT ([[items.size]] % {:p0}) AS [[m]], (([[items.size]] + {:p1}) % ([[items.size]] - {:p2})) AS [[n]] FROM {{items}}",
      params: { p0: 3, p1: 1, p2: 2 },
    });
  });

  it("render & and | as parenthesized binary operators [cov:syntax.expr.bit-and] [cov:syntax.expr.bit-or]", () => {
    const query = select(bitAnd(ITEMS.size, 6).as("a"), bitOr(bitAnd(ITEMS.size, 1), 4).as("o")).from(ITEMS).where(bitAnd(ITEMS.size, 1).eq(1));
    expect(query.compile()).toEqual({
      sql: "SELECT ([[items.size]] & {:p0}) AS [[a]], (([[items.size]] & {:p1}) | {:p2}) AS [[o]] FROM {{items}} WHERE ([[items.size]] & {:p3}) = {:p4}",
      params: { p0: 6, p1: 1, p2: 4, p3: 1, p4: 1 },
    });
  });

  it("render ~ as a parenthesized prefix operator [cov:syntax.expr.bitwise-not]", () => {
    expect(select(bitNot(ITEMS.size).as("n"), bitNot(bitNot(5)).as("d")).from(ITEMS).compile()).toEqual({
      sql: "SELECT (~[[items.size]]) AS [[n]], (~(~{:p0})) AS [[d]] FROM {{items}}",
      params: { p0: 5 },
    });
  });

  it("render << and >> so that a shift inside a sum keeps its operands [cov:syntax.expr.shift-left] [cov:syntax.expr.shift-right]", () => {
    const query = select(shiftLeft(ITEMS.size, 2).as("l"), add(shiftRight(ITEMS.size, 1), 1).as("r")).from(ITEMS);
    expect(query.compile()).toEqual({
      sql: "SELECT ([[items.size]] << {:p0}) AS [[l]], (([[items.size]] >> {:p1}) + {:p2}) AS [[r]] FROM {{items}}",
      params: { p0: 2, p1: 1, p2: 1 },
    });
  });

  it("render || over two or more operands in one parenthesized chain [cov:syntax.expr.concat]", () => {
    const query = select(concat(ITEMS.ref, "-", ITEMS.size).as("c")).from(ITEMS).where(concat(ITEMS.ref, ITEMS.ref).eq("aa"));
    expect(query.compile()).toEqual({
      sql: "SELECT ([[items.ref]] || {:p0} || [[items.size]]) AS [[c]] FROM {{items}} WHERE ([[items.ref]] || [[items.ref]]) = {:p1}",
      params: { p0: "-", p1: "aa" },
    });
    expect(() => (concat as (...values: unknown[]) => unknown)(ITEMS.ref)).toThrow(PbQueryError);
  });

  it("scan %, the bit operators and || with the NULL-ability SQLite gives them", () => {
    const { db, shapes } = fakeDbx();
    db.select(
      mod(ITEMS.size, 2).as("m"),
      bitAnd(ITEMS.size, 1).as("a"),
      bitNot(ITEMS.size).as("n"),
      shiftLeft(ITEMS.score, 1).as("s"),
      concat(ITEMS.ref, "x").as("c"),
      concat("a", "b").as("k"),
    )
      .from(ITEMS)
      .fetch();
    expect(shapes).toEqual([{ m: { null: "float" }, a: -0, n: -0, s: -0, c: "", k: "" }]);
  });
});

describe("IS, IS NOT and IS [NOT] DISTINCT FROM", () => {
  it("render each operator, NULL for null and a bound value otherwise [cov:syntax.expr.is] [cov:syntax.expr.is-not] [cov:syntax.expr.is-distinct-from] [cov:syntax.expr.is-not-distinct-from] [cov:syntax.expr.bind-parameter-question]", () => {
    const query = select(ITEMS.ref)
      .from(ITEMS)
      .where(is(ITEMS.score, null).or(isNot(ITEMS.ref, "a"), isDistinctFrom(ITEMS.score, ITEMS.size), isNotDistinctFrom(add(ITEMS.score, 1), 2)));
    expect(query.compile()).toEqual({
      sql:
        "SELECT [[items.ref]] AS [[ref]] FROM {{items}} WHERE [[items.score]] IS NULL OR [[items.ref]] IS NOT {:p0} OR " +
        "[[items.score]] IS DISTINCT FROM [[items.size]] OR ([[items.score]] + {:p1}) IS NOT DISTINCT FROM {:p2}",
      params: { p0: "a", p1: 1, p2: 2 },
    });
  });

  it("reject a plain value or a slot as the left operand and a slot as the right one with PbQueryError", () => {
    expect(() => (is as (left: unknown, right: unknown) => unknown)("a", "b")).toThrow(/is\(\) needs a field or SQL expression/);
    expect(() => is(ITEMS.ref, param.text("r") as never)).toThrow(PbQueryError);
    expect(() => isDistinctFrom(ITEMS.ref, undefined as never)).toThrow(PbQueryError);
  });
});

describe("like() and notLike()", () => {
  it("bind the pattern unchanged and add ESCAPE only when given [cov:syntax.expr.like] [cov:syntax.expr.not-like] [cov:syntax.expr.like-escape]", () => {
    const query = select(ITEMS.ref)
      .from(ITEMS)
      .where(like(ITEMS.ref, "a%").and(notLike(ITEMS.ref, "%!_x", { escape: "!" }), like(collate(ITEMS.ref, "NOCASE"), ITEMS.doc)));
    expect(query.compile()).toEqual({
      sql:
        "SELECT [[items.ref]] AS [[ref]] FROM {{items}} WHERE [[items.ref]] LIKE {:p0} AND [[items.ref]] NOT LIKE {:p1} ESCAPE {:p2} AND " +
        "([[items.ref]] COLLATE NOCASE) LIKE [[items.doc]]",
      params: { p0: "a%", p1: "%!_x", p2: "!" },
    });
  });

  it("reject an escape that is not one character, a slot pattern and a plain value operand with PbQueryError [cov:syntax.expr.like-escape]", () => {
    for (const escape of ["", "ab", 1 as never]) expect(() => like(ITEMS.ref, "a", { escape })).toThrow(/escape must be one character/);
    expect(like(ITEMS.ref, "a", { escape: "é" }).node).toMatchObject({ escape: { kind: "value", value: "é" } });
    expect(() => like(ITEMS.ref, param.text("p") as never)).toThrow(PbQueryError);
    expect(() => notLike("a" as never, "a")).toThrow(/notLike\(\) needs a field or SQL expression/);
  });
});

describe("jsonPart() and jsonValue()", () => {
  it("render -> and ->> with the path bound [cov:syntax.expr.json-extract-arrow] [cov:syntax.expr.json-extract-arrow2]", () => {
    const query = select(jsonPart(ITEMS.doc, "$.a").as("a"), jsonValue(ITEMS.doc, "$.a[1]").as("v"), jsonValue(jsonPart(ITEMS.doc, "a"), 0).as("i"))
      .from(ITEMS)
      .where(jsonValue(ITEMS.doc, "$.k").eq("x"));
    expect(query.compile()).toEqual({
      sql:
        "SELECT ([[items.doc]] -> {:p0}) AS [[a]], ([[items.doc]] ->> {:p1}) AS [[v]], (([[items.doc]] -> {:p2}) ->> {:p3}) AS [[i]] " +
        "FROM {{items}} WHERE ([[items.doc]] ->> {:p4}) = {:p5}",
      params: { p0: "$.a", p1: "$.a[1]", p2: "a", p3: 0, p4: "$.k", p5: "x" },
    });
  });

  it("reject a path that is neither a string nor a safe integer and scan the result as nullable text [cov:syntax.expr.json-extract-arrow]", () => {
    for (const path of [1.5, Number.NaN, null, {}]) expect(() => jsonPart(ITEMS.doc, path as never)).toThrow(/path must be/);
    const { db, shapes } = fakeDbx();
    db.select(jsonPart(ITEMS.doc, "$.a").as("a"), jsonValue(ITEMS.doc, "$.b").as("b")).from(ITEMS).fetch();
    expect(shapes).toEqual([{ a: { null: "string" }, b: { null: "string" } }]);
  });
});

describe("row values", () => {
  it("compare position by position and test IN against VALUES rows and a subquery [cov:syntax.expr.row-value]", () => {
    const inner = select(POSTS.title, POSTS.score).from(POSTS);
    const query = select(ITEMS.ref)
      .from(ITEMS)
      .where(
        row(ITEMS.ref, ITEMS.size)
          .eq(row("a", 1))
          .or(
            row(ITEMS.ref, ITEMS.size).gt(row(ITEMS.doc, add(ITEMS.size, 1))),
            row(ITEMS.ref, ITEMS.size).in([row("b", 2), row("c", 3)]),
            row(ITEMS.ref, ITEMS.size).notIn(inner),
          ),
      );
    expect(query.compile()).toEqual({
      sql:
        "SELECT [[items.ref]] AS [[ref]] FROM {{items}} WHERE ([[items.ref]], [[items.size]]) = ({:p0}, {:p1}) OR " +
        "([[items.ref]], [[items.size]]) > ([[items.doc]], ([[items.size]] + {:p2})) OR " +
        "([[items.ref]], [[items.size]]) IN (VALUES ({:p3}, {:p4}), ({:p5}, {:p6})) OR " +
        "([[items.ref]], [[items.size]]) NOT IN (SELECT [[posts.title]] AS [[title]], [[posts.score]] AS [[score]] FROM {{posts}})",
      params: { p0: "a", p1: 1, p2: 1, p3: "b", p4: 2, p5: "c", p6: 3 },
    });
    for (const op of ["ne", "lt", "lte", "gte"] as const) {
      expect(compileCondition(row(ITEMS.ref, ITEMS.size)[op](row("a", 1)).node).sql).toMatch(/^\(\[\[items\.ref\]\], \[\[items\.size\]\]\) (<>|<|<=|>=) \(\{:p0\}, \{:p1\}\)$/);
    }
  });

  it("treat an empty list as in() false and notIn() true, as expr lists do", () => {
    expect(compileCondition(row(ITEMS.ref, ITEMS.size).in([]).node)).toEqual({ sql: "1 = 0", params: {} });
    expect(row(ITEMS.ref, ITEMS.size).notIn([]).node.kind).toBe("empty");
  });

  it("reject rows of a different arity, a subquery with another column count, a lone value and a slot with PbQueryError [cov:syntax.expr.row-value]", () => {
    const pair = row(ITEMS.ref, ITEMS.size);
    expect(() => pair.eq(row("a", 1, 2) as never)).toThrow(/a row of 2 values cannot be compared with a row of 3/);
    expect(() => pair.in([row("a", 1), row("b", 2, 3)] as never)).toThrow(PbQueryError);
    expect(() => pair.in(select(POSTS.title).from(POSTS) as never)).toThrow(/needs a subquery with 2 columns, got 1/);
    expect(() => pair.eq("a" as never)).toThrow(/takes a row\(\) value/);
    expect(() => (row as (...values: unknown[]) => unknown)(ITEMS.ref)).toThrow(/at least two values/);
    expect(() => row(ITEMS.ref, param.int("n") as never)).toThrow(PbQueryError);
    expect(() => row(ITEMS.ref, null as never)).toThrow(PbQueryError);
  });
});

describe("caseOf()", () => {
  it("render CASE operand WHEN ... THEN ... ELSE ... END with values bound, nullable until else() [cov:syntax.expr.case-simple]", () => {
    const open = caseOf(ITEMS.size).when(1, "one").when(add(ITEMS.score, 1), ITEMS.ref);
    const query = select(open.as("o"), open.else("many").as("e")).from(ITEMS).where(caseOf(ITEMS.ref).when("a", 1).else(0).eq(1));
    expect(query.compile()).toEqual({
      sql:
        "SELECT (CASE [[items.size]] WHEN {:p0} THEN {:p1} WHEN ([[items.score]] + {:p2}) THEN [[items.ref]] END) AS [[o]], " +
        "(CASE [[items.size]] WHEN {:p3} THEN {:p4} WHEN ([[items.score]] + {:p5}) THEN [[items.ref]] ELSE {:p6} END) AS [[e]] " +
        "FROM {{items}} WHERE (CASE [[items.ref]] WHEN {:p7} THEN {:p8} ELSE {:p9} END) = {:p10}",
      params: { p0: 1, p1: "one", p2: 1, p3: 1, p4: "one", p5: 1, p6: "many", p7: "a", p8: 1, p9: 0, p10: 1 },
    });
    const { db, shapes } = fakeDbx();
    db.select(open.as("o"), open.else("many").as("e"), caseOf(ITEMS.size).when(1, 10).else(20).as("n")).from(ITEMS).fetch();
    expect(shapes).toEqual([{ o: { null: "string" }, e: "", n: -0 }]);
  });

  it("reject results of another kind, a plain-value operand and a slot with PbQueryError; the start is no expression [cov:syntax.expr.case-simple]", () => {
    expect(() => caseOf(ITEMS.size).when(1, "one").when(2, 2 as never)).toThrow(/caseOf\(\) branches must all be TEXT values, got NUMERIC/);
    expect(() => caseOf(ITEMS.size).when(1, "one").else(true as never)).toThrow(PbQueryError);
    expect(() => caseOf(1 as never)).toThrow(/caseOf\(\) needs a field or SQL expression/);
    expect(() => caseOf(ITEMS.size).when(param.int("n") as never, "one")).toThrow(PbQueryError);
    expect("node" in caseOf(ITEMS.size)).toBe(false);
  });
});

describe("value() and CURRENT_DATE/TIME/TIMESTAMP", () => {
  it("bind value() on its own, render null as NULL and the time keywords bare [cov:syntax.literal-value.current-date] [cov:syntax.literal-value.current-time] [cov:syntax.literal-value.current-timestamp]", () => {
    const query = select(value(5).as("n"), value("a'b").as("s"), value(null).as("z"), currentDate().as("d"), currentTime().as("t"), currentTimestamp().as("ts"))
      .from(ITEMS)
      .where(currentDate().gt(ITEMS.ref).and(value(1).eq(ITEMS.size)));
    expect(query.compile()).toEqual({
      sql:
        "SELECT {:p0} AS [[n]], {:p1} AS [[s]], NULL AS [[z]], CURRENT_DATE AS [[d]], CURRENT_TIME AS [[t]], CURRENT_TIMESTAMP AS [[ts]] " +
        "FROM {{items}} WHERE CURRENT_DATE > [[items.ref]] AND {:p2} = [[items.size]]",
      params: { p0: 5, p1: "a'b", p2: 1 },
    });
    const { db, shapes } = fakeDbx();
    db.select(value(5).as("n"), value(null).as("z"), currentTimestamp().as("ts"), value(new Uint8Array([1])).as("b")).from(ITEMS).fetch();
    expect(shapes).toEqual([{ n: -0, z: { null: "string" }, ts: "", b: "" }]);
  });

  it("value() rejects what a comparison value rejects with PbQueryError", () => {
    for (const bad of [undefined, [1], new ArrayBuffer(1), new Uint8Array(0), param.text("x")]) expect(() => value(bad as never)).toThrow(PbQueryError);
    expect(compileQuery(values([value(new Date("2024-01-02T03:04:05.000Z"))]).node).params).toEqual({ p0: "2024-01-02 03:04:05.000Z" });
  });
});

describe("comparison, arithmetic and logical forms", () => {
  it("render qualified columns, *, - and parenthesized operands, >, <, <=, AND with a parenthesized OR, all values bound [cov:syntax.expr.table-column] [cov:syntax.expr.multiply] [cov:syntax.expr.subtract] [cov:syntax.expr.parenthesized] [cov:syntax.expr.greater] [cov:syntax.expr.less] [cov:syntax.expr.less-equal] [cov:syntax.expr.or]", () => {
    const query = select(ITEMS.ref, mul(ITEMS.size, 2).as("m"), sub(ITEMS.size, 1).as("s"), mul(add(ITEMS.size, 1), 2).as("p"))
      .from(ITEMS)
      .where(ITEMS.size.gt(0).and(ITEMS.size.lt(9).or(ITEMS.size.lte(1))));
    expect(query.compile()).toEqual({
      sql:
        "SELECT [[items.ref]] AS [[ref]], ([[items.size]] * {:p0}) AS [[m]], ([[items.size]] - {:p1}) AS [[s]], (([[items.size]] + {:p2}) * {:p3}) AS [[p]] " +
        "FROM {{items}} WHERE [[items.size]] > {:p4} AND ([[items.size]] < {:p5} OR [[items.size]] <= {:p6})",
      params: { p0: 2, p1: 1, p2: 1, p3: 2, p4: 0, p5: 9, p6: 1 },
    });
  });

  it("render NOT, NOT BETWEEN, NOT EXISTS and NOT IN a subquery [cov:syntax.expr.not] [cov:syntax.expr.not-between] [cov:syntax.expr.not-exists] [cov:syntax.expr.not-in-select]", () => {
    expect(select(ITEMS.ref).from(ITEMS).where(ITEMS.size.eq(3).not().and(ITEMS.score.notBetween(1, 2))).compile()).toEqual({
      sql: "SELECT [[items.ref]] AS [[ref]] FROM {{items}} WHERE NOT ([[items.size]] = {:p0}) AND [[items.score]] NOT BETWEEN {:p1} AND {:p2}",
      params: { p0: 3, p1: 1, p2: 2 },
    });
    expect(select(ITEMS.ref).from(ITEMS).where(notExists(select(I2.ref).from(I2).where(I2.size.eq(ITEMS.score))).and(ITEMS.size.notIn(select(I2.score).from(I2)))).compile()).toEqual({
      sql:
        "SELECT [[items.ref]] AS [[ref]] FROM {{items}} WHERE NOT EXISTS (SELECT [[i2.ref]] AS [[ref]] FROM {{items}} [[i2]] WHERE [[i2.size]] = [[items.score]]) " +
        "AND [[items.size]] NOT IN (SELECT [[i2.score]] AS [[score]] FROM {{items}} [[i2]])",
      params: {},
    });
  });
});

describe("operator nodes and builders", () => {
  it("are frozen, every builder step returns a new frozen object and the same nodes compile to the same SQL and parameters twice", () => {
    const start = caseOf(ITEMS.size);
    const first = start.when(1, "a");
    const second = first.when(2, "b");
    const built = [mod(ITEMS.size, 2), concat(ITEMS.ref, "x"), jsonPart(ITEMS.doc, "$"), row(ITEMS.ref, 1), start, first, second, second.else("c"), value(1), currentDate()];
    for (const item of built) {
      expect(Object.isFrozen(item)).toBe(true);
      if ("node" in item) expect(Object.isFrozen(item.node)).toBe(true);
    }
    expect(Object.isFrozen(second.node.kind === "simpleCase" ? second.node.branches : null)).toBe(true);
    expect(second).not.toBe(first);
    expect(compileCondition(first.eq("a").node)).toEqual({ sql: "(CASE [[items.size]] WHEN {:p0} THEN {:p1} END) = {:p2}", params: { p0: 1, p1: "a", p2: "a" } });
    const base = select(ITEMS.ref).from(ITEMS);
    const left = base.where(like(ITEMS.ref, "a%"));
    const right = base.where(row(ITEMS.ref, ITEMS.size).eq(row("a", 1)));
    expect(base.compile()).toEqual({ sql: "SELECT [[items.ref]] AS [[ref]] FROM {{items}}", params: {} });
    expect(left.compile().sql).toContain("LIKE");
    expect(right.compile().sql).toContain("= ({:p0}, {:p1})");
    const query = select(mod(ITEMS.size, 2).as("m"), concat(ITEMS.ref, "x").as("c")).from(ITEMS).where(is(ITEMS.score, null).and(row(ITEMS.ref, 1).in([row("a", 2)])));
    expect(compileQuery(query.node)).toEqual(compileQuery(query.node));
    expect(query.compile()).toEqual(query.compile());
    const { eq } = row(ITEMS.ref, ITEMS.size);
    expect(compileCondition(eq(row("a", 1)).node).sql).toBe("([[items.ref]], [[items.size]]) = ({:p0}, {:p1})");
  });

  it("compile through compileCondition and prepareCondition to the same SQL, parameters apart from slot names and errors", () => {
    const cases: [(v: unknown) => { node: never }, unknown, unknown][] = [
      [(v) => mod(ITEMS.size, 2).eq(v as never) as never, param.int("m"), 1],
      [(v) => bitAnd(ITEMS.size, 4).ne(v as never) as never, param.int("a"), 0],
      [(v) => bitOr(ITEMS.size, 1).between(v as never, 9) as never, param.int("o"), 3],
      [(v) => bitNot(ITEMS.size).lt(v as never) as never, param.int("n"), -2],
      [(v) => shiftLeft(ITEMS.size, 1).gt(v as never) as never, param.int("l"), 2],
      [(v) => shiftRight(ITEMS.size, 1).in([v, 7] as never) as never, param.int("r"), 2],
      [(v) => concat(ITEMS.ref, "-").eq(v as never) as never, param.text("c"), "a-"],
      [(v) => jsonValue(ITEMS.doc, "$.k").eq(v as never).and(is(ITEMS.score, null)) as never, param.text("j"), "x"],
      [(v) => jsonPart(ITEMS.doc, 0).ne(v as never).or(isNot(ITEMS.ref, "a"), isDistinctFrom(ITEMS.ref, ITEMS.doc)) as never, param.text("p"), "1"],
      [(v) => caseOf(ITEMS.size).when(1, "one").else("other").eq(v as never).and(isNotDistinctFrom(ITEMS.size, 1)) as never, param.text("s"), "one"],
      [(v) => ITEMS.size.eq(v as never).and(like(ITEMS.ref, "a%"), notLike(ITEMS.ref, "b!%", { escape: "!" })) as never, param.int("k"), 4],
      [(v) => ITEMS.size.gte(v as never).and(row(ITEMS.ref, ITEMS.size).eq(row("a", 1)), row(ITEMS.ref, 1).in([row("a", 1)])) as never, param.int("g"), 1],
      [(v) => ITEMS.size.eq(v as never).and(row(ITEMS.ref, ITEMS.size).notIn([])) as never, param.int("e"), 5],
      [(v) => value(3).eq(v as never).and(currentDate().gt(ITEMS.ref)) as never, param.int("v"), 3],
    ];
    for (const [build, slot, plainValue] of cases) {
      const plain = compileCondition(build(plainValue).node, "s");
      const prepared = prepareCondition(build(slot).node, "s");
      expect(prepared.sql).toBe(plain.sql);
      const params = Object.fromEntries([...prepared.fixed, ...prepared.slotParams.map(([name]) => [name, plainValue] as const)]);
      expect(params).toEqual(plain.params);
    }
    const slotted = caseWhen(ITEMS.size.eq(param.int("w") as never), ITEMS.size).else(0);
    const empty = row(slotted, ITEMS.size).notIn([]);
    expect(prepareCondition(empty.node, "s")).toMatchObject({ sql: "1 = 1", slotParams: [], slots: [{ name: "w", slot: "int" }] });
    expect(() => compileCondition(empty.node, "s")).toThrow(/has no value/);
    expect(() => compileCondition(row(slotted, 1).eq(row(1, 1)).node, "s")).toThrow(/has no value/);
    expect(() => prepareCondition(row(slotted, 1).eq(row(1, 1)).node, "s")).not.toThrow();
  });

  it("leave 0.5.0 operators byte-identical next to the new ones", () => {
    const query = select(ITEMS.ref)
      .from(ITEMS)
      .where(collate(ITEMS.ref, "NOCASE").eq("A").and(unaryPlus(ITEMS.size).between(1, 2), add(ITEMS.size, mul(ITEMS.score, 2)).in([1, 2])))
      .compile();
    expect(query.sql).toBe(
      "SELECT [[items.ref]] AS [[ref]] FROM {{items}} WHERE ([[items.ref]] COLLATE NOCASE) = {:p0} AND (+[[items.size]]) BETWEEN {:p1} AND {:p2} AND " +
        "([[items.size]] + ([[items.score]] * {:p3})) IN ({:p4}, {:p5})",
    );
    expect(fn.abs(literal(-1)).node.kind).toBe("fn");
  });
});
