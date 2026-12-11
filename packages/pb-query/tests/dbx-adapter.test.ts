import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NoRowsError, PbQueryError, TooManyRowsError } from "../src/index.js";
import { createDbx, type JsvmApp, type JsvmDbx, type JsvmDbxHelpers, type JsvmSelectQuery } from "../src/jsvm.js";
import { add, avg, caseWhen, count, div, fn, jsonRows, max, scalar, select, sql, sum } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

type Model = Record<string, unknown>;
const NULL_STRING = { null: "string" };
const NULL_FLOAT = { null: "float" };
const NULL_BOOL = { null: "bool" };

const helpers = {
  DynamicModel: function DynamicModel(this: Model, shape: Model) {
    Object.assign(this, shape);
  },
  arrayOf: (model: Model) => Object.assign([] as Model[], { model }),
  nullString: () => NULL_STRING,
  nullInt: () => ({ null: "int" }),
  nullFloat: () => NULL_FLOAT,
  nullBool: () => NULL_BOOL,
};

beforeEach(() => {
  Object.assign(globalThis, helpers);
});

afterEach(() => {
  for (const name of Object.keys(helpers)) delete (globalThis as Record<string, unknown>)[name];
});

function stub(rows: Model[]) {
  const calls: unknown[][] = [];
  const shapes: Model[] = [];
  const builder: JsvmSelectQuery = new Proxy({} as JsvmSelectQuery, {
    get: (_, method: string) =>
      (...args: unknown[]) => {
        calls.push([method, ...args]);
        if (method !== "all") return builder;
        const target = args[0] as Model[] & { model: Model };
        shapes.push({ ...target.model });
        const limit = / LIMIT (\d+)(?: OFFSET \d+)?$/.exec(String(calls[0]?.[1]))?.[1];
        target.push(...rows.slice(0, limit === undefined ? rows.length : Number(limit)));
        return undefined;
      },
  });
  const app = {
    db: () => ({
      select: (...columns: string[]) => {
        calls.length = 0;
        calls.push(["select", ...columns]);
        return builder;
      },
      newQuery: (sql: string) => {
        calls.length = 0;
        calls.push(["newQuery", sql]);
        return builder;
      },
    }),
  } as unknown as JsvmApp;
  const dbx: JsvmDbx = { exp: (sql: string) => ({ exp: sql }) };
  return { app, dbx, calls, shapes };
}

describe("createDbx", () => {
  it("runs the compiled select through newQuery and scans typed rows", () => {
    const { app, dbx, calls, shapes } = stub([
      { userId: "m1", name: "ann", title: "hello", extra: 1 },
      { userId: "m3", name: "cat", title: null },
    ]);
    const rows = createDbx(app, dbx)
      .select(MEMBERS.id.as("userId"), MEMBERS.nickname.as("name"), POSTS.title)
      .from(MEMBERS)
      .leftJoin(POSTS)
      .on(POSTS.author.eq(MEMBERS.id))
      .where(MEMBERS.nickname.ne("").and(MEMBERS.level.gte(18)))
      .orderBy(MEMBERS.nickname.desc(), MEMBERS.id.asc())
      .limit(20)
      .offset(1)
      .fetch();
    expect(calls).toEqual([
      [
        "newQuery",
        "SELECT [[members.id]] AS [[userId]], [[members.nickname]] AS [[name]], [[posts.title]] AS [[title]] FROM {{members}} LEFT JOIN {{posts}} ON [[posts.author]] = [[members.id]] WHERE [[members.nickname]] <> {:p0} AND [[members.level]] >= {:p1} ORDER BY [[members.nickname]] DESC, [[members.id]] ASC LIMIT 20 OFFSET 1",
      ],
      ["bind", { p0: "", p1: 18 }],
      ["all", expect.anything()],
    ]);
    expect(shapes).toEqual([{ userId: "", name: "", title: NULL_STRING }]);
    expect(rows).toEqual([
      { userId: "m1", name: "ann", title: "hello" },
      { userId: "m3", name: "cat", title: null },
    ]);
  });

  it("derives DynamicModel defaults from SQL storage and nullability", () => {
    const { app, dbx, calls, shapes } = stub([]);
    createDbx(app, dbx)
      .selectDistinct(POSTS.score, POSTS.published, POSTS.meta, POSTS.tags, MEMBERS.level, MEMBERS.nickname)
      .from(POSTS)
      .innerJoin(MEMBERS)
      .on(POSTS.author.eq(MEMBERS.id))
      .fetch();
    expect(calls.map((c) => c[0])).toEqual(["newQuery", "bind", "all"]);
    expect(calls[0]?.[1]).toMatch(/^SELECT DISTINCT .* INNER JOIN \{\{members\}\} ON /);
    expect(shapes).toEqual([{ score: -0, published: false, meta: NULL_STRING, tags: "", level: -0, nickname: "" }]);
    expect(Object.is(shapes[0]?.score, -0)).toBe(true);

    createDbx(app, dbx).select(POSTS.score, POSTS.published).from(MEMBERS).leftJoin(POSTS).on(POSTS.author.eq(MEMBERS.id)).fetch();
    expect(shapes[1]).toEqual({ score: NULL_FLOAT, published: NULL_BOOL });
  });

  it("fetchFirst and fetchOne cap the limit at 1 and 2", () => {
    const two = stub([{ id: "a" }, { id: "b" }]);
    const db = createDbx(two.app, two.dbx);
    expect(db.select(POSTS.id).from(POSTS).fetchFirst()).toEqual({ id: "a" });
    expect(two.calls[0]?.[1]).toMatch(/ LIMIT 1$/);
    expect(() => db.select(POSTS.id).from(POSTS).fetchOne()).toThrow(TooManyRowsError);
    expect(two.calls[0]?.[1]).toMatch(/ LIMIT 2$/);

    const none = stub([]);
    expect(createDbx(none.app, none.dbx).select(POSTS.id).from(POSTS).fetchFirst()).toBeNull();
    expect(() => createDbx(none.app, none.dbx).select(POSTS.id).from(POSTS).fetchOne()).toThrow(NoRowsError);
    expect(() => createDbx(two.app, two.dbx).select(POSTS.id).from(POSTS).limit(1).fetchOne()).toThrow(TooManyRowsError);
    expect(two.calls[0]?.[1]).toMatch(/ LIMIT 2$/);
  });

  it("propagates native errors unchanged and requires the JSVM globals only when executing", () => {
    const failure = new Error("SQL logic error: no such column");
    const app = {
      db: () => {
        throw failure;
      },
    } as unknown as JsvmApp;
    const query = createDbx(app, { exp: () => ({}) }).select(POSTS.id).from(POSTS);
    expect(() => query.fetch()).toThrow(failure);
    delete (globalThis as Record<string, unknown>).DynamicModel;
    expect(() => query.fetch()).toThrow(PbQueryError);
  });

  it("scans with injected helpers without JSVM globals, falls back per helper to the globals and throws when one is missing in both", () => {
    for (const name of Object.keys(helpers)) delete (globalThis as Record<string, unknown>)[name];
    const { app, dbx, shapes } = stub([{ id: "a", title: "x" }]);
    // The fake DynamicModel is a plain constructor function, which TypeScript does not treat as `new`-able.
    const typed = helpers as unknown as JsvmDbxHelpers;
    const injected = { ...typed, nullString: () => ({ null: "injected" }) };
    const db = createDbx(app, dbx, { helpers: injected });
    expect(db.select(POSTS.id, POSTS.title).from(POSTS).fetch()).toEqual([{ id: "a", title: "x" }]);
    const nullable = db.select(fn.nullif(POSTS.title, "").as("t")).from(POSTS);
    nullable.fetch();
    expect(shapes.at(-1)).toEqual({ t: { null: "injected" } });

    const { DynamicModel, ...rest } = typed;
    const partial = createDbx(app, dbx, { helpers: rest }).select(POSTS.id).from(POSTS);
    expect(() => partial.fetch()).toThrow(PbQueryError);
    Object.assign(globalThis, { DynamicModel });
    expect(partial.fetch()).toEqual([{ id: "a" }]);
  });

  it("runs GROUP BY and HAVING through newQuery with aggregate slots", () => {
    const { app, dbx, calls, shapes } = stub([]);
    createDbx(app, dbx)
      .select(POSTS.author, count().as("total"), sum(POSTS.score).as("scoreSum"), max(POSTS.title).as("last"), avg(POSTS.score).as("mean"))
      .from(POSTS)
      .groupBy(POSTS.author)
      .having(count().gt(1))
      .fetch();
    expect(calls.slice(0, 2)).toEqual([
      [
        "newQuery",
        "SELECT [[posts.author]] AS [[author]], COUNT(*) AS [[total]], SUM([[posts.score]]) AS [[scoreSum]], MAX([[posts.title]]) AS [[last]], AVG([[posts.score]]) AS [[mean]] FROM {{posts}} GROUP BY [[posts.author]] HAVING COUNT(*) > {:p0}",
      ],
      ["bind", { p0: 1 }],
    ]);
    expect(shapes).toEqual([{ author: "", total: 0, scoreSum: NULL_FLOAT, last: NULL_STRING, mean: NULL_FLOAT }]);
  });

  it("runs compound queries and raw fragments through newQuery", () => {
    const { app, dbx, calls, shapes } = stub([{ title: "a" }, { title: "b" }]);
    const db = createDbx(app, dbx);
    const rows = db
      .select(POSTS.title)
      .from(POSTS)
      .where(POSTS.score.gt(1))
      .union(select(fn.lower(MEMBERS.nickname).as("title")).from(MEMBERS))
      .limit(5)
      .fetch();
    expect(rows).toEqual([{ title: "a" }, { title: "b" }]);
    expect(calls).toEqual([
      [
        "newQuery",
        "SELECT [[posts.title]] AS [[title]] FROM {{posts}} WHERE [[posts.score]] > {:p0} UNION SELECT LOWER([[members.nickname]]) AS [[title]] FROM {{members}} LIMIT 5",
      ],
      ["bind", { p0: 1 }],
      ["all", expect.anything()],
    ]);
    expect(db.select(POSTS.title).from(POSTS).unionAll(select(POSTS.title).from(POSTS)).fetchFirst()).toEqual({ title: "a" });
    expect(calls[0]?.[1]).toMatch(/LIMIT 1$/);

    db.select(POSTS.id, scalar(select(count().as("n")).from(MEMBERS)).as("members")).from(POSTS).where(sql`${POSTS.title} MATCH ${"x"}`).fetch();
    expect(calls[0]).toEqual([
      "newQuery",
      "SELECT [[posts.id]] AS [[id]], (SELECT COUNT(*) AS [[n]] FROM {{members}}) AS [[members]] FROM {{posts}} WHERE ([[posts.title]] MATCH {:p0})",
    ]);
    expect(shapes.at(-1)).toEqual({ id: "", members: { null: "int" } });
  });

  it("scans selected raw expressions with the caller-chosen scan type", () => {
    const { app, dbx, shapes } = stub([]);
    createDbx(app, dbx)
      .select(
        sql<string>`upper(${"x"})`.as("plain"),
        sql.text`upper(${POSTS.title})`.as("text"),
        sql.int`instr(${POSTS.title}, ${"a"})`.as("position"),
        sql.real`${POSTS.score} * ${1.5}`.as("weighted"),
        sql.bool`${POSTS.score} > ${3}`.as("high"),
      )
      .from(POSTS)
      .fetch();
    expect(shapes.at(-1)).toEqual({ plain: NULL_STRING, text: NULL_STRING, position: { null: "int" }, weighted: NULL_FLOAT, high: NULL_BOOL });
  });

  it("unwraps nullable slots with valueOf, keeps NULL as null and leaves non-null slots untouched", () => {
    // Mirrors the JSVM: a non-NULL nullable value scans as a wrapper whose valueOf() is the primitive; Boolean(wrapper) is always true.
    const wrap = (value: unknown) => ({ valueOf: () => value });
    const { app, dbx } = stub([
      { title: "", score: -0, published: true, text: wrap(""), weighted: wrap(0), high: wrap(false), position: wrap(1.5) },
      { title: "x", score: 2.5, published: false, text: null, weighted: undefined, high: null, position: wrap(3) },
    ]);
    const rows = createDbx(app, dbx)
      .select(
        POSTS.title,
        POSTS.score,
        POSTS.published,
        sql.text`upper(${POSTS.title})`.as("text"),
        sql.real`${POSTS.score} * ${1.5}`.as("weighted"),
        sql.bool`${POSTS.score} > ${3}`.as("high"),
        sql.int`instr(${POSTS.title}, ${"a"})`.as("position"),
      )
      .from(POSTS)
      .fetch();
    expect(rows).toStrictEqual([
      { title: "", score: -0, published: true, text: "", weighted: 0, high: false, position: 1.5 },
      { title: "x", score: 2.5, published: false, text: null, weighted: null, high: null, position: 3 },
    ]);
  });

  it("keeps the scan shape in select order, with its placeholders, for joined, aggregate, arithmetic and CASE columns", () => {
    const { app, dbx, shapes } = stub([]);
    createDbx(app, dbx)
      .select(
        POSTS.score.as("z"),
        MEMBERS.nickname.as("a"),
        count().as("m"),
        add(POSTS.score, 1).as("b"),
        div(POSTS.score, 2).as("half"),
        fn.length(MEMBERS.nickname).as("size"),
        fn.coalesce(MEMBERS.nickname, "none").as("shown"),
        caseWhen(POSTS.published.eq(true), 1).else(0).as("flag"),
        caseWhen(POSTS.published.eq(true), "yes").as("word"),
      )
      .from(POSTS)
      .leftJoin(MEMBERS)
      .on(MEMBERS.id.eq(POSTS.author))
      .groupBy(POSTS.id)
      .fetch();
    const shape = shapes[0] as Model;
    expect(Object.keys(shape)).toEqual(["z", "a", "m", "b", "half", "size", "shown", "flag", "word"]);
    expect(shape).toStrictEqual({
      z: -0,
      a: NULL_STRING,
      m: 0,
      b: -0,
      half: NULL_FLOAT,
      size: { null: "int" },
      shown: "",
      flag: -0,
      word: NULL_STRING,
    });
  });

  it("scans the members of a compound as nullable when any member is", () => {
    const { app, dbx, shapes } = stub([]);
    createDbx(app, dbx)
      .select(POSTS.title.as("label"), POSTS.score.as("n"))
      .from(POSTS)
      .union(select(MEMBERS.nickname.as("label"), sql.real`NULL`.as("n")).from(MEMBERS) as never)
      .fetch();
    expect(shapes).toEqual([{ label: "", n: NULL_FLOAT }]);
  });

  it("asks for at most one row with fetchFirst, keeps a smaller limit and the offset, and leaves the query unchanged", () => {
    const { app, dbx, calls } = stub([{ id: "a" }]);
    const base = createDbx(app, dbx).select(POSTS.id).from(POSTS);
    base.limit(5).offset(3).fetchFirst();
    expect(calls[0]?.[1]).toMatch(/ LIMIT 1 OFFSET 3$/);
    expect(base.limit(0).fetchFirst()).toBeNull();
    expect(calls[0]?.[1]).toMatch(/ LIMIT 0$/);
    base.offset(3).fetch();
    expect(calls[0]?.[1]).toMatch(/ LIMIT -1 OFFSET 3$/);
    base.limit(5).fetchOne();
    expect(calls[0]?.[1]).toMatch(/ LIMIT 2$/);
    base.fetch();
    expect(calls[0]?.[1]).toBe("SELECT [[posts.id]] AS [[id]] FROM {{posts}}");
  });

  it("binds a jsonRows source after the parameters of the other clauses", () => {
    const { app, dbx, calls, shapes } = stub([{ id: "a", n: 1 }]);
    const src = jsonRows("src", [{ id: "a", n: 1 }], { id: "text", n: "number" });
    expect(createDbx(app, dbx).select(src.id.as("id"), src.n.as("n")).from(src).where(src.id.ne("x")).fetch()).toStrictEqual([{ id: "a", n: 1 }]);
    expect(calls).toEqual([
      ["newQuery", expect.stringMatching(/ FROM json_each\(\{:p1\}\) \[\[src\]\] WHERE .*\{:p0\}$/)],
      ["bind", { p0: "x", p1: '[{"id":"a","n":1}]' }],
      ["all", expect.anything()],
    ]);
    expect(Object.keys(shapes[0] as Model)).toEqual(["id", "n"]);
  });
});
