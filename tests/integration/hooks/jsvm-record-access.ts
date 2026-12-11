import { alias, collection, f } from "pb-query";
import { createRecordSql, createRecords, dbxExp, type JsvmApp, type JsvmDbx, type JsvmReturning, type JsvmRecordSqlApp, type JsvmWritableRecord } from "pb-query/jsvm";
import { exists, select } from "pb-query/sql";

declare const Record: new () => JsvmWritableRecord;
declare const arrayOf: (model: JsvmWritableRecord) => ArrayLike<JsvmWritableRecord>;

type App = JsvmApp & JsvmRecordSqlApp & { store(): { get(key: string): unknown } };

const ITEMS = collection("ra_items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
});

/** stamp is written by the record hooks while the Record is saved; secret is hidden. */
const DOCS = collection("ra_docs", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  data: f.json<{ n: number; list: string[] }>(),
  tags: f.select(["a", "b", "c"], { multi: true }),
  starts: f.date(),
  stamp: f.text(),
});

/** secret starts visible; the "snapshots" case hides it while a read is under way. */
const NODES = collection("ra_nodes", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  secret: f.text(),
  parent: f.relation(() => NODES),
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

type Write = "create" | "update-id" | "update-loaded";

const docsSaved = (app: App) => Number(app.store().get("pbq_docs_saved") ?? 0);

/** Runs one write and reports what came back; mode "omitted" passes no options argument. */
function returning(app: App, write: Write, mode: JsvmReturning | "omitted", id: string, title: string): unknown {
  const records = createRecords(app);
  const payload = { title, data: { n: 1, list: ["x", "y"] }, tags: ["a", "c"] as ("a" | "c")[], starts: "2026-01-02 03:04:05.000Z" };
  const loaded = write === "update-loaded" ? app.findRecordById("ra_docs", id) : null;
  const target = loaded ?? id;
  const before = docsSaved(app);
  const run = () => {
    if (mode === "omitted") return write === "create" ? records.create(DOCS, payload) : records.update(DOCS, target, payload);
    return write === "create" ? records.create(DOCS, payload, { returning: mode }) : records.update(DOCS, target, payload, { returning: mode });
  };
  const returned: unknown = run();
  const hooks = docsSaved(app) - before;
  if (returned === undefined) return { kind: "undefined", hooks };
  if (typeof (returned as Partial<JsvmWritableRecord>).getString !== "function") return { kind: "plain", hooks, value: returned };
  const native = returned as JsvmWritableRecord;
  return { kind: "native", hooks, value: native, sameAsLoaded: native === loaded, secret: native.getString("secret") };
}

/** Writes in a rolled-back transaction, or fails validation, in one returning mode. */
function failing(app: App, mode: JsvmReturning, id: string): unknown {
  const count = () => createRecords(app).select(DOCS.id).from(DOCS).where(DOCS.title.startsWith("tx-")).fetchAll().length;
  const before = docsSaved(app);
  const invalid = {
    create: failure(() => createRecords(app).create(DOCS, { title: "" }, { returning: mode })),
    update: failure(() => createRecords(app).update(DOCS, id, { title: "" }, { returning: mode })),
    loaded: failure(() => createRecords(app).update(DOCS, app.findRecordById("ra_docs", id), { title: "" }, { returning: mode })),
  };
  const hooksAfterInvalid = docsSaved(app) - before;
  let inside = -1;
  const thrown = failure(() =>
    app.runInTransaction((txApp) => {
      const records = createRecords(txApp);
      records.create(DOCS, { title: "tx-created" }, { returning: mode });
      records.update(DOCS, id, { title: "tx-updated" }, { returning: mode });
      records.update(DOCS, txApp.findRecordById("ra_docs", id), { title: "tx-loaded" }, { returning: mode });
      inside = records.select(DOCS.id).from(DOCS).where(DOCS.title.startsWith("tx-")).fetchAll().length;
      throw new Error("roll back");
    }),
  );
  const badOptions = failure(() => createRecords(app).update(DOCS, id, { title: "tx-bad" }, { returning: "record" as never }));
  return { invalid, hooksAfterInvalid, inside, rolledBack: thrown.message.includes("roll back"), after: count(), badOptions: badOptions.name };
}

interface NativeCollection {
  fields: { getByName(name: string): { hidden: boolean } };
}

function hideSecret(app: App, hidden: boolean): void {
  const nodes = app.findCollectionByNameOrId("ra_nodes") as NativeCollection;
  nodes.fields.getByName("secret").hidden = hidden;
  (app as unknown as { save(model: unknown): void }).save(nodes);
}

/** Another request may save the collection between the find and the expand of one read; here the find itself does it. */
function snapshots(app: App, hidden: boolean): unknown {
  hideSecret(app, !hidden);
  let sameWithinFind = false;
  let sameAcrossChange = true;
  const changing = {
    findRecordsByFilter: (...args: Parameters<App["findRecordsByFilter"]>) => {
      const records = app.findRecordsByFilter(...args);
      const [first, second] = [records[0] as JsvmWritableRecord, records[1] as JsvmWritableRecord];
      sameWithinFind = first.collection() === second.collection();
      hideSecret(app, hidden);
      sameAcrossChange = first.collection() === app.findRecordById("ra_nodes", first.getString("id")).collection();
      return records;
    },
    expandRecords: (...args: Parameters<App["expandRecords"]>) => app.expandRecords(...args),
  } as unknown as App;
  const items = createRecords(changing).from(NODES).where(NODES.title.startsWith("child")).expand(NODES.parent).fetchAll();
  return { items, sameWithinFind, sameAcrossChange };
}

/** Native Records are returned as is so the route's e.json serializes them natively. */
export function run(app: App, dbx: JsvmDbx, name: string, auth: JsvmWritableRecord | null): unknown {
  try {
    const [kind, mode, write, id, title] = name.split("~");
    if (kind === "returning") return returning(app, write as Write, mode as JsvmReturning | "omitted", id as string, title as string);
    if (kind === "failing") return failing(app, mode as JsvmReturning, write as string);
    if (kind === "snapshots") return snapshots(app, mode === "hide");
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
