import { collection, f } from "pb-query";
import { createRecordSql, createRecords, type JsvmApp, type JsvmDbx, type JsvmRecordSqlApp, type JsvmWritableRecord, type RecordSql } from "pb-query/jsvm";

type App = JsvmApp & JsvmRecordSqlApp;

/** secret is a hidden field. */
const ITEMS = collection("rsd_items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  secret: f.text(),
});

function failure(run: () => unknown): { name: string; message: string } {
  try {
    run();
    return { name: "none", message: "" };
  } catch (error) {
    return { name: (error as Error).name ?? "", message: String((error as Error).message ?? error) };
  }
}

/** The adapter of one call form: createRecordSql(app) reads $dbx itself, createRecordSql(app, $dbx) is given it. */
const formOf = (app: App, dbx: JsvmDbx, form: string): RecordSql => (form === "omitted" ? createRecordSql(app) : createRecordSql(app, dbx));

const view = (record: JsvmWritableRecord) => ({ id: record.getString("id"), title: record.getString("title"), score: record.getFloat("score"), secret: record.getString("secret") });

/** Native Records are returned as is so the route's e.json serializes them natively. */
export function run(app: App, dbx: JsvmDbx, name: string): unknown {
  const [kind, form = "omitted"] = name.split("~");
  const sql = (target: App) => formOf(target, dbx, form);
  switch (kind) {
    case "read":
      return sql(app).from(ITEMS).where(ITEMS.score.gt(1)).orderBy(ITEMS.score.desc(), ITEMS.title.asc()).limit(2).offset(1).fetch();
    case "fields":
      return sql(app).from(ITEMS).orderBy(ITEMS.title.asc()).fetch().map(view);
    case "resave": {
      const record = sql(app).from(ITEMS).where(ITEMS.title.eq(`resave-${form}`)).fetchOne();
      createRecords(app).update(ITEMS, record, { score: 50 });
      return view(app.findRecordById("rsd_items", record.getString("id")) as unknown as JsvmWritableRecord);
    }
    case "tx": {
      let inside = -1;
      try {
        app.runInTransaction((txApp) => {
          createRecords(txApp).create(ITEMS, { title: `tx-${form}`, score: 1 });
          inside = sql(txApp as App).from(ITEMS).where(ITEMS.title.eq(`tx-${form}`)).fetch().length;
          throw new Error("roll back");
        });
      } catch {
        // the rollback is the point of the case
      }
      return { inside, after: sql(app).from(ITEMS).where(ITEMS.title.eq(`tx-${form}`)).fetch().length };
    }
    case "errors":
      return {
        none: failure(() => sql(app).from(ITEMS).where(ITEMS.title.eq("missing")).fetchOne()),
        many: failure(() => sql(app).from(ITEMS).fetchOne()),
      };
    default:
      return { error: `unknown case ${name}` };
  }
}
