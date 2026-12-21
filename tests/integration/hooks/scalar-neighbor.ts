import { alias, f, table } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { scalar, select } from "pb-query/sql";
import type { RawApp } from "./raw-sql.js";

type App = JsvmApp & RawApp;

const SITES = table("sn_sites", { id: f.text({ required: true }), sort_order: f.number() });
const MOVED = alias(SITES, "moved");

const SETUP = [
  "CREATE TABLE sn_sites (id TEXT PRIMARY KEY NOT NULL, sort_order INTEGER NOT NULL)",
  "INSERT INTO sn_sites (id, sort_order) VALUES ('middle', 20), ('last', 30), ('first', 10)",
];

const moved = (id: string) => select(MOVED.sort_order).from(MOVED).where(MOVED.id.eq(id));

function query(app: App, form: string, id: string, up: boolean) {
  const sites = createDbx(app).select(SITES.id, SITES.sort_order).from(SITES);
  const order = up ? SITES.sort_order.desc() : SITES.sort_order.asc();
  if (form === "inline") return sites.where(up ? SITES.sort_order.lte(scalar(moved(id))) : SITES.sort_order.gte(scalar(moved(id)))).orderBy(order).limit(2);
  const movedOrder = form === "explicit" ? scalar<{ sort_order: number }, never>(moved(id)) : scalar(moved(id));
  return sites.where(up ? SITES.sort_order.lte(movedOrder) : SITES.sort_order.gte(movedOrder)).orderBy(order).limit(2);
}

export function setup(app: App) {
  for (const sql of SETUP) app.db().newQuery(sql).bind({}).execute();
  return {};
}

/** Runs one form; the marker statement after it tells the spec that the log holds every statement of the form. */
export function run(app: App, form: string, id: string, direction: string) {
  const built = query(app, form, id, direction === "up");
  const rows = built.fetch();
  app.db().newQuery("SELECT 'sn_done'").bind({}).execute();
  return { rows, compiled: built.query.compile() };
}
