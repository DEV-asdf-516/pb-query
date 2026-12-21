import { describe, expectTypeOf, it } from "vitest";
import { alias, collection, f } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { cte, exists, fn, row, scalar, select, sql, star, values, windowSpec, type ExprInfo, type SqlExpr } from "../src/sql.js";
import type { SqlCondition } from "../src/dsl/conditions.js";

declare const app: JsvmApp;
declare const id: string;

const SITES = collection("sites", "base", { id: f.text({ required: true }), sort_order: f.number() });
const MOVED = alias(SITES, "moved");
const OTHER = alias(SITES, "other");
type Site = { id: string; sort_order: number };

// Type-only: the checks are never executed. Both tsconfig.json and tsconfig.consumer.json compile this file.
describe("outer references of subqueries", () => {
  it("infer never for a closed scalar() held in a variable or written inline", () => {
    const check = () => {
      const movedOrder = scalar(select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(id)));
      expectTypeOf(movedOrder).toEqualTypeOf<SqlExpr<ExprInfo<number, true, never, never>>>();
      const condition = SITES.sort_order.lte(movedOrder);
      expectTypeOf(condition).toEqualTypeOf<SqlCondition<"sites">>();
      const rows = createDbx(app).select(SITES.id, SITES.sort_order).from(SITES).where(condition).orderBy(SITES.sort_order.desc()).limit(2).fetch();
      expectTypeOf(rows).toEqualTypeOf<Site[]>();
      const inline = createDbx(app)
        .select(SITES.id, SITES.sort_order)
        .from(SITES)
        .where(SITES.sort_order.gte(scalar(select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(id)))))
        .orderBy(SITES.sort_order.asc())
        .limit(2)
        .fetch();
      expectTypeOf(inline).toEqualTypeOf<Site[]>();
      const explicit = scalar<{ sort_order: number }, never>(select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(id)));
      expectTypeOf(explicit).toEqualTypeOf<typeof movedOrder>();
    };
    void check;
  });

  it("infer exactly the outer aliases of a correlated subquery", () => {
    const check = () => {
      const correlated = scalar(select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(SITES.id)));
      expectTypeOf(correlated).toEqualTypeOf<SqlExpr<ExprInfo<number, true, "sites", never>>>();
      const both = scalar(select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(SITES.id)).where(MOVED.sort_order.lt(OTHER.sort_order)));
      expectTypeOf(both).toEqualTypeOf<SqlExpr<ExprInfo<number, true, "sites" | "other", never>>>();
      select(SITES.id).from(SITES).where(SITES.sort_order.lte(correlated)).compile();
      select(OTHER.id).from(OTHER).where(OTHER.sort_order.lte(correlated))
        // @ts-expect-error: sites is not in scope
        .compile();
      createDbx(app).select(SITES.id).from(SITES).where(SITES.sort_order.lte(both))
        // @ts-expect-error: other is not in scope
        .fetch();
      select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(SITES.id))
        // @ts-expect-error: a correlated subquery does not run on its own
        .compile();
    };
    void check;
  });

  it("refuse scalar() of several columns as an operand", () => {
    const check = () => {
      const wide = scalar(select(MOVED.id, MOVED.sort_order).from(MOVED));
      // @ts-expect-error: the union of both column types is no number operand
      SITES.sort_order.lte(wide);
      // @ts-expect-error: in() takes one column
      fn.lower(SITES.id).in(select(MOVED.id, MOVED.sort_order).from(MOVED));
    };
    void check;
  });

  it("infer the same way in exists(), in(), row values, compounds, CTEs, raw SQL and windows", () => {
    const check = () => {
      const closed = select(MOVED.id).from(MOVED);
      const open = select(MOVED.id).from(MOVED).where(MOVED.id.eq(SITES.id));
      expectTypeOf(exists(closed)).toEqualTypeOf<SqlCondition<never>>();
      expectTypeOf(exists(open)).toEqualTypeOf<SqlCondition<"sites">>();
      expectTypeOf(OTHER.id.in(closed)).toEqualTypeOf<SqlCondition<"other">>();
      expectTypeOf(OTHER.id.in(open)).toEqualTypeOf<SqlCondition<"other" | "sites">>();
      expectTypeOf(fn.lower(OTHER.id).in(open)).toEqualTypeOf<SqlCondition<"other" | "sites">>();
      const closedPair = select(MOVED.id, MOVED.sort_order).from(MOVED);
      const openPair = closedPair.where(MOVED.id.eq(SITES.id));
      expectTypeOf(row(OTHER.id, OTHER.sort_order).in(closedPair)).toEqualTypeOf<SqlCondition<"other">>();
      expectTypeOf(row(OTHER.id, OTHER.sort_order).in(openPair)).toEqualTypeOf<SqlCondition<"other" | "sites">>();
      // @ts-expect-error: a one-column subquery for a two-column row
      row(OTHER.id, OTHER.sort_order).in(closed);

      closed.union(select(OTHER.id).from(OTHER)).compile();
      closed
        .union(open)
        // @ts-expect-error: the second member references sites
        .compile();
      // @ts-expect-error: a star select has no positional types to check a VALUES member against
      select(star()).from(MOVED).union(values(["a", 1]));

      cte("c", closed);
      // @ts-expect-error: a CTE reads no table of an enclosing query
      cte("c", open);

      select(SITES.id).from(SITES).where(sql`1 = 1`).compile();
      select(SITES.id).from(SITES).where(sql`${sql`1`} = ${SITES.sort_order}`).compile();
      select(SITES.id).from(SITES).where(sql`${MOVED.id} = ''`)
        // @ts-expect-error: moved is not in scope
        .compile();
      select(fn.rowNumber().over(windowSpec()).as("n")).from(SITES).compile();
      select(fn.rowNumber().over(windowSpec().orderBy(SITES.sort_order.desc())).as("n")).from(SITES).compile();
      select(fn.rowNumber().over(windowSpec().orderBy(MOVED.sort_order.desc())).as("n")).from(SITES)
        // @ts-expect-error: moved is not in scope
        .compile();
    };
    void check;
  });
});
