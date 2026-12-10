import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooManyRowsError } from "../src/index.js";
import { createDbx, type JsvmApp, type JsvmDbx, type JsvmSelectQuery } from "../src/jsvm.js";
import { select } from "../src/sql.js";
import { POSTS } from "./schema-fixture.js";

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

/** Records every native call per query run and serves `rows` (up to the LIMIT at the end of the newQuery text). */
function stub(rows: Model[]) {
  const runs: unknown[][][] = [];
  const builder: JsvmSelectQuery = new Proxy({} as JsvmSelectQuery, {
    get: (_, method: string) =>
      (...args: unknown[]) => {
        const calls = runs.at(-1) as unknown[][];
        calls.push([method, ...args]);
        if (method !== "all") return builder;
        const limit = / LIMIT (\d+)(?: OFFSET \d+)?$/.exec(String(calls[0]?.[1]))?.[1];
        (args[0] as Model[]).push(...rows.slice(0, limit === undefined ? rows.length : Number(limit)));
        return undefined;
      },
  });
  const app = {
    db: () => ({
      select: (...columns: string[]) => {
        runs.push([["select", ...columns]]);
        return builder;
      },
      newQuery: (sql: string) => {
        runs.push([["newQuery", sql]]);
        return builder;
      },
    }),
  } as unknown as JsvmApp;
  const dbx: JsvmDbx = { exp: (sql: string, params?: Record<string, unknown>) => ({ exp: sql, params }) };
  return { app, dbx, runs };
}

describe("builder reuse and branch independence", () => {
  it("keeps conditions, sorts and limits of branches derived from one builder apart", () => {
    const { app, dbx } = stub([]);
    const base = createDbx(app, dbx).select(POSTS.id).from(POSTS).where(POSTS.score.gt(1));
    const first = base.where(POSTS.published.eq(true)).orderBy(POSTS.id.asc()).limit(3);
    const second = base.orderBy(POSTS.score.desc()).limit(7);

    expect(base.query.compile()).toEqual({ sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.score]] > {:p0}", params: { p0: 1 } });
    expect(first.query.compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.score]] > {:p0} AND [[posts.published]] = {:p1} ORDER BY [[posts.id]] ASC LIMIT 3",
      params: { p0: 1, p1: true },
    });
    expect(second.query.compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.score]] > {:p0} ORDER BY [[posts.score]] DESC LIMIT 7",
      params: { p0: 1 },
    });
    expect(Object.isFrozen(base)).toBe(true);
    expect(Object.isFrozen(base.query)).toBe(true);
  });

  it("keeps DSL select branches independent", () => {
    const base = select(POSTS.id).from(POSTS);
    const limited = base.limit(2);
    const filtered = base.where(POSTS.title.eq("a"));
    expect(base.compile().sql).toBe("SELECT [[posts.id]] AS [[id]] FROM {{posts}}");
    expect(limited.compile().sql).toBe("SELECT [[posts.id]] AS [[id]] FROM {{posts}} LIMIT 2");
    expect(filtered.compile()).toEqual({ sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.title]] = {:p0}", params: { p0: "a" } });
  });

  it("binds the params of each run when a query is executed repeatedly", () => {
    const { app, dbx, runs } = stub([{ id: "a" }]);
    const db = createDbx(app, dbx);
    const byScore = (min: number) => db.select(POSTS.id).from(POSTS).where(POSTS.score.gt(min));
    const fixed = byScore(5);
    fixed.fetch();
    fixed.fetch();
    byScore(9).fetch();
    const binds = runs.map((calls) => calls.find((c) => c[0] === "bind"));
    expect(binds).toEqual([
      ["bind", { p0: 5 }],
      ["bind", { p0: 5 }],
      ["bind", { p0: 9 }],
    ]);
  });

  it("fetchFirst asks for at most 1 row without raising a smaller limit, and fetchOne probes 2", () => {
    const { app, dbx, runs } = stub([{ id: "a" }, { id: "b" }]);
    const db = createDbx(app, dbx);
    const sqlText = () => String(runs.at(-1)?.[0]?.[1]);

    expect(db.select(POSTS.id).from(POSTS).limit(5).fetchFirst()).toEqual({ id: "a" });
    expect(sqlText()).toMatch(/ LIMIT 1$/);
    expect(db.select(POSTS.id).from(POSTS).limit(0).fetchFirst()).toBeNull();
    expect(sqlText()).toMatch(/ LIMIT 0$/);

    const query = db.select(POSTS.id).from(POSTS).limit(1);
    expect(() => query.fetchOne()).toThrow(TooManyRowsError);
    expect(sqlText()).toMatch(/ LIMIT 2$/);
    expect(query.query.node.limit).toBe(1);
  });
});

describe("detached methods", () => {
  it("runs every createDbx start method taken off the adapter", () => {
    const { app, dbx, runs } = stub([{ id: "a" }]);
    const { select: from, selectDistinct, insertInto, update, deleteFrom } = createDbx(app, dbx);
    expect(from(POSTS.id).from(POSTS).fetch()).toEqual([{ id: "a" }]);
    expect(selectDistinct(POSTS.id).from(POSTS).fetch()).toEqual([{ id: "a" }]);
    expect(runs.map((calls) => calls[0]?.[1])).toEqual(["SELECT [[posts.id]] AS [[id]] FROM {{posts}}", "SELECT DISTINCT [[posts.id]] AS [[id]] FROM {{posts}}"]);
    expect(insertInto(POSTS).values({ id: "x" }).compile().sql).toContain("INSERT INTO");
    expect(update(POSTS).set({ title: "t" }).allRows().compile().sql).toContain("UPDATE");
    expect(deleteFrom(POSTS).allRows().compile().sql).toContain("DELETE FROM");
  });

  it("rejects methods taken off a select, union or field instead of running another query", () => {
    const { app, dbx, runs } = stub([{ id: "a" }]);
    const query = createDbx(app, dbx).select(POSTS.id).from(POSTS);
    const { where, limit, fetch, fetchFirst, fetchOne } = query;
    const { fetch: fetchUnion, limit: limitUnion } = query.union(query);
    const { compile } = select(POSTS.id).from(POSTS);
    const { eq, asc } = POSTS.title;
    const detached: (() => unknown)[] = [
      () => where(POSTS.id.eq("a")),
      () => limit(1),
      () => fetch(),
      () => fetchFirst(),
      () => fetchOne(),
      () => fetchUnion(),
      () => limitUnion(1),
      () => compile(),
      () => eq("t"),
      () => asc(),
    ];
    for (const run of detached) expect(run).toThrow(TypeError);
    expect(runs).toEqual([]);
  });

  it("keeps detached write and condition methods working", () => {
    const { app, dbx } = stub([]);
    const { where } = createDbx(app, dbx).deleteFrom(POSTS);
    const { compile } = where(POSTS.id.eq("a"));
    expect(compile().params).toEqual({ p0: "a" });
    const { and } = POSTS.id.eq("a");
    expect(and(POSTS.title.eq("t")).node.kind).toBe("and");
  });
});
