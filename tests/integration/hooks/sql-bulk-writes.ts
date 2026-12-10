import { collection, f } from "pb-query";
import { createDbx, createRecordSql, type JsvmApp, type JsvmDbx } from "pb-query/jsvm";
import { fn, jsonRows, scalar, select } from "pb-query/sql";

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;

interface RawApp {
  db(): { newQuery(sql: string): { bind(params: Record<string, unknown>): { all(rows: unknown): void; execute(): unknown } } };
  runInTransaction(fn: (txApp: JsvmApp & RawApp) => void): void;
}

const BULK = collection("bulk_items", "base", {
  id: f.text({ required: true }),
  label: f.text({ required: true }),
  sort_key: f.number(),
  etag: f.text(),
  kind: f.select(["a", "b"]),
  extra: f.json(),
});

const LIMIT_ROWS = 32767;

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

const rowsLike = (app: RawApp, prefix: string) =>
  rawRows(app, "SELECT label, sort_key, etag FROM bulk_items WHERE label LIKE {:p} ORDER BY label", { p: `${prefix}%` }, { label: "", sort_key: -0, etag: "" });

const countLike = (app: RawApp, prefix: string) =>
  rawRows(app, "SELECT COUNT(*) AS n FROM bulk_items WHERE label LIKE {:p}", { p: `${prefix}%` }, { n: 0 })[0]?.n as number;

const plan = (app: RawApp, sql: string, params: Record<string, unknown>) =>
  rawRows(app, `EXPLAIN QUERY PLAN ${sql}`, params, { id: 0, parent: 0, notused: 0, detail: "" }).map((row) => row.detail);

/** Runs a write in a transaction, reads the rows inside it and rolls back so every case starts from the seeded data. */
function rolledBack(app: RawApp, prefix: string, write: (txApp: JsvmApp & RawApp) => void): unknown {
  let rows: unknown;
  try {
    app.runInTransaction((txApp) => {
      write(txApp);
      rows = rowsLike(txApp, prefix);
      throw new Error("roll back");
    });
  } catch (error) {
    if (!String(error).includes("roll back")) throw error;
  }
  return rows;
}

const insertRows = Array.from({ length: 50 }, (_, i) => ({ label: `i-${i < 10 ? "0" : ""}${i}`, sort_key: i, etag: `e${i}` }));
const INSERT_HAND =
  "INSERT INTO bulk_items (label, sort_key, etag) SELECT json_extract(src.value, '$.label') AS label, json_extract(src.value, '$.sort_key') AS sort_key, " +
  "json_extract(src.value, '$.etag') AS etag FROM json_each({:rows}) src";
const UPDATE_HAND =
  "UPDATE bulk_items SET etag = COALESCE((SELECT json_extract(src.value, '$.etag') FROM json_each({:rows}) src WHERE json_extract(src.value, '$.id') = bulk_items.id), etag), " +
  "sort_key = COALESCE((SELECT json_extract(src.value, '$.sort_key') FROM json_each({:rows}) src WHERE json_extract(src.value, '$.id') = bulk_items.id), sort_key) " +
  "WHERE label LIKE {:prefix} ESCAPE '\\'";

function insertQuery(app: JsvmApp, dbx: JsvmDbx) {
  const src = jsonRows("src", insertRows, { label: "text", sort_key: "number", etag: "text" });
  return createDbx(app, dbx).insertInto(BULK).select(select(src.label.as("label"), src.sort_key.as("sort_key"), src.etag.as("etag")).from(src));
}

/** Per-key values for u-1..u-4; u-5 is missing from the source and must keep its values. */
function updateSource(app: RawApp) {
  const ids = rawRows(app, "SELECT id, label FROM bulk_items WHERE label LIKE 'u-%' ORDER BY label", {}, { id: "", label: "" });
  return ids.filter((row) => row.label !== "u-5").map((row, i) => ({ id: row.id as string, etag: `new-${i + 1}`, sort_key: 100 + i + 1 }));
}

function updateQuery(app: JsvmApp & RawApp, dbx: JsvmDbx) {
  const src = jsonRows("src", updateSource(app), { id: "text", etag: "text", sort_key: "number" });
  return createDbx(app, dbx)
    .update(BULK)
    .set({
      etag: fn.coalesce(scalar(select(src.etag.as("etag")).from(src).where(src.id.eq(BULK.id))), BULK.etag),
      sort_key: fn.coalesce(scalar(select(src.sort_key.as("sort_key")).from(src).where(src.id.eq(BULK.id))), BULK.sort_key),
    })
    .where(BULK.label.startsWith("u-"));
}

export function run(app: JsvmApp & RawApp, dbx: JsvmDbx, name: string): unknown {
  try {
    switch (name) {
      case "insert-pbq":
        return rolledBack(app, "i-", (tx) => insertQuery(tx, dbx).execute());
      case "insert-hand":
        return rolledBack(app, "i-", (tx) => tx.db().newQuery(INSERT_HAND).bind({ rows: JSON.stringify(insertRows) }).execute());
      case "update-pbq":
        return rolledBack(app, "u-", (tx) => updateQuery(tx, dbx).execute());
      case "update-hand":
        return rolledBack(app, "u-", (tx) =>
          tx.db().newQuery(UPDATE_HAND).bind({ rows: JSON.stringify(updateSource(tx)), prefix: "u-%" }).execute(),
        );
      case "plans": {
        const insert = insertQuery(app, dbx).compile();
        const update = updateQuery(app, dbx).compile();
        return {
          insert: { pbq: plan(app, insert.sql, insert.params), hand: plan(app, INSERT_HAND, { rows: JSON.stringify(insertRows) }) },
          update: {
            pbq: plan(app, update.sql, update.params),
            hand: plan(app, UPDATE_HAND, { rows: JSON.stringify(updateSource(app)), prefix: "u-%" }),
          },
          bindings: { insert: Object.keys(insert.params).length },
        };
      }
      case "field-columns": {
        const rows = [
          { label: "f-1", sort_key: 1.5, kind: "a" as const, extra: null },
          { label: "f-2", sort_key: 2, kind: "b" as const, extra: '{"n":[1]}' },
        ];
        const src = jsonRows("src", rows, { label: BULK.label, sort_key: BULK.sort_key, kind: BULK.kind, extra: BULK.extra });
        let written: unknown;
        rolledBack(app, "f-", (tx) => {
          const db = createDbx(tx, dbx);
          db.insertInto(BULK).select(select(src.label.as("label"), src.sort_key.as("sort_key"), src.kind.as("kind"), src.extra.as("extra")).from(src)).execute();
          written = db.select(BULK.label, BULK.sort_key, BULK.kind, BULK.extra).from(BULK).where(BULK.label.startsWith("f-")).orderBy(BULK.label.asc()).fetch();
        });
        return written;
      }
      case "exact-json": {
        const unsafe = 127801656723022460;
        const stored = (write: (tx: JsvmApp & RawApp) => void) => {
          let text: unknown;
          rolledBack(app, "x-", (tx) => {
            write(tx);
            // As text: read back as a JS number, two different stored integers round to the same value.
            text = rawRows(tx, "SELECT printf('%lld', sort_key) AS n, kind FROM bulk_items WHERE label LIKE 'x-%' ORDER BY label", {}, { n: "", kind: "" });
          });
          return text;
        };
        const byValues = (n: number) => stored((tx) => createDbx(tx, dbx).insertInto(BULK).values({ label: "x-1", sort_key: n }).execute());
        const byHandJson = (n: number) =>
          stored((tx) => {
            const sql = "INSERT INTO bulk_items (label, sort_key) SELECT 'x-1', json_extract(value, '$.n') FROM json_each({:rows})";
            tx.db().newQuery(sql).bind({ rows: JSON.stringify([{ n }]) }).execute();
          });
        const byJsonRows = (n: number, column: "number" | "number?" | typeof BULK.sort_key) => {
          try {
            return stored((tx) => {
              const src = jsonRows("src", [{ label: "x-1", n }], { label: "text", n: column });
              createDbx(tx, dbx).insertInto(BULK).select(select(src.label.as("label"), src.n.as("sort_key")).from(src) as never).execute();
            });
          } catch (error) {
            return String(error);
          }
        };
        const overriding = { label: "x-1", kind: "a" as const, toJSON: () => ({ label: "x-1", kind: "outside" }) };
        class OverridingRows extends Array<{ label: string; kind: "a" | "b" }> {
          toJSON() {
            return [{ label: "x-1", kind: "outside" }];
          }
        }
        class OverridingLabels extends Array<string> {
          toJSON() {
            return [null];
          }
        }
        const overridingRows = new OverridingRows();
        overridingRows.push({ label: "x-1", kind: "a" });
        const overridingLabels = new OverridingLabels();
        overridingLabels.push("u-1", "u-2", "u-3", "u-4");
        return {
          overridingRows: stored((tx) => {
            const src = jsonRows("src", overridingRows, { label: "text", kind: BULK.kind });
            createDbx(tx, dbx).insertInto(BULK).select(select(src.label.as("label"), src.kind.as("kind")).from(src)).execute();
          }),
          overridingLabels: [BULK.label.inJson(overridingLabels), BULK.label.notInJson(overridingLabels)].map((condition) =>
            createDbx(app, dbx).select(BULK.label).from(BULK).where(BULK.label.startsWith("u-")).where(condition).orderBy(BULK.label.asc()).fetch().map((row) => row.label),
          ),
          unsafe: { values: byValues(unsafe), handJson: byHandJson(unsafe), jsonRows: [byJsonRows(unsafe, "number"), byJsonRows(unsafe, "number?"), byJsonRows(unsafe, BULK.sort_key)] },
          safe: [byValues(Number.MAX_SAFE_INTEGER), byJsonRows(Number.MAX_SAFE_INTEGER, "number"), byJsonRows(Number.MAX_SAFE_INTEGER, BULK.sort_key)],
          overriding: stored((tx) => {
            const src = jsonRows("src", [overriding], { label: "text", kind: BULK.kind });
            createDbx(tx, dbx).insertInto(BULK).select(select(src.label.as("label"), src.kind.as("kind")).from(src)).execute();
          }),
        };
      }
      case "in-json": {
        const db = createDbx(app, dbx);
        const labels = ["u-2", "u-4", "missing", "'); DROP TABLE bulk_items; --"];
        const keys = [1, 2.5, 5];
        class EmptySliced extends Array<string> {
          override slice(): never[] {
            return [];
          }
        }
        const emptySliced = new EmptySliced("u-2", "u-4");
        const read = (condition: ReturnType<typeof BULK.label.inJson>) =>
          db.select(BULK.label).from(BULK).where(BULK.label.startsWith("u-")).where(condition).orderBy(BULK.label.asc()).fetch().map((row) => row.label);
        const ids = db.select(BULK.id).from(BULK).where(BULK.label.in(labels)).fetch().map((row) => row.id);
        const byId = db.select(BULK.label).from(BULK).where(BULK.id.inJson(ids));
        const records = createRecordSql(app as unknown as Parameters<typeof createRecordSql>[0], dbx).from(BULK).where(BULK.label.inJson(labels)).orderBy(BULK.label.asc()).fetch();
        return {
          text: [read(BULK.label.in(labels)), read(BULK.label.inJson(labels))],
          textNot: [read(BULK.label.notIn(labels)), read(BULK.label.notInJson(labels))],
          number: [read(BULK.sort_key.in(keys)), read(BULK.sort_key.inJson(keys))],
          numberNot: [read(BULK.sort_key.notIn(keys)), read(BULK.sort_key.notInJson(keys))],
          empty: [read(BULK.label.inJson([])), read(BULK.label.notInJson([]))],
          records: Array.from({ length: records.length }, (_, i) => (records[i] as unknown as { getString(name: string): string }).getString("label")),
          afterDelete: (
            rolledBack(app, "u-", (tx) => createDbx(tx, dbx).deleteFrom(BULK).where(BULK.label.inJson(labels)).execute()) as { label: string }[]
          ).map((row) => row.label),
          afterGuardedDelete: (
            rolledBack(app, "u-", (tx) => createDbx(tx, dbx).deleteFrom(BULK).where(BULK.label.notIn(emptySliced)).execute()) as { label: string }[]
          ).map((row) => row.label),
          plan: plan(app, byId.query.compile().sql, byId.query.compile().params),
        };
      }
      case "limit-values": {
        const before = countLike(app, "L-");
        const rows = Array.from({ length: LIMIT_ROWS }, (_, i) => ({ label: `L-${i}` }));
        let failure = "none";
        try {
          createDbx(app, dbx).insertInto(BULK).values(rows).execute();
        } catch (thrown) {
          failure = String(thrown);
        }
        return { before, after: countLike(app, "L-"), failure };
      }
      case "limit-json": {
        const src = jsonRows("src", Array.from({ length: LIMIT_ROWS }, (_, i) => ({ label: `L-${i}` })), { label: "text" });
        const insert = createDbx(app, dbx).insertInto(BULK).select(select(src.label.as("label")).from(src));
        insert.execute();
        return { after: countLike(app, "L-"), bindings: Object.keys(insert.compile().params).length };
      }
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: String(error) };
  }
}
