import { alias, collection, f } from "pb-query";
import { createRecordSql, createRecords, dbxExp, type JsvmApp, type JsvmDbx, type JsvmRecordSqlApp, type JsvmWritableRecord } from "pb-query/jsvm";
import { exists, select } from "pb-query/sql";

declare const Record: new () => JsvmWritableRecord;
declare const arrayOf: (model: JsvmWritableRecord) => ArrayLike<JsvmWritableRecord>;

type App = JsvmApp & JsvmRecordSqlApp & { store(): { get(key: string): unknown } };

const ITEMS = collection("ra_items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
});

const updates = (app: App, id: string) => Number(app.store().get(`pbq_updated:${id}`) ?? 0);

const loadByTitle = (app: App, dbx: JsvmDbx, title: string) => createRecordSql(app, dbx).from(ITEMS).where(ITEMS.title.eq(title)).fetchOne();

function failure(run: () => unknown): { name: string; message: string } {
  try {
    run();
    return { name: "none", message: "" };
  } catch (error) {
    return { name: (error as Error).name ?? "", message: String((error as Error).message ?? error) };
  }
}

/** Native Records are returned as is so the route's e.json serializes them natively. */
export function run(app: App, dbx: JsvmDbx, name: string, auth: JsvmWritableRecord | null): unknown {
  try {
    switch (name) {
      case "sql-read":
        return createRecordSql(app, dbx).from(ITEMS).where(ITEMS.score.gt(1)).orderBy(ITEMS.score.desc(), ITEMS.id.asc()).limit(3).fetch();
      case "hand-read": {
        const records = arrayOf(new Record());
        app
          .recordQuery("ra_items")
          .andWhere(dbx.exp("[[ra_items.score]] > {:p0}", { p0: 1 }))
          .orderBy("[[ra_items.score]] DESC", "[[ra_items.id]] ASC")
          .limit(3)
          .all(records);
        return records;
      }
      case "dbxexp": {
        const ids = (list: ArrayLike<JsvmWritableRecord>) => {
          const titles: string[] = [];
          for (let i = 0; i < list.length; i++) titles.push((list[i] as JsvmWritableRecord).getString("title"));
          return titles;
        };
        const pbq = arrayOf(new Record());
        app
          .recordQuery("ra_items")
          .andWhere(dbxExp(dbx, ITEMS, ITEMS.score.gt(1), "a"))
          .andWhere(dbxExp(dbx, ITEMS, ITEMS.score.lt(5).and(ITEMS.title.ne("u-3")), "b"))
          .orderBy("title ASC")
          .all(pbq);
        const hand = arrayOf(new Record());
        app
          .recordQuery("ra_items")
          .andWhere(dbx.exp("score > {:lo} AND score < {:hi} AND title <> {:skip}", { lo: 1, hi: 5, skip: "u-3" }))
          .orderBy("title ASC")
          .all(hand);
        return { pbq: ids(pbq), hand: ids(hand) };
      }
      case "alias-correlated": {
        // A same-table correlated subquery whose join source uses the alias the compiler would otherwise generate for the inner ra_items.
        const outer = alias(ITEMS, "ra_outer");
        const taken = alias(ITEMS, "ra_items__scope0");
        const records = createRecordSql(app, dbx)
          .from(outer)
          .where(exists(select(ITEMS.id).from(ITEMS).innerJoin(taken).on(taken.id.eq(ITEMS.id)).where(ITEMS.score.lt(outer.score))))
          .orderBy(outer.score.asc())
          .fetch();
        return records.map((record) => record.getString("title"));
      }
      case "update-loaded": {
        const record = loadByTitle(app, dbx, "u-1");
        const before = updates(app, record.getString("id"));
        const saved = createRecords(app).update(ITEMS, record, { score: 42 });
        return { saved, hooks: updates(app, record.getString("id")) - before };
      }
      case "wrong-collection":
        return failure(() => createRecords(app).update(ITEMS, auth as JsvmWritableRecord, { score: 1 }));
      case "invalid":
        return failure(() => createRecords(app).update(ITEMS, loadByTitle(app, dbx, "u-2"), { title: "" }));
      case "create":
        return createRecords(app).create(ITEMS, { title: "created", score: 7 });
      case "transaction": {
        let inside: unknown = null;
        let error = "";
        try {
          app.runInTransaction((txApp) => {
            const tx = txApp as App;
            const loaded = loadByTitle(tx, dbx, "u-4");
            createRecords(tx).update(ITEMS, loaded, { score: 99 });
            createRecords(tx).create(ITEMS, { title: "tx-created", score: 1 });
            inside = {
              score: loadByTitle(tx, dbx, "u-4").getFloat("score"),
              created: createRecordSql(tx, dbx).from(ITEMS).where(ITEMS.title.eq("tx-created")).fetch().length,
            };
            throw new Error("roll back");
          });
        } catch (thrown) {
          error = String((thrown as Error).message);
        }
        return {
          inside,
          rolledBack: error.includes("roll back"),
          after: {
            score: loadByTitle(app, dbx, "u-4").getFloat("score"),
            created: createRecordSql(app, dbx).from(ITEMS).where(ITEMS.title.eq("tx-created")).fetch().length,
          },
        };
      }
      default:
        return { error: `unknown case ${name}` };
    }
  } catch (error) {
    return { error: String(error) };
  }
}

/** onRecordViewRequest: saves the request's own e.record (no re-read) and lets the view return it. */
export function touch(app: App, record: JsvmWritableRecord): void {
  createRecords(app).update(ITEMS, record, { score: record.getFloat("score") + 100 });
}
