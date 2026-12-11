import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { alias, PbQueryError, TooManyRowsError } from "../src/index.js";
import { createDbx, type JsvmApp, type JsvmDbx, type JsvmSelectQuery } from "../src/jsvm.js";
import { count, scalar, select, selectDistinct } from "../src/sql.js";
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

const starts = [
  { name: "DSL", from: select, distinct: selectDistinct, node: (q: unknown) => (q as { node: unknown }).node },
  {
    name: "createDbx",
    from: ((...items: never[]) => createDbx(stub([]).app, stub([]).dbx).select(...items)) as unknown as typeof select,
    distinct: ((...items: never[]) => createDbx(stub([]).app, stub([]).dbx).selectDistinct(...items)) as unknown as typeof selectDistinct,
    node: (q: unknown) => (q as { query: { node: unknown } }).query.node,
  },
];

const compiled = (q: unknown) => ("query" in (q as object) ? (q as { query: ReturnType<typeof select> }).query : q) as unknown as { compile(): { sql: string; params: object } };

const deepFrozen = (value: unknown): boolean =>
  typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(deepFrozen));

describe.each(starts)("builder contract of $name", ({ from, distinct, node }) => {
  it("freezes every builder, join step, node and node list", () => {
    const start = from(POSTS.id);
    const base = start.from(POSTS);
    const step = base.leftJoin(MEMBERS);
    const joined = step.on(MEMBERS.id.eq(POSTS.author));
    const where = joined.where(POSTS.score.gt(1));
    const where2 = where.where(POSTS.published.eq(true));
    const grouped = where2.groupBy(POSTS.id);
    const having = grouped.having(count().gt(1));
    const ordered = having.orderBy(POSTS.id.asc());
    const limited = ordered.limit(3);
    const offset = limited.offset(2);
    const union = from(POSTS.id).from(POSTS).union(base as never);
    const unionAll = union.unionAll(base as never);
    const capped = unionAll.limit(4);
    const skipped = capped.offset(5);
    for (const builder of [start, step, base, joined, where, where2, grouped, having, ordered, limited, offset, union, unionAll, capped, skipped]) {
      expect(Object.isFrozen(builder)).toBe(true);
    }
    for (const builder of [base, joined, where, where2, grouped, having, ordered, limited, offset, union, unionAll, capped, skipped]) {
      expect(deepFrozen(node(builder))).toBe(true);
    }
    expect(compiled(offset).compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} LEFT JOIN {{members}} ON [[members.id]] = [[posts.author]] WHERE [[posts.score]] > {:p0} AND [[posts.published]] = {:p1} GROUP BY [[posts.id]] HAVING COUNT(*) > {:p2} ORDER BY [[posts.id]] ASC LIMIT 3 OFFSET 2",
      params: { p0: 1, p1: true, p2: 1 },
    });
    expect(compiled(skipped).compile().sql).toBe(
      "SELECT [[posts.id]] AS [[id]] FROM {{posts}} UNION SELECT [[posts.id]] AS [[id]] FROM {{posts}} UNION ALL SELECT [[posts.id]] AS [[id]] FROM {{posts}} LIMIT 4 OFFSET 5",
    );
  });

  it("keeps the source of every step unchanged", () => {
    const base = distinct(POSTS.id).from(POSTS).where(POSTS.score.gt(1));
    const union = base.union(base as never);
    const before = [JSON.stringify(node(base)), JSON.stringify(node(union))];
    const step = base.innerJoin(MEMBERS);
    const branches = [
      step.on(MEMBERS.id.eq(POSTS.author)),
      step.on(MEMBERS.id.eq("m")),
      base.where(POSTS.title.eq("a")),
      base.where(POSTS.title.eq("b")),
      base.groupBy(POSTS.id),
      base.having(count().gt(1)),
      base.orderBy(POSTS.id.asc()),
      base.limit(1),
      base.offset(1),
    ];
    const texts = branches.map((branch) => JSON.stringify(compiled(branch).compile()));
    expect(new Set(texts).size).toBe(branches.length);
    for (const text of texts) expect(text).toContain("SELECT DISTINCT");
    for (const branch of [union.limit(1), union.offset(1), union.union(base as never), union.unionAll(base as never)]) expect(node(branch)).not.toBe(node(union));
    expect([JSON.stringify(node(base)), JSON.stringify(node(union))]).toEqual(before);
  });

  it("reuses one select step for several sources", () => {
    const step = from(count().as("n"));
    const posts = step.from(POSTS);
    const members = step.from(MEMBERS);
    const ordered = posts.groupBy(POSTS.id, POSTS.title).groupBy(POSTS.score).orderBy(POSTS.id.asc(), POSTS.title.desc()).orderBy(POSTS.score.asc());
    expect(compiled(posts).compile().sql).toBe("SELECT COUNT(*) AS [[n]] FROM {{posts}}");
    expect(compiled(members).compile().sql).toBe("SELECT COUNT(*) AS [[n]] FROM {{members}}");
    expect(compiled(ordered).compile().sql).toBe(
      "SELECT COUNT(*) AS [[n]] FROM {{posts}} GROUP BY [[posts.id]], [[posts.title]], [[posts.score]] ORDER BY [[posts.id]] ASC, [[posts.title]] DESC, [[posts.score]] ASC",
    );
  });

  it("keeps every member a later step does not change", () => {
    const full = distinct(POSTS.id)
      .from(POSTS)
      .innerJoin(MEMBERS)
      .on(MEMBERS.id.eq(POSTS.author))
      .where(POSTS.score.gt(1))
      .groupBy(POSTS.id)
      .having(count().gt(2))
      .orderBy(POSTS.id.asc())
      .offset(5)
      .limit(3);
    const before = node(full);
    expect(Object.keys(before as object).sort()).toEqual(
      ["distinct", "from", "groupBy", "having", "items", "joins", "kind", "limit", "offset", "orderBy", "where"],
    );
    expect(node(full.limit(3))).toEqual(before);
    expect(node(full.offset(5))).toEqual(before);
    for (const [member, step] of [
      ["where", full.where(POSTS.title.eq("a"))],
      ["having", full.having(count().lt(9))],
      ["groupBy", full.groupBy(POSTS.title)],
      ["orderBy", full.orderBy(POSTS.title.desc())],
      ["joins", full.leftJoin(alias(POSTS, "p2")).on(POSTS.id.eq("x"))],
      ["limit", full.limit(8)],
      ["offset", full.offset(9)],
    ] as const) {
      const after = node(step) as Record<string, unknown>;
      expect(after[member]).not.toEqual((before as Record<string, unknown>)[member]);
      expect({ ...after, [member]: null }).toEqual({ ...(before as object), [member]: null });
    }
  });

  it("adds no condition for where(undefined) and having(undefined)", () => {
    const base = from(POSTS.id).from(POSTS);
    const none = undefined as never;
    expect(node(base.where(none).having(none))).toEqual(node(base));
    const filtered = base.where(POSTS.score.gt(1)).having(count().gt(2));
    expect(node(filtered.where(none).having(none))).toEqual(node(filtered));
    const twice = filtered.where(POSTS.title.eq("a"));
    expect(compiled(twice).compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE [[posts.score]] > {:p0} AND [[posts.title]] = {:p1} HAVING COUNT(*) > {:p2}",
      params: { p0: 1, p1: "a", p2: 2 },
    });
  });

  it("rejects bad steps in the call that makes them", () => {
    const error = (run: () => unknown): unknown => {
      try {
        run();
      } catch (thrown) {
        expect(thrown).toBeInstanceOf(PbQueryError);
        return (thrown as Error).message;
      }
      return "no error";
    };
    // createDbx checks the items when from() names the source, the DSL when select() gets them.
    const empty = () => (from as (...items: never[]) => { from(table: unknown): unknown })();
    const duplicate = () => (from as (...items: unknown[]) => unknown)(POSTS.id, MEMBERS.id) as { from(table: unknown): unknown };
    if (from === select) {
      expect(error(empty)).toBe("select() needs at least one column or expression");
      expect(error(duplicate)).toBe("Duplicate output key id; alias one of the columns with .as()");
    } else {
      const [emptyStep, duplicateStep] = [empty(), duplicate()];
      expect(error(() => emptyStep.from(POSTS))).toBe("select() needs at least one column or expression");
      expect(error(() => duplicateStep.from(POSTS))).toBe("Duplicate output key id; alias one of the columns with .as()");
    }

    const base = from(POSTS.id).from(POSTS);
    const union = base.union(base as never);
    const joined = base.innerJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author));
    for (const join of ["innerJoin", "leftJoin", "crossJoin"] as const) {
      expect(error(() => base[join](POSTS as never))).toBe("Table alias posts is already in the query; use alias() to join it again");
      expect(error(() => joined[join](MEMBERS as never))).toBe("Table alias members is already in the query; use alias() to join it again");
    }
    for (const value of [-1, 1.5, Number.NaN]) {
      for (const builder of [base, union]) {
        expect(error(() => builder.limit(value))).toBe(`limit must be a non-negative integer, got ${value}`);
        expect(error(() => builder.offset(value))).toBe(`offset must be a non-negative integer, got ${value}`);
      }
    }
  });

  it("rejects every method taken off a select or compound", () => {
    const base = from(POSTS.id).from(POSTS);
    const union = base.union(base as never);
    const call = (builder: object, method: string, ...args: unknown[]) => {
      const detached = (builder as Record<string, (...args: unknown[]) => unknown>)[method] as (...args: unknown[]) => unknown;
      expect(() => detached(...args), method).toThrow(TypeError);
    };
    for (const method of ["innerJoin", "leftJoin", "crossJoin"]) call(base, method, MEMBERS);
    for (const method of ["where", "having"]) call(base, method, POSTS.id.eq("a"));
    call(base, "groupBy", POSTS.id);
    call(base, "orderBy", POSTS.id.asc());
    for (const builder of [base, union]) {
      for (const method of ["union", "unionAll"]) call(builder, method, base);
      for (const method of ["limit", "offset"]) call(builder, method, 1);
    }
  });
});

describe("createDbx targets", () => {
  it("runs the builders of two adapters against their own app and helpers", () => {
    const first = stub([{ id: "a" }]);
    const second = stub([{ id: "b" }]);
    const models: string[] = [];
    const named = (name: string) => ({
      DynamicModel: function DynamicModel(this: Model, shape: Model) {
        models.push(name);
        Object.assign(this, shape);
      } as unknown as new (shape: Model) => Model,
    });
    const a = createDbx(first.app, first.dbx, { helpers: named("first") }).select(POSTS.id).from(POSTS);
    const b = createDbx(second.app, second.dbx, { helpers: named("second") }).select(POSTS.id).from(POSTS);
    expect(a.where(POSTS.score.gt(1)).limit(1).fetch()).toEqual([{ id: "a" }]);
    expect(b.innerJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author)).fetchOne()).toEqual({ id: "b" });
    expect(a.union(b).limit(1).fetchFirst()).toEqual({ id: "a" });
    expect(models).toEqual(["first", "second", "first"]);
    expect([first.runs.length, second.runs.length]).toEqual([2, 1]);
  });

  it("keeps the target of every branch out of its keys, its copies and other adapters", () => {
    const first = stub([{ id: "a" }]);
    const second = stub([{ id: "b" }]);
    const a = createDbx(first.app, first.dbx).select(POSTS.id).from(POSTS);
    const b = createDbx(second.app, second.dbx).select(POSTS.id).from(POSTS);
    const branches = [a, a.where(POSTS.score.gt(1)), a.orderBy(POSTS.id.asc()), a.limit(5), a.innerJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author))];
    for (const branch of branches) {
      expect(Object.isFrozen(branch)).toBe(true);
      expect(Object.keys(branch)).toEqual(["query"]);
      const { fetch } = branch;
      expect(() => (fetch as () => unknown)()).toThrow(TypeError);
    }
    expect([first.runs.length, second.runs.length]).toEqual([0, 0]);

    for (const branch of branches) expect(branch.fetch()).toEqual([{ id: "a" }]);
    expect([first.runs.length, second.runs.length]).toEqual([branches.length, 0]);
    expect(b.union({ ...a }).fetch()).toEqual([{ id: "b" }]);
    expect([first.runs.length, second.runs.length]).toEqual([branches.length, 1]);
  });
});

describe(".query of createDbx builders", () => {
  const build = () => {
    const { app, dbx } = stub([]);
    const query = createDbx(app, dbx).select(POSTS.author).from(POSTS).where(POSTS.score.gt(1));
    return { query, compound: query.unionAll(query.limit(2)).limit(3) };
  };
  const querySql = "SELECT [[posts.author]] AS [[author]] FROM {{posts}} WHERE [[posts.score]] > {:p0}";

  it("is one frozen object per builder and an own enumerable key", () => {
    const { query, compound } = build();
    for (const builder of [query, compound]) {
      const first = builder.query;
      expect(builder.query).toBe(first);
      expect(Object.isFrozen(first)).toBe(true);
      expect("query" in builder).toBe(true);
      expect(Object.keys(builder)).toEqual(["query"]);
      expect(Object.getOwnPropertyDescriptor(builder, "query")).toMatchObject({ value: first, enumerable: true, writable: false, configurable: false });
      expect({ ...builder }.query).toBe(first);
      expect(Object.assign({}, builder).query).toBe(first);
    }
  });

  it("compiles, joins a union and feeds subqueries like the builder", () => {
    const { query, compound } = build();
    expect(query.query.compile()).toEqual({ sql: querySql, params: { p0: 1 } });
    expect(query.query.node.kind).toBe("sqlSelect");
    expect(compound.query.node.kind).toBe("sqlCompound");
    const compoundSql = compound.query.compile();
    expect(compoundSql.params).toEqual({ p0: 1, p1: 1 });

    const members = [query.union(query), query.union(query.query), query.union({ query: query.query }), query.union({ ...query })];
    const texts = members.map((member) => member.query.compile());
    for (const text of texts) expect(text).toEqual(query.query.union(query.query).compile());

    const inner = select(MEMBERS.id).from(MEMBERS);
    expect(inner.where(MEMBERS.id.in(query.query)).compile()).toEqual({
      sql: `SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE [[members.id]] IN (${querySql})`,
      params: { p0: 1 },
    });
    const derived = query.query.as("d");
    expect(select(derived.author).from(derived).compile()).toEqual({ sql: `SELECT [[d.author]] AS [[author]] FROM (${querySql}) [[d]]`, params: { p0: 1 } });
    const compoundTable = compound.query.as("c");
    expect(select(scalar(compound.query).as("one")).from(compoundTable).compile().params).toEqual({ p0: 1, p1: 1, p2: 1, p3: 1 });
  });
});
