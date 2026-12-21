import { collection, f } from "pb-query";
import { createRecordSql, createRecords, dbxExp, type JsvmApp, type JsvmRecordQuery, type JsvmUpdateOf, type JsvmWritableRecord } from "pb-query/jsvm";

/** The application's own types of the native API, as a consumer of pb-query declares them. */
interface NativeRecord extends JsvmWritableRecord {
  readonly id: string;
  isNew(): boolean;
  ignoreUnchangedFields(state: boolean): NativeRecord;
}
interface AuthRecord {
  readonly id: string;
  getBool(name: string): boolean;
  email(): string;
  verified(): boolean;
}
interface Expression {
  build(db: object, params: object): string;
}
interface SelectQuery extends JsvmRecordQuery {
  select(...columns: string[]): SelectQuery;
  andWhere(expression: Expression): SelectQuery;
  limit(count: number): SelectQuery;
}
interface App extends JsvmApp {
  recordQuery(collection: string): SelectQuery;
  findRecordById(collection: string, id: string): NativeRecord;
  store(): { get(key: string): unknown; set(key: string, value: unknown): void };
}
type Side = "native" | "pbq";
type Data = { readonly [field: string]: unknown };

declare const $dbx: { exp(sql: string, params?: Record<string, unknown>): Expression };
declare const Record: new (collection?: unknown) => NativeRecord;
declare const arrayOf: <T>(model: NativeRecord & T) => ArrayLike<NativeRecord & T>;

const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  body: f.editor(),
  score: f.number(),
  active: f.bool(),
  starts: f.date(),
  category: f.select(["news", "guide", "event"]),
  state: f.select(["draft", "review", "live"], { required: true }),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  meta: f.json<{ n: number }>(),
  place: f.geoPoint(),
});
const ACCOUNTS = collection("accounts", "auth", { id: f.text({ required: true }), name: f.text(), level: f.number(), blocked: f.bool() });
const LABELS = collection("labels", "base", { id: f.text({ required: true }), title: f.text({ required: true }) });
const ITEM_STATS = collection("item_stats", "view", { id: f.text({ required: true }) });

/** Passes the calls on to the native app and lists them with the Records they were given. */
function watch(app: App) {
  const calls: string[] = [];
  const written: unknown[] = [];
  const watched = {
    recordQuery: (name: string) => app.recordQuery(name),
    findRecordById: (name: string, id: string) => {
      calls.push("findRecordById");
      return app.findRecordById(name, id);
    },
    save: (record: NativeRecord) => {
      calls.push("save");
      written.push(record);
      app.save(record);
    },
    delete: (record: NativeRecord) => {
      calls.push("delete");
      written.push(record);
      app.delete(record);
    },
  } as unknown as App;
  return { watched, calls, written };
}

interface Operation {
  /** Creates the rows of one run and returns the ID the operation works on. */
  setup(app: App): string;
  /** read: the Record that was read before the write. outer: the unwatched app of the same transaction. */
  run(app: App, id: string, side: Side, outer: App): { read?: unknown; result?: unknown };
  state(app: App, id: string): unknown;
}

function add(app: App, name: string, data: Data): string {
  const record = new Record(app.findCachedCollectionByNameOrId(name));
  for (const key of Object.keys(data)) record.set(key, data[key]);
  app.save(record);
  return record.id;
}

function rowsBy(app: App, name: string, column: string, value: string): ArrayLike<NativeRecord> {
  const rows = arrayOf(new Record());
  app.recordQuery(name).andWhere($dbx.exp(`[[${column}]] = {:value}`, { value })).all(rows);
  return rows;
}

/** The stored record without the values that differ between two runs. */
function stored(app: App, name: string, id: string): unknown {
  const row = rowsBy(app, name, "id", id)[0];
  if (row === undefined) return null;
  const exported = JSON.parse(JSON.stringify(row)) as { [field: string]: unknown };
  for (const key of ["id", "created", "updated", "slug", "email"]) delete exported[key];
  return { ...exported, internal: row.getString("internal") };
}

const itemState = (app: App, id: string) => ({ item: stored(app, "items", id), remarks: rowsBy(app, "remarks", "item", id).length });

function nativeFirst(app: App, name: string, id: string, columns: readonly string[] = []): NativeRecord | null {
  const rows = arrayOf(new Record());
  const query = app.recordQuery(name).andWhere($dbx.exp(`[[${name}.id]] = {:id}`, { id })).limit(1);
  (columns.length > 0 ? query.select(...columns) : query).all(rows);
  return rows[0] ?? null;
}

function nativeUpdate(app: App, record: NativeRecord, data: Data): void {
  for (const key of Object.keys(data)) record.set(key, data[key]);
  app.save(record);
}

/** Read, judge and save a notice through createRecordSql(). */
const notice = (setup: Operation["setup"]): Operation => ({
  setup,
  run: (app, id, side) => {
    if (side === "native") {
      const record = nativeFirst(app, "items", id);
      if (record === null || !record.getBool("active")) return { read: record, result: "skipped" };
      nativeUpdate(app, record, { title: `${record.getString("title")} read`, score: record.getFloat("score") + 1 });
      return { read: record, result: "saved" };
    }
    const record = createRecordSql(app).from(ITEMS).where(ITEMS.id.eq(id)).fetchFirst();
    if (record === null || !record.getBool("active")) return { read: record, result: "skipped" };
    const data = { title: `${record.getString("title")} read`, score: record.get("score") + 1 };
    const returned = createRecords(app).update(ITEMS, record, data, { returning: "native" });
    return { read: record, result: returned === record && returned.id === id ? "saved" : "another object" };
  },
  state: itemState,
});

/** Read, judge and save a user through a native recordQuery() with dbxExp(). */
const user = (setup: Operation["setup"]): Operation => ({
  setup,
  run: (app, id, side) => {
    const rows = arrayOf<AuthRecord>(new Record() as NativeRecord & AuthRecord);
    const condition = side === "native" ? $dbx.exp("[[accounts.id]] = {:id}", { id }) : dbxExp($dbx, ACCOUNTS, ACCOUNTS.id.eq(id), "u");
    app.recordQuery("accounts").andWhere(condition).limit(1).all(rows);
    const record = rows[0] ?? null;
    if (record === null || record.getBool("blocked")) return { read: record, result: "skipped" };
    if (side === "native") {
      nativeUpdate(app, record, { level: 5 });
      return { read: record, result: { email: record.email(), verified: record.verified() } };
    }
    const saved: AuthRecord = createRecords(app).update(ACCOUNTS, record, { level: 5 }, { returning: "native" });
    return { read: record, result: { email: saved.email(), verified: saved.verified() } };
  },
  state: (app, id) => stored(app, "accounts", id),
});

const FULL = {
  title: "notice",
  body: "<p>text</p>",
  score: 7,
  active: true,
  starts: "2026-01-02 03:04:05.000Z",
  category: "news",
  state: "review",
  marks: ["a", "c"],
  meta: { n: 1 },
  place: { lon: 12.5, lat: 41.9 },
};
/** Autodates have milliseconds: a save within the one that created the row would leave updated unchanged. */
function aged(app: App, name: string, id: string): string {
  app.db().newQuery(`UPDATE ${name} SET updated = '2020-01-01 00:00:00.000Z' WHERE id = {:id}`).bind({ id }).execute();
  return id;
}
const item = (data: Data = {}) => (app: App) => aged(app, "items", add(app, "items", { ...FULL, ...data }));
const commented = (data: Data = {}) => (app: App) => {
  const id = item(data)(app);
  for (const message of ["one", "two"]) add(app, "remarks", { item: id, message });
  return id;
};
/** The last account leaves, so each run can use the same email. */
const account = (blocked: boolean) => (app: App) => {
  for (const known of Array.from(rowsBy(app, "accounts", "name", "nr"))) app.delete(known);
  return aged(app, "accounts", add(app, "accounts", { email: "nr@example.test", password: "password123", name: "nr", level: 1, blocked }));
};

const remove = (setup: Operation["setup"], columns: readonly string[] = []): Operation => ({
  setup,
  run: (app, id, side) => {
    const record = nativeFirst(app, "items", id, columns) as NativeRecord;
    return { read: record, result: typeof (side === "native" ? app.delete(record) : createRecords(app).delete(ITEMS, record)) };
  },
  state: itemState,
});

const change = (data: JsvmUpdateOf<typeof ITEMS>, options: { columns?: readonly string[]; meanwhile?: Data } = {}): Operation => ({
  setup: item(),
  run: (app, id, side, outer) => {
    const record = nativeFirst(app, "items", id, options.columns) as NativeRecord;
    // A Record read with a column subset, or one another writer may change meanwhile, is saved with the changed columns only by the caller's choice.
    if (options.columns !== undefined || options.meanwhile !== undefined) record.ignoreUnchangedFields(true);
    if (options.meanwhile) nativeUpdate(outer, outer.findRecordById("items", id), options.meanwhile);
    if (side === "native") nativeUpdate(app, record, data);
    else createRecords(app).update(ITEMS, record, data, { returning: "none" });
    return { read: record };
  },
  state: itemState,
});

const EVERY_KIND: JsvmUpdateOf<typeof ITEMS> = {
  title: "changed",
  body: "<b>new</b>",
  score: 0,
  active: false,
  starts: "2027-01-01 00:00:00.000Z",
  category: "guide",
  state: "live",
  marks: ["d"],
  meta: { n: 2 },
  place: { lon: 1, lat: 2 },
};
const missing = () => "missing00000000";

const OPERATIONS: { [name: string]: Operation } = {
  "notice-passing": notice(item()),
  "notice-rejected": notice(item({ active: false })),
  "notice-missing": notice(missing),
  "user-passing": user(account(false)),
  "user-rejected": user(account(true)),
  "user-missing": user(missing),
  "delete-loaded": remove(commented()),
  "delete-subset": remove(commented(), ["id", "title"]),
  "delete-hook-error": remove(commented({ title: "kept by a hook" })),
  "delete-id": {
    setup: commented(),
    run: (app, id, side) => ({ result: typeof (side === "native" ? app.delete(app.findRecordById("items", id)) : createRecords(app).delete(ITEMS, id)) }),
    state: itemState,
  },
  "delete-referenced": {
    setup: (app) => {
      const id = add(app, "labels", { title: "used" });
      add(app, "nr_refs", { label: id });
      return id;
    },
    run: (app, id, side) => {
      const record = nativeFirst(app, "labels", id) as NativeRecord;
      return { read: record, result: typeof (side === "native" ? app.delete(record) : createRecords(app).delete(LABELS, record)) };
    },
    state: (app, id) => stored(app, "labels", id),
  },
  "update-every-kind": change(EVERY_KIND),
  "update-nothing": change({}),
  "update-invalid": change({ title: "" }),
  "update-subset": change({ title: "changed" }, { columns: ["id", "title", "state"] }),
  "update-concurrent": change({ title: "changed" }, { meanwhile: { score: 99, category: "event" } }),
  "update-id": {
    setup: item(),
    run: (app, id, side) => {
      if (side === "native") nativeUpdate(app, app.findRecordById("items", id), EVERY_KIND);
      else createRecords(app).update(ITEMS, id, EVERY_KIND, { returning: "none" });
      return {};
    },
    state: itemState,
  },
};

const mark = (app: App, text: string) => void app.db().newQuery(`SELECT '${text}'`).execute();

function errorOf(run: () => unknown): string {
  try {
    run();
    return "";
  } catch (error) {
    return `${(error as Error).name}: ${String((error as Error).message ?? error)}`;
  }
}

/** Runs one operation through native code or pb-query and returns everything the other side must equal. */
function compare(app: App, operation: Operation, side: Side, outcome: string) {
  const id = operation.setup(app);
  app.store().set("nr_events", "");
  let seen = watch(app);
  let returned: ReturnType<Operation["run"]> = {};
  mark(app, "nr_start");
  const error = errorOf(() => {
    if (outcome === "direct") {
      returned = operation.run(seen.watched, id, side, app);
      return;
    }
    app.runInTransaction((txApp) => {
      const tx = txApp as App;
      seen = watch(tx);
      returned = operation.run(seen.watched, id, side, tx);
      if (outcome === "rollback") throw new Error("roll back");
    });
  });
  mark(app, "nr_done");
  const { read, result = null } = returned;
  const sameObject = read === undefined || read === null || seen.written.every((record) => record === read);
  return { result, error, calls: seen.calls, sameObject, events: String(app.store().get("nr_events")), state: operation.state(app, id) };
}

/** Every refused target against delete() and update(): the errors, the calls on the app and the row left. */
function refused(app: App) {
  const id = item()(app);
  const records = createRecords(app);
  const targets: { [name: string]: unknown } = {
    another: nativeFirst(app, "labels", add(app, "labels", { title: "label" })),
    plain: records.from(ITEMS).where(ITEMS.id.eq(id)).fetchOne(),
    partial: Object.freeze(records.select(ITEMS.id, ITEMS.title).from(ITEMS).where(ITEMS.id.eq(id)).fetchOne()),
    unsaved: new Record(app.findCachedCollectionByNameOrId("items")),
    "no-collection": new Record(),
    null: null,
  };
  const { watched, calls } = watch(app);
  const watchedRecords = createRecords(watched);
  mark(app, "nr_start");
  const errors = Object.keys(targets).map((name) => [
    name,
    errorOf(() => watchedRecords.delete(ITEMS, targets[name] as never)),
    errorOf(() => watchedRecords.update(ITEMS, targets[name] as never, { title: "x" })),
  ]);
  mark(app, "nr_done");
  return { errors, calls, state: itemState(app, id) };
}

/** Deletes a view row through one side. */
function view(app: App, side: Side) {
  const id = item()(app);
  const row = createRecordSql(app).from(ITEM_STATS).where(ITEM_STATS.id.eq(id)).fetchOne();
  const { watched, calls } = watch(app);
  mark(app, "nr_start");
  const error = errorOf(() => (side === "native" ? app.delete(row) : createRecords(watched).delete(ITEM_STATS as never, row)));
  mark(app, "nr_done");
  return { error, calls, state: itemState(app, id) };
}

/** What the typed get() returns for each field kind, and what set() takes back. */
function values(app: App) {
  const id = item()(app);
  const record = createRecordSql(app).from(ITEMS).where(ITEMS.id.eq(id)).fetchOne();
  const marks = record.get("marks");
  const { lon, lat } = record.get("place");
  const read = {
    ids: [record.id === id, record.get("id") === id],
    title: record.get("title"),
    score: record.get("score"),
    active: record.get("active"),
    category: record.get("category"),
    kinds: [typeof record.get("title"), typeof record.get("score"), typeof record.get("active"), typeof record.get("category")],
    starts: record.get("starts").string(),
    meta: record.get("meta").string(),
    marks: [marks.length, marks[0], marks[1]],
    place: [lon, lat],
    isNew: record.isNew(),
  };
  mark(app, "nr_start");
  record.set("starts", record.get("starts"));
  record.set("score+", 1);
  mark(app, "nr_done");
  return { ...read, again: [record.getString("starts"), record.getFloat("score")] };
}

/** A found Record next to an object literal with the members the check reads, given to the app and to pb-query. */
function lookalike(app: App) {
  const id = item()(app);
  const found = app.findRecordById("items", id);
  const twin = { id, collection: () => found.collection(), set: () => undefined, isNew: () => false } as unknown as NativeRecord;
  const looksPlain = (value: object) => Object.getPrototypeOf(value) === Object.prototype && !(value instanceof Record);
  const records = createRecords(app);
  const before = stored(app, "items", id);
  mark(app, "nr_start");
  const errors = {
    save: [errorOf(() => app.save(twin)), errorOf(() => records.save(ITEMS, twin)), errorOf(() => records.update(ITEMS, twin, { title: "changed" }))],
    delete: [errorOf(() => app.delete(twin)), errorOf(() => records.delete(ITEMS, twin))],
  };
  mark(app, "nr_done");
  return { looksPlain: [looksPlain(found), looksPlain(twin)], errors, unchanged: JSON.stringify(stored(app, "items", id)) === JSON.stringify(before) };
}

export function run(app: App, name: string, side: Side, outcome: string): unknown {
  if (name === "lookalike") return lookalike(app);
  if (name === "refused") return refused(app);
  if (name === "view") return view(app, side);
  if (name === "values") return values(app);
  return compare(app, OPERATIONS[name] as Operation, side, outcome);
}
