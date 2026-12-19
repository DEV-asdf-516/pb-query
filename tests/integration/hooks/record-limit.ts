import { collection, f } from "pb-query";
import { createRecordSql, type JsvmDbx, type JsvmRecordSqlApp, type JsvmWritableRecord } from "pb-query/jsvm";

declare const Record: new () => JsvmWritableRecord;
declare const arrayOf: (model: JsvmWritableRecord) => ArrayLike<JsvmWritableRecord>;

const ITEMS = collection("rl_items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
});

function failure(run: () => unknown): { name: string; message: string } {
  try {
    run();
    return { name: "none", message: "" };
  } catch (error) {
    return { name: (error as Error).name ?? "", message: String((error as Error).message ?? error) };
  }
}

const titles = (records: readonly JsvmWritableRecord[]) => records.map((record) => record.getString("title"));

export function run(app: JsvmRecordSqlApp, dbx: JsvmDbx, name: string): unknown {
  switch (name) {
    case "native": {
      // The native call the 0.5.0 adapter made for createRecordSql(...).limit(-1).fetchFirst().
      const records = arrayOf(new Record());
      app.recordQuery("rl_items").limit(-1).all(records);
      return { count: records.length };
    }
    case "negative-limit":
      return failure(() => createRecordSql(app, dbx).from(ITEMS).limit(-1).fetchFirst());
    case "offset": {
      const sorted = createRecordSql(app, dbx).from(ITEMS).orderBy(ITEMS.title.asc());
      return {
        negative: titles(sorted.offset(-1).fetch()),
        two: titles(sorted.offset(2).fetch()),
        page: titles(sorted.limit(2).offset(1).fetch()),
        zero: titles(sorted.limit(0).fetch()),
      };
    }
    default:
      return { error: `unknown case ${name}` };
  }
}
