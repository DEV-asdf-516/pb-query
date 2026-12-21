import { collection, f } from "pb-query";
import { createCollections, createContext, createDbx, createRecordSql, createRecords, type JsvmApp, type JsvmUpdateOf, type JsvmWritableRecord } from "pb-query/jsvm";

type Data = { readonly [field: string]: unknown };
interface Row extends JsvmWritableRecord {
  readonly id: string;
  isNew(): boolean;
  load(data: Data): void;
  ignoreUnchangedFields(state: boolean): Row;
}
interface SelectQuery {
  select(...columns: string[]): SelectQuery;
  andWhere(expression: unknown): SelectQuery;
  limit(count: number): SelectQuery;
  one(record: Row): void;
  all(records: ArrayLike<Row>): void;
}
interface Builder {
  newQuery(sql: string): { execute(): unknown; one(model: object): void };
}
/** The app as PocketBase declares it, with the members pb-query leaves to the caller. */
interface App extends JsvmApp {
  findRecordById(collection: string, id: string, ...filters: ((query: SelectQuery) => void)[]): Row;
  validate(record: JsvmWritableRecord): void;
  runInTransaction(fn: (txApp: JsvmApp) => void): void;
  store(): { get(key: string): unknown; set(key: string, value: unknown): void };
  countRecords(collection: string, ...expressions: unknown[]): number;
  concurrentDB(): Builder;
  nonconcurrentDB(): Builder;
  modelQuery(model: Row): SelectQuery;
  txInfo(): { onComplete(fn: (error: unknown) => void): void } | null;
  saveWithContext(context: object, record: Row): void;
  deleteWithContext(context: object, record: Row): void;
  validateWithContext(context: object, record: Row): void;
}
type Side = "native" | "pbq";

declare const $dbx: { exp(sql: string, params?: Data): unknown };
declare const Record: new (collection?: unknown) => Row;
declare const Context: new () => object;
declare const DynamicModel: new (shape: object) => { n: number };
declare const sleep: (milliseconds: number) => void;
declare const arrayOf: (model: Row) => ArrayLike<Row>;

const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  slug: f.text(),
  score: f.number(),
  active: f.bool(),
  category: f.select(["news", "guide", "event"]),
  state: f.select(["draft", "review", "live"], { required: true }),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  meta: f.json<{ n: number }>(),
  place: f.geoPoint(),
});
const LABELS = collection("labels", "base", { id: f.text({ required: true }), title: f.text({ required: true }) });
const ITEM_STATS = collection("item_stats", "view", { id: f.text({ required: true }), title: f.text() });

const FULL = { title: "one", slug: "one", score: 7, active: true, category: "news", state: "review", marks: ["a", "c"], meta: { n: 1 }, place: { lon: 12.5, lat: 41.9 } } as const;
const full = () => ({ ...FULL, marks: [...FULL.marks], meta: { ...FULL.meta }, place: { ...FULL.place } });

/** Passes the calls on to the native app and lists them with the Records they were given. */
function watch(app: App) {
  const calls: string[] = [];
  const given: unknown[] = [];
  const watched: { [name: string]: unknown } = {
    findCachedCollectionByNameOrId: (name: string) => app.findCachedCollectionByNameOrId(name),
    isTransactional: () => app.isTransactional(),
  };
  for (const name of ["findRecordById", "validate", "save", "delete"] as const) {
    watched[name] = (...args: never[]) => {
      calls.push(name);
      if (name !== "findRecordById") given.push(args[0]);
      return (app[name] as (...args: never[]) => unknown)(...args);
    };
  }
  return { watched: watched as unknown as App, calls, given };
}

const mark = (app: App, text: string) => void app.db().newQuery(`SELECT '${text}'`).execute();

function errorOf(run: () => unknown): string {
  try {
    run();
    return "";
  } catch (error) {
    return `${(error as Error).name}: ${String((error as Error).message ?? error)}`;
  }
}

function add(app: App, name: string, data: Data): Row {
  const record = new Record(app.findCachedCollectionByNameOrId(name));
  for (const key of Object.keys(data)) record.set(key, data[key]);
  app.save(record);
  return record;
}
/** A stored item last updated long ago, so that a save always changes updated. */
function storedItem(app: App): string {
  const { id } = add(app, "items", full());
  app.db().newQuery("UPDATE items SET updated = '2020-01-01 00:00:00.000Z' WHERE id = {:id}").bind({ id }).execute();
  return id;
}

/** Every stored item without the values that differ between two runs. */
function state(app: App): unknown[] {
  const items = Array.from(recordsOf(app), (row) => {
    const exported = JSON.parse(JSON.stringify(row)) as { [field: string]: unknown };
    for (const key of ["id", "created", "updated"]) delete exported[key];
    return { ...exported, internal: row.getString("internal") };
  });
  return items.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
}

/** The operations of one side; native ones are what an application writes without pb-query. */
interface Writer {
  build(data: Data): Row;
  load(record: Row, data: Data): void;
  validate(record: Row): void;
  save(record: Row): void;
  remove(record: Row): void;
}
function writerOf(app: App, side: Side): Writer {
  if (side === "pbq") {
    const records = createRecords(app);
    return {
      build: (data) => records.build(ITEMS, data as never),
      load: (record, data) => records.load(ITEMS, record, data as JsvmUpdateOf<typeof ITEMS>),
      validate: (record) => records.validate(ITEMS, record),
      save: (record) => records.save(ITEMS, record),
      remove: (record) => records.delete(ITEMS, record),
    };
  }
  const setAll = (record: Row, data: Data) => {
    for (const key of Object.keys(data)) record.set(key, data[key]);
  };
  return {
    build: (data) => {
      const record = new Record(app.findCachedCollectionByNameOrId("items"));
      setAll(record, data);
      return record;
    },
    load: (record, data) => (Object.keys(data).some((key) => /[+-]/.test(key)) ? setAll(record, data) : record.load(data)),
    validate: (record) => app.validate(record),
    save: (record) => app.save(record),
    remove: (record) => app.delete(record),
  };
}

/** Two saves within one millisecond have the same updated, which the second UPDATE then leaves out. */
const nextMillisecond = () => sleep(2);

interface Step {
  setup?(app: App): string;
  /** Returns the Record it worked on. outer: the unwatched app of the same transaction. */
  run(writer: Writer, app: App, id: string, outer: App): Row;
}
const subset = (app: App, id: string) => app.findRecordById("items", id, (query) => void query.select("id", "title", "state"));

const STEPS: { readonly [name: string]: Step } = {
  "build-save": {
    run: (writer) => {
      const record = writer.build(full());
      writer.save(record);
      return record;
    },
  },
  "build-validate-save": {
    run: (writer) => {
      const record = writer.build(full());
      writer.validate(record);
      writer.load(record, { title: "two", "score+": 3 });
      writer.save(record);
      return record;
    },
  },
  "build-only": { run: (writer) => writer.build(full()) },
  "validate-invalid": {
    run: (writer) => {
      const record = writer.build({ title: "", state: "live" });
      writer.validate(record);
      return record;
    },
  },
  "save-invalid": {
    run: (writer) => {
      const record = writer.build({ title: "", state: "live" });
      writer.save(record);
      return record;
    },
  },
  "validate-hook": {
    run: (writer) => {
      const record = writer.build({ ...full(), title: "refused by a hook" });
      writer.validate(record);
      return record;
    },
  },
  "save-hook": {
    run: (writer) => {
      const record = writer.build({ ...full(), title: "refused by a hook" });
      writer.save(record);
      return record;
    },
  },
  "load-save": {
    setup: storedItem,
    run: (writer, app, id) => {
      const record = app.findRecordById("items", id);
      writer.load(record, { title: "loaded", score: 0, category: "", marks: ["d"], meta: { n: 2 }, place: { lon: 1, lat: 2 } });
      writer.validate(record);
      writer.save(record);
      return record;
    },
  },
  "load-modifiers": {
    setup: storedItem,
    run: (writer, app, id) => {
      const record = app.findRecordById("items", id);
      writer.load(record, { score: 1, "score+": 4, "marks-": "a", "marks+": ["b"] });
      writer.save(record);
      return record;
    },
  },
  "save-unchanged": {
    setup: storedItem,
    run: (writer, app, id) => {
      const record = app.findRecordById("items", id);
      writer.save(record);
      return record;
    },
  },
  "save-subset": {
    setup: storedItem,
    run: (writer, app, id) => {
      // A Record read with a column subset is saved with the changed columns only by the caller's choice.
      const record = subset(app, id).ignoreUnchangedFields(true);
      writer.load(record, { title: "subset" });
      writer.save(record);
      return record;
    },
  },
  "save-concurrent": {
    setup: storedItem,
    run: (writer, app, id, outer) => {
      const record = app.findRecordById("items", id).ignoreUnchangedFields(true);
      const other = outer.findRecordById("items", id);
      other.set("score", 99);
      outer.save(other);
      writer.load(record, { title: "concurrent" });
      writer.save(record);
      return record;
    },
  },
  "save-twice": {
    setup: storedItem,
    run: (writer, app, id) => {
      const record = app.findRecordById("items", id);
      for (const title of ["changed", "again"]) {
        nextMillisecond();
        writer.load(record, { title });
        writer.save(record);
      }
      return record;
    },
  },
  "delete": {
    setup: storedItem,
    run: (writer, app, id) => {
      const record = app.findRecordById("items", id);
      writer.remove(record);
      return record;
    },
  },
  "build-save-twice": {
    run: (writer) => {
      const record = writer.build(full());
      writer.save(record);
      nextMillisecond();
      writer.load(record, { score: 8, category: "guide", title: "again" });
      writer.save(record);
      return record;
    },
  },
};

/** Runs one operation through native code or pb-query and returns everything the other side must equal. */
function compare(app: App, name: string, side: Side, outcome: string) {
  const { setup, run: step } = STEPS[name] as Step;
  for (const known of Array.from(recordsOf(app))) app.delete(known);
  const id = setup?.(app) ?? "";
  app.store().set("jw_events", "");
  let seen = watch(app);
  let record: Row | undefined;
  const work = (own: App) => {
    seen = watch(own);
    record = step(writerOf(seen.watched, side), seen.watched, id, own);
  };
  mark(app, "jw_start");
  const error = errorOf(() => {
    if (outcome === "direct") return work(app);
    app.runInTransaction((tx) => {
      if (outcome === "nested") tx.runInTransaction((inner) => work(inner as App));
      else work(tx as App);
      if (outcome === "rollback" || outcome === "nested") throw new Error("roll back");
    });
  });
  mark(app, "jw_done");
  const sameObject = record === undefined || seen.given.every((value) => value === record);
  return { error, isNew: record?.isNew() ?? null, calls: seen.calls, sameObject, events: String(app.store().get("jw_events")), state: state(app) };
}

function recordsOf(app: App, name = "items"): ArrayLike<Row> {
  const rows = arrayOf(new Record());
  (app.recordQuery(name) as unknown as SelectQuery).all(rows);
  return rows;
}

/** A new Record saved in a transaction that rolls back is new again, also after a second save, and is inserted whole when saved later. */
function again(app: App, side: Side) {
  for (const known of Array.from(recordsOf(app))) app.delete(known);
  let record: Row | undefined;
  const error = errorOf(() =>
    app.runInTransaction((tx) => {
      const writer = writerOf(tx as App, side);
      record = writer.build(full());
      writer.save(record);
      writer.load(record, { title: "again" });
      writer.save(record);
      throw new Error("roll back");
    }),
  );
  const built = record as unknown as Row;
  const isNew = built.isNew();
  const before = state(app).length;
  writerOf(app, side).save(built);
  return { error, isNew, before, after: built.isNew(), state: state(app) };
}

/** What is stored after saves that set a value back or clear it on one Record; native is a plain app.save, which writes every column. */
function setBack(app: App, side: Side) {
  for (const known of Array.from(recordsOf(app))) app.delete(known);
  const seen: { [name: string]: unknown } = {};
  const look = (name: string, id: string) => {
    const { title, score, category, marks, meta, state: status } = JSON.parse(JSON.stringify(app.findRecordById("items", id))) as { [field: string]: unknown };
    seen[name] = { title, score, category, marks, meta, state: status };
  };
  const put = (own: App, record: Row, data: JsvmUpdateOf<typeof ITEMS>, by: "update" | "save") => {
    if (side === "native") {
      for (const key of Object.keys(data)) record.set(key, (data as Data)[key]);
      return own.save(record);
    }
    const records = createRecords(own);
    if (by === "update") return void records.update(ITEMS, record, data, { returning: "none" });
    records.load(ITEMS, record, data);
    records.save(ITEMS, record);
  };
  const read = () => app.findRecordById("items", storedItem(app));
  const there = { title: "there", state: "live", marks: ["d"], meta: { n: 2 } } as const;
  const change = () => ({ ...there, marks: [...there.marks] });
  const back = () => ({ title: "one", state: "review" as const, marks: ["a" as const, "c" as const], meta: { n: 1 } });
  const empty = { score: 0, category: "" } as const;

  for (const by of ["update", "save"] as const) {
    const record = read();
    put(app, record, change(), by);
    put(app, record, back(), by);
    look(`${by}-back`, record.id);
  }
  const built = side === "native" ? new Record(app.findCachedCollectionByNameOrId("items")) : (createRecords(app).build(ITEMS, full()) as unknown as Row);
  put(app, built, full(), "save");
  put(app, built, empty, "save");
  look("built-cleared", built.id);
  const created = side === "native" ? add(app, "items", full()) : (createRecords(app).create(ITEMS, full(), { returning: "native" }) as unknown as Row);
  put(app, created, empty, "update");
  look("created-cleared", created.id);
  const found = side === "native" ? read() : (createRecords(app).update(ITEMS, storedItem(app), change(), { returning: "native" }) as unknown as Row);
  if (side === "native") put(app, found, change(), "update");
  put(app, found, back(), "update");
  look("by-id-back", found.id);

  const lost = read();
  errorOf(() =>
    app.runInTransaction((tx) => {
      put(tx as App, lost, change(), "update");
      throw new Error("roll back");
    }),
  );
  look("rolled-back", lost.id);
  put(app, lost, {}, "save");
  look("rolled-back-saved", lost.id);

  const within = read();
  app.runInTransaction((tx) => {
    put(tx as App, within, change(), "update");
    put(tx as App, within, back(), "update");
  });
  look("back-in-transaction", within.id);
  const after = read();
  app.runInTransaction((tx) => put(tx as App, after, change(), "update"));
  put(app, after, back(), "update");
  look("back-after-commit", after.id);

  const part = subset(app, storedItem(app));
  put(app, part, { title: "there" }, "update");
  put(app, part, { title: "one" }, "update");
  look("subset-back", part.id);
  // Restore the full row first: the subset above cleared the columns it did not read.
  put(app, read(), { ...back(), score: 7, category: "news" }, "update");
  const marked = subset(app, storedItem(app));
  marked.ignoreUnchangedFields(true);
  put(app, marked, { title: "there" }, "update");
  look("subset-kept", marked.id);
  return seen;
}

/** Each refused target against every method that takes a Record: the errors, the calls on the app and what is stored. */
function refused(app: App) {
  for (const known of Array.from(recordsOf(app))) app.delete(known);
  const id = storedItem(app);
  const records = createRecords(app);
  const label = add(app, "labels", { title: "label" });
  const targets: { [name: string]: unknown } = {
    another: label,
    plain: records.from(ITEMS).where(ITEMS.id.eq(id)).fetchOne(),
    partial: records.select(ITEMS.id, ITEMS.title).findById(ITEMS, id),
    "no-collection": new Record(),
    null: null,
  };
  const { watched, calls } = watch(app);
  const writes = createRecords(watched);
  const before = JSON.stringify(state(app));
  mark(app, "jw_start");
  const errors: { [name: string]: string[] } = {};
  for (const name of Object.keys(targets)) {
    const target = targets[name] as never;
    errors[name] = [() => writes.load(ITEMS, target, { title: "x" }), () => writes.validate(ITEMS, target), () => writes.save(ITEMS, target)].map(errorOf);
  }
  const row = createRecordSql(app).from(ITEM_STATS).where(ITEM_STATS.id.eq(id)).fetchOne();
  const view = ITEM_STATS as never;
  errors.view = [() => writes.build(view, {} as never), () => writes.load(view, row, {} as never), () => writes.validate(view, row), () => writes.save(view, row)].map(errorOf);
  mark(app, "jw_done");
  return { errors, calls, unchanged: JSON.stringify(state(app)) === before };
}

/** Where rows end up when a nested call fails and its error is caught, and which app each adapter writes to. */
function nested(app: App, side: Side) {
  for (const known of Array.from(recordsOf(app))) app.delete(known);
  const titles = (own: App) => Array.from(recordsOf(own), (row) => row.getString("title")).sort();
  const write = (own: App, title: string) => {
    const writer = writerOf(own, side);
    writer.save(writer.build({ ...full(), title }));
  };
  const seen: { [name: string]: unknown } = { outside: app.isTransactional() };
  const attempt = (last: string, fail: boolean) =>
    errorOf(() =>
      app.runInTransaction((tx) => {
        const outer = tx as App;
        write(outer, `${last}-before`);
        const inner = errorOf(() =>
          outer.runInTransaction((own) => {
            seen.inside = [outer.isTransactional(), own.isTransactional()];
            write(own as App, `${last}-inner`);
            throw new Error("inner");
          }),
        );
        write(outer, `${last}-after`);
        seen[last] = { inner, rows: titles(outer) };
        if (fail) throw new Error("outer");
      }),
    );
  mark(app, "jw_start");
  const errors = [attempt("lost", true), attempt("kept", false)];
  mark(app, "jw_done");
  return { ...seen, errors, stored: titles(app) };
}

/** Uses the native write and transaction members of the app, after creating every pb-query adapter from it or without them. */
function members(app: App, side: Side) {
  for (const known of Array.from(recordsOf(app))) app.delete(known);
  const log: string[] = [];
  const work = (own: App) => {
    if (side === "pbq") {
      createCollections(own);
      createContext(own);
      createRecordSql(own);
    }
    const count = (builder: Builder) => {
      const row = new DynamicModel({ n: 0 });
      builder.newQuery("SELECT COUNT(*) AS n FROM items").one(row);
      return row.n;
    };
    const context = new Context();
    const record = new Record(own.findCachedCollectionByNameOrId("items"));
    log.push(errorOf(() => own.validateWithContext(context, record)).slice(0, 30));
    for (const key of Object.keys(FULL)) record.set(key, FULL[key as keyof typeof FULL]);
    own.validateWithContext(context, record);
    own.saveWithContext(context, record);
    log.push(`${record.isNew()} ${count(own.concurrentDB())} ${count(own.nonconcurrentDB())} ${count(own.db() as unknown as Builder)}`);
    // A model query scans into plain models: PocketBase panics when the target is a list of Records.
    const rows = arrayOf(new DynamicModel({ title: "" }) as never);
    own.modelQuery(record).andWhere($dbx.exp("[[title]] = {:title}", { title: "one" })).limit(1).all(rows);
    log.push(`${rows.length}`);
    own.deleteWithContext(context, record);
    log.push(`${count(own.concurrentDB())} ${own.isTransactional()} ${own.txInfo() === null}`);
  };
  mark(app, "jw_start");
  work(app);
  app.runInTransaction((tx) => {
    work(tx as App);
    (tx as App).txInfo()?.onComplete((error) => void log.push(`complete ${String(error ?? "")}`));
  });
  mark(app, "jw_done");
  return log;
}

/** The app's own builder next to createDbx() on it. */
function builder(app: App, side: Side) {
  const ids: string[] = [];
  app.runInTransaction((tx) => {
    const own = tx as App;
    add(own, "labels", { title: "in the transaction" });
    if (side === "pbq") ids.push(...createDbx(own).select(LABELS.title).from(LABELS).where(LABELS.title.eq("in the transaction")).fetch().map(({ title }) => title));
    else {
      const row = new DynamicModel({ title: "" }) as unknown as { title: string };
      (own.db() as unknown as Builder).newQuery("SELECT title FROM labels WHERE title = 'in the transaction'").one(row);
      ids.push(row.title);
    }
    for (const label of Array.from(recordsOf(own, "labels"))) if (label.getString("title") === "in the transaction") own.delete(label);
  });
  return ids;
}

export function run(app: App, name: string, side: Side, outcome: string): unknown {
  const special: { [name: string]: (app: App, side: Side) => unknown } = { again, setBack, refused, nested, members, builder };
  return special[name]?.(app, side) ?? compare(app, name, side, outcome);
}
