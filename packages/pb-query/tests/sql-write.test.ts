import { describe, expect, it } from "vitest";
import { PbQueryError, UnsafeWriteError, alias, and, collection, f } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { is, jsonRows, literal, row } from "../src/sql.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./schema-fixture.js";

function stub() {
  const calls: unknown[][] = [];
  const query = {
    bind: (params: unknown) => {
      calls.push(["bind", params]);
      return query;
    },
    execute: () => {
      calls.push(["execute"]);
    },
  };
  const app = {
    db: () => ({
      newQuery: (sql: string) => {
        calls.push(["newQuery", sql]);
        return query;
      },
    }),
  } as unknown as JsvmApp;
  return { db: createDbx(app), calls };
}

describe("SQL writes", () => {
  it("guards both update and delete before the database sees a constant condition", () => {
    const { db, calls } = stub();
    const blob = literal(new Uint8Array([65]));
    const sameBytes = new Uint8Array([65]);
    const longer = new Uint8Array([65, 0]);
    const wholeTable = [
      is(literal(1), literal(1)),
      is(literal(null), literal(null)),
      literal(1).between(0, 2),
      row(1, 2).eq(row(1, 2)),
      row(1, 2).lt(row(1, 3)),
      // Each surface form reaches the same pre-execution guard.
      literal(null).isNull(),
      literal(1).isNotNull(),
      literal(1).in([2, 1]),
      literal(1).notIn([2, 3]),
      row(1, 2).in([row(2, 2), row(1, 2)]),
      row(1, 2).notIn([row(2, 2)]),
      literal("a").between("a", "a"),
      blob.isNotNull(),
      literal(new Uint8Array()).isNotNull(),
      blob.in([sameBytes]),
      blob.notIn([longer]),
      blob.eq(literal(sameBytes)),
      blob.lt(literal(longer)),
      row(blob, 2).in([row(literal(sameBytes), 2)]),
    ];
    for (const condition of wholeTable) {
      expect(() => db.update(POSTS).set({ score: 1 }).where(condition).compile()).toThrow(UnsafeWriteError);
      expect(() => db.deleteFrom(POSTS).where(condition).compile()).toThrow(UnsafeWriteError);
    }
    const nullRow = row(literal(null), 2);
    const noProofOfAllRows = [
      nullRow.eq(row(literal(null), 2)).not(),
      nullRow.notIn([row(literal(null), 2)]),
      literal(1).between(2, 3),
      literal(1).isNull(),
      literal(1).in([2, 3]),
      literal(1).notIn([1, 2]),
      row(1, 2).in([row(2, 2)]),
      row(1, 2).notIn([row(1, 2)]),
      blob.isNull(),
      blob.in([longer]),
      blob.notIn([sameBytes]),
      blob.eq(literal(longer)),
      blob.gt(literal(longer)),
      POSTS.score.isNotNull(),
      POSTS.score.in([1, 2]),
    ];
    for (const condition of noProofOfAllRows) {
      expect(() => db.update(POSTS).set({ score: 1 }).where(condition).compile()).not.toThrow();
      expect(() => db.deleteFrom(POSTS).where(condition).compile()).not.toThrow();
    }
    expect(() => db.deleteFrom(POSTS).where(wholeTable[0]!).allRows().compile()).not.toThrow();
    expect(calls).toEqual([]);
  });

  it("compiles INSERT with bound values for one or many rows and executes through newQuery [cov:syntax.insert-stmt.insert-values]", () => {
    const { db, calls } = stub();
    expect(db.insertInto(POSTS).values({ title: "it's", score: 2, published: true, tags: '["news"]' }).compile()).toEqual({
      sql: "INSERT INTO {{posts}} ([[title]], [[score]], [[published]], [[tags]]) VALUES ({:p0}, {:p1}, {:p2}, {:p3})",
      params: { p0: "it's", p1: 2, p2: true, p3: '["news"]' },
    });
    db.insertInto(DAILY_TOTALS)
      .values([
        { day: "2026-01-01", total: 1 },
        { day: "2026-01-02", total: 2 },
      ])
      .execute();
    expect(calls).toEqual([
      ["newQuery", "INSERT INTO {{daily_totals}} ([[day]], [[total]]) VALUES ({:p0}, {:p1}), ({:p2}, {:p3})"],
      ["bind", { p0: "2026-01-01", p1: 1, p2: "2026-01-02", p3: 2 }],
      ["execute"],
    ]);
  });

  it("compiles UPDATE and DELETE with SET values bound before the condition [cov:syntax.update-stmt.where] [cov:syntax.delete-stmt.where]", () => {
    const { db } = stub();
    expect(db.update(POSTS).set({ score: 3 }).set({ title: "t" }).where(POSTS.id.eq("p1")).where(POSTS.score.lt(9)).compile()).toEqual({
      sql: "UPDATE {{posts}} SET [[score]] = {:p0}, [[title]] = {:p1} WHERE [[posts.id]] = {:p2} AND [[posts.score]] < {:p3}",
      params: { p0: 3, p1: "t", p2: "p1", p3: 9 },
    });
    const p = alias(POSTS, "p");
    expect(db.deleteFrom(p).where(p.published.eq(false)).compile()).toEqual({
      sql: "DELETE FROM {{posts}} AS [[p]] WHERE [[p.published]] = {:p0}",
      params: { p0: false },
    });
    expect(db.deleteFrom(POSTS).where(POSTS.id.in([])).compile().sql).toBe("DELETE FROM {{posts}} WHERE 1 = 0");
  });

  it("refuses condition-less UPDATE and DELETE before producing SQL unless allRows() is called", () => {
    const { db, calls } = stub();
    expect(() => db.deleteFrom(POSTS).execute()).toThrow(UnsafeWriteError);
    expect(() => db.update(POSTS).set({ score: 1 }).where(and(undefined)).execute()).toThrow(UnsafeWriteError);
    expect(() => db.update(POSTS).set({ score: 1 }).where(POSTS.id.notIn([])).compile()).toThrow(UnsafeWriteError);
    expect(calls).toEqual([]);
    expect(db.deleteFrom(POSTS).allRows().compile()).toEqual({ sql: "DELETE FROM {{posts}}", params: {} });
    expect(db.update(POSTS).set({ score: 0 }).allRows().compile().sql).toBe("UPDATE {{posts}} SET [[score]] = {:p0}");
  });

  it("refuses auth collections and system tables unless allowProtectedTable() is called", () => {
    const { db, calls } = stub();
    const SUPERUSERS = collection("_superusers", "base", { id: f.text(), email: f.email() });
    expect(() => db.update(MEMBERS).set({ nickname: "x" }).where(MEMBERS.id.eq("m1")).execute()).toThrow(UnsafeWriteError);
    expect(() => db.insertInto(MEMBERS).values({ nickname: "x" }).execute()).toThrow(UnsafeWriteError);
    expect(() => db.deleteFrom(SUPERUSERS).where(SUPERUSERS.id.eq("s")).compile()).toThrow(UnsafeWriteError);
    expect(() => db.deleteFrom(MEMBERS).allowProtectedTable().compile()).toThrow(UnsafeWriteError);
    expect(calls).toEqual([]);
    expect(db.update(MEMBERS).set({ nickname: "x" }).where(MEMBERS.id.eq("m1")).allowProtectedTable().compile().sql).toBe(
      "UPDATE {{members}} SET [[nickname]] = {:p0} WHERE [[members.id]] = {:p1}",
    );
    expect(db.insertInto(MEMBERS).values({ nickname: "x" }).allowProtectedTable().compile().sql).toBe(
      "INSERT INTO {{members}} ([[nickname]]) VALUES ({:p0})",
    );
  });

  it("rejects undefined values, unknown columns and mismatched rows at build time", () => {
    const { db } = stub();
    // @ts-expect-error undefined is a type error as well as a runtime error
    expect(() => db.insertInto(POSTS).values({ title: undefined })).toThrow(PbQueryError);
    // @ts-expect-error undefined is a type error as well as a runtime error
    expect(() => db.update(POSTS).set({ score: undefined })).toThrow(PbQueryError);
    expect(() => db.insertInto(POSTS).values({ ["title); DROP TABLE posts; --"]: "x" } as never)).toThrow(PbQueryError);
    expect(() => db.insertInto(POSTS).values([{ title: "a" }, { score: 1 }])).toThrow(PbQueryError);
    expect(() => db.insertInto(POSTS).values([])).toThrow(PbQueryError);
    expect(() => db.insertInto(POSTS).values({} as never)).toThrow(PbQueryError);
    expect(() => db.insertInto(POSTS).values([{ title: "a" }, {}] as never)).toThrow(PbQueryError);
    expect(() => db.update(POSTS).set({} as never)).toThrow(PbQueryError);
    expect(() => db.update(POSTS).set({ score: 1 }).set({} as never)).toThrow(PbQueryError);
  });

  it("propagates native execution errors unchanged", () => {
    const failure = new Error("constraint failed");
    const app = {
      db: () => ({
        newQuery: () => ({
          bind: () => ({
            execute: () => {
              throw failure;
            },
          }),
        }),
      }),
    } as unknown as JsvmApp;
    expect(() => createDbx(app).insertInto(POSTS).values({ title: "t" }).execute()).toThrow(failure);
  });

  it("checks insert rows before converting them: column names first, then values, emptiness and column order", () => {
    const { db } = stub();
    const values = (rows: unknown) => () => db.insertInto(POSTS).values(rows as never);
    expect(values({ title: undefined, nope: 1 })).toThrow("nope is not a field of posts");
    expect(values(JSON.parse('{"title":"t","__proto__":1}'))).toThrow("__proto__ is not a field of posts");
    expect(values({ title: "t", toString: 1 })).toThrow("toString is not a field of posts");
    expect(values({ title: undefined })).toThrow("Comparison value must not be undefined");
    expect(values([])).toThrow("needs at least one row");
    expect(values([{ title: "t" }, {}])).toThrow("rows need at least one column");
    const order = "rows must have the same columns in the same order";
    expect(values([{ title: "a", score: 1 }, { score: 2, title: "b" }])).toThrow(order);
    expect(values([{ title: "a", score: 1 }, { title: "b" }])).toThrow(order);
    expect(values([{ title: "a" }, { title: "b", score: 1 }])).toThrow(order);
  });

  it("reports unknown columns and bad values of later rows before emptiness and column order", () => {
    const { db } = stub();
    const values = (rows: unknown) => () => db.insertInto(POSTS).values(rows as never);
    expect(values([{ title: "a" }, {}, { nope: 1 }])).toThrow("nope is not a field of posts");
    expect(values([{ title: "a" }, { score: 1 }, { title: null }])).toThrow("Comparison value must not be null");
    expect(values([{ title: "a" }, { score: 1 }, {}])).toThrow("rows need at least one column");
    expect(values([{}, { title: "a" }])).toThrow("rows need at least one column");
  });

  it("keeps the cells through allowProtectedTable() and numbers parameters past the constant names", () => {
    const { db } = stub();
    const rows = Array.from({ length: 150 }, (_, i) => ({ title: `t${i}`, score: i }));
    const { sql, params } = db.insertInto(POSTS).values(rows).allowProtectedTable().compile();
    expect(sql).toBe(`INSERT INTO {{posts}} ([[title]], [[score]]) VALUES ${rows.map((_, i) => `({:p${2 * i}}, {:p${2 * i + 1}})`).join(", ")}`);
    expect(params).toEqual(Object.fromEntries(rows.flatMap((row, i) => [[`p${2 * i}`, row.title], [`p${2 * i + 1}`, row.score]])));
  });

  it("keeps a built insert frozen and independent of later changes to its input rows", () => {
    const { db } = stub();
    const rows = [{ title: "a", score: 1 }, { title: "b", score: 2 }];
    const insert = db.insertInto(POSTS).values(rows);
    const before = insert.compile();
    (rows[0] as { title: string }).title = "changed";
    rows.push({ title: "c", score: 3 });
    expect(insert.compile()).toEqual(before);
    expect(before.params).toEqual({ p0: "a", p1: 1, p2: "b", p3: 2 });
    expect(Object.isFrozen(insert)).toBe(true);
  });

  it("keeps the condition of a write whose in()/notIn() list overrides slice() or map()", () => {
    const { db } = stub();
    class WithSlice extends Array<string> {
      override slice(): never[] {
        return [];
      }
    }
    class WithMap extends Array<string> {
      override map(): never[] {
        return [];
      }
    }
    for (const List of [WithSlice, WithMap]) {
      const ids = new List("a", "b");
      expect(db.deleteFrom(POSTS).where(POSTS.id.notIn(ids)).compile()).toEqual(db.deleteFrom(POSTS).where(POSTS.id.notIn(["a", "b"])).compile());
      expect(db.update(POSTS).set({ score: 1 }).where(POSTS.id.in(ids)).compile()).toEqual(
        db.update(POSTS).set({ score: 1 }).where(POSTS.id.in(["a", "b"])).compile(),
      );
      expect(() => db.deleteFrom(POSTS).where(POSTS.id.notIn(new List())).compile()).toThrow(UnsafeWriteError);
    }
  });

  it("reads the length of an in()/notIn() list once, so a list that then shrinks cannot match every row", () => {
    const { db } = stub();
    const shrinking = () => {
      let reads = 0;
      return new Proxy(["a", "b"], { get: (target, key, self) => (key === "length" ? (reads++ === 0 ? 2 : 0) : (Reflect.get(target, key, self) as unknown)) });
    };
    expect(db.deleteFrom(POSTS).where(POSTS.id.notIn(shrinking())).compile().params).toEqual({ p0: "a", p1: "b" });
    const sparse = ["a"];
    sparse.length = 2;
    expect(() => POSTS.id.notIn(sparse)).toThrow(PbQueryError);
  });

  it("rejects a list whose length is not an array length instead of reading it as empty", () => {
    const { db } = stub();
    const withLength = <V>(target: V[], length: unknown): V[] =>
      new Proxy(target, { get: (list, key, self) => (key === "length" ? length : (Reflect.get(list, key, self) as unknown)) });
    for (const length of [-1, Number.NaN, 0.5, "0", undefined, 2 ** 32, Number.POSITIVE_INFINITY]) {
      const ids = withLength(["a", "b"], length);
      const builds = [
        () => POSTS.id.in(ids),
        () => POSTS.id.notIn(ids),
        () => POSTS.id.inJson(ids),
        () => POSTS.id.notInJson(ids),
        () => jsonRows("src", withLength([{ id: "a" }], length), { id: "text" }),
        () => db.insertInto(POSTS).values(withLength([{ title: "a" }], length) as never),
      ];
      for (const build of builds) expect(build, String(length)).toThrow("is not an array length");
    }
    expect(() => db.deleteFrom(POSTS).where(POSTS.id.notIn(withLength(["a"], 0))).compile()).toThrow(UnsafeWriteError);
  });
});
