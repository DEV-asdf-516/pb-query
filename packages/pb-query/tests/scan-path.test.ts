import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compileSelectParts } from "../src/compiler/sql.js";
import { createDbx, type JsvmApp, type JsvmDbx, type JsvmSelectQuery } from "../src/jsvm.js";
import { count, sql } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

type Model = Record<string, unknown>;

const helpers = {
  DynamicModel: function DynamicModel(this: Model, shape: Model) {
    Object.assign(this, shape);
  },
  arrayOf: () => [] as Model[],
  nullString: () => ({ null: "string" }),
  nullInt: () => ({ null: "int" }),
  nullFloat: () => ({ null: "float" }),
  nullBool: () => ({ null: "bool" }),
};

beforeEach(() => {
  Object.assign(globalThis, helpers);
});

afterEach(() => {
  for (const name of Object.keys(helpers)) delete (globalThis as Record<string, unknown>)[name];
});

/** Serves fresh native-like models per run: rowsFor(params) decides the rows from the bound params. */
function stub(rowsFor: (params: Record<string, unknown>) => Model[]) {
  const runs: unknown[][][] = [];
  let params: Record<string, unknown> = {};
  const builder: JsvmSelectQuery = new Proxy({} as JsvmSelectQuery, {
    get: (_, method: string) =>
      (...args: unknown[]) => {
        (runs.at(-1) as unknown[][]).push([method, ...args]);
        if (method === "bind") params = args[0] as Record<string, unknown>;
        if (method !== "all") return builder;
        (args[0] as Model[]).push(...rowsFor(params).map((row) => ({ ...row })));
        return undefined;
      },
  });
  const app = {
    db: () => ({
      select: (...columns: string[]) => {
        runs.push([["select", ...columns]]);
        return builder;
      },
      newQuery: (text: string) => {
        runs.push([["newQuery", text]]);
        return builder;
      },
    }),
  } as unknown as JsvmApp;
  const dbx: JsvmDbx = { exp: (text: string) => ({ exp: text }) };
  return { app, dbx, runs };
}

describe("dbx scan", () => {
  it("returns the same rows on repeated runs and keeps them apart from other queries and earlier results", () => {
    const wrap = (value: unknown) => ({ valueOf: () => value });
    const byParam: Record<number, Model[]> = {
      1: [
        { title: "a", score: wrap(1.5) },
        { title: "b", score: null },
      ],
      2: [{ id: "m1", total: 3 }],
      5: [{ title: "c", score: wrap(7) }],
    };
    const { app, dbx } = stub((params) => byParam[params.p0 as number] ?? []);
    const db = createDbx(app, dbx);
    const posts = db.select(POSTS.title, sql.real`${POSTS.score}`.as("score")).from(POSTS).where(POSTS.score.gt(1));
    const members = db.select(MEMBERS.id, count().as("total")).from(MEMBERS).where(MEMBERS.level.gt(2)).groupBy(MEMBERS.id);
    const expected = [
      { title: "a", score: 1.5 },
      { title: "b", score: null },
    ];

    const first = posts.fetch();
    expect(first).toStrictEqual(expected);
    (first[0] as Model).title = "changed";
    expect(members.fetch()).toStrictEqual([{ id: "m1", total: 3 }]);
    expect(posts.fetch()).toStrictEqual(expected);
    expect(posts.fetch()).toStrictEqual(expected);
    expect(db.select(POSTS.title, sql.real`${POSTS.score}`.as("score")).from(POSTS).where(POSTS.score.gt(5)).fetch()).toStrictEqual([
      { title: "c", score: 7 },
    ]);
    expect(posts.fetch()).toStrictEqual(expected);
  });

  it("names unscannable columns by position and maps the rows back to the output keys in select order", () => {
    const wrap = (value: unknown) => ({ valueOf: () => value });
    const { app, dbx, runs } = stub(() => [
      { c0: "a", c1: wrap(2), c2: 1 },
      { c0: "b", c1: null, c2: 0 },
    ]);
    const shapes: Model[] = [];
    const db = createDbx(app, dbx, {
      helpers: {
        DynamicModel: function (this: Model, shape: Model) {
          shapes.push(shape);
        } as never,
      },
    });
    const rows = db.select(POSTS.title.as("sF"), sql.real`${POSTS.score}`.as("__proto__"), count().as("n")).from(POSTS).fetch() as Model[];
    expect(shapes.map((shape) => Object.entries(shape))).toEqual([[["c0", ""], ["c1", { null: "float" }], ["c2", 0]]]);
    expect(runs[0]?.[0]?.[1]).toBe("SELECT [[posts.title]] AS [[c0]], ([[posts.score]]) AS [[c1]], COUNT(*) AS [[c2]] FROM {{posts}}");
    expect(rows.map((row) => Object.entries(row))).toEqual([
      [["sF", "a"], ["__proto__", 2], ["n", 1]],
      [["sF", "b"], ["__proto__", null], ["n", 0]],
    ]);
  });

  it.each(["title", "sF"])("returns plain extensible rows with own writable keys when %s is selected", (key) => {
    const { app, dbx } = stub(() => [{ title: "a", c0: "a" }]);
    const rows = createDbx(app, dbx).select(POSTS.title.as(key)).from(POSTS).fetch();
    expect(Array.isArray(rows)).toBe(true);
    const row = rows[0] as object;
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect(Object.isExtensible(row)).toBe(true);
    expect(Object.getOwnPropertyDescriptors(row)).toEqual({ [key]: { value: "a", writable: true, enumerable: true, configurable: true } });
  });

  it("reads rows of a native list that is no JS array and returns an empty array for no rows", () => {
    const { app, dbx } = stub(() => []);
    const native = { length: 2, 0: { title: "a" }, 1: { title: "b" } };
    const list = (rows: ArrayLike<Model>) => ({ helpers: { arrayOf: () => Object.assign(Object.create({ push: () => 0 }) as object, rows) as ArrayLike<Model> } });
    expect(createDbx(app, dbx, list(native)).select(POSTS.title).from(POSTS).fetch()).toStrictEqual([{ title: "a" }, { title: "b" }]);
    expect(createDbx(app, dbx).select(POSTS.title).from(POSTS).fetch()).toStrictEqual([]);
  });
});

describe("dbx select execution path", () => {
  it.each(["where", "on", "having"] as const)(
    "runs sql fragments in %s through newQuery with the clause text and params the $dbx.exp builder path would get",
    (clause) => {
      const { app, dbx, runs } = stub(() => []);
      const db = createDbx(app, dbx);
      const query = {
        where: db.select(POSTS.id).from(POSTS).where(sql`${POSTS.title} GLOB ${"a*"}`).limit(3),
        on: db.select(POSTS.id, MEMBERS.nickname).from(POSTS).leftJoin(MEMBERS).on(sql`${MEMBERS.id} = ${POSTS.author} AND ${MEMBERS.level} > ${2}`),
        having: db.select(POSTS.author, count().as("n")).from(POSTS).groupBy(POSTS.author).having(sql`COUNT(*) >= ${2}`),
      }[clause];
      query.fetch();
      const parts = compileSelectParts(query.query.node);
      const text = { where: parts.where, on: parts.joins[0]?.on, having: parts.having }[clause] as string;
      expect(text).toContain("{:p0}");
      expect(runs.at(-1)).toEqual([["newQuery", query.query.compile().sql], ["bind", parts.params], ["all", expect.anything()]]);
      expect(String(runs.at(-1)?.[0]?.[1])).toContain(text);
    },
  );
});
