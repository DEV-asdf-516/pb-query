import { describe, expectTypeOf, it } from "vitest";
import { f, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { select, star, starOf } from "../src/sql.js";

declare const app: JsvmApp;

const L = table("jl", { k: f.select(["a", "b"]), lv: f.number() });
const R = table("jr", { k: f.select(["b", "c"]), rv: f.number() });
// json columns are stored as nullable text.
const RN = table("jrn", { k: f.json(), rv: f.number() });
const LN = table("jln", { k: f.json(), lv: f.number() });
const NUM = table("jnum", { k: f.number(), nv: f.number() });
const OTHER = table("jo", { o: f.text() });

describe("RIGHT and FULL join types", () => {
  it("types the sources already in scope nullable after rightJoin [cov:syntax.join-operator.right]", () => {
    const check = () => {
      const row = createDbx(app).select(L.k.as("lk"), L.lv, R.rv).from(L).rightJoin(R).on(R.k.eq(L.k)).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ lk: "a" | "b" | null; lv: number | null; rv: number }>();
      const chained = select(L.lv, R.rv, OTHER.o).from(L).innerJoin(R).on(R.k.eq(L.k)).rightJoin(OTHER).withoutOn().row;
      expectTypeOf(chained).toEqualTypeOf<{ lv: number | null; rv: number | null; o: string } | undefined>();
    };
    void check;
  });

  it("types both sides nullable after fullJoin [cov:syntax.join-operator.full]", () => {
    const check = () => {
      const row = createDbx(app).select(L.lv, R.rv).from(L).fullJoin(R).on(R.k.eq(L.k)).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ lv: number | null; rv: number | null }>();
    };
    void check;
  });
});

describe("USING and NATURAL join types", () => {
  it("types the merged column of star() by join kind and keeps source columns typed by their source [cov:syntax.join-constraint.using]", () => {
    const check = () => {
      const db = createDbx(app);
      expectTypeOf(db.select(star()).from(L).innerJoin(R).using("k").fetchOne()).toEqualTypeOf<{ k: "a" | "b"; lv: number; rv: number }>();
      expectTypeOf(db.select(star()).from(L).leftJoin(R).using("k").fetchOne()).toEqualTypeOf<{ k: "a" | "b"; lv: number; rv: number | null }>();
      expectTypeOf(db.select(star()).from(L).rightJoin(R).using("k").fetchOne()).toEqualTypeOf<{ k: "a" | "b" | "c"; lv: number | null; rv: number }>();
      expectTypeOf(db.select(star()).from(L).fullJoin(R).using("k").fetchOne()).toEqualTypeOf<{ k: "a" | "b" | "c"; lv: number | null; rv: number | null }>();
      // A nullable right column makes the RIGHT merge nullable; a nullable left one only the FULL merge.
      expectTypeOf(db.select(star()).from(L).rightJoin(RN).using("k").fetchOne()).toEqualTypeOf<{ k: string | null; lv: number | null; rv: number }>();
      expectTypeOf(db.select(star()).from(LN).rightJoin(R).using("k").fetchOne()).toEqualTypeOf<{ k: string; lv: number | null; rv: number }>();
      expectTypeOf(db.select(star()).from(LN).fullJoin(R).using("k").fetchOne()).toEqualTypeOf<{ k: string | null; lv: number | null; rv: number | null }>();
      // Columns read through a source keep that source's type and NULL extension.
      expectTypeOf(db.select(starOf(L)).from(L).rightJoin(R).using("k").fetchOne()).toEqualTypeOf<{ k: "a" | "b" | null; lv: number | null }>();
      expectTypeOf(db.select(R.k.as("rk"), L.k.as("lk")).from(L).fullJoin(R).using("k").fetchOne()).toEqualTypeOf<{ rk: "b" | "c" | null; lk: "a" | "b" | null }>();
      // A later RIGHT JOIN null-extends an earlier merged column.
      expectTypeOf(select(star()).from(L).fullJoin(R).using("k").rightJoin(OTHER).withoutOn().row).toEqualTypeOf<
        { k: "a" | "b" | "c" | null; lv: number | null; rv: number | null; o: string } | undefined
      >();
      // @ts-expect-error: lv is not declared by jr
      db.select(L.lv).from(L).innerJoin(R).using("lv");
      // @ts-expect-error: nope is declared by neither side
      select(L.lv).from(L).rightJoin(R).using("nope");
    };
    void check;
  });

  it("rejects star() over a RIGHT or FULL merge of columns that scan differently and accepts source-qualified columns [cov:syntax.join-constraint.using]", () => {
    const check = () => {
      const db = createDbx(app);
      // @ts-expect-error: k is TEXT on jl and NUMERIC on jnum
      db.select(star()).from(L).rightJoin(NUM).using("k").fetch();
      // @ts-expect-error: k is TEXT on jl and NUMERIC on jnum
      select(star()).from(L).naturalFullJoin(NUM).compile();
      expectTypeOf(db.select(L.k.as("lk"), NUM.k.as("nk"), NUM.nv).from(L).fullJoin(NUM).using("k").fetchOne()).toEqualTypeOf<{
        lk: "a" | "b" | null;
        nk: number | null;
        nv: number | null;
      }>();
      expectTypeOf(db.select(star()).from(L).innerJoin(NUM).using("k").fetchOne()).toEqualTypeOf<{ k: "a" | "b"; lv: number; nv: number }>();
    };
    void check;
  });

  it("types NATURAL joins like USING over the shared declared columns [cov:syntax.join-operator.natural] [cov:syntax.join-operator.natural-left] [cov:syntax.join-operator.natural-right] [cov:syntax.join-operator.natural-full]", () => {
    const check = () => {
      const db = createDbx(app);
      expectTypeOf(db.select(star()).from(L).naturalJoin(R).fetchOne()).toEqualTypeOf<{ k: "a" | "b"; lv: number; rv: number }>();
      expectTypeOf(db.select(star()).from(L).naturalLeftJoin(R).fetchOne()).toEqualTypeOf<{ k: "a" | "b"; lv: number; rv: number | null }>();
      expectTypeOf(db.select(star()).from(L).naturalRightJoin(R).fetchOne()).toEqualTypeOf<{ k: "a" | "b" | "c"; lv: number | null; rv: number }>();
      expectTypeOf(select(star()).from(L).naturalFullJoin(R).row).toEqualTypeOf<{ k: "a" | "b" | "c"; lv: number | null; rv: number | null } | undefined>();
      // No shared column: NATURAL merges nothing.
      expectTypeOf(db.select(star()).from(L).naturalJoin(OTHER).fetchOne()).toEqualTypeOf<{ k: "a" | "b"; lv: number; o: string }>();
      // @ts-expect-error: a select without FROM has no joins
      select(L.lv).naturalJoin(R);
    };
    void check;
  });

  it("types joins without ON like their kind [cov:syntax.join-constraint.none] [cov:syntax.join-clause.chain]", () => {
    const check = () => {
      const row = createDbx(app).select(L.lv, R.rv, OTHER.o).from(L).innerJoin(R).withoutOn().leftJoin(OTHER).withoutOn().fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ lv: number; rv: number; o: string | null }>();
      // @ts-expect-error: jo is not in FROM or JOIN
      select(L.lv, OTHER.o).from(L).crossJoin(R).withoutOn().compile();
    };
    void check;
  });
});
