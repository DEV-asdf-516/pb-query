import { describe, expect, it } from "vitest";
import { NoRowsError, PbQueryError, TooManyRowsError, UnsafeWriteError, alias, f, inSchema, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import {
  add,
  cast,
  count,
  cte,
  excluded,
  fn,
  joinGroup,
  literal,
  recursiveCte,
  row,
  scalar,
  select,
  star,
  value,
  windowSpec,
} from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

type Model = Record<string, unknown>;

const UP = table("up", { k: f.text(), n: f.number(), m: f.number() });
const SRC = table("src", { k: f.text(), n: f.number() });
const U = alias(UP, "u");

/** A dbx recording every statement; reads scan the given rows. */
function fakeDbx(rows: Model[] = []) {
  const shapes: Model[] = [];
  const calls: { sql: string; params: Model; via: "all" | "execute" }[] = [];
  const app = {
    db: () => ({
      newQuery: (sql: string) => ({
        bind: (params: Model) => ({
          all: (out: Model[]) => {
            calls.push({ sql, params, via: "all" });
            out.push(...rows);
          },
          execute: () => {
            calls.push({ sql, params, via: "execute" });
            return { rowsAffected: 1 };
          },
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
  return { db, shapes, calls };
}

describe("INSERT forms", () => {
  it("renders DEFAULT VALUES [cov:syntax.insert-stmt.default-values]", () => {
    const { db } = fakeDbx();
    expect(db.insertInto(UP).defaultValues().compile()).toEqual({ sql: "INSERT INTO {{up}} DEFAULT VALUES", params: {} });
  });

  it("binds plain cells and renders expression cells over several rows [cov:syntax.insert-stmt.multi-row-values]", () => {
    const { db } = fakeDbx();
    const query = db.insertInto(UP).values([
      { k: "a", n: add(1, 2), m: 1 },
      { k: fn.upper("b"), n: 3, m: fn.length("abc") },
    ]);
    expect(query.compile()).toEqual({
      sql: "INSERT INTO {{up}} ([[k]], [[n]], [[m]]) VALUES ({:p0}, ({:p1} + {:p2}), {:p3}), (UPPER({:p4}), {:p5}, LENGTH({:p6}))",
      params: { p0: "a", p1: 1, p2: 2, p3: 1, p4: "b", p5: 3, p6: "abc" },
    });
  });

  it("renders INSERT OR <mode> and REPLACE INTO, rejecting another mode [cov:syntax.insert-stmt.or-abort] [cov:syntax.insert-stmt.or-fail] [cov:syntax.insert-stmt.or-ignore] [cov:syntax.insert-stmt.or-replace] [cov:syntax.insert-stmt.or-rollback] [cov:syntax.insert-stmt.replace]", () => {
    const { db } = fakeDbx();
    for (const mode of ["abort", "fail", "ignore", "replace", "rollback"] as const) {
      expect(db.insertOr(mode, UP).values({ k: "a" }).compile().sql).toBe(`INSERT OR ${mode.toUpperCase()} INTO {{up}} ([[k]]) VALUES ({:p0})`);
    }
    expect(db.replaceInto(UP).values({ k: "a", n: 2 }).compile().sql).toBe("REPLACE INTO {{up}} ([[k]], [[n]]) VALUES ({:p0}, {:p1})");
    expect(() => db.insertOr("merge" as never, UP)).toThrow(PbQueryError);
  });
});

describe("UPDATE OR", () => {
  it("renders UPDATE OR <mode> with the update step, on createDbx and withCtes starters, rejecting another mode [cov:syntax.update-stmt.or-abort] [cov:syntax.update-stmt.or-fail] [cov:syntax.update-stmt.or-ignore] [cov:syntax.update-stmt.or-replace] [cov:syntax.update-stmt.or-rollback]", () => {
    const { db } = fakeDbx();
    for (const mode of ["abort", "fail", "ignore", "replace", "rollback"] as const) {
      expect(db.updateOr(mode, UP).set({ n: 1 }).where(UP.k.eq("a")).compile()).toEqual({
        sql: `UPDATE OR ${mode.toUpperCase()} {{up}} SET [[n]] = {:p0} WHERE [[up.k]] = {:p1}`,
        params: { p0: 1, p1: "a" },
      });
    }
    expect(db.updateOr("ignore", U).setRow(["n", "m"], row(1, 2)).from(SRC).where(SRC.k.eq(U.k)).indexedBy("up_k").compile().sql).toBe(
      "UPDATE OR IGNORE {{up}} AS [[u]] INDEXED BY [[up_k]] SET ([[n]], [[m]]) = ({:p0}, {:p1}) FROM {{src}} WHERE [[src.k]] = [[u.k]]",
    );
    const c = cte("c", select(SRC.k).from(SRC));
    expect(db.withCtes(c).updateOr("replace", UP).set({ n: 1 }).where(UP.k.in(select(c.k).from(c))).compile().sql).toBe(
      "WITH [[c]] AS (SELECT [[src.k]] AS [[k]] FROM {{src}}) UPDATE OR REPLACE {{up}} SET [[n]] = {:p0} WHERE [[up.k]] IN (SELECT [[c.k]] AS [[k]] FROM [[c]])",
    );
    expect(db.update(UP).set({ n: 1 }).where(UP.k.eq("a")).compile().sql).toBe("UPDATE {{up}} SET [[n]] = {:p0} WHERE [[up.k]] = {:p1}");
    expect(() => db.updateOr("merge" as never, UP)).toThrow(PbQueryError);
    expect(() => db.updateOr("merge" as never, UP)).toThrow(/updateOr\(\) mode must be abort, fail, ignore, replace or rollback, got merge/);
  });

  it("keeps the full-table and protected-table guards on UPDATE OR [cov:syntax.update-stmt.or-replace]", () => {
    const { db } = fakeDbx();
    expect(() => db.updateOr("replace", UP).set({ n: 1 }).compile()).toThrow(UnsafeWriteError);
    expect(() => db.updateOr("ignore", UP).set({ n: 1 }).where(literal(1).eq(1)).compile()).toThrow(/always true/);
    expect(db.updateOr("ignore", UP).set({ n: 1 }).allRows().compile().sql).toBe("UPDATE OR IGNORE {{up}} SET [[n]] = {:p0}");
    expect(() => db.updateOr("replace", MEMBERS).set({ level: 1 }).where(MEMBERS.id.eq("x")).compile()).toThrow(UnsafeWriteError);
    expect(db.updateOr("replace", MEMBERS).set({ level: 1 }).where(MEMBERS.id.eq("x")).allowProtectedTable().compile().sql).toBe(
      "UPDATE OR REPLACE {{members}} SET [[level]] = {:p0} WHERE [[members.id]] = {:p1}",
    );
  });
});

describe("upsert clauses", () => {
  it("renders ON CONFLICT with targets, target WHERE, DO NOTHING and DO UPDATE with excluded and WHERE [cov:syntax.insert-stmt.values-upsert] [cov:syntax.upsert-clause.do-nothing] [cov:syntax.upsert-clause.target-do-nothing] [cov:syntax.upsert-clause.do-update] [cov:syntax.upsert-clause.do-update-where] [cov:syntax.upsert-clause.excluded] [cov:syntax.upsert-clause.target-where] [cov:syntax.upsert-clause.multiple-clauses] [cov:syntax.upsert-clause.last-without-target]", () => {
    const { db } = fakeDbx();
    const ex = excluded(UP);
    const query = db
      .insertInto(UP)
      .values({ k: "a", n: 5, m: 1 })
      .onConflict("m")
      .where(UP.m.gt(0))
      .doNothing()
      .onConflict("k")
      .doUpdate({ n: add(UP.n, ex.n) })
      .where(UP.n.lt(ex.n))
      .onConflict()
      .doNothing();
    expect(query.compile()).toEqual({
      sql:
        "INSERT INTO {{up}} ([[k]], [[n]], [[m]]) VALUES ({:p0}, {:p1}, {:p2}) ON CONFLICT ([[m]]) WHERE [[up.m]] > {:p3} DO NOTHING " +
        "ON CONFLICT ([[k]]) DO UPDATE SET [[n]] = ([[up.n]] + [[excluded.n]]) WHERE [[up.n]] < [[excluded.n]] ON CONFLICT DO NOTHING",
      params: { p0: "a", p1: 5, p2: 1, p3: 0 },
    });
    expect(db.insertInto(UP).values({ k: "a" }).onConflict().doNothing().compile().sql).toBe("INSERT INTO {{up}} ([[k]]) VALUES ({:p0}) ON CONFLICT DO NOTHING");
  });

  it("names an aliased target with AS and gives INSERT ... SELECT an always-true WHERE before ON CONFLICT [cov:syntax.insert-stmt.alias] [cov:syntax.insert-stmt.select-upsert]", () => {
    const { db } = fakeDbx();
    expect(db.insertInto(U).values({ k: "a", n: 1 }).onConflict("k").doUpdate({ n: add(U.n, 1) }).compile().sql).toBe(
      "INSERT INTO {{up}} AS [[u]] ([[k]], [[n]]) VALUES ({:p0}, {:p1}) ON CONFLICT ([[k]]) DO UPDATE SET [[n]] = ([[u.n]] + {:p2})",
    );
    expect(db.insertInto(U).values({ k: "a" }).compile().sql).toBe("INSERT INTO {{up}} ([[k]]) VALUES ({:p0})");
    expect(db.insertInto(UP).select(select(SRC.k, SRC.n).from(SRC)).onConflict("k").doNothing().compile().sql).toBe(
      "INSERT INTO {{up}} ([[k]], [[n]]) SELECT [[src.k]] AS [[k]], [[src.n]] AS [[n]] FROM {{src}} WHERE 1 = 1 ON CONFLICT ([[k]]) DO NOTHING",
    );
    expect(db.insertInto(UP).select(select(SRC.k).from(SRC)).compile().sql).toBe("INSERT INTO {{up}} ([[k]]) SELECT [[src.k]] AS [[k]] FROM {{src}}");
  });

  it("renders a DO UPDATE row-value assignment from excluded, alone or after column assignments and before WHERE [cov:syntax.upsert-clause.row-value-set] [cov:syntax.column-name-list.row-assignment]", () => {
    const { db } = fakeDbx();
    const ex = excluded(UP);
    expect(db.insertInto(UP).values({ k: "a", n: 9, m: 1 }).onConflict("k").doUpdateRow(["n", "m"], row(ex.n, add(UP.m, ex.m))).compile()).toEqual({
      sql: "INSERT INTO {{up}} ([[k]], [[n]], [[m]]) VALUES ({:p0}, {:p1}, {:p2}) ON CONFLICT ([[k]]) DO UPDATE SET ([[n]], [[m]]) = ([[excluded.n]], ([[up.m]] + [[excluded.m]]))",
      params: { p0: "a", p1: 9, p2: 1 },
    });
    expect(
      db
        .insertInto(UP)
        .values({ k: "a", n: 9 })
        .onConflict("k")
        .doUpdate({ k: ex.k })
        .setRow(["n", "m"], row(ex.n, ex.m))
        .setRow(["m"], select(SRC.n).from(SRC).where(SRC.k.eq(ex.k)))
        .where(UP.n.lt(ex.n))
        .onConflict()
        .doNothing()
        .compile().sql,
    ).toBe(
      "INSERT INTO {{up}} ([[k]], [[n]]) VALUES ({:p0}, {:p1}) ON CONFLICT ([[k]]) DO UPDATE SET [[k]] = [[excluded.k]], ([[n]], [[m]]) = ([[excluded.n]], [[excluded.m]]), " +
        "([[m]]) = (SELECT [[src.n]] AS [[n]] FROM {{src}} WHERE [[src.k]] = [[excluded.k]]) WHERE [[up.n]] < [[excluded.n]] ON CONFLICT DO NOTHING",
    );
    const upsert = db.insertInto(UP).values({ k: "a" }).onConflict("k").doUpdate({ n: 1 });
    const withRow = upsert.setRow(["k", "m"], row("b", 2));
    expect(Object.isFrozen(withRow)).toBe(true);
    expect(withRow.compile().sql).toBe("INSERT INTO {{up}} ([[k]]) VALUES ({:p0}) ON CONFLICT ([[k]]) DO UPDATE SET [[n]] = {:p1}, ([[k]], [[m]]) = ({:p2}, {:p3})");
    expect(upsert.compile().sql).toBe("INSERT INTO {{up}} ([[k]]) VALUES ({:p0}) ON CONFLICT ([[k]]) DO UPDATE SET [[n]] = {:p1}");
  });

  it("rejects an upsert row-value assignment of another width or value and unknown columns with PbQueryError [cov:syntax.upsert-clause.row-value-set]", () => {
    const { db } = fakeDbx();
    const conflict = db.insertInto(UP).values({ k: "a" }).onConflict("k");
    expect(() => conflict.doUpdateRow(["n", "m"], row(1, 2, 3) as never)).toThrow(PbQueryError);
    expect(() => conflict.doUpdateRow(["n", "m"], row(1, 2, 3) as never)).toThrow(/onConflict\(\)\.doUpdateRow\(\) assigns 2 columns from 3 values/);
    expect(() => conflict.doUpdate({ n: 1 }).setRow(["n"], select(SRC.k, SRC.n).from(SRC) as never)).toThrow(/doUpdate\(\)\.setRow\(\) assigns 1 columns from 2 values/);
    expect(() => conflict.doUpdateRow(["n"], 5 as never)).toThrow(/row\(\) value or a subquery/);
    expect(() => conflict.doUpdateRow(["x" as never, "n"], row(1, 2) as never)).toThrow(/x is not a field of up/);
    expect(() => conflict.doUpdateRow([] as never, row(1, 2) as never)).toThrow(/doUpdateRow\(\) needs at least one column/);
  });

  it("rejects a clause after one without columns, a target WHERE without columns and an empty DO UPDATE with PbQueryError [cov:syntax.upsert-clause.last-without-target]", () => {
    const { db } = fakeDbx();
    const open = db.insertInto(UP).values({ k: "a" }).onConflict().doNothing();
    expect(() => (open.onConflict as (...c: string[]) => unknown)("k")).toThrow(/only the last ON CONFLICT clause/);
    expect(() => db.insertInto(UP).values({ k: "a" }).onConflict().where(UP.k.eq("a"))).toThrow(/needs conflict columns/);
    expect(() => db.insertInto(UP).values({ k: "a" }).onConflict("k").doUpdate({})).toThrow(PbQueryError);
    expect(() => db.insertInto(UP).values({ k: "a" }).onConflict("x" as never)).toThrow(/x is not a field of up/);
  });
});

describe("UPDATE and DELETE forms", () => {
  it("renders UPDATE ... FROM sources, a join group and row-value SET [cov:syntax.update-stmt.from] [cov:syntax.update-stmt.from-join] [cov:syntax.update-stmt.row-value] [cov:syntax.column-name-list.row-assignment]", () => {
    const { db } = fakeDbx();
    const d = select(SRC.k, SRC.n).from(SRC).where(SRC.n.gt(0)).as("d");
    expect(db.update(UP).from(d).set({ n: d.n }).where(d.k.eq(UP.k)).compile()).toEqual({
      sql: "UPDATE {{up}} SET [[n]] = [[d.n]] FROM (SELECT [[src.k]] AS [[k]], [[src.n]] AS [[n]] FROM {{src}} WHERE [[src.n]] > {:p0}) [[d]] WHERE [[d.k]] = [[up.k]]",
      params: { p0: 0 },
    });
    const s2 = alias(SRC, "s2");
    expect(db.update(UP).from(joinGroup(SRC).innerJoin(s2).on(s2.k.eq(SRC.k))).set({ n: s2.n }).where(SRC.k.eq(UP.k)).compile().sql).toBe(
      "UPDATE {{up}} SET [[n]] = [[s2.n]] FROM ({{src}} INNER JOIN {{src}} [[s2]] ON [[s2.k]] = [[src.k]]) WHERE [[src.k]] = [[up.k]]",
    );
    expect(db.update(UP).setRow(["n", "m"], row(1, add(UP.m, 1))).where(UP.k.eq("a")).compile()).toEqual({
      sql: "UPDATE {{up}} SET ([[n]], [[m]]) = ({:p0}, ([[up.m]] + {:p1})) WHERE [[up.k]] = {:p2}",
      params: { p0: 1, p1: 1, p2: "a" },
    });
    expect(db.update(UP).set({ k: "x" }).setRow(["n", "m"], select(SRC.n, SRC.n.as("m")).from(SRC).where(SRC.k.eq(UP.k))).where(UP.k.eq("a")).compile().sql).toBe(
      "UPDATE {{up}} SET [[k]] = {:p0}, ([[n]], [[m]]) = (SELECT [[src.n]] AS [[n]], [[src.n]] AS [[m]] FROM {{src}} WHERE [[src.k]] = [[up.k]]) WHERE [[up.k]] = {:p1}",
    );
    expect(() => db.update(UP).setRow(["n", "m"], row(1, 2, 3) as never)).toThrow(/assigns 2 columns from 3 values/);
    expect(() => db.update(UP).setRow(["n", "m"], select(SRC.n).from(SRC) as never)).toThrow(/assigns 2 columns from 1 values/);
    expect(() => db.update(UP).setRow(["n"], "x" as never)).toThrow(/row\(\) value or a subquery/);
  });

  it("renders a target alias and INDEXED BY / NOT INDEXED on UPDATE and DELETE [cov:syntax.qualified-table-name.alias] [cov:syntax.qualified-table-name.indexed-by] [cov:syntax.qualified-table-name.not-indexed] [cov:syntax.delete-stmt.qualified-name]", () => {
    const { db } = fakeDbx();
    expect(db.update(U).set({ n: add(U.n, 1) }).indexedBy("up_m").where(U.m.eq(1)).compile().sql).toBe(
      "UPDATE {{up}} AS [[u]] INDEXED BY [[up_m]] SET [[n]] = ([[u.n]] + {:p0}) WHERE [[u.m]] = {:p1}",
    );
    expect(db.deleteFrom(UP).notIndexed().where(UP.m.eq(1)).compile().sql).toBe("DELETE FROM {{up}} NOT INDEXED WHERE [[up.m]] = {:p0}");
    expect(() => db.deleteFrom(UP).indexedBy("x; --")).toThrow(/Invalid index name/);
  });

  it("runs UPDATE and DELETE on every row only with allRows() [cov:syntax.update-stmt.update] [cov:syntax.delete-stmt.delete]", () => {
    const { db } = fakeDbx();
    expect(db.update(UP).set({ n: 0 }).allRows().compile().sql).toBe("UPDATE {{up}} SET [[n]] = {:p0}");
    expect(db.deleteFrom(UP).allRows().compile().sql).toBe("DELETE FROM {{up}}");
  });
});

describe("WITH on writes", () => {
  it("starts INSERT, UPDATE and DELETE with the CTEs of withCtes(), WITH RECURSIVE included [cov:syntax.insert-stmt.with] [cov:syntax.update-stmt.with] [cov:syntax.delete-stmt.with] [cov:syntax.insert-stmt.recursive] [cov:syntax.update-stmt.recursive] [cov:syntax.delete-stmt.recursive]", () => {
    const { db } = fakeDbx();
    const gone = cte("gone", select(SRC.k).from(SRC).where(SRC.n.lt(0)));
    expect(db.withCtes(gone).deleteFrom(UP).where(UP.k.in(select(gone.k).from(gone))).compile()).toEqual({
      sql: "WITH [[gone]] AS (SELECT [[src.k]] AS [[k]] FROM {{src}} WHERE [[src.n]] < {:p0}) DELETE FROM {{up}} WHERE [[up.k]] IN (SELECT [[gone.k]] AS [[k]] FROM [[gone]])",
      params: { p0: 0 },
    });
    expect(db.withCtes(gone).update(UP).set({ n: 0 }).where(UP.k.in(select(gone.k).from(gone))).compile().sql).toMatch(/^WITH \[\[gone\]\] AS \(.*\) UPDATE \{\{up\}\} SET/);
    const r = recursiveCte("r", select(value(1).as("n")), (self) => select(add(self.n, 1).as("n")).from(self).where(self.n.lt(3)));
    expect(db.withCtes(r).insertInto(UP).select(select(r.n).from(r)).compile().sql).toBe(
      "WITH RECURSIVE [[r]] AS (SELECT {:p0} AS [[n]] UNION ALL SELECT ([[r.n]] + {:p1}) AS [[n]] FROM [[r]] WHERE [[r.n]] < {:p2}) INSERT INTO {{up}} ([[n]]) SELECT [[r.n]] AS [[n]] FROM [[r]]",
    );
    expect(db.withCtes(r).deleteFrom(UP).where(UP.n.in(select(r.n).from(r))).compile().sql).toMatch(/^WITH RECURSIVE .* DELETE FROM \{\{up\}\} WHERE/);
    expect(db.withCtes(r).update(UP).set({ m: 1 }).where(UP.n.in(select(r.n).from(r))).compile().sql).toMatch(/^WITH RECURSIVE .* UPDATE \{\{up\}\} SET/);
    expect(() => db.deleteFrom(UP).where(UP.k.in(select(gone.k).from(gone))).compile()).toThrow(/CTE gone is not declared here/);
  });
});

describe("RETURNING", () => {
  it("renders fields, aliased expressions and * after every write [cov:syntax.insert-stmt.returning] [cov:syntax.update-stmt.returning] [cov:syntax.delete-stmt.returning] [cov:syntax.returning-clause.alias] [cov:syntax.returning-clause.expr] [cov:syntax.returning-clause.star]", () => {
    const { db } = fakeDbx();
    expect(db.insertInto(UP).values({ k: "a", n: 1 }).returning(UP.k, add(UP.n, 1).as("next")).compile()).toEqual({
      sql: "INSERT INTO {{up}} ([[k]], [[n]]) VALUES ({:p0}, {:p1}) RETURNING [[up.k]] AS [[k]], ([[up.n]] + {:p2}) AS [[next]]",
      params: { p0: "a", p1: 1, p2: 1 },
    });
    expect(db.update(UP).set({ n: 2 }).where(UP.k.eq("a")).returning(star()).compile().sql).toBe("UPDATE {{up}} SET [[n]] = {:p0} WHERE [[up.k]] = {:p1} RETURNING *");
    expect(db.deleteFrom(U).where(U.k.eq("a")).returning(U.n.as("old")).compile().sql).toBe("DELETE FROM {{up}} AS [[u]] WHERE [[u.k]] = {:p0} RETURNING [[up.n]] AS [[old]]");
    expect(db.insertInto(U).values({ k: "a" }).returning(U.k).compile().sql).toBe("INSERT INTO {{up}} ([[k]]) VALUES ({:p0}) RETURNING [[up.k]] AS [[k]]");
  });

  it("rejects aggregates, windows, other tables and repeated keys with PbQueryError before running [cov:syntax.returning-clause.expr]", () => {
    const { db, calls } = fakeDbx();
    const update = db.update(UP).set({ n: 1 }).where(UP.k.eq("a"));
    const returning = update.returning as (...items: unknown[]) => unknown;
    expect(() => returning(count().as("c"))).toThrow(/RETURNING cannot hold an aggregate/);
    expect(() => returning(fn.rowNumber().over(windowSpec()).as("r"))).toThrow(/a window function/);
    expect(() => returning(SRC.k)).toThrow(/the column src\.k/);
    expect(() => returning(UP.k, UP.n.as("k"))).toThrow(/names the output column k twice/);
    const fromSrc = db.update(UP).from(SRC).set({ n: SRC.n }).where(SRC.k.eq(UP.k));
    expect(() => (fromSrc.returning as (...items: unknown[]) => unknown)(SRC.n)).toThrow(PbQueryError);
    expect(update.returning(add(UP.n, scalarCount()).as("x")).compile().sql).toContain("RETURNING ([[up.n]] + (SELECT COUNT(*)");
    expect(calls).toEqual([]);
  });

  it("fetches the RETURNING rows with newQuery(...).all(), scanned like select columns, BLOBs as Uint8Array", () => {
    const { db, shapes, calls } = fakeDbx([{ k: "a", next: 2, b: "00FF", z: null }]);
    const rows = db
      .insertInto(UP)
      .values({ k: "a", n: 1 })
      .returning(UP.k, add(UP.n, 1).as("next"), cast(UP.k, "BLOB").as("b"), cast(literal(null), "BLOB").as("z"))
      .fetch();
    expect(rows).toEqual([{ k: "a", next: 2, b: new Uint8Array([0, 255]), z: null }]);
    expect(shapes).toEqual([{ k: "", next: -0, b: "", z: { null: "string" } }]);
    expect(calls).toEqual([
      {
        sql: "INSERT INTO {{up}} ([[k]], [[n]]) VALUES ({:p0}, {:p1}) RETURNING [[up.k]] AS [[k]], ([[up.n]] + {:p2}) AS [[next]], hex(CAST([[up.k]] AS BLOB)) AS [[b]], CASE WHEN CAST(NULL AS BLOB) IS NULL THEN NULL ELSE hex(CAST(NULL AS BLOB)) END AS [[z]]",
        params: { p0: "a", p1: 1, p2: 1 },
        via: "all",
      },
    ]);
  });

  it("fetchFirst reads the first row and fetchOne requires exactly one, after the write ran", () => {
    expect(fakeDbx([]).db.deleteFrom(UP).where(UP.k.eq("a")).returning(UP.k).fetchFirst()).toBeNull();
    expect(() => fakeDbx([]).db.deleteFrom(UP).where(UP.k.eq("a")).returning(UP.k).fetchOne()).toThrow(NoRowsError);
    const two = fakeDbx([{ k: "a" }, { k: "b" }]);
    expect(() => two.db.deleteFrom(UP).allRows().returning(UP.k).fetchOne()).toThrow(TooManyRowsError);
    expect(two.calls).toHaveLength(1);
    expect(fakeDbx([{ k: "a" }]).db.update(UP).set({ n: 1 }).where(UP.k.eq("a")).returning(UP.k).fetchOne()).toEqual({ k: "a" });
  });

  it("keeps execute() returning nothing, also on the new forms", () => {
    const { db, calls } = fakeDbx();
    expect(db.insertInto(UP).defaultValues().execute()).toBeUndefined();
    expect(db.replaceInto(UP).values({ k: "a" }).onConflict().doNothing().execute()).toBeUndefined();
    expect(calls.map((call) => call.via)).toEqual(["execute", "execute"]);
  });
});

describe("schema-qualified write targets", () => {
  const MAIN_UP = inSchema("main", UP);

  it("renders INSERT INTO schema.name, also with an upsert [cov:syntax.insert-stmt.schema-qualified]", () => {
    const { db } = fakeDbx();
    expect(db.insertInto(MAIN_UP).values({ k: "a", n: 1 }).compile()).toEqual({ sql: "INSERT INTO {{main.up}} ([[k]], [[n]]) VALUES ({:p0}, {:p1})", params: { p0: "a", p1: 1 } });
    expect(db.insertOr("ignore", MAIN_UP).values({ k: "a" }).compile().sql).toBe("INSERT OR IGNORE INTO {{main.up}} ([[k]]) VALUES ({:p0})");
    expect(db.insertInto(MAIN_UP).values({ k: "a", n: 1 }).onConflict("k").doUpdate({ n: add(MAIN_UP.n, excluded(UP).n) }).compile().sql).toBe(
      "INSERT INTO {{main.up}} ([[k]], [[n]]) VALUES ({:p0}, {:p1}) ON CONFLICT ([[k]]) DO UPDATE SET [[n]] = ([[main.up.n]] + [[excluded.n]])",
    );
  });

  it("renders UPDATE and DELETE on schema.name with schema-qualified columns, hints and RETURNING by the table name [cov:syntax.qualified-table-name.schema] [cov:syntax.delete-stmt.qualified-name]", () => {
    const { db } = fakeDbx();
    expect(db.update(MAIN_UP).set({ n: add(MAIN_UP.n, 1) }).where(MAIN_UP.k.eq("a")).compile()).toEqual({
      sql: "UPDATE {{main.up}} SET [[n]] = ([[main.up.n]] + {:p0}) WHERE [[main.up.k]] = {:p1}",
      params: { p0: 1, p1: "a" },
    });
    expect(db.deleteFrom(MAIN_UP).notIndexed().where(MAIN_UP.n.lt(0)).returning(MAIN_UP.k).compile().sql).toBe(
      "DELETE FROM {{main.up}} NOT INDEXED WHERE [[main.up.n]] < {:p0} RETURNING [[up.k]] AS [[k]]",
    );
    expect(db.update(inSchema("main", U)).set({ n: 1 }).where(U.k.eq("a")).compile().sql).toBe("UPDATE {{main.up}} AS [[u]] SET [[n]] = {:p0} WHERE [[u.k]] = {:p1}");
    expect(db.update(UP).set({ n: 1 }).where(UP.k.eq("a")).compile().sql).toBe("UPDATE {{up}} SET [[n]] = {:p0} WHERE [[up.k]] = {:p1}");
  });

  it("keeps the write guards on the base table exactly as for the unqualified table [cov:syntax.qualified-table-name.schema]", () => {
    const { db } = fakeDbx();
    const SYS = inSchema("main", table("_params", { id: f.text(), value: f.text() }));
    const MAIN_MEMBERS = inSchema("main", MEMBERS);
    expect(() => db.update(MAIN_UP).set({ n: 1 }).compile()).toThrow(UnsafeWriteError);
    expect(() => db.deleteFrom(MAIN_UP).compile()).toThrow(UnsafeWriteError);
    expect(db.deleteFrom(MAIN_UP).allRows().compile().sql).toBe("DELETE FROM {{main.up}}");
    expect(() => db.insertInto(SYS).values({ id: "x" }).compile()).toThrow(UnsafeWriteError);
    expect(() => db.updateOr("replace", MAIN_MEMBERS).set({ level: 1 }).where(MAIN_MEMBERS.id.eq("x")).compile()).toThrow(UnsafeWriteError);
    expect(() => db.replaceInto(MAIN_MEMBERS).values({ nickname: "x" }).compile()).toThrow(UnsafeWriteError);
    expect(db.insertInto(SYS).values({ id: "x" }).allowProtectedTable().compile().sql).toBe("INSERT INTO {{main._params}} ([[id]]) VALUES ({:p0})");
    expect(db.deleteFrom(MAIN_MEMBERS).where(MAIN_MEMBERS.id.eq("x")).allowProtectedTable().compile().sql).toBe(
      "DELETE FROM {{main.members}} WHERE [[main.members.id]] = {:p0}",
    );
    expect(db.update(inSchema("main", POSTS)).set({ score: 1 }).where(POSTS.id.eq("x")).compile().sql).toBe(
      "UPDATE {{main.posts}} SET [[score]] = {:p0} WHERE [[main.posts.id]] = {:p1}",
    );
  });
});

describe("write guards", () => {
  it("refuse UPDATE and DELETE whose WHERE is empty or always true, UPDATE FROM included, unless allRows()", () => {
    const { db } = fakeDbx();
    expect(() => db.update(UP).set({ n: 1 }).from(SRC).compile()).toThrow(UnsafeWriteError);
    expect(() => db.deleteFrom(UP).where(UP.k.in([]).not()).compile()).toThrow(/always true/);
    expect(() => db.update(UP).set({ n: 1 }).where(literal(1).eq(1)).compile()).toThrow(UnsafeWriteError);
    expect(() => db.deleteFrom(UP).where(UP.k.eq("a").or(literal("x").ne("y"))).compile()).toThrow(UnsafeWriteError);
    expect(() => db.deleteFrom(UP).where(UP.k.in([]).not().and(literal(2).gte(1))).compile()).toThrow(UnsafeWriteError);
    expect(() => db.deleteFrom(UP).where(UP.k.in([]).not().not().not()).compile()).toThrow(UnsafeWriteError);
    expect(db.deleteFrom(UP).where(UP.k.in([]).not().not()).compile().sql).toBe("DELETE FROM {{up}} WHERE NOT (NOT (1 = 0))");
    expect(db.deleteFrom(UP).where(literal(1).eq(2)).compile().sql).toBe("DELETE FROM {{up}} WHERE 1 = {:p0}");
    expect(db.deleteFrom(UP).where(UP.k.eq("a").and(literal(1).eq(1))).compile().sql).toContain("[[up.k]] = {:p0}");
    expect(db.update(UP).set({ n: 1 }).where(literal(1).eq(1)).allRows().compile().sql).toBe("UPDATE {{up}} SET [[n]] = {:p0} WHERE 1 = {:p1}");
  });

  it("refuse every INSERT form, UPDATE and DELETE on an auth collection or a _ table unless allowProtectedTable()", () => {
    const { db } = fakeDbx();
    const SYS = table("_params", { id: f.text(), value: f.text() });
    expect(() => db.insertOr("replace", MEMBERS).values({ nickname: "x" }).compile()).toThrow(UnsafeWriteError);
    expect(() => db.replaceInto(MEMBERS).values({ nickname: "x" }).compile()).toThrow(UnsafeWriteError);
    expect(() => db.insertInto(MEMBERS).values({ nickname: "x" }).onConflict("id").doUpdate({ nickname: "y" }).compile()).toThrow(UnsafeWriteError);
    expect(() => db.insertInto(SYS).defaultValues().compile()).toThrow(UnsafeWriteError);
    expect(() => db.update(MEMBERS).set({ level: 1 }).from(POSTS).where(POSTS.author.eq(MEMBERS.id)).returning(MEMBERS.id).compile()).toThrow(UnsafeWriteError);
    expect(() => db.withCtes(cte("c", select(SRC.k).from(SRC))).deleteFrom(SYS).where(SYS.id.eq("x")).compile()).toThrow(UnsafeWriteError);
    expect(db.replaceInto(MEMBERS).values({ nickname: "x" }).allowProtectedTable().compile().sql).toBe("REPLACE INTO {{members}} ([[nickname]]) VALUES ({:p0})");
    expect(db.insertInto(MEMBERS).values({ nickname: "x" }).onConflict("id").doNothing().allowProtectedTable().compile().sql).toContain("ON CONFLICT ([[id]]) DO NOTHING");
  });
});

describe("write builders", () => {
  it("are frozen, each step returns a new frozen builder and the same builder compiles to the same SQL twice", () => {
    const { db } = fakeDbx();
    const insert = db.insertInto(UP).values({ k: "a", n: 1 });
    const step = insert.onConflict("k");
    const upsert = step.doUpdate({ n: excluded(UP).n });
    const guarded = upsert.where(UP.n.lt(excluded(UP).n));
    const update = db.update(UP).set({ n: 1 });
    const from = update.from(SRC);
    for (const builder of [insert, step, upsert, guarded, update, from, from.returning(UP.k), db.withCtes(cte("c", select(SRC.k).from(SRC)))]) {
      expect(Object.isFrozen(builder)).toBe(true);
    }
    expect(upsert).not.toBe(guarded);
    expect(insert.compile().sql).toBe("INSERT INTO {{up}} ([[k]], [[n]]) VALUES ({:p0}, {:p1})");
    expect(upsert.compile().sql).toBe("INSERT INTO {{up}} ([[k]], [[n]]) VALUES ({:p0}, {:p1}) ON CONFLICT ([[k]]) DO UPDATE SET [[n]] = [[excluded.n]]");
    expect(guarded.compile()).toEqual(guarded.compile());
    expect(update.where(UP.k.eq("a")).compile().sql).toBe("UPDATE {{up}} SET [[n]] = {:p0} WHERE [[up.k]] = {:p1}");
    const { setRow } = db.update(UP);
    expect(setRow(["n", "m"], row(1, 2)).allRows().compile().sql).toBe("UPDATE {{up}} SET ([[n]], [[m]]) = ({:p0}, {:p1})");
  });
});

const scalarCount = () => scalar(select(count().as("c")).from(SRC));
