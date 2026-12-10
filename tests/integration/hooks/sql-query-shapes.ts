import { alias, collection, f } from "pb-query";
import { createDbx, type JsvmApp, type JsvmDbx } from "pb-query/jsvm";
import { count, keyset, scalar, select, type CompiledSql } from "pb-query/sql";

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;

interface RawApp {
  db(): { newQuery(sql: string): { bind(params: Record<string, unknown>): { all(rows: unknown): void; execute(): unknown } } };
  runInTransaction(fn: (txApp: JsvmApp & RawApp) => void): void;
}

const ITEMS = collection("qs_items", "base", {
  id: f.text({ required: true }),
  grp: f.text(),
  rank: f.number(),
  flag: f.bool(),
});
const I2 = alias(ITEMS, "i2");
const GROUPS = collection("qs_groups", "base", {
  id: f.text({ required: true }),
  code: f.text(),
  label: f.text(),
});

const PAGE = 97;
const PARTIAL_INDEX = "idx_qs_items_flag";
const KEYSET_INDEX = "idx_qs_items_rank_id";

/** Hand-written SQL read through the native API. */
function rawRows(app: RawApp, sql: string, params: Record<string, unknown>, shape: Record<string, unknown>): Record<string, unknown>[] {
  const rows = arrayOf(new DynamicModel(shape));
  app.db().newQuery(sql).bind(params).all(rows);
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < rows.length; i++) {
    const model = rows[i] as Record<string, unknown>;
    const row: Record<string, unknown> = {};
    for (const key of Object.keys(shape)) row[key] = model[key];
    out.push(row);
  }
  return out;
}

/** EXPLAIN QUERY PLAN details of a query with its bound params, in plan order. */
const plan = (app: RawApp, query: CompiledSql) =>
  rawRows(app, `EXPLAIN QUERY PLAN ${query.sql}`, query.params, { id: 0, parent: 0, notused: 0, detail: "" }).map((row) => row.detail as string);

const ORDERS = {
  ascAsc: [ITEMS.rank.asc(), ITEMS.id.asc()],
  descDesc: [ITEMS.rank.desc(), ITEMS.id.desc()],
  descAsc: [ITEMS.rank.desc(), ITEMS.id.asc()],
  ascDesc: [ITEMS.rank.asc(), ITEMS.id.desc()],
} as const;
type OrderName = keyof typeof ORDERS;
const REVERSE: Record<OrderName, OrderName> = { ascAsc: "descDesc", descDesc: "ascAsc", descAsc: "ascDesc", ascDesc: "descAsc" };
const SQL_ORDER: Record<OrderName, string> = {
  ascAsc: "rank ASC, id ASC",
  descDesc: "rank DESC, id DESC",
  descAsc: "rank DESC, id ASC",
  ascDesc: "rank ASC, id DESC",
};
/** The lexicographic OR alone, as pb-query rendered keyset before the outer bound. */
const PLAIN_KEYSET: Record<OrderName, string> = {
  ascAsc: "rank > {:r} OR (rank = {:r} AND id > {:id})",
  descDesc: "rank < {:r} OR (rank = {:r} AND id < {:id})",
  descAsc: "rank < {:r} OR (rank = {:r} AND id > {:id})",
  ascDesc: "rank > {:r} OR (rank = {:r} AND id < {:id})",
};

interface Cursor {
  id: string;
  rank: number;
}

function pageThrough(app: JsvmApp & RawApp, dbx: JsvmDbx, name: OrderName): Cursor[] {
  const order = ORDERS[name];
  const first = createDbx(app, dbx).select(ITEMS.id, ITEMS.rank).from(ITEMS).orderBy(...order).limit(PAGE);
  const seen: Cursor[] = [];
  let cursor: Cursor | null = null;
  for (;;) {
    const page = (cursor === null ? first : first.where(keyset(order, cursor))).fetch();
    seen.push(...page);
    if (page.length < PAGE) return seen;
    cursor = page[page.length - 1] as Cursor;
  }
}

function keysetCase(app: JsvmApp & RawApp, dbx: JsvmDbx) {
  const result: Record<string, unknown> = {};
  for (const name of Object.keys(ORDERS) as OrderName[]) {
    const expected = rawRows(app, `SELECT id, rank FROM qs_items ORDER BY ${SQL_ORDER[name]}`, {}, { id: "", rank: -0 }) as unknown as Cursor[];
    const forward = pageThrough(app, dbx, name);
    // Reverse paging: walk the reversed order from the end, then flip, as a "previous page" UI would.
    const backward = pageThrough(app, dbx, REVERSE[name]).reverse();
    const middle = expected[2500] as Cursor;
    const bounded = select(ITEMS.id, ITEMS.rank).from(ITEMS).where(keyset(ORDERS[name], middle)).orderBy(...ORDERS[name]).limit(PAGE).compile();
    const plain = {
      sql: `SELECT id, rank FROM qs_items WHERE ${PLAIN_KEYSET[name]} ORDER BY ${SQL_ORDER[name]} LIMIT ${PAGE}`,
      params: { r: middle.rank, id: middle.id },
    };
    const boundedRows = createDbx(app, dbx).select(ITEMS.id, ITEMS.rank).from(ITEMS).where(keyset(ORDERS[name], middle)).orderBy(...ORDERS[name]).limit(PAGE).fetch();
    const plainRows = rawRows(app, plain.sql, plain.params, { id: "", rank: -0 });
    result[name] = {
      expected: expected.map((row) => row.id),
      forward: forward.map((row) => row.id),
      backward: backward.map((row) => row.id),
      bounded: { sql: bounded.sql, plan: plan(app, bounded) },
      plainPlan: plan(app, plain),
      sameRows: JSON.stringify(boundedRows) === JSON.stringify(plainRows),
    };
  }
  const filtered = select(ITEMS.id)
    .from(ITEMS)
    .where(ITEMS.flag.eq(false).and(keyset(ORDERS.ascAsc, { id: "qs0000000002500", rank: 0 })))
    .orderBy(...ORDERS.ascAsc)
    .limit(PAGE)
    .compile();
  result.filtered = { sql: filtered.sql, plan: plan(app, filtered) };
  return result;
}

function partialIndexCase(app: RawApp) {
  const compiled = select(ITEMS.id).from(ITEMS).where(ITEMS.flag.eq(true)).compile();
  return {
    compiled,
    bound: plan(app, compiled),
    literal: plan(app, { sql: "SELECT id FROM qs_items WHERE flag = 1", params: {} }),
    index: PARTIAL_INDEX,
  };
}

function crossJoinCase(app: JsvmApp & RawApp, dbx: JsvmDbx) {
  const crossJoin = select(ITEMS.id, GROUPS.code).from(ITEMS).crossJoin(GROUPS).on(GROUPS.code.eq(ITEMS.grp)).where(GROUPS.label.eq("rare"));
  const inner = "SELECT qs_items.id AS id, qs_groups.code AS code FROM qs_items INNER JOIN qs_groups ON qs_groups.code = qs_items.grp WHERE qs_groups.label = {:label}";
  const cross = "SELECT qs_items.id AS id, qs_groups.code AS code FROM qs_items CROSS JOIN qs_groups ON qs_groups.code = qs_items.grp WHERE qs_groups.label = {:label}";
  const params = { label: "rare" };
  const sorted = (rows: Record<string, unknown>[]) => rows.map((row) => `${String(row.id)}:${String(row.code)}`).sort();
  return {
    compiled: crossJoin.compile(),
    plans: { inner: plan(app, { sql: inner, params }), crossJoin: plan(app, crossJoin.compile()), cross: plan(app, { sql: cross, params }) },
    rows: {
      inner: sorted(rawRows(app, inner, params, { id: "", code: "" })),
      crossJoin: sorted(createDbx(app, dbx).select(ITEMS.id, GROUPS.code).from(ITEMS).crossJoin(GROUPS).on(GROUPS.code.eq(ITEMS.grp)).where(GROUPS.label.eq("rare")).fetch()),
      cross: sorted(rawRows(app, cross, params, { id: "", code: "" })),
    },
  };
}

function derivedCase(app: JsvmApp & RawApp, dbx: JsvmDbx) {
  const ahead = select(I2.id).from(I2).where(I2.grp.eq(ITEMS.grp).and(I2.rank.lt(ITEMS.rank))).limit(5).as("ahead");
  const query = createDbx(app, dbx)
    .select(ITEMS.id, scalar(select(count().as("n")).from(ahead)).as("ahead"))
    .from(ITEMS)
    .where(ITEMS.grp.eq("g1").and(ITEMS.rank.lt(12)))
    .orderBy(ITEMS.id.asc());
  const rows = query.fetch();
  const hand = rawRows(
    app,
    "SELECT o.id AS id, (SELECT COUNT(*) FROM (SELECT i2.id FROM qs_items i2 WHERE i2.grp = o.grp AND i2.rank < o.rank LIMIT 5)) AS ahead " +
      "FROM qs_items o WHERE o.grp = 'g1' AND o.rank < 12 ORDER BY o.id",
    {},
    { id: "", ahead: 0 },
  );
  const capped = rawRows(
    app,
    "SELECT o.id AS id, MIN((SELECT COUNT(*) FROM qs_items i2 WHERE i2.grp = o.grp AND i2.rank < o.rank), 5) AS ahead " +
      "FROM qs_items o WHERE o.grp = 'g1' AND o.rank < 12 ORDER BY o.id",
    {},
    { id: "", ahead: 0 },
  );
  return { compiled: query.query.compile(), rows, hand, capped };
}

const SEED = [
  "INSERT INTO qs_items (id, grp, rank, flag) WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 4999) " +
    "SELECT printf('qs%013d', i), CASE WHEN i >= 4995 THEN 'rare' ELSE 'g' || (i % 4) END, i % 250, i % 10 = 0 FROM n",
  "INSERT INTO qs_groups (id, code, label) VALUES ('qsg000000000g00', 'g0', 'common'), ('qsg000000000g01', 'g1', 'common'), " +
    "('qsg000000000g02', 'g2', 'common'), ('qsg000000000g03', 'g3', 'common'), ('qsg00000000rare', 'rare', 'rare')",
];

/** Plans and results on one connection: without statistics, then (phase "analyzed") after ANALYZE wrote sqlite_stat1. */
function phase(app: JsvmApp & RawApp, dbx: JsvmDbx, analyzed: boolean): unknown {
  let result: unknown;
  app.runInTransaction((tx) => {
    if (analyzed) tx.db().newQuery("ANALYZE").bind({}).execute();
    const stats = rawRows(tx, "SELECT COUNT(*) AS n FROM sqlite_schema WHERE name = 'sqlite_stat1'", {}, { n: 0 })[0]?.n === 1
      ? rawRows(tx, "SELECT COUNT(*) AS n FROM sqlite_stat1 WHERE tbl LIKE 'qs_%'", {}, { n: 0 })[0]?.n
      : 0;
    result = {
      stats,
      partialIndex: partialIndexCase(tx),
      keyset: keysetCase(tx, dbx),
      crossJoin: crossJoinCase(tx, dbx),
      derived: derivedCase(tx, dbx),
    };
  });
  return result;
}

export function run(app: JsvmApp & RawApp, dbx: JsvmDbx, name: string): unknown {
  try {
    switch (name) {
      case "seed":
        for (const sql of SEED) app.db().newQuery(sql).bind({}).execute();
        return { seeded: true, keysetIndex: KEYSET_INDEX };
      case "plain":
        return phase(app, dbx, false);
      case "analyzed":
        return phase(app, dbx, true);
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: String(error) };
  }
}
