import { alias, f, table } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import {
  add,
  bitAnd,
  bitNot,
  bitOr,
  caseOf,
  caseWhen,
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
  mod,
  mul,
  neg,
  notExists,
  notLike,
  row,
  select,
  shiftLeft,
  shiftRight,
  sub,
  value,
  type SqlExpr,
} from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

declare const nullFloat: () => unknown;
declare const nullString: () => unknown;

type App = JsvmApp & RawApp;
type Params = Record<string, unknown>;

/** A plain table; the n alias, LEFT JOINed on a condition r3 never meets, supplies NULL operands. */
const VALS = table("op_vals", { id: f.text(), a: f.number(), b: f.number(), t: f.text(), j: f.text() });
const N = alias(VALS, "n");

const SETUP = [
  "CREATE TABLE IF NOT EXISTS op_vals (id TEXT PRIMARY KEY, a INTEGER NOT NULL, b INTEGER NOT NULL, t TEXT NOT NULL, j TEXT NOT NULL)",
  "DELETE FROM op_vals",
  `INSERT INTO op_vals (id, a, b, t, j) VALUES
    ('r1', 7, 3, 'ab', '{"a":[1,2],"s":"x","n":5}'),
    ('r2', -5, 2, 'x%y', '{"a":[3],"s":"y","n":-1}'),
    ('r3', 0, 0, '_', '[10,20]'),
    ('r4', 12, -1, 'AB', '{"b":null}')`,
];

const FROM = "FROM op_vals o LEFT JOIN op_vals n ON n.id = o.id AND n.id <> 'r3'";

const pair = (pbq: () => unknown, hand: () => unknown) => ({ pbq: attempt(pbq), hand: attempt(hand) });

/** A deterministic generator (mulberry32), so every run builds the same trees. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Num = SqlExpr<{ value: number | null; nullable: boolean; tables: string; left: string }>;
type Txt = SqlExpr<{ value: string | null; nullable: boolean; tables: string; left: string }>;
/** One generated operand: the DSL expression and the hand-written SQL text of the same tree, fully parenthesized. */
interface Built<E> {
  readonly dsl: E;
  readonly sql: string;
}

/** Builds operator trees over integers, text and NULL with their raw SQL; plain values bind as {:hN}. */
function generator(seed: number) {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const params: Params = {};
  let count = 0;
  const bind = (v: unknown) => {
    const name = `h${count++}`;
    params[name] = v;
    return `{:${name}}`;
  };
  const binary: readonly [(a: never, b: never) => unknown, string][] = [
    [add as never, "+"],
    [sub as never, "-"],
    [mul as never, "*"],
    [mod as never, "%"],
    [bitAnd as never, "&"],
    [bitOr as never, "|"],
    [shiftLeft as never, "<<"],
    [shiftRight as never, ">>"],
  ];
  const num = (depth: number): Built<Num> => {
    if (depth === 0 || next() < 0.25) {
      const leaf = pick(["a", "b", "na", "nb", "int", "null"] as const);
      if (leaf === "a") return { dsl: VALS.a as never, sql: "o.a" };
      if (leaf === "b") return { dsl: VALS.b as never, sql: "o.b" };
      if (leaf === "na") return { dsl: N.a as never, sql: "n.a" };
      if (leaf === "nb") return { dsl: N.b as never, sql: "n.b" };
      if (leaf === "null") return { dsl: value(null) as never, sql: "NULL" };
      const n = Math.floor(next() * 17) - 8;
      return { dsl: value(n) as never, sql: bind(n) };
    }
    const shape = next();
    if (shape < 0.15) {
      const operand = num(depth - 1);
      return next() < 0.5 ? { dsl: bitNot(operand.dsl) as never, sql: `(~${operand.sql})` } : { dsl: neg(operand.dsl) as never, sql: `(-${operand.sql})` };
    }
    const [build, op] = pick(binary);
    const left = num(depth - 1);
    const right = num(depth - 1);
    return { dsl: build(left.dsl as never, right.dsl as never) as Num, sql: `(${left.sql} ${op} ${right.sql})` };
  };
  const txt = (depth: number): Built<Txt> => {
    if (depth === 0 || next() < 0.3) {
      const leaf = pick(["t", "nt", "text", "num"] as const);
      if (leaf === "t") return { dsl: VALS.t as never, sql: "o.t" };
      if (leaf === "nt") return { dsl: N.t as never, sql: "n.t" };
      if (leaf === "num") {
        const operand = num(1);
        return { dsl: concat(operand.dsl, "") as never, sql: `(${operand.sql} || ${bind("")})` };
      }
      const text = pick(["a", "x", "%", "_", "AB"]);
      return { dsl: value(text) as never, sql: bind(text) };
    }
    const left = txt(depth - 1);
    const right = txt(depth - 1);
    return { dsl: concat(left.dsl, right.dsl) as never, sql: `(${left.sql} || ${right.sql})` };
  };
  const condition = (): Built<{ readonly node: unknown; not(): unknown }> => {
    const kind = pick(["is", "isNot", "distinct", "notDistinct", "like", "notLike", "compare", "row"] as const);
    if (kind === "like" || kind === "notLike") {
      const left = txt(1);
      const pattern = pick(["a%", "%b", "x!%y", "_", "!_", "%"]);
      const escape = next() < 0.5;
      const build = kind === "like" ? like : notLike;
      const dsl = escape ? build(left.dsl, pattern, { escape: "!" }) : build(left.dsl, pattern);
      return { dsl: dsl as never, sql: `${left.sql} ${kind === "like" ? "LIKE" : "NOT LIKE"} ${bind(pattern)}${escape ? ` ESCAPE ${bind("!")}` : ""}` };
    }
    const left = num(2);
    const right = num(1);
    if (kind === "compare") return { dsl: left.dsl.gt(right.dsl as never) as never, sql: `${left.sql} > ${right.sql}` };
    if (kind === "row") {
      const other = num(1);
      return { dsl: row(left.dsl, VALS.b).lte(row(right.dsl, other.dsl)) as never, sql: `(${left.sql}, o.b) <= (${right.sql}, ${other.sql})` };
    }
    const ops = { is: [is, "IS"], isNot: [isNot, "IS NOT"], distinct: [isDistinctFrom, "IS DISTINCT FROM"], notDistinct: [isNotDistinctFrom, "IS NOT DISTINCT FROM"] } as const;
    const [build, op] = ops[kind];
    return { dsl: build(left.dsl, right.dsl as never) as never, sql: `${left.sql} ${op} ${right.sql}` };
  };
  return { num, txt, condition, params };
}

/** Each generated tree selected through the DSL and through the hand-written SQL of the same tree; conditions keep NULL apart. */
function generated(app: App, seed: number) {
  const db = createDbx(app);
  const trees: unknown[] = [];
  for (let i = 0; i < 40; i++) {
    const gen = generator(seed * 1000 + i);
    const n = gen.num(3);
    const t = gen.txt(2);
    const c = gen.condition();
    // A condition observed as 1, 0 or NULL: WHERE alone cannot tell false from unknown.
    const truth = caseWhen(c.dsl as never, 1)
      .when(c.dsl.not() as never, 0)
      .as("c");
    trees.push({
      sql: `${n.sql} | ${t.sql} | ${c.sql}`,
      ...pair(
        () =>
          db
            .select(VALS.id, n.dsl.as("n"), t.dsl.as("t"), truth)
            .from(VALS)
            .leftJoin(N)
            .on(N.id.eq(VALS.id).and(N.id.ne("r3")))
            .orderBy(VALS.id.asc())
            .fetch(),
        () =>
          rawRows(
            app,
            `SELECT o.id AS id, ${n.sql} AS n, ${t.sql} AS t, CASE WHEN ${c.sql} THEN 1 WHEN NOT (${c.sql}) THEN 0 END AS c ${FROM} ORDER BY o.id`,
            gen.params,
            { id: "", n: nullFloat(), t: nullString(), c: nullFloat() },
          ),
      ),
    });
  }
  return trees;
}

/** Fixed trees against SQL written with SQLite's own precedence and minimal parentheses. */
function precedence(app: App) {
  const db = createDbx(app);
  const run = (dsl: Num, sql: string) =>
    pair(
      () => db.select(VALS.id, dsl.as("v")).from(VALS).orderBy(VALS.id.asc()).fetch(),
      () => rawRows(app, `SELECT id, ${sql} AS v FROM op_vals o ORDER BY id`, {}, { id: "", v: nullFloat() }),
    );
  return {
    // * and % bind tighter than +, and share one level, left to right.
    mulMod: run(add(VALS.a, mod(mul(VALS.b, 5), 3)), "a + b * 5 % 3"),
    // & | << >> share one level, left to right, below + and -.
    bits: run(shiftLeft(bitOr(bitAnd(VALS.a, 6), 1), 2), "a & 6 | 1 << 2"),
    shiftSum: run(shiftRight(add(VALS.a, 8), sub(VALS.b, 1)), "a + 8 >> b - 1"),
    // ~ and unary minus bind tighter than any binary operator.
    unary: run(bitAnd(bitNot(VALS.a), neg(VALS.b)), "~a & -b"),
    // || binds tighter than *, so 'x' || a * 2 multiplies the concatenation.
    concat: pair(
      () => db.select(VALS.id, concat(VALS.t, VALS.a).as("v")).from(VALS).where(concat(VALS.t, VALS.a).eq("ab7")).fetch(),
      () => rawRows(app, "SELECT id, t || a AS v FROM op_vals WHERE t || a = 'ab7'", {}, { id: "", v: "" }),
    ),
  };
}

function operatorCases(app: App) {
  const db = createDbx(app);
  const hand = (sql: string, params: Params, shape: Record<string, unknown>) => () => rawRows(app, `SELECT o.id AS id, ${sql} ${FROM} ORDER BY o.id`, params, { id: "", ...shape });
  return {
    arithmetic: pair(
      () =>
        db
          .select(VALS.id, mod(VALS.a, VALS.b).as("m"), bitAnd(N.a, 6).as("x"), bitOr(VALS.a, 8).as("o"), bitNot(VALS.a).as("n"), shiftLeft(VALS.a, 2).as("l"), shiftRight(VALS.a, 1).as("r"))
          .from(VALS)
          .leftJoin(N)
          .on(N.id.eq(VALS.id).and(N.id.ne("r3")))
          .orderBy(VALS.id.asc())
          .fetch(),
      hand("o.a % o.b AS m, n.a & 6 AS x, o.a | 8 AS o, ~o.a AS n, o.a << 2 AS l, o.a >> 1 AS r", {}, { m: nullFloat(), x: nullFloat(), o: -0, n: -0, l: -0, r: -0 }),
    ),
    concat: pair(
      () =>
        db
          .select(VALS.id, concat(VALS.t, "-", VALS.a).as("c"), concat(VALS.t, N.t).as("n"))
          .from(VALS)
          .leftJoin(N)
          .on(N.id.eq(VALS.id).and(N.id.ne("r3")))
          .orderBy(VALS.id.asc())
          .fetch(),
      hand("o.t || '-' || o.a AS c, o.t || n.t AS n", {}, { c: "", n: nullString() }),
    ),
    is: pair(
      () =>
        db
          .select(VALS.id)
          .from(VALS)
          .leftJoin(N)
          .on(N.id.eq(VALS.id).and(N.id.ne("r3")))
          .where(is(N.a, null).or(isNot(N.a, 7).and(isDistinctFrom(N.b, VALS.b).not()), isNotDistinctFrom(N.a, 12)))
          .orderBy(VALS.id.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          `SELECT o.id AS id ${FROM} WHERE n.a IS NULL OR (n.a IS NOT 7 AND NOT (n.b IS DISTINCT FROM o.b)) OR n.a IS NOT DISTINCT FROM 12 ORDER BY o.id`,
          {},
          { id: "" },
        ),
    ),
    like: pair(
      () =>
        ["a%", "x!%y", "x%", "!_"].map((pattern) =>
          db
            .select(VALS.id)
            .from(VALS)
            .where(pattern.includes("!") ? like(VALS.t, pattern, { escape: "!" }) : like(VALS.t, pattern))
            .orderBy(VALS.id.asc())
            .fetch(),
        ),
      () =>
        [
          ["a%", ""],
          ["x!%y", " ESCAPE '!'"],
          ["x%", ""],
          ["!_", " ESCAPE '!'"],
        ].map(([pattern, escape]) => rawRows(app, `SELECT id FROM op_vals WHERE t LIKE {:p}${escape} ORDER BY id`, { p: pattern }, { id: "" })),
    ),
    notLike: pair(
      () => db.select(VALS.id).from(VALS).where(notLike(VALS.t, "%!%%", { escape: "!" }).and(notLike(VALS.t, "a_"))).orderBy(VALS.id.asc()).fetch(),
      () => rawRows(app, "SELECT id FROM op_vals WHERE t NOT LIKE '%!%%' ESCAPE '!' AND t NOT LIKE 'a_' ORDER BY id", {}, { id: "" }),
    ),
    json: pair(
      () =>
        db
          .select(VALS.id, jsonPart(VALS.j, "$.a").as("a"), jsonValue(VALS.j, "$.s").as("s"), jsonValue(jsonPart(VALS.j, "$.a"), 0).as("i"), jsonValue(VALS.j, 1).as("x"))
          .from(VALS)
          .orderBy(VALS.id.asc())
          .fetch(),
      () =>
        rawRows(app, "SELECT id, j -> '$.a' AS a, j ->> '$.s' AS s, (j -> '$.a') ->> 0 AS i, j ->> 1 AS x FROM op_vals ORDER BY id", {}, {
          id: "",
          a: nullString(),
          s: nullString(),
          i: nullString(),
          x: nullString(),
        }),
    ),
    jsonNumber: pair(
      () => db.select(VALS.id).from(VALS).where(fn.abs(jsonValue(VALS.j, "$.n") as never).gt(2)).orderBy(VALS.id.asc()).fetch(),
      () => rawRows(app, "SELECT id FROM op_vals WHERE abs(j ->> '$.n') > 2 ORDER BY id", {}, { id: "" }),
    ),
    rowCompare: pair(
      () =>
        db
          .select(VALS.id)
          .from(VALS)
          .where(row(VALS.a, VALS.b).eq(row(7, 3)).or(row(VALS.a, VALS.b).lt(row(0, 1)), row(VALS.a, VALS.t).gte(row(12, "AB"))))
          .orderBy(VALS.id.asc())
          .fetch(),
      () => rawRows(app, "SELECT id FROM op_vals WHERE (a, b) = (7, 3) OR (a, b) < (0, 1) OR (a, t) >= (12, 'AB') ORDER BY id", {}, { id: "" }),
    ),
    rowNull: pair(
      () =>
        db
          .select(VALS.id, caseWhen(row(N.a, VALS.b).eq(row(0, 0)), 1).when(row(N.a, VALS.b).ne(row(0, 0)), 0).as("c"))
          .from(VALS)
          .leftJoin(N)
          .on(N.id.eq(VALS.id).and(N.id.ne("r3")))
          .orderBy(VALS.id.asc())
          .fetch(),
      hand("CASE WHEN (n.a, o.b) = (0, 0) THEN 1 WHEN (n.a, o.b) <> (0, 0) THEN 0 END AS c", {}, { c: nullFloat() }),
    ),
    rowIn: pair(
      () =>
        db
          .select(VALS.id)
          .from(VALS)
          .where(row(VALS.a, VALS.b).in([row(7, 3), row(0, 0)]).or(row(VALS.a, VALS.t).in(select(N.a, N.t).from(N).where(N.id.eq("r4")))))
          .orderBy(VALS.id.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT id FROM op_vals WHERE (a, b) IN (VALUES (7, 3), (0, 0)) OR (a, t) IN (SELECT n.a, n.t FROM op_vals n WHERE n.id = 'r4') ORDER BY id",
          {},
          { id: "" },
        ),
    ),
    rowNotIn: pair(
      () => db.select(VALS.id).from(VALS).where(row(VALS.a, VALS.b).notIn([row(7, 3)])).orderBy(VALS.id.asc()).fetch(),
      () => rawRows(app, "SELECT id FROM op_vals WHERE (a, b) NOT IN (VALUES (7, 3)) ORDER BY id", {}, { id: "" }),
    ),
    rowArity: attempt(() => row(VALS.a, VALS.b).eq(row(1, 2, 3) as never)),
    rowQueryArity: attempt(() => row(VALS.a, VALS.b).in(select(N.a).from(N) as never)),
    handArity: attempt(() => rawRows(app, "SELECT id FROM op_vals WHERE (a, b) = (1, 2, 3)", {}, { id: "" })),
    caseOf: pair(
      () =>
        db
          .select(
            VALS.id,
            caseOf(VALS.a).when(7, "seven").when(0, "zero").else("other").as("e"),
            caseOf(N.a).when(VALS.a, "same").as("o"),
            caseOf(VALS.t).when("ab", VALS.a).when("AB", VALS.b).else(0).as("n"),
          )
          .from(VALS)
          .leftJoin(N)
          .on(N.id.eq(VALS.id).and(N.id.ne("r3")))
          .orderBy(VALS.id.asc())
          .fetch(),
      hand("CASE o.a WHEN 7 THEN 'seven' WHEN 0 THEN 'zero' ELSE 'other' END AS e, CASE n.a WHEN o.a THEN 'same' END AS o, CASE o.t WHEN 'ab' THEN o.a WHEN 'AB' THEN o.b ELSE 0 END AS n", {}, {
        e: "",
        o: nullString(),
        n: -0,
      }),
    ),
    values: pair(
      () => db.select(value(5).as("n"), value("a'b").as("s"), value(null).as("z")).fetch(),
      () => rawRows(app, "SELECT {:n} AS n, {:s} AS s, NULL AS z", { n: 5, s: "a'b" }, { n: -0, s: "", z: nullString() }),
    ),
  };
}

/** CURRENT_* inside one statement equal date('now'), time('now') and datetime('now'), which SQLite fixes per statement. */
function formCases(app: App) {
  const db = createDbx(app);
  const ids = (sql: string, params: Params) => rawRows(app, `SELECT o.id AS id FROM op_vals o WHERE ${sql} ORDER BY o.id`, params, { id: "" });
  return {
    comparisons: pair(
      () =>
        db
          .select(VALS.id, mul(VALS.a, 2).as("m"), sub(VALS.a, VALS.b).as("s"), mul(add(VALS.a, 1), 2).as("p"))
          .from(VALS)
          .where(VALS.a.gt(-10).and(VALS.a.lt(7).or(VALS.b.lte(-1))))
          .orderBy(VALS.id.asc())
          .fetch(),
      () =>
        rawRows(
          app,
          "SELECT o.id AS id, o.a * {:two} AS m, o.a - o.b AS s, (o.a + {:one}) * {:two} AS p FROM op_vals o WHERE o.a > {:lo} AND (o.a < {:hi} OR o.b <= {:neg}) ORDER BY o.id",
          { two: 2, one: 1, lo: -10, hi: 7, neg: -1 },
          { id: "", m: -0, s: -0, p: -0 },
        ),
    ),
    negations: pair(
      () => [
        db.select(VALS.id).from(VALS).where(VALS.a.eq(7).not()).orderBy(VALS.id.asc()).fetch(),
        db.select(VALS.id).from(VALS).where(VALS.a.notBetween(0, 7)).orderBy(VALS.id.asc()).fetch(),
        db.select(VALS.id).from(VALS).where(notExists(select(N.id).from(N).where(N.a.eq(VALS.b)))).orderBy(VALS.id.asc()).fetch(),
        db.select(VALS.id).from(VALS).where(VALS.a.notIn(select(N.b).from(N))).orderBy(VALS.id.asc()).fetch(),
      ],
      () => [
        ids("NOT (o.a = {:a})", { a: 7 }),
        ids("o.a NOT BETWEEN {:lo} AND {:hi}", { lo: 0, hi: 7 }),
        ids("NOT EXISTS (SELECT 1 FROM op_vals n WHERE n.a = o.b)", {}),
        ids("o.a NOT IN (SELECT n.b FROM op_vals n)", {}),
      ],
    ),
  };
}

function timeCases(app: App) {
  const db = createDbx(app);
  const pbq = db
    .select(
      currentDate().as("d"),
      currentTime().as("t"),
      currentTimestamp().as("ts"),
      fn.date("now").as("d2"),
      fn.strftime("%H:%M:%S", "now").as("t2"),
      fn.datetime("now").as("ts2"),
    )
    .fetchOne();
  const hand = rawRows(app, "SELECT CURRENT_DATE AS d, CURRENT_TIME AS t, CURRENT_TIMESTAMP AS ts", {}, { d: "", t: "", ts: "" })[0];
  const filtered = pair(
    () => db.select(VALS.id).from(VALS).where(currentDate().gt("2000-01-01").and(currentTimestamp().lt("9999-01-01"))).orderBy(VALS.id.asc()).fetch(),
    () => rawRows(app, "SELECT id FROM op_vals WHERE CURRENT_DATE > '2000-01-01' AND CURRENT_TIMESTAMP < '9999-01-01' ORDER BY id", {}, { id: "" }),
  );
  return { pbq, hand, filtered };
}

export function run(app: App, name: string, arg: string): unknown {
  try {
    switch (name) {
      case "setup":
        for (const sql of SETUP) app.db().newQuery(sql).bind({}).execute();
        return rawRows(app, "SELECT COUNT(*) AS n FROM op_vals", {}, { n: 0 })[0];
      case "generated":
        return generated(app, Number(arg));
      case "precedence":
        return precedence(app);
      case "operators":
        return operatorCases(app);
      case "time":
        return timeCases(app);
      case "forms":
        return formCases(app);
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: String(error) };
  }
}
