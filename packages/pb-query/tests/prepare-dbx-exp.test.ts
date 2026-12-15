import { describe, expect, it } from "vitest";
import { EMPTY_CONDITION, InvalidIdentifierError, PbQueryError, and, f, not, or, table } from "../src/index.js";
import { path } from "../src/filter.js";
import { compileCondition } from "../src/compiler/sql.js";
import { dbxExp, prepareDbxExp, type JsvmDbx, type PreparedDbxExp } from "../src/jsvm.js";
import { caseWhen, collate, exists, glob, match, notGlob, param, select, sql, unaryPlus } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const ITEMS = table("items", { kind: f.select(["a", "b", "c"]), score: f.number(), at: f.date(), ref: f.text(), flag: f.bool() });
const FTS = table("items_fts", { title: f.text(), ref: f.text() });
const SCOPE = [ITEMS, FTS] as const;

/** A JsvmDbx whose exp() returns and records what it was given. */
function recordingDbx() {
  const calls: { sql: string; params: Record<string, unknown> }[] = [];
  const dbx: JsvmDbx = {
    exp: (sql, params) => {
      const call = { sql, params: params as Record<string, unknown> };
      calls.push(call);
      return call;
    },
  };
  return { dbx, calls };
}

type Plan = PreparedDbxExp<Record<string, unknown>>;
const prepare = (condition: unknown, prefix = "s") => prepareDbxExp(SCOPE as never, condition as never, prefix as never) as unknown as Plan;

/** Each case builds a condition from slots or from the literal values it binds, the literal twin. */
interface Values {
  kind: unknown;
  query: unknown;
  low: unknown;
  at: unknown;
}
const slots: Values = { kind: param.oneOf("kind", ["a", "b", "c"]), query: param.text("query"), low: param.int("low"), at: param.date("at") };
const day = new Date("2024-05-01T10:00:00Z");
const bindings = { kind: "b", query: "fts* OR \"x y\"", low: 3, at: day };
const literals: Values = bindings;

const CASES: [string, (v: Values) => unknown][] = [
  ["field eq", (v) => ITEMS.kind.eq(v.kind as never)],
  ["field ne/lt/lte/gt/gte", (v) => and(ITEMS.ref.ne(v.query as never), ITEMS.score.lt(v.low as never), ITEMS.score.lte(v.low as never), ITEMS.score.gt(v.low as never), ITEMS.score.gte(v.low as never))],
  ["date field", (v) => ITEMS.at.lt(v.at as never)],
  ["unaryPlus left operand", (v) => unaryPlus(ITEMS.kind).eq(v.kind as never)],
  ["collate left operand", (v) => collate(FTS.title, "NOCASE").ne(v.query as never)],
  ["between and notBetween", (v) => and(ITEMS.score.between(v.low as never, 9), unaryPlus(ITEMS.score).notBetween(1, v.low as never))],
  ["glob and notGlob", (v) => and(glob(FTS.title, v.query as never), notGlob(FTS.ref, v.query as never))],
  ["match table and column", (v) => and(match(FTS, v.query as never), match(FTS.title, v.query as never))],
  ["in and notIn lists", (v) => and(ITEMS.kind.in(["c", v.kind] as never), collate(FTS.title, "NOCASE").notIn([v.query, "z"] as never))],
  ["and, or, not with constants", (v) => and(ITEMS.score.gt(1), or(ITEMS.kind.eq(v.kind as never), not(FTS.title.eq(v.query as never))), ITEMS.ref.eq("fixed"))],
  ["repeated slot", (v) => or(FTS.title.eq(v.query as never), FTS.ref.eq(v.query as never), match(FTS, v.query as never))],
  ["EXISTS subquery", (v) => exists(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.nickname.eq(v.query as never).and(MEMBERS.level.gte(2))))],
  ["caseWhen condition", (v) => caseWhen(ITEMS.kind.eq(v.kind as never), 1).else(0).eq(1)],
  ["sql`...` condition", (v) => sql`${ITEMS.kind.eq(v.kind as never)} AND ${ITEMS.score} > ${5}`],
  ["join condition", (v) => FTS.ref.eq(ITEMS.ref).and(match(FTS, v.query as never))],
  ["or() with an always-true branch", (v) => or(match(FTS, v.query as never), EMPTY_CONDITION)],
  ["always-true branch first", (v) => or(EMPTY_CONDITION, FTS.title.eq(v.query as never))],
  ["always-true or() under and()", (v) => and(ITEMS.score.gt(v.low as never), or(match(FTS, v.query as never), ITEMS.kind.notIn([])), ITEMS.kind.eq(v.kind as never))],
  ["always-true or() under not()", (v) => not(or(match(FTS, v.query as never), EMPTY_CONDITION))],
  ["always-true or() inside or()", (v) => or(ITEMS.score.gt(v.low as never), or(match(FTS, v.query as never), EMPTY_CONDITION))],
  ["and() left with one branch inside or()", (v) => or(ITEMS.score.gt(1), and(or(match(FTS, v.query as never), EMPTY_CONDITION), ITEMS.kind.eq(v.kind as never)))],
  ["slotted notIn([]) under and()", (v) => and(caseWhen(ITEMS.kind.eq(v.kind as never), 1).else(0).notIn([]), ITEMS.score.gt(v.low as never))],
  ["always-true or() in a subquery WHERE", (v) => exists(select(MEMBERS.id).from(MEMBERS).where(or(MEMBERS.nickname.eq(v.query as never), EMPTY_CONDITION)))],
  ["always-true or() in a CASE condition", (v) => caseWhen(or(ITEMS.kind.eq(v.kind as never), EMPTY_CONDITION), 1).else(0).eq(1)],
];

describe("prepareDbxExp()", () => {
  it.each(CASES)("renders %s as the literal compile and binds the same parameters", (_, build) => {
    const plan = prepare(build(slots));
    const literal = compileCondition((build(literals) as { node: never }).node, "s");
    expect(plan.sql).toBe(literal.sql);
    const { dbx, calls } = recordingDbx();
    const own = Object.fromEntries(plan.slots.map((name) => [name, bindings[name as keyof typeof bindings]]));
    plan.bind(dbx, own);
    expect(calls).toEqual([{ sql: literal.sql, params: literal.params }]);
  });

  it("gives a repeated slot one placeholder per occurrence, all from one value", () => {
    const plan = prepare(or(FTS.title.eq(slots.query as never), FTS.ref.eq(slots.query as never)));
    expect(plan.sql).toBe("[[items_fts.title]] = {:s_p0} OR [[items_fts.ref]] = {:s_p1}");
    expect(plan.slots).toEqual(["query"]);
    expect(plan.bind(recordingDbx().dbx, { query: "q" })).toEqual({ sql: plan.sql, params: { s_p0: "q", s_p1: "q" } });
  });

  it("folds an or() with an always-true branch as the literal compile does and still requires and checks its slots", () => {
    const slotted = or(ITEMS.kind.notIn([]), ITEMS.kind.eq(slots.kind as never));
    expect(compileCondition(or(ITEMS.kind.notIn([]), ITEMS.kind.eq("a")).node, "s").sql).toBe("1 = 1");
    for (const [condition, sqlText, params] of [
      [slotted, "1 = 1", {}],
      [and(ITEMS.score.gt(1), slotted), "[[items.score]] > {:s_p0}", { s_p0: 1 }],
      [not(slotted), "NOT (1 = 1)", {}],
      [or(ITEMS.kind.notIn([]), exists(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.nickname.eq(slots.query as never)))), "1 = 1", {}],
    ] as const) {
      const plan = prepare(condition);
      expect(plan.sql).toBe(sqlText);
      expect(plan.slots.length).toBe(1);
      const name = plan.slots[0] as string;
      const { dbx, calls } = recordingDbx();
      plan.bind(dbx, name === "kind" ? { kind: "a" } : { query: "q" });
      expect(calls).toEqual([{ sql: sqlText, params }]);
      expect(() => plan.bind(dbx, {})).toThrow(`param() slot ${name} is missing`);
      expect(() => plan.bind(dbx, { [name]: 1 })).toThrow(PbQueryError);
      expect(() => compileCondition(condition.node, "s")).toThrow(/has no value/);
    }
    expect(or(ITEMS.kind.notIn([]), ITEMS.kind.eq("a"))).toBe(EMPTY_CONDITION);
  });

  it("declares a slot below the operand of an empty list without a placeholder", () => {
    const operand = caseWhen(ITEMS.kind.eq(slots.kind as never), 1).else(0);
    const literalOperand = caseWhen(ITEMS.kind.eq("a"), 1).else(0);
    for (const [slotted, literal] of [
      [operand.in([]), literalOperand.in([])],
      [operand.notIn([]), literalOperand.notIn([])],
    ] as const) {
      const plan = prepare(slotted);
      expect(plan.sql).toBe(compileCondition(literal.node, "s").sql);
      expect(plan.slots).toEqual(["kind"]);
      expect(plan.bind(recordingDbx().dbx, { kind: "a" })).toEqual({ sql: plan.sql, params: {} });
      expect(() => plan.bind(recordingDbx().dbx, {})).toThrow(/kind is missing/);
      expect(() => plan.bind(recordingDbx().dbx, { kind: "z" })).toThrow(/kind must be one of/);
      expect(() => compileCondition(slotted.node, "s")).toThrow(PbQueryError);
    }
  });

  it("rejects one name with two kinds or two lists, path() fields, and scopes and prefixes as dbxExp() does", () => {
    expect(() => prepare(and(ITEMS.ref.eq(param.text("x")), ITEMS.score.eq(param.int("x") as never)))).toThrow(PbQueryError);
    expect(() => prepare(and(ITEMS.kind.eq(param.oneOf("k", ["a"])), ITEMS.kind.ne(param.oneOf("k", ["a", "b"]))))).toThrow(PbQueryError);
    expect(() => prepare(path(POSTS.author, MEMBERS.nickname).eq(param.text("n") as never))).toThrow(PbQueryError);
    const condition = ITEMS.ref.eq(param.text("x"));
    const errorOf = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return error;
      }
      return undefined;
    };
    const { dbx } = recordingDbx();
    for (const [scope, prefix] of [
      [[], "s"],
      [[ITEMS, {}], "s"],
      [SCOPE, "a-b"],
      [SCOPE, "__proto__ x"],
    ] as const) {
      const prepared = errorOf(() => prepareDbxExp(scope as never, condition as never, prefix as never));
      const compiled = errorOf(() => dbxExp(dbx, scope as never, ITEMS.ref.eq("x") as never, prefix as never));
      expect(prepared).toBeInstanceOf(PbQueryError);
      expect(prepared).toEqual(compiled);
      expect((prepared as Error).constructor).toBe((compiled as Error).constructor);
    }
  });
});

describe("bind()", () => {
  const plan = prepare(
    and(
      FTS.title.eq(param.text("text")),
      ITEMS.score.eq(param.int("int")),
      ITEMS.score.gt(param.number("number")),
      unaryPlus(ITEMS.flag).ne(param.bool("bool")),
      ITEMS.at.lt(param.date("date")),
      ITEMS.kind.eq(param.oneOf("kind", ["a", "b"])),
    ),
  );
  const valid = { text: "t", int: 1, number: 1.5, bool: true, date: "2024-01-01", kind: "a" };
  const { dbx } = recordingDbx();

  it("validates every slot and names it", () => {
    for (const [key, value, message] of [
      ["text", undefined, /text must be a string/],
      ["text", null, /text must be a string/],
      ["text", 1, /text must be a string/],
      ["int", 1.5, /int must be a safe integer/],
      ["int", 2 ** 53, /int must be a safe integer/],
      ["number", Number.NaN, /number must be a finite number/],
      ["number", Number.POSITIVE_INFINITY, /number must be a finite number/],
      ["bool", "true", /bool must be a boolean/],
      ["date", new Date(Number.NaN), /date must be a date string or a valid Date/],
      ["date", 0, /date must be a date string or a valid Date/],
      ["kind", "c", /kind must be one of the allowed values/],
      ["kind", null, /kind must be one of the allowed values/],
    ] as const) {
      expect(() => plan.bind(dbx, { ...valid, [key]: value })).toThrow(PbQueryError);
      expect(() => plan.bind(dbx, { ...valid, [key]: value })).toThrow(message);
    }
    const { text: _, ...missing } = valid;
    void _;
    expect(() => plan.bind(dbx, missing)).toThrow(/text is missing/);
    expect(() => plan.bind(dbx, Object.assign(Object.create({ text: "t" }) as object, missing))).toThrow(/text is missing/);
  });

  it("rejects non-objects, arrays and unknown own keys, enumerable or not", () => {
    for (const value of [null, undefined, "x", 1, [valid]]) expect(() => plan.bind(dbx, value as never)).toThrow(PbQueryError);
    expect(() => plan.bind(dbx, { ...valid, extra: 1 })).toThrow(/"extra" is not a slot/);
    const hidden = Object.defineProperty({ ...valid }, "hidden", { value: 1, enumerable: false });
    expect(() => plan.bind(dbx, hidden)).toThrow(/"hidden" is not a slot/);
    expect(() => plan.bind(dbx, Object.assign(Object.create({ extra: 1 }) as object, valid))).not.toThrow();
  });

  it("converts dates like plain date values", () => {
    const { dbx: own, calls } = recordingDbx();
    plan.bind(own, { ...valid, date: day });
    expect(Object.values(calls[0]?.params ?? {})).toContain(compileCondition(ITEMS.at.lt(day).node, "s").params.s_p0);
  });

  it("binds slots named like Object.prototype members from own keys only, reading each once", () => {
    const names = prepare(and(FTS.title.eq(param.text("constructor")), FTS.ref.eq(param.text("prototype")), FTS.title.ne(param.text("toString"))));
    expect(() => names.bind(dbx, {})).toThrow(/constructor is missing/);
    let reads = 0;
    const values = Object.defineProperty({ prototype: "p", toString: "s" }, "constructor", {
      enumerable: true,
      get: () => {
        reads++;
        return "c";
      },
    });
    const { dbx: own, calls } = recordingDbx();
    names.bind(own, values as never);
    expect(reads).toBe(1);
    expect(calls[0]?.params).toEqual({ s_p0: "c", s_p1: "p", s_p2: "s" });
    expect(() => param.text("__proto__")).toThrow(InvalidIdentifierError);
  });
});

describe("prepared plans", () => {
  it("bind through the given dbx with a new parameter object each time and stay frozen", () => {
    const source = ["a", "b"];
    const kind = param.oneOf("kind", source as unknown as readonly ["a", "b"]);
    const plan = prepare(and(ITEMS.kind.eq(kind), ITEMS.score.gt(1)));
    source[0] = "z";
    const first = recordingDbx();
    const second = recordingDbx();
    plan.bind(first.dbx, { kind: "a" });
    plan.bind(second.dbx, { kind: "b" });
    plan.bind(first.dbx, { kind: "a" });
    expect(() => plan.bind(first.dbx, { kind: "z" })).toThrow(PbQueryError);
    expect(first.calls.map((call) => call.params)).toEqual([
      { s_p0: "a", s_p1: 1 },
      { s_p0: "a", s_p1: 1 },
    ]);
    expect(second.calls).toEqual([{ sql: plan.sql, params: { s_p0: "b", s_p1: 1 } }]);
    expect(first.calls[0]?.params).not.toBe(first.calls[1]?.params);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.slots)).toBe(true);
    expect(Object.isFrozen(kind.node)).toBe(true);
    expect(() => {
      (plan as { sql: string }).sql = "x";
    }).toThrow(TypeError);
    expect(() => (plan.slots as string[]).push("x")).toThrow(TypeError);
    expect(Object.keys(plan).sort()).toEqual(["bind", "slots", "sql"]);
  });

  it("read no condition node after prepare", () => {
    let reads = 0;
    /** A frozen copy of the node tree whose every property and element is a counting getter. */
    const count = (value: unknown): unknown => {
      if (typeof value !== "object" || value === null) return value;
      const copy: object = Array.isArray(value) ? [] : {};
      for (const key of Object.keys(value)) {
        const entry = count((value as Record<string, unknown>)[key]);
        Object.defineProperty(copy, key, {
          enumerable: true,
          get: () => {
            reads++;
            return entry;
          },
        });
      }
      return Object.freeze(copy);
    };
    const source = and(match(FTS, param.text("query")), unaryPlus(ITEMS.kind).eq(param.oneOf("kind", ["a", "b"])), ITEMS.score.gt(1));
    const condition = { node: count(source.node) };
    const plan = prepare(condition);
    const after = reads;
    expect(after).toBeGreaterThan(0);
    const { dbx } = recordingDbx();
    for (let i = 0; i < 100; i++) plan.bind(dbx, { query: `q${i}`, kind: i % 2 === 0 ? "a" : "b" });
    expect(reads).toBe(after);
  });
});
