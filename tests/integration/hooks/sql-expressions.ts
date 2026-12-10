import { alias, collection, f } from "pb-query";
import { createDbx, type JsvmApp, type JsvmDbx } from "pb-query/jsvm";
import { add, caseWhen, div, fn, jsonRows, mul, neg, scalar, select } from "pb-query/sql";

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;
declare const nullFloat: () => unknown;

interface RawApp {
  db(): { newQuery(sql: string): { bind(params: Record<string, unknown>): { all(rows: unknown): void; execute(): unknown } } };
  runInTransaction(fn: (txApp: JsvmApp & RawApp) => void): void;
}

const SEQ = collection("seq_items", "base", {
  id: f.text({ required: true }),
  label: f.text({ required: true }),
  sort_order: f.number(),
  status: f.select(["draft", "review", "live"]),
  weight: f.number(),
});
const S2 = alias(SEQ, "s2");

/** Hand-written SQL read through the native API, converted the way createDbx returns rows. */
function rawRows(app: RawApp, sql: string, params: Record<string, unknown>, shape: Record<string, unknown>): Record<string, unknown>[] {
  const rows = arrayOf(new DynamicModel(shape));
  app.db().newQuery(sql).bind(params).all(rows);
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < rows.length; i++) {
    const model = rows[i] as Record<string, unknown>;
    const row: Record<string, unknown> = {};
    for (const key of Object.keys(shape)) {
      const value = model[key];
      row[key] = typeof shape[key] === "object" ? (value === null || value === undefined ? null : (value as { valueOf(): unknown }).valueOf()) : value;
    }
    out.push(row);
  }
  return out;
}

const state = (app: RawApp) =>
  rawRows(app, "SELECT label, sort_order, status FROM seq_items ORDER BY label", {}, { label: "", sort_order: -0, status: "" });

/** Runs a write in a transaction, reads the rows inside it and rolls back so every scenario starts from the seeded data. */
function rolledBack(app: RawApp, write: (txApp: JsvmApp & RawApp) => void): unknown {
  let rows: unknown;
  try {
    app.runInTransaction((txApp) => {
      write(txApp);
      rows = state(txApp);
      throw new Error("roll back");
    });
  } catch (error) {
    if (!String(error).includes("roll back")) throw error;
  }
  return rows;
}

const idOf = (app: RawApp, label: string) =>
  rawRows(app, "SELECT id FROM seq_items WHERE label = {:label}", { label }, { id: "" })[0]?.id as string;

export function run(app: JsvmApp & RawApp, dbx: JsvmDbx, name: string): unknown {
  try {
    const a = idOf(app, "s-a");
    const b = idOf(app, "s-b");
    switch (name) {
      case "swap": {
        const targets = [
          { id: a, sort_order: 2 },
          { id: b, sort_order: 1 },
        ];
        const flipOf = (db: ReturnType<typeof createDbx>) => db.update(SEQ).set({ sort_order: neg(SEQ.sort_order) }).where(SEQ.id.in([a, b]));
        const perKeyOf = (db: ReturnType<typeof createDbx>) => {
          const src = jsonRows("src", targets, { id: "text", sort_order: "number" });
          return db
            .update(SEQ)
            .set({ sort_order: fn.coalesce(scalar(select(src.sort_order.as("sort_order")).from(src).where(src.id.eq(SEQ.id))), SEQ.sort_order) })
            .where(SEQ.id.in([a, b]));
        };
        const perKeyHand =
          "UPDATE seq_items SET sort_order = COALESCE((SELECT json_extract(src.value, '$.sort_order') FROM json_each({:rows}) src WHERE json_extract(src.value, '$.id') = seq_items.id), sort_order) WHERE id IN ({:a}, {:b})";
        // The caller's transaction runs two statements: the negating UPDATE, then one UPDATE carrying every per-key value.
        const pbq = rolledBack(app, (tx) => {
          const db = createDbx(tx, dbx);
          flipOf(db).execute();
          perKeyOf(db).execute();
        });
        const hand = rolledBack(app, (tx) => {
          tx.db().newQuery("UPDATE seq_items SET sort_order = -sort_order WHERE id IN ({:a}, {:b})").bind({ a, b }).execute();
          tx.db().newQuery(perKeyHand).bind({ rows: JSON.stringify(targets), a, b }).execute();
        });
        const db = createDbx(app, dbx);
        return { pbq, hand, compiled: [flipOf(db).compile(), perKeyOf(db).compile()], rows: JSON.stringify(targets), ids: [a, b], after: state(app) };
      }
      case "transition": {
        const transition = caseWhen(SEQ.status.eq("draft"), "review").when(SEQ.status.eq("review"), "live").else(SEQ.status);
        const pbq = rolledBack(app, (tx) => {
          createDbx(tx, dbx).update(SEQ).set({ status: transition }).where(SEQ.label.startsWith("t-")).execute();
        });
        const hand = rolledBack(app, (tx) => {
          tx.db()
            .newQuery(
              "UPDATE seq_items SET status = CASE WHEN status = 'draft' THEN 'review' WHEN status = 'review' THEN 'live' ELSE status END WHERE label LIKE 't-%'",
            )
            .bind({})
            .execute();
        });
        return { pbq, hand };
      }
      case "arith": {
        const pbq = createDbx(app, dbx)
          .select(
            SEQ.label,
            add(SEQ.weight, 1).as("w1"),
            mul(SEQ.sort_order, 2).as("s2"),
            neg(SEQ.weight).as("nw"),
            div(SEQ.weight, 2).as("half"),
            caseWhen(SEQ.weight.gt(5), "heavy").else("light").as("cls"),
          )
          .from(SEQ)
          .orderBy(SEQ.sort_order.asc())
          .fetch();
        const hand = rawRows(
          app,
          "SELECT label, (weight + 1) AS w1, (sort_order * 2) AS s2, (-weight) AS nw, (weight / 2) AS half, " +
            "CASE WHEN weight > 5 THEN 'heavy' ELSE 'light' END AS cls FROM seq_items ORDER BY sort_order",
          {},
          { label: "", w1: -0, s2: -0, nw: -0, half: nullFloat(), cls: "" },
        );
        return { pbq, hand };
      }
      case "neighbours": {
        const x = idOf(app, "t-d");
        const db = createDbx(app, dbx);
        const pbq = {
          before: db
            .select(SEQ.label)
            .from(SEQ)
            .where(SEQ.sort_order.lte(scalar(select(S2.sort_order).from(S2).where(S2.id.eq(x)))))
            .orderBy(SEQ.sort_order.desc())
            .limit(2)
            .fetch(),
          lower: db.select(SEQ.label).from(SEQ).where(SEQ.label.eq(fn.lower(SEQ.label))).orderBy(SEQ.label.asc()).fetch(),
          heavy: db.select(SEQ.label).from(SEQ).where(SEQ.weight.gt(mul(SEQ.sort_order, 2))).orderBy(SEQ.label.asc()).fetch(),
        };
        const label = { label: "" };
        const hand = {
          before: rawRows(
            app,
            "SELECT label FROM seq_items WHERE sort_order <= (SELECT s2.sort_order FROM seq_items s2 WHERE s2.id = {:x}) ORDER BY sort_order DESC LIMIT 2",
            { x },
            label,
          ),
          lower: rawRows(app, "SELECT label FROM seq_items WHERE label = LOWER(label) ORDER BY label", {}, label),
          heavy: rawRows(app, "SELECT label FROM seq_items WHERE weight > sort_order * 2 ORDER BY label", {}, label),
        };
        return { pbq, hand };
      }
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: String(error) };
  }
}
