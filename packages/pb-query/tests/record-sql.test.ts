import { describe, expect, it } from "vitest";
import { InvalidIdentifierError, NoRowsError, PbQueryError, TooManyRowsError, alias } from "../src/index.js";
import { createRecordSql, dbxExp, type JsvmDbx, type JsvmRecordQuery, type JsvmWritableRecord, type RecordConstructor } from "../src/jsvm.js";
import { exists, select } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const P2 = alias(POSTS, "p2");

/** A fake app.recordQuery that records the builder calls and fills the target with the given rows. */
function fake(rows: string[]) {
  const calls: unknown[][] = [];
  const query: JsvmRecordQuery = {
    andWhere: (expression) => (calls.push(["andWhere", expression]), query),
    orderBy: (...columns) => (calls.push(["orderBy", ...columns]), query),
    limit: (count) => (calls.push(["limit", count]), query),
    offset: (count) => (calls.push(["offset", count]), query),
    all: (target) => {
      calls.push(["all"]);
      const limit = calls.find((call) => call[0] === "limit")?.[1] as number | undefined;
      (target as unknown[]).push(...rows.slice(0, limit ?? rows.length).map((id) => ({ id })));
    },
  };
  const app = {
    recordQuery: (collection: string) => {
      calls.length = 0;
      calls.push(["recordQuery", collection]);
      return query;
    },
  };
  const dbx: JsvmDbx = { exp: (sql, params) => ({ sql, params }) };
  const NativeRecord = function () {
    return undefined;
  } as unknown as RecordConstructor;
  const helpers = { Record: NativeRecord, arrayOf: () => [] as unknown as JsvmWritableRecord[] };
  return { app, dbx, calls, helpers };
}

describe("createRecordSql", () => {
  it("builds one recordQuery with the whole bound condition, sorting and paging, and returns the native records", () => {
    const { app, dbx, calls, helpers } = fake(["a", "b"]);
    const attack = "x' OR 1=1 --";
    const records = createRecordSql(app, dbx, { helpers })
      .from(POSTS)
      .where(POSTS.score.gt(1))
      .where(exists(select(P2.id).from(P2).where(P2.author.eq(POSTS.author).and(P2.title.eq(attack)))))
      .orderBy(POSTS.score.desc(), POSTS.id.asc())
      .limit(10)
      .offset(5)
      .fetch();
    expect(records).toEqual([{ id: "a" }, { id: "b" }]);
    expect(calls).toEqual([
      ["recordQuery", "posts"],
      [
        "andWhere",
        {
          sql:
            "[[posts.score]] > {:p0} AND EXISTS (SELECT [[p2.id]] AS [[id]] FROM {{posts}} [[p2]] WHERE [[p2.author]] = [[posts.author]] AND [[p2.title]] = {:p1})",
          params: { p0: 1, p1: attack },
        },
      ],
      ["orderBy", "[[posts.score]] DESC", "[[posts.id]] ASC"],
      ["limit", 10],
      ["offset", 5],
      ["all"],
    ]);
  });

  it("renders an alias copy's columns under the stored name that recordQuery exposes, except where a subquery redeclares the alias", () => {
    const { app, dbx, calls, helpers } = fake(["a"]);
    createRecordSql(app, dbx, { helpers })
      .from(P2)
      .where(P2.score.gt(1))
      .where(exists(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.id.eq(P2.author))))
      .where(exists(select(P2.id).from(alias(POSTS, "p2")).where(P2.title.eq("t"))))
      .orderBy(P2.score.desc())
      .fetch();
    expect(calls[1]).toEqual([
      "andWhere",
      {
        sql:
          "([[posts.score]] > {:p0} AND EXISTS (SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE [[members.id]] = [[posts.author]])) AND EXISTS (SELECT [[p2.id]] AS [[id]] FROM {{posts}} [[p2]] WHERE [[p2.title]] = {:p1})",
        params: { p0: 1, p1: "t" },
      },
    ]);
    expect(calls[2]).toEqual(["orderBy", "[[posts.score]] DESC"]);
  });

  it("keeps an alias copy's outer reference distinct from an inner table that declares the stored name", () => {
    const { app, dbx, calls, helpers } = fake(["a"]);
    createRecordSql(app, dbx, { helpers })
      .from(P2)
      .where(exists(select(POSTS.id).from(POSTS).where(POSTS.author.eq(P2.author))))
      .fetch();
    expect(calls[1]).toEqual([
      "andWhere",
      {
        sql: "EXISTS (SELECT [[posts__scope0.id]] AS [[id]] FROM {{posts}} [[posts__scope0]] WHERE [[posts__scope0.author]] = [[posts.author]])",
        params: {},
      },
    ]);
  });

  it("never generates a scope alias that a valid alias in the condition already uses", () => {
    const { app, dbx, calls, helpers } = fake(["a"]);
    const taken = alias(MEMBERS, "posts__scope0");
    createRecordSql(app, dbx, { helpers })
      .from(P2)
      .where(exists(select(POSTS.id).from(POSTS).innerJoin(taken).on(taken.id.eq(POSTS.author)).where(POSTS.author.eq(P2.author))))
      .fetch();
    expect(calls[1]).toEqual([
      "andWhere",
      {
        sql:
          "EXISTS (SELECT [[posts__scope1.id]] AS [[id]] FROM {{posts}} [[posts__scope1]] INNER JOIN {{members}} [[posts__scope0]] ON [[posts__scope0.id]] = [[posts__scope1.author]] WHERE [[posts__scope1.author]] = [[posts.author]])",
        params: {},
      },
    ]);
  });

  it("keeps the fetchFirst/fetchOne cardinality contract and stays reusable", () => {
    const two = fake(["a", "b"]);
    const query = createRecordSql(two.app, two.dbx, { helpers: two.helpers }).from(POSTS);
    expect(query.fetchFirst()).toEqual({ id: "a" });
    expect(two.calls).toContainEqual(["limit", 1]);
    expect(() => query.fetchOne()).toThrow(TooManyRowsError);
    expect(two.calls).toContainEqual(["limit", 2]);
    const none = fake([]);
    expect(createRecordSql(none.app, none.dbx, { helpers: none.helpers }).from(POSTS).fetchFirst()).toBeNull();
    expect(() => createRecordSql(none.app, none.dbx, { helpers: none.helpers }).from(POSTS).fetchOne()).toThrow(NoRowsError);
    expect(query.fetch()).toHaveLength(2);
    expect(two.calls).not.toContainEqual(["limit", 2]);
  });

  it("rejects a negative limit() before any native query and keeps offset() and the other limits as before", () => {
    const { app, dbx, calls, helpers } = fake(["a", "b", "c"]);
    const posts = createRecordSql(app, dbx, { helpers }).from(POSTS);
    expect(() => posts.limit(-1)).toThrow(new PbQueryError("limit() must be a non-negative count, got -1"));
    expect(() => posts.limit(-1).fetchFirst()).toThrow(PbQueryError);
    expect(calls).toEqual([]);
    expect(posts.limit(0).fetch()).toEqual([]);
    expect(calls).toContainEqual(["limit", 0]);
    posts.offset(-1).fetch();
    expect(calls).toContainEqual(["offset", -1]);
    posts.limit(2).offset(1).fetch();
    expect(calls.slice(-3)).toEqual([["limit", 2], ["offset", 1], ["all"]]);
  });

  it("needs Record and arrayOf from options or the JSVM globals when executing", () => {
    const { app, dbx } = fake(["a"]);
    expect(() => createRecordSql(app, dbx).from(POSTS).fetch()).toThrow(PbQueryError);
    expect(() => createRecordSql(app, dbx, { helpers: { Record: fake([]).helpers.Record } }).from(POSTS).fetch()).toThrow(PbQueryError);
  });
});

describe("createRecordSql without $dbx", () => {
  /** Installs a $dbx global whose reads are counted; returns the counter and a restore function. */
  function globalDbx(value: unknown) {
    const reads = { count: 0 };
    const previous = Object.getOwnPropertyDescriptor(globalThis, "$dbx");
    Object.defineProperty(globalThis, "$dbx", {
      configurable: true,
      get: () => {
        reads.count++;
        return value;
      },
    });
    const restore = () => {
      if (previous === undefined) Reflect.deleteProperty(globalThis, "$dbx");
      else Object.defineProperty(globalThis, "$dbx", previous);
    };
    return { reads, restore };
  }

  it("uses an injected dbx and never reads the global, also in the three-argument form", () => {
    const { app, dbx, calls, helpers } = fake(["a"]);
    const global = globalDbx({ exp: () => "global" });
    try {
      expect(createRecordSql(app, dbx, { helpers }).from(POSTS).where(POSTS.score.gt(1)).fetch()).toEqual([{ id: "a" }]);
      expect(calls[1]).toEqual(["andWhere", { sql: "[[posts.score]] > {:p0}", params: { p0: 1 } }]);
      expect(global.reads.count).toBe(0);
    } finally {
      global.restore();
    }
  });

  it("reads globalThis.$dbx once per run, not when created, with options as the second argument", () => {
    const { app, calls, helpers } = fake(["a", "b"]);
    const exp = (sql: string, params: unknown) => ({ global: sql, params });
    const global = globalDbx({ exp });
    try {
      const posts = createRecordSql(app, { helpers }).from(POSTS).where(POSTS.score.gt(1));
      expect(global.reads.count).toBe(0);
      expect(posts.fetchFirst()).toEqual({ id: "a" });
      expect(global.reads.count).toBe(1);
      expect(calls[1]).toEqual(["andWhere", { global: "[[posts.score]] > {:p0}", params: { p0: 1 } }]);
      posts.fetch();
      expect(global.reads.count).toBe(2);
    } finally {
      global.restore();
    }
  });

  it("throws PbQueryError naming $dbx when a run finds no global, before any native query", () => {
    const { app, calls, helpers } = fake(["a"]);
    const posts = createRecordSql(app, { helpers }).from(POSTS);
    expect(() => posts.fetch()).toThrow(new PbQueryError("createRecordSql needs $dbx: pass it or run inside a PocketBase hook"));
    const global = globalDbx({ notExp: true });
    try {
      expect(() => posts.fetchFirst()).toThrow(/\$dbx/);
    } finally {
      global.restore();
    }
    expect(calls).toEqual([]);
  });
});

describe("dbxExp", () => {
  it("names every parameter of a condition and its subqueries <prefix>_pN and validates the prefix", () => {
    const dbx: JsvmDbx = { exp: (sql, params) => ({ sql, params }) };
    const condition = POSTS.score.gt(1).and(exists(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.id.eq(POSTS.author).and(MEMBERS.level.gte(2)))));
    expect(dbxExp(dbx, POSTS, condition, "a")).toEqual({
      sql: "[[posts.score]] > {:a_p0} AND EXISTS (SELECT [[members.id]] AS [[id]] FROM {{members}} WHERE [[members.id]] = [[posts.author]] AND [[members.level]] >= {:a_p1})",
      params: { a_p0: 1, a_p1: 2 },
    });
    expect(dbxExp(dbx, POSTS, POSTS.score.gt(5), "b")).toEqual({ sql: "[[posts.score]] > {:b_p0}", params: { b_p0: 5 } });
    const dynamic: string = "x;--";
    expect(() => dbxExp(dbx, POSTS, POSTS.score.gt(1), dynamic)).toThrow(InvalidIdentifierError);
  });
});
