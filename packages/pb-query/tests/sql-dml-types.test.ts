import { describe, expectTypeOf, it } from "vitest";
import { alias, f, inSchema, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { add, cast, count, cte, excluded, fn, row, scalar, select, star, sum, windowSpec, type AggregateExpr, type ExprInfo } from "../src/sql.js";

declare const app: JsvmApp;

const UP = table("up", { k: f.text(), n: f.number(), m: f.number() });
const SRC = table("src", { k: f.text(), n: f.number() });
const U = alias(UP, "u");

describe("INSERT types", () => {
  it("take DEFAULT VALUES, INSERT OR modes, REPLACE and expression cells of the column type over no table [cov:syntax.insert-stmt.default-values] [cov:syntax.insert-stmt.multi-row-values] [cov:syntax.insert-stmt.or-abort] [cov:syntax.insert-stmt.or-fail] [cov:syntax.insert-stmt.or-ignore] [cov:syntax.insert-stmt.or-replace] [cov:syntax.insert-stmt.or-rollback] [cov:syntax.insert-stmt.replace]", () => {
    // Type-only: never executed.
    const check = () => {
      const db = createDbx(app);
      db.insertInto(UP).defaultValues().execute();
      db.insertInto(UP).values([{ k: "a", n: add(1, 2) }, { k: fn.upper("b"), n: 3 }]).execute();
      for (const mode of ["abort", "fail", "ignore", "replace", "rollback"] as const) db.insertOr(mode, UP).values({ k: "a" }).execute();
      db.replaceInto(UP).values({ k: "a" }).execute();
      expectTypeOf(db.insertInto(UP).defaultValues().execute()).toEqualTypeOf<void>();
      // @ts-expect-error: no such conflict mode
      db.insertOr("merge", UP);
      // @ts-expect-error: a text expression into a number column
      db.insertInto(UP).values({ n: fn.upper("a") });
      // @ts-expect-error: a nullable expression into a non-null column
      db.insertInto(UP).values({ n: scalar(select(count().as("c")).from(SRC)) });
      // @ts-expect-error: an INSERT row reads no table
      db.insertInto(UP).values({ n: SRC.n });
      // @ts-expect-error: no such column
      db.insertInto(UP).values({ x: 1 });
    };
    void check;
  });
});

describe("upsert types", () => {
  it("read excluded only in DO UPDATE and close the clause list after a clause without columns [cov:syntax.insert-stmt.values-upsert] [cov:syntax.insert-stmt.select-upsert] [cov:syntax.insert-stmt.alias] [cov:syntax.upsert-clause.do-nothing] [cov:syntax.upsert-clause.target-do-nothing] [cov:syntax.upsert-clause.do-update] [cov:syntax.upsert-clause.do-update-where] [cov:syntax.upsert-clause.excluded] [cov:syntax.upsert-clause.target-where] [cov:syntax.upsert-clause.multiple-clauses] [cov:syntax.upsert-clause.last-without-target]", () => {
    const check = () => {
      const db = createDbx(app);
      const ex = excluded(UP);
      db.insertInto(UP)
        .values({ k: "a", n: 1 })
        .onConflict("m")
        .where(UP.m.gt(0))
        .doNothing()
        .onConflict("k")
        .doUpdate({ n: add(UP.n, ex.n) })
        .where(UP.n.lt(ex.n))
        .onConflict()
        .doNothing()
        .execute();
      db.insertInto(U).values({ k: "a" }).onConflict("k").doUpdate({ n: add(U.n, 1) }).execute();
      db.insertInto(UP).select(select(SRC.k, SRC.n).from(SRC)).onConflict("k").doNothing().execute();
      // @ts-expect-error: only the last clause may omit its columns
      db.insertInto(UP).values({ k: "a" }).onConflict().doNothing().onConflict("k");
      // @ts-expect-error: no such column
      db.insertInto(UP).values({ k: "a" }).onConflict("x");
      // @ts-expect-error: excluded outside an upsert
      db.update(UP).set({ n: ex.n }).allRows();
      // @ts-expect-error: another table in DO UPDATE
      db.insertInto(UP).values({ k: "a" }).onConflict("k").doUpdate({ n: SRC.n });
    };
    void check;
  });
});

describe("schema-qualified write target types", () => {
  it("type writes through inSchema() like writes to the table [cov:syntax.insert-stmt.schema-qualified] [cov:syntax.qualified-table-name.schema]", () => {
    const check = () => {
      const db = createDbx(app);
      const up = inSchema("main", UP);
      db.insertInto(up).values({ k: "a", n: 1 }).execute();
      db.update(up).set({ n: add(up.n, 1) }).where(up.k.eq("a")).execute();
      expectTypeOf(db.deleteFrom(up).where(up.n.lt(0)).returning(up.k).fetch()).toEqualTypeOf<{ k: string }[]>();
      // @ts-expect-error: no such column
      db.insertInto(up).values({ x: 1 });
      // @ts-expect-error: the WHERE reads a table outside the target
      db.update(up).set({ n: 1 }).where(SRC.k.eq("a"));
    };
    void check;
  });
});

describe("UPDATE OR types", () => {
  it("take the INSERT OR modes and return the update step [cov:syntax.update-stmt.or-abort] [cov:syntax.update-stmt.or-fail] [cov:syntax.update-stmt.or-ignore] [cov:syntax.update-stmt.or-replace] [cov:syntax.update-stmt.or-rollback]", () => {
    const check = () => {
      const db = createDbx(app);
      for (const mode of ["abort", "fail", "ignore", "replace", "rollback"] as const) db.updateOr(mode, UP).set({ n: 1 }).where(UP.k.eq("a")).execute();
      const d = select(SRC.k, SRC.n).from(SRC).as("d");
      expectTypeOf(db.updateOr("ignore", UP).from(d).set({ n: d.n }).where(d.k.eq(UP.k)).returning(UP.k).fetch()).toEqualTypeOf<{ k: string }[]>();
      db.withCtes(cte("c", select(SRC.k).from(SRC))).updateOr("replace", UP).setRow(["n", "m"], row(1, 2)).allRows().execute();
      // @ts-expect-error: no such conflict mode
      db.updateOr("merge", UP);
      // @ts-expect-error: the WHERE reads a table outside the target
      db.updateOr("abort", UP).set({ n: 1 }).where(SRC.k.eq("a"));
    };
    void check;
  });
});

describe("upsert row-value types", () => {
  it("type doUpdateRow() and setRow() by position over the target and excluded [cov:syntax.upsert-clause.row-value-set] [cov:syntax.column-name-list.row-assignment]", () => {
    const check = () => {
      const db = createDbx(app);
      const ex = excluded(UP);
      db.insertInto(UP).values({ k: "a", n: 1 }).onConflict("k").doUpdateRow(["n", "m"], row(ex.n, add(UP.m, ex.m))).execute();
      db.insertInto(UP)
        .values({ k: "a" })
        .onConflict("k")
        .doUpdate({ k: ex.k })
        .setRow(["n", "m"], select(SRC.n, SRC.n.as("m")).from(SRC).where(SRC.k.eq(ex.k)))
        .where(UP.n.lt(ex.n))
        .execute();
      // @ts-expect-error: a row of 3 into 2 columns
      db.insertInto(UP).values({ k: "a" }).onConflict("k").doUpdateRow(["n", "m"], row(1, 2, 3));
      // @ts-expect-error: text into a number column
      db.insertInto(UP).values({ k: "a" }).onConflict("k").doUpdateRow(["n", "m"], row(ex.k, 2));
      // @ts-expect-error: another table in DO UPDATE
      db.insertInto(UP).values({ k: "a" }).onConflict("k").doUpdate({ n: 1 }).setRow(["n", "m"], row(SRC.n, 2));
      // @ts-expect-error: no such column
      db.insertInto(UP).values({ k: "a" }).onConflict("k").doUpdateRow(["x", "n"], row(1, 2));
    };
    void check;
  });
});

describe("UPDATE and DELETE types", () => {
  it("let SET and WHERE read FROM sources and type row-value SET by position [cov:syntax.update-stmt.from] [cov:syntax.update-stmt.from-join] [cov:syntax.update-stmt.row-value] [cov:syntax.column-name-list.row-assignment] [cov:syntax.update-stmt.update] [cov:syntax.delete-stmt.delete] [cov:syntax.qualified-table-name.alias] [cov:syntax.qualified-table-name.indexed-by] [cov:syntax.qualified-table-name.not-indexed] [cov:syntax.delete-stmt.qualified-name]", () => {
    const check = () => {
      const db = createDbx(app);
      const d = select(SRC.k, SRC.n).from(SRC).as("d");
      db.update(UP).from(d).set({ n: d.n }).where(d.k.eq(UP.k)).execute();
      db.update(UP).setRow(["n", "m"], row(1, add(UP.m, 1))).where(UP.k.eq("a")).execute();
      db.update(UP).setRow(["n", "m"], select(SRC.n, SRC.n.as("m")).from(SRC).where(SRC.k.eq(UP.k))).allRows().execute();
      db.update(U).set({ n: 1 }).indexedBy("up_m").where(U.m.eq(1)).execute();
      db.deleteFrom(UP).notIndexed().allRows().execute();
      // @ts-expect-error: the source is not in FROM
      db.update(UP).set({ n: d.n }).allRows();
      // @ts-expect-error: the WHERE reads a table outside the target and FROM
      db.deleteFrom(UP).where(SRC.k.eq("a"));
      // @ts-expect-error: a row of 3 into 2 columns
      db.update(UP).setRow(["n", "m"], row(1, 2, 3));
      // @ts-expect-error: text into a number column
      db.update(UP).setRow(["n", "m"], row("a", 2));
      // @ts-expect-error: a subquery of one column into 2
      db.update(UP).setRow(["n", "m"], select(SRC.n).from(SRC));
    };
    void check;
  });

  it("start writes from withCtes() [cov:syntax.insert-stmt.with] [cov:syntax.update-stmt.with] [cov:syntax.delete-stmt.with] [cov:syntax.insert-stmt.recursive] [cov:syntax.update-stmt.recursive] [cov:syntax.delete-stmt.recursive]", () => {
    const check = () => {
      const gone = cte("gone", select(SRC.k).from(SRC));
      const db = createDbx(app);
      db.withCtes(gone).deleteFrom(UP).where(UP.k.in(select(gone.k).from(gone))).execute();
      db.withCtes(gone).update(UP).set({ n: 0 }).where(UP.k.in(select(gone.k).from(gone))).execute();
      db.withCtes(gone).insertInto(UP).select(select(gone.k).from(gone)).execute();
    };
    void check;
  });
});

describe("RETURNING types", () => {
  it("type the rows by the items and star() by the target's columns [cov:syntax.insert-stmt.returning] [cov:syntax.update-stmt.returning] [cov:syntax.delete-stmt.returning] [cov:syntax.returning-clause.alias] [cov:syntax.returning-clause.expr] [cov:syntax.returning-clause.star]", () => {
    const check = () => {
      const db = createDbx(app);
      expectTypeOf(db.insertInto(UP).values({ k: "a" }).returning(UP.k, add(UP.n, 1).as("next"), cast(UP.k, "BLOB").as("b")).fetch()).toEqualTypeOf<
        { k: string; next: number; b: Uint8Array }[]
      >();
      expectTypeOf(db.update(UP).set({ n: 1 }).allRows().returning(star()).fetchFirst()).toEqualTypeOf<{ k: string; n: number; m: number } | null>();
      expectTypeOf(db.deleteFrom(U).allRows().returning(U.n.as("old")).fetchOne()).toEqualTypeOf<{ old: number }>();
      expectTypeOf(count()).toEqualTypeOf<AggregateExpr<ExprInfo<number, false, never, never>>>();
      const update = db.update(UP).from(SRC).set({ n: SRC.n }).where(SRC.k.eq(UP.k));
      // @ts-expect-error: RETURNING reads only the target, not a FROM source
      update.returning(SRC.n);
      // @ts-expect-error: no window function in RETURNING
      update.returning(fn.rowNumber().over(windowSpec()).as("r"));
      // @ts-expect-error: no aggregate in RETURNING, also after .as()
      update.returning(count().as("c"));
      // @ts-expect-error: no filtered aggregate in RETURNING
      update.returning(sum(UP.n).filter(UP.n.gt(0)).as("s"));
      // @ts-expect-error: repeated output key
      update.returning(UP.k, UP.n.as("k"));
    };
    void check;
  });
});
