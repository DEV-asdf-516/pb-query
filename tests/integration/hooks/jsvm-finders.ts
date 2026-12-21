import { and, collection, f } from "pb-query";
import { anyEq, collectionRef, path } from "pb-query/filter";
import { createRecordSql, createRecords, type JsvmApp, type JsvmRecordQuery, type JsvmWritableRecord } from "pb-query/jsvm";
import { exists, select } from "pb-query/sql";

interface Row extends JsvmWritableRecord {
  readonly id: string;
  isNew(): boolean;
}
interface SelectQuery extends JsvmRecordQuery {
  select(...columns: string[]): SelectQuery;
  andWhere(expression: unknown): SelectQuery;
  andOrderBy(...columns: string[]): SelectQuery;
  orderBy(...columns: string[]): SelectQuery;
  limit(count: number): SelectQuery;
  offset(count: number): SelectQuery;
  one(record: Row): void;
}
type QueryFilter = (query: SelectQuery) => void;
type Params = { [name: string]: unknown };
/** The finders as PocketBase declares them. */
interface App extends JsvmApp {
  recordQuery(collection: string): SelectQuery;
  findRecordById(collection: string, id: string, ...filters: QueryFilter[]): Row;
  findRecordsByIds(collection: string, ids: string[], ...filters: QueryFilter[]): ArrayLike<Row>;
  findAllRecords(collection: string, ...expressions: unknown[]): ArrayLike<Row>;
  findFirstRecordByData(collection: string, key: string, value: unknown): Row;
  findFirstRecordByFilter(collection: string, filter: string, params?: Params): Row;
  findRecordsByFilter(collection: string, filter: string, sort: string, limit: number, offset: number, params?: Params): ArrayLike<Row>;
  countRecords(collection: string, ...expressions: unknown[]): number;
  findRecordByViewFile(collection: string, field: string, filename: string): Row;
}

declare const $dbx: { exp(sql: string, params?: Params): unknown };
declare const Record: new (collection?: unknown) => Row;
declare const arrayOf: (model: Row) => ArrayLike<Row>;

const ACCOUNTS = collection("accounts", "auth", { id: f.text({ required: true }), name: f.text() });
const LABELS = collection("labels", "base", { id: f.text({ required: true }), title: f.text({ required: true }) });
/** gone is declared here only, like a field removed since the module was generated. */
const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  slug: f.text(),
  score: f.number(),
  active: f.bool(),
  starts: f.date(),
  state: f.select(["draft", "review", "live"], { required: true }),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  meta: f.json<{ n: number }>(),
  place: f.geoPoint(),
  owner: f.relation<{ id: string }, "accounts">("accounts"),
  cover: f.file(),
  gone: f.text(),
});
const ITEM_STATS = collection("item_stats", "view", { id: f.text({ required: true }), title: f.text(), cover: f.file() });
const MISSING = collection("missing", "base", { id: f.text({ required: true }), title: f.text() });
/** A base collection declared as a view. */
const NO_VIEW = collection("items", "view", { cover: f.file() });

/** IDs the test gives its records. */
export const id = (n: number): string => `item0000000000${n}`;
const ABSENT = "absent000000000";
const exp = (sql: string, params: Params = {}) => $dbx.exp(sql, params);
const stop = (): never => {
  throw new Error("stop");
};

type Read = (app: App, cover: string) => unknown;
const COLUMNS = ["items.id", "items.title", "items.score", "items.marks", "items.meta", "items.place"];
const picked = (record: Row) => {
  const { lon, lat } = record.get("place") as { lon: number; lat: number };
  return {
    id: record.getString("id"),
    title: record.getString("title"),
    score: record.getFloat("score"),
    marks: Array.from(record.getStringSlice("marks")),
    meta: JSON.parse(record.getString("meta") || "null") as unknown,
    place: { lon, lat },
  };
};
const pick = (app: App) => createRecords(app).select(ITEMS.id, ITEMS.title, ITEMS.score, ITEMS.marks, ITEMS.meta, ITEMS.place);

/** Each native call next to its pb-query form. */
export const CASES: { readonly [name: string]: { readonly native: Read; readonly pbq: Read } } = {
  "id": { native: (app) => app.findRecordById("items", id(1)), pbq: (app) => createRecords(app).findById(ITEMS, id(1)) },
  "id-missing": { native: (app) => app.findRecordById("items", ABSENT), pbq: (app) => createRecords(app).findById(ITEMS, ABSENT) },
  "id-collection": { native: (app) => app.findRecordById("missing", id(1)), pbq: (app) => createRecords(app).findById(MISSING, id(1)) },
  "id-view": { native: (app) => app.findRecordById("item_stats", id(1)), pbq: (app) => createRecords(app).findById(ITEM_STATS, id(1)) },
  "id-condition": {
    native: (app) => app.findRecordById("items", id(1), (q) => void q.andWhere(exp("[[items.active]] = {:v}", { v: true }))),
    pbq: (app) => createRecords(app).findById(ITEMS, id(1), ITEMS.active.eq(true)),
  },
  "id-condition-fails": {
    native: (app) => app.findRecordById("items", id(1), (q) => void q.andWhere(exp("[[items.score]] > {:v}", { v: 99 }))),
    pbq: (app) => createRecords(app).findById(ITEMS, id(1), ITEMS.score.gt(99)),
  },
  "id-filters": {
    native: (app) =>
      app.findRecordById(
        "items",
        id(1),
        (q) => void q.andWhere(exp("[[items.active]] = {:a}", { a: true })),
        (q) => void q.andWhere(exp("[[items.score]] > {:b}", { b: 0 })).andWhere(exp("[[items.title]] = {:c}", { c: "one" })).andOrderBy("[[items.title]] ASC").limit(5),
      ),
    pbq: (app) => createRecords(app).findById(ITEMS, id(1), ITEMS.active.eq(true), (q) => q.where(ITEMS.score.gt(0)).where(ITEMS.title.eq("one")).orderBy(ITEMS.title.asc()).limit(5)),
  },
  "id-throws": { native: (app) => app.findRecordById("items", id(1), stop), pbq: (app) => createRecords(app).findById(ITEMS, id(1), stop) },
  "ids": {
    native: (app) => app.findRecordsByIds("items", [id(3), ABSENT, id(1), id(3)]),
    pbq: (app) => createRecords(app).findByIds(ITEMS, [id(3), ABSENT, id(1), id(3)]),
  },
  "ids-none": { native: (app) => app.findRecordsByIds("items", []), pbq: (app) => createRecords(app).findByIds(ITEMS, []) },
  "ids-missing": { native: (app) => app.findRecordsByIds("items", [ABSENT]), pbq: (app) => createRecords(app).findByIds(ITEMS, [ABSENT]) },
  "ids-collection": { native: (app) => app.findRecordsByIds("missing", [id(1)]), pbq: (app) => createRecords(app).findByIds(MISSING, [id(1)]) },
  "ids-filters": {
    native: (app) =>
      app.findRecordsByIds(
        "items",
        [id(1), id(2), id(3), id(4)],
        (q) => void q.andWhere(exp("[[items.score]] > {:a}", { a: 1 })),
        (q) => void q.andWhere(exp("[[items.score]] < {:b}", { b: 9 })).andOrderBy("[[items.score]] DESC", "[[items.id]] ASC").offset(1),
        (q) => void q.limit(1),
      ),
    pbq: (app) =>
      createRecords(app).findByIds(
        ITEMS,
        [id(1), id(2), id(3), id(4)],
        ITEMS.score.gt(1),
        (q) => q.where(ITEMS.score.lt(9)).orderBy(ITEMS.score.desc(), ITEMS.id.asc()).offset(1),
        (q) => q.limit(1),
      ),
  },
  "ids-throws": { native: (app) => app.findRecordsByIds("items", [id(1)], stop), pbq: (app) => createRecords(app).findByIds(ITEMS, [id(1)], stop) },
  "all": { native: (app) => app.findAllRecords("items"), pbq: (app) => createRecords(app).findAll(ITEMS) },
  "all-expressions": {
    native: (app) => app.findAllRecords("items", exp("[[items.active]] = {:a}", { a: true }), exp("[[items.score]] > {:b}", { b: 1 })),
    pbq: (app) => createRecords(app).findAll(ITEMS, ITEMS.active.eq(true), ITEMS.score.gt(1)),
  },
  "all-subquery": {
    native: (app) => app.findAllRecords("items", exp("EXISTS (SELECT [[accounts.id]] AS [[id]] FROM {{accounts}} WHERE [[accounts.id]] = [[items.owner]])")),
    pbq: (app) => createRecords(app).findAll(ITEMS, exists(select(ACCOUNTS.id).from(ACCOUNTS).where(ACCOUNTS.id.eq(ITEMS.owner)))),
  },
  "all-none": { native: (app) => app.findAllRecords("items", exp("[[items.score]] > {:v}", { v: 99 })), pbq: (app) => createRecords(app).findAll(ITEMS, ITEMS.score.gt(99)) },
  "all-view": { native: (app) => app.findAllRecords("item_stats"), pbq: (app) => createRecords(app).findAll(ITEM_STATS) },
  "all-collection": { native: (app) => app.findAllRecords("missing"), pbq: (app) => createRecords(app).findAll(MISSING) },
  "data-text": { native: (app) => app.findFirstRecordByData("items", "title", "two"), pbq: (app) => createRecords(app).findFirstByData(ITEMS, ITEMS.title, "two") },
  "data-number": { native: (app) => app.findFirstRecordByData("items", "score", 3), pbq: (app) => createRecords(app).findFirstByData(ITEMS, ITEMS.score, 3) },
  "data-bool": { native: (app) => app.findFirstRecordByData("items", "active", false), pbq: (app) => createRecords(app).findFirstByData(ITEMS, ITEMS.active, false) },
  "data-select": { native: (app) => app.findFirstRecordByData("items", "state", "live"), pbq: (app) => createRecords(app).findFirstByData(ITEMS, ITEMS.state, "live") },
  "data-date": {
    native: (app) => app.findFirstRecordByData("items", "starts", "2026-01-02 03:04:05.000Z"),
    pbq: (app) => createRecords(app).findFirstByData(ITEMS, ITEMS.starts, "2026-01-02 03:04:05.000Z"),
  },
  "data-missing": { native: (app) => app.findFirstRecordByData("items", "title", "none"), pbq: (app) => createRecords(app).findFirstByData(ITEMS, ITEMS.title, "none") },
  "data-field": { native: (app) => app.findFirstRecordByData("items", "gone", "x"), pbq: (app) => createRecords(app).findFirstByData(ITEMS, ITEMS.gone, "x") },
  "data-collection": { native: (app) => app.findFirstRecordByData("missing", "title", "x"), pbq: (app) => createRecords(app).findFirstByData(MISSING, MISSING.title, "x") },
  "first": {
    native: (app) => app.findFirstRecordByFilter("items", "score > {:p0} && title != {:p1}", { p0: 1, p1: "two" }),
    pbq: (app) => createRecords(app).findFirstByFilter(ITEMS, ITEMS.score.gt(1).and(ITEMS.title.ne("two"))),
  },
  "first-empty": { native: (app) => app.findFirstRecordByFilter("items", ""), pbq: (app) => createRecords(app).findFirstByFilter(ITEMS, and()) },
  "first-missing": { native: (app) => app.findFirstRecordByFilter("items", "title = {:p0}", { p0: "none" }), pbq: (app) => createRecords(app).findFirstByFilter(ITEMS, ITEMS.title.eq("none")) },
  "first-field": { native: (app) => app.findFirstRecordByFilter("items", "gone = {:p0}", { p0: "x" }), pbq: (app) => createRecords(app).findFirstByFilter(ITEMS, ITEMS.gone.eq("x")) },
  "filter-empty": { native: (app) => app.findRecordsByFilter("items", "", "", 0, 0), pbq: (app) => createRecords(app).findByFilter(ITEMS, and()) },
  "filter-none": { native: (app) => app.findRecordsByFilter("items", "score > {:p0}", "", 0, 0, { p0: 99 }), pbq: (app) => createRecords(app).findByFilter(ITEMS, ITEMS.score.gt(99)) },
  "filter-params": {
    native: (app) => app.findRecordsByFilter("items", "owner.name = {:p0} && @collection.labels.title ?= title", "", 0, 0, { p0: 'A"nn' }),
    pbq: (app) => createRecords(app).findByFilter(ITEMS, path(ITEMS.owner, ACCOUNTS.name).eq('A"nn').and(anyEq(collectionRef(LABELS)(LABELS.title), ITEMS.title))),
  },
  "filter-sort": {
    native: (app) => app.findRecordsByFilter("items", "", "-active,-score", 0, 0),
    pbq: (app) => createRecords(app).findByFilter(ITEMS, and(), { orderBy: [ITEMS.active.desc(), ITEMS.score.desc()] }),
  },
  "filter-limit": { native: (app) => app.findRecordsByFilter("items", "", "-score", 2, 0), pbq: (app) => createRecords(app).findByFilter(ITEMS, and(), { orderBy: [ITEMS.score.desc()], limit: 2 }) },
  "filter-offset": {
    native: (app) => app.findRecordsByFilter("items", "", "-score", 2, 1),
    pbq: (app) => createRecords(app).findByFilter(ITEMS, and(), { orderBy: [ITEMS.score.desc()], limit: 2, offset: 1 }),
  },
  "filter-collection": { native: (app) => app.findRecordsByFilter("missing", "", "", 0, 0), pbq: (app) => createRecords(app).findByFilter(MISSING, and()) },
  "count": { native: (app) => app.countRecords("items"), pbq: (app) => createRecords(app).count(ITEMS) },
  "count-expressions": {
    native: (app) => app.countRecords("items", exp("[[items.active]] = {:a}", { a: true }), exp("[[items.score]] > {:b}", { b: 1 })),
    pbq: (app) => createRecords(app).count(ITEMS, ITEMS.active.eq(true), ITEMS.score.gt(1)),
  },
  "count-none": { native: (app) => app.countRecords("items", exp("[[items.score]] > {:v}", { v: 99 })), pbq: (app) => createRecords(app).count(ITEMS, ITEMS.score.gt(99)) },
  "count-collection": { native: (app) => app.countRecords("missing"), pbq: (app) => createRecords(app).count(MISSING) },
  "view-file": { native: (app, cover) => app.findRecordByViewFile("item_stats", "cover", cover), pbq: (app, cover) => createRecords(app).findByViewFile(ITEM_STATS, ITEM_STATS.cover, cover) },
  "view-file-missing": {
    native: (app) => app.findRecordByViewFile("item_stats", "cover", "none.txt"),
    pbq: (app) => createRecords(app).findByViewFile(ITEM_STATS, ITEM_STATS.cover, "none.txt"),
  },
  "view-file-base": { native: (app) => app.findRecordByViewFile("items", "cover", "none.txt"), pbq: (app) => createRecords(app).findByViewFile(NO_VIEW, NO_VIEW.cover, "none.txt") },
  "query-one": {
    native: (app) => {
      const record = new Record();
      app.recordQuery("items").andWhere(exp("[[items.title]] = {:v}", { v: "two" })).limit(1).one(record);
      return record;
    },
    pbq: (app) => createRecordSql(app).from(ITEMS).where(ITEMS.title.eq("two")).fetchFirst(),
  },
  "query-all": {
    native: (app) => {
      const records = arrayOf(new Record());
      app.recordQuery("items").andWhere(exp("[[items.score]] > {:v}", { v: 1 })).orderBy("[[items.score]] DESC").limit(2).offset(1).all(records);
      return records;
    },
    pbq: (app) => createRecordSql(app).from(ITEMS).where(ITEMS.score.gt(1)).orderBy(ITEMS.score.desc()).limit(2).offset(1).fetch(),
  },
  "query-none": {
    native: (app) => {
      const records = arrayOf(new Record());
      app.recordQuery("items").andWhere(exp("[[items.score]] > {:v}", { v: 99 })).all(records);
      return records;
    },
    pbq: (app) => createRecordSql(app).from(ITEMS).where(ITEMS.score.gt(99)).fetch(),
  },
  "columns-id": {
    native: (app) => picked(app.findRecordById("items", id(1), (q) => void q.select(...COLUMNS))),
    pbq: (app) => pick(app).findById(ITEMS, id(1)),
  },
  "columns-id-missing": { native: (app) => picked(app.findRecordById("items", ABSENT, (q) => void q.select(...COLUMNS))), pbq: (app) => pick(app).findById(ITEMS, ABSENT) },
  "columns-ids": {
    native: (app) =>
      Array.from(
        app.findRecordsByIds("items", [id(1), id(2), id(3)], (q) => void q.select(...COLUMNS), (q) => void q.andWhere(exp("[[items.score]] > {:v}", { v: 1 })).andOrderBy("[[items.score]] DESC")),
        picked,
      ),
    pbq: (app) => pick(app).findByIds(ITEMS, [id(1), id(2), id(3)], (q) => q.where(ITEMS.score.gt(1)).orderBy(ITEMS.score.desc())),
  },
};

const FINDERS = ["recordQuery", "findRecordById", "findRecordsByIds", "findAllRecords", "findFirstRecordByData", "findFirstRecordByFilter", "findRecordsByFilter", "countRecords", "findRecordByViewFile", "save", "delete"] as const;

/** Passes the calls on to the native app and lists them. */
function watch(app: App) {
  const calls: string[] = [];
  const watched: { [name: string]: unknown } = {};
  for (const name of FINDERS) {
    watched[name] = (...args: never[]) => {
      calls.push(name);
      return (app[name] as (...args: never[]) => unknown)(...args);
    };
  }
  return { watched: watched as unknown as App, calls };
}

const isRecord = (value: unknown): value is Row => typeof (value as Partial<Row> | null)?.collection === "function";
/** What a native Record holds, read through its own members; other values stay as they are. */
const shown = (value: unknown): unknown => (isRecord(value) ? { record: value.collection().name, isNew: value.isNew(), data: JSON.parse(JSON.stringify(value)) as unknown } : value);

export interface Outcome {
  result?: unknown;
  error?: string;
  calls: string[];
}
export interface Sides {
  native: Outcome;
  pbq: Outcome;
}

function outcome(app: App, cover: string, read: Read): Outcome {
  const { watched, calls } = watch(app);
  try {
    const result = read(watched, cover);
    const list = typeof result === "object" && result !== null && typeof (result as ArrayLike<unknown>).length === "number";
    return { result: list ? Array.from(result as ArrayLike<unknown>, shown) : shown(result), calls };
  } catch (error) {
    return { error: String(error), calls };
  }
}

const mark = (app: App, text: string) => void app.db().newQuery(`SELECT 'jf:${text}'`).execute();

function rolledBack(app: App, work: (tx: App) => void): void {
  try {
    app.runInTransaction((tx) => {
      work(tx as App);
      throw new Error("roll back");
    });
  } catch (error) {
    if (!String(error).includes("roll back")) throw error;
  }
}

/** Every case on both sides; in a transaction they also see a record that is not committed. */
export function run(app: App, mode: string): { [name: string]: Sides } {
  const results: { [name: string]: Sides } = {};
  const compare = (own: App) => {
    const cover = own.findRecordById("items", id(1)).getString("cover");
    for (const name of Object.keys(CASES)) {
      const { native, pbq } = CASES[name] as (typeof CASES)[string];
      mark(own, `${name}:native`);
      const first = outcome(own, cover, native);
      mark(own, `${name}:pbq`);
      results[name] = { native: first, pbq: outcome(own, cover, pbq) };
      mark(own, `${name}:end`);
    }
  };
  if (mode === "direct") compare(app);
  else {
    rolledBack(app, (tx) => {
      const record = new Record(tx.findCachedCollectionByNameOrId("items"));
      const data: Params = { id: id(5), title: "five", slug: "five", state: "live", score: 5, active: true };
      for (const key of Object.keys(data)) record.set(key, data[key]);
      tx.save(record);
      compare(tx);
    });
  }
  mark(app, `done:${mode}`);
  return results;
}

/** Finder results as write targets: a native Record is saved as it is, a partial one is refused before any call. */
export function writes(app: App) {
  const result: { [name: string]: unknown } = {};
  rolledBack(app, (tx) => {
    const { watched, calls } = watch(tx);
    const records = createRecords(watched);
    const item = records.findById(ITEMS, id(1));
    result.same = records.update(ITEMS, item, { title: "changed" }, { returning: "native" }) === item;
    result.calls = calls.slice();
    result.stored = tx.findRecordById("items", id(1)).getString("title");
    const partial = records.select(ITEMS.id, ITEMS.title).findById(ITEMS, id(1));
    calls.length = 0;
    const refusal = (write: () => unknown) => {
      try {
        return String(write());
      } catch (error) {
        return `${(error as Error).name}: ${(error as Error).message}`;
      }
    };
    result.partial = { frozen: Object.isFrozen(partial), keys: Object.keys(partial) };
    result.refused = [refusal(() => records.update(ITEMS, partial as never, { title: "x" })), refusal(() => records.delete(ITEMS, partial as never))];
    result.refusedCalls = calls.slice();
  });
  return result;
}
