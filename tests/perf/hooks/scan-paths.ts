// Real-JSVM checks for the PERF3/PERF4/D10 unit (specs/scan-paths.spec.ts): selects with sql fragments only in WHERE, ON
// or HAVING return the same rows through createDbx and through both native paths (newQuery with the compiled text, and
// the select builder with $dbx.exp clauses), and whether a DynamicModel or arrayOf result carries state between scans.
import { collection, f } from "pb-query";
import { createDbx, type JsvmApp, type JsvmDbx, type JsvmSelectQuery } from "pb-query/jsvm";
import { count, sql } from "pb-query/sql";
import { compileSelectParts, selectSql } from "../../../packages/pb-query/src/compiler/sql.js";

declare const DynamicModel: new (shape: Record<string, unknown>) => Model;
declare const arrayOf: (model: Model) => ArrayLike<Model>;
declare const nullString: () => unknown;
declare const nullInt: () => unknown;

type Model = Record<string, unknown>;

interface App {
  db(): {
    select(...columns: string[]): JsvmSelectQuery;
    newQuery(sql: string): { bind(params: Record<string, unknown>): { all(rows: unknown): void }; all(rows: unknown): void };
  };
}

const OWNERS = collection("pf_owners", "base", {
  id: f.text({ required: true }),
  name: f.text({ required: true }),
  tier: f.number(),
});
const ITEMS = collection("pf_items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  owner: f.relation("pf_owners"),
});
const EVENTS = collection("pf_events", "base", {
  id: f.text({ required: true }),
  item: f.relation("pf_items"),
});

function queries(app: JsvmApp, dbx: JsvmDbx) {
  const db = createDbx(app, dbx);
  return {
    where: {
      query: db
        .select(ITEMS.id, ITEMS.title)
        .from(ITEMS)
        .where(sql`${ITEMS.title} GLOB ${"*1*"}`)
        .orderBy(ITEMS.id.asc())
        .limit(20),
      shape: () => ({ id: "", title: "" }),
    },
    on: {
      query: db
        .select(ITEMS.id, OWNERS.name)
        .from(ITEMS)
        .leftJoin(OWNERS)
        .on(sql`${OWNERS.id} = ${ITEMS.owner} AND ${OWNERS.tier} >= ${1}`)
        .orderBy(ITEMS.id.asc())
        .limit(20),
      shape: () => ({ id: "", name: nullString() }),
    },
    having: {
      query: db
        .select(EVENTS.item, count().as("n"))
        .from(EVENTS)
        .groupBy(EVENTS.item)
        .having(sql`COUNT(*) >= ${3}`)
        .orderBy(EVENTS.item.asc())
        .limit(20),
      shape: () => ({ item: nullString(), n: 0 }),
    },
  };
}

function scanWith(shape: Model, execute: (rows: unknown) => void): Model[] {
  const rows = arrayOf(new DynamicModel(shape));
  execute(rows);
  const out: Model[] = [];
  for (let r = 0; r < rows.length; r++) {
    const model = rows[r] as Model;
    const row: Model = {};
    for (const key of Object.keys(shape)) {
      const value = model[key];
      row[key] = typeof shape[key] === "object" ? (value === null || value === undefined ? null : (value as { valueOf(): unknown }).valueOf()) : value;
    }
    out.push(row);
  }
  return out;
}

function paths(app: App, dbx: JsvmDbx) {
  const result: Record<string, unknown> = {};
  const all = queries(app as unknown as JsvmApp, dbx);
  for (const name of Object.keys(all) as (keyof typeof all)[]) {
    const { query, shape } = all[name];
    const parts = compileSelectParts(query.query.node);
    const viaNewQuery = scanWith(shape(), (rows) => app.db().newQuery(selectSql(parts)).bind(parts.params).all(rows));
    const viaBuilder = scanWith(shape(), (rows) => {
      let builder = app.db().select(...parts.select).from(parts.from);
      for (const join of parts.joins) {
        builder = join.kind === "left" ? builder.leftJoin(join.table, dbx.exp(join.on)) : builder.innerJoin(join.table, dbx.exp(join.on));
      }
      if (parts.where !== "") builder = builder.where(dbx.exp(parts.where));
      if (parts.groupBy.length > 0) builder = builder.groupBy(...parts.groupBy);
      if (parts.having !== "") builder = builder.having(dbx.exp(parts.having));
      if (parts.orderBy.length > 0) builder = builder.orderBy(...parts.orderBy);
      if (parts.limit !== undefined) builder = builder.limit(parts.limit);
      builder.bind(parts.params).all(rows);
    });
    result[name] = { createDbx: query.fetch(), newQuery: viaNewQuery, builder: viaBuilder, params: parts.params };
  }
  return result;
}

/** Scans twice with one DynamicModel template and once more into an already filled arrayOf result. */
function modelState(app: App) {
  const ids = (rows: ArrayLike<Model>) => Array.from({ length: rows.length }, (_, i) => String((rows[i] as Model).id));
  const template = new DynamicModel({ id: "", n: nullInt() });
  const first = arrayOf(template);
  app.db().newQuery("SELECT id, 1 AS n FROM pf_items ORDER BY id LIMIT 2").all(first);
  const firstIds = ids(first);
  const second = arrayOf(template);
  app.db().newQuery("SELECT id, NULL AS n FROM pf_items ORDER BY id LIMIT 3 OFFSET 5").all(second);
  const firstAfterSecond = ids(first);
  app.db().newQuery("SELECT id, 2 AS n FROM pf_items ORDER BY id LIMIT 1 OFFSET 9").all(first);
  return {
    templateAfterScans: { id: template.id, n: template.n === null || template.n === undefined ? null : (template.n as { valueOf(): unknown }).valueOf() },
    firstIds,
    secondIds: ids(second),
    secondN: (second[0] as Model).n === null || (second[0] as Model).n === undefined ? null : ((second[0] as Model).n as { valueOf(): unknown }).valueOf(),
    firstAfterSecond,
    firstAfterRefill: ids(first),
  };
}

export function handle(app: unknown, dbx: unknown, action: string): unknown {
  try {
    if (action === "paths") return { status: "ok", result: paths(app as App, dbx as JsvmDbx) };
    if (action === "model-state") return { status: "ok", result: modelState(app as App) };
    return { status: "error", message: `unknown action ${action}` };
  } catch (error) {
    return { status: "error", message: String(error) };
  }
}
