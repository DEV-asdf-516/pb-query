// REQ-006: getSiteAndNeighbor against the published declarations, without type arguments or casts.
import { alias, collection, f } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { scalar, select, type ExprInfo, type SqlExpr } from "pb-query/sql";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const same = <T extends true>(equal: T): T => equal;

const SITES = collection("sites", "base", { id: f.text({ required: true }), sort_order: f.number() });
const MOVED = alias(SITES, "moved");
const OTHER = alias(SITES, "other");
type Site = { id: string; sort_order: number };

export function getSiteAndNeighbor(app: JsvmApp, id: string, direction: "up" | "down"): Site[] {
  const movedOrder = scalar(select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(id)));
  same<Equal<typeof movedOrder, SqlExpr<ExprInfo<number, true, never, never>>>>(true);
  const condition = direction === "up" ? SITES.sort_order.lte(movedOrder) : SITES.sort_order.gte(movedOrder);
  const order = direction === "up" ? SITES.sort_order.desc() : SITES.sort_order.asc();
  return createDbx(app).select(SITES.id, SITES.sort_order).from(SITES).where(condition).orderBy(order).limit(2).fetch();
}

export function inlineNeighbor(app: JsvmApp, id: string): Site[] {
  return createDbx(app)
    .select(SITES.id, SITES.sort_order)
    .from(SITES)
    .where(SITES.sort_order.lte(scalar(select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(id)))))
    .orderBy(SITES.sort_order.desc())
    .limit(2)
    .fetch();
}

/** Calls written with the explicit type arguments keep compiling. */
export function explicitForm(id: string): SqlExpr<ExprInfo<number, true, never, never>> {
  return scalar<{ sort_order: number }, never>(select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(id)));
}

export function scopes(app: JsvmApp): void {
  const correlated = scalar(select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(SITES.id)));
  same<Equal<typeof correlated, SqlExpr<ExprInfo<number, true, "sites", never>>>>(true);
  createDbx(app).select(SITES.id).from(SITES).where(SITES.sort_order.lte(correlated)).fetch();
  createDbx(app).select(OTHER.id).from(OTHER).where(OTHER.sort_order.lte(correlated))
    // @ts-expect-error: the subquery references sites, which is not in scope
    .fetch();
  const wide = scalar(select(MOVED.id, MOVED.sort_order).from(MOVED));
  // @ts-expect-error: a scalar subquery of two columns is no number operand
  SITES.sort_order.lte(wide);
}
