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
