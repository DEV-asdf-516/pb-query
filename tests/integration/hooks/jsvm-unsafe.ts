import { collection, f } from "pb-query";
import { createAuthRecords, createCollections, createContext, createRecordSql, createRecords, createUnsafeRecords, getField, type JsvmApp, type JsvmWritableRecord } from "pb-query/jsvm";

type Data = { readonly [field: string]: unknown };
interface Row extends JsvmWritableRecord {
  readonly id: string;
  isNew(): boolean;
  original(): Row;
  ignoreUnchangedFields(state: boolean): Row;
  getRaw(name: string): unknown;
  setRaw(name: string, value: unknown): void;
  hide(...names: string[]): Row;
  unhide(...names: string[]): Row;
  withCustomData(state: boolean): Row;
  ignoreEmailVisibility(state: boolean): Row;
  dbExport(app: App): Data;
  fieldsData(): Data;
  postScan(): void;
  validatePassword(password: string): boolean;
  tokenKey(): string;
  setTokenKey(key: string): void;
  refreshTokenKey(): void;
  setRandomPassword(): string;
  newAuthToken(): string;
  newStaticAuthToken(duration: Duration): string;
  newVerificationToken(): string;
  newPasswordResetToken(): string;
  newEmailChangeToken(email: string): string;
  newFileToken(): string;
}
type Duration = number | { nanoseconds(): number };
interface Live {
  readonly id: string;
  readonly authToken: { durationTime(): { nanoseconds(): number } };
}
interface SelectQuery {
  select(...columns: string[]): SelectQuery;
}
/** The app as PocketBase declares it. */
interface App extends JsvmApp {
  findCachedCollectionByNameOrId(name: string): Live;
  findRecordById(collection: string, id: string, ...filters: ((query: SelectQuery) => void)[]): Row;
  findAllRecords(collection: string): ArrayLike<Row>;
  findAuthRecordByToken(token: string, ...types: string[]): Row;
  saveNoValidate(model: JsvmWritableRecord): void;
  saveNoValidateWithContext(context: object, model: JsvmWritableRecord): void;
  truncateCollection(collection: Live): void;
  unsafeWithoutHooks(): App;
  store(): { get(key: string): unknown; set(key: string, value: unknown): void };
}
type Side = "native" | "pbq";

declare const Record: new (collection?: unknown) => Row;
declare const Context: new () => object;
declare const $filesystem: { fileFromBytes(data: string, name: string): unknown };
declare const $security: { parseUnverifiedJWT(token: string): { readonly [claim: string]: unknown } };

const ACCOUNTS = collection("accounts", "auth", {
  id: f.text({ required: true }),
  email: f.email(),
  password: f.password({ hidden: true }),
  tokenKey: f.text({ hidden: true }),
  name: f.text(),
  private_note: f.text({ hidden: true }),
});
const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  state: f.select(["draft", "review", "live"], { required: true }),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  meta: f.json<{ n: number }>(),
  internal: f.text({ hidden: true }),
  owner: f.relation<{ id: string; name: string }, "accounts">("accounts"),
});
const GROUPS = collection("groups", "base", { id: f.text({ required: true }), name: f.text({ required: true }) });
const LABELS = collection("labels", "base", { id: f.text({ required: true }), title: f.text({ required: true }) });
const VAULT = collection("vault", "base", { id: f.text({ required: true }), secret: f.text() });
const ITEM_STATS = collection("item_stats", "view", { id: f.text({ required: true }), title: f.text() });
/** A view declared as a base collection. */
const NO_VIEW = collection("item_stats", "base", { id: f.text({ required: true }) });
/** A base collection declared as an auth one. */
const NO_AUTH = collection("items", "auth", { id: f.text({ required: true }) });

const ROWS = ["profiles", "remarks", "strict_items", "items", "accounts", "labels", "groups", "vault"] as const;
const mark = (app: App, text: string) => void app.db().newQuery(`SELECT 'ju_${text}'`).execute();
const idOf = (name: string, tag: string): string => `${name}${tag}`.padEnd(15, "0");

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

/** The rows of every collection as JSON without the times and secrets, sorted by ID. */
const state = (app: App) =>
  Object.fromEntries(
    ROWS.map((name) => [name, Array.from(app.findAllRecords(name), (row) => ({ ...(JSON.parse(JSON.stringify(row)) as Data), created: "", updated: "" }) as Data).sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))]),
  );

/** Runs work on the app itself, in a transaction that commits or in one that rolls back. */
function within(app: App, outcome: string, work: (own: App) => void): string {
  return errorOf(() => {
    if (outcome === "direct") return work(app);
    app.runInTransaction((tx) => {
      work(tx as App);
      if (outcome === "rollback") throw new Error("roll back");
    });
  });
}

/** Passes the calls on to the native app and lists them. */
function watch(app: App) {
  const calls: string[] = [];
  const watched: { [name: string]: unknown } = {};
  for (const name of ["findCachedCollectionByNameOrId", "findRecordById", "saveNoValidate", "save", "delete", "truncateCollection"] as const) {
    watched[name] = (...args: never[]) => {
      calls.push(name);
      return (app[name] as (...args: never[]) => unknown)(...args);
    };
  }
  return { watched: watched as unknown as App, calls };
}

/** Restores the rows; tag makes their IDs, and so their file directories, those of one request. */
function fill(app: App, tag: string, name: string): void {
  for (const table of ROWS) app.db().newQuery(`DELETE FROM ${table}`).execute();
  const own = (key: string) => idOf(key, tag);
  if (name === "vault") return;
  const file = (text: string) => $filesystem.fileFromBytes(text, `${text}.txt`);
  add(app, "groups", { id: own("team"), name: "team" });
  for (const title of ["red", "blue"]) add(app, "labels", { id: own(title), title });
  for (const key of ["ann", "bob"]) add(app, "accounts", { id: own(key), email: `${key}@example.test`, password: "pb-query-test", name: key, group: own("team") });
  add(app, "profiles", { id: own("profile"), account: own("ann"), motto: "m" });
  add(app, "items", { id: own("one"), title: "one", slug: "one", state: "live", owner: own("ann"), group: own("team"), labels: [own("red"), own("blue")], cover: file("one"), documents: [file("draft"), file("notes")] });
  add(app, "items", { id: own("two"), title: name === "items-hook" ? "kept by a hook" : "two", slug: "two", state: "live", parent: own("one"), cover: file("two") });
  for (const key of ["first", "second"]) add(app, "remarks", { id: own(key), item: own("one"), author: own("ann"), message: key });
  if (name === "labels") {
    const strict = new Record(app.findCachedCollectionByNameOrId("strict_items"));
    strict.set("id", own("strict"));
    strict.set("relation_one", own("red"));
    strict.set("relation_many", [own("red")]);
    app.saveNoValidate(strict);
  }
}

const TRUNCATED = { "items": ITEMS, "items-hook": ITEMS, "groups": GROUPS, "labels": LABELS, "accounts": ACCOUNTS, "vault": VAULT, "view": NO_VIEW } as const;
const NAMES = { "items": "items", "items-hook": "items", "groups": "groups", "labels": "labels", "accounts": "accounts", "vault": "vault", "view": "item_stats" } as const;

/** Empties one collection and returns everything the other side must equal. */
export function truncate(app: App, name: keyof typeof TRUNCATED, side: Side, outcome: string, tag: string) {
  fill(app, tag, name);
  const before = state(app);
  app.store().set("ju_events", "");
  let calls: string[] = [];
  mark(app, "start");
  const error = within(app, outcome, (own) => {
    const seen = watch(own);
    calls = seen.calls;
    if (side === "native") seen.watched.truncateCollection(seen.watched.findCachedCollectionByNameOrId(NAMES[name]));
    else createUnsafeRecords(seen.watched).truncate(TRUNCATED[name]);
  });
  mark(app, "done");
  const after = state(app);
  // The references of a record are deleted in no fixed order.
  const events = String(app.store().get("ju_events")).split(";").sort();
  return { error, calls, events, after, unchanged: JSON.stringify(after) === JSON.stringify(before) };
}

const invalid = (app: App): Row => {
  const record = new Record(app.findCachedCollectionByNameOrId("items"));
  for (const [key, value] of Object.entries({ id: idOf("invalid", ""), slug: "Not A Slug", score: 3, state: "live" })) record.set(key, value);
  return record;
};
const SAVES: { readonly [name: string]: (app: App, save: (record: Row) => void, tag: string) => Row } = {
  "new-invalid": (app, save) => {
    const record = invalid(app);
    save(record);
    return record;
  },
  "stored-invalid": (app, save, tag) => {
    const record = app.findRecordById("items", idOf("one", tag));
    record.set("title", "");
    save(record);
    return record;
  },
  // A plain native save of a column subset clears the other columns.
  "subset": (app, save, tag) => {
    const record = app.findRecordById("items", idOf("one", tag), (query) => void query.select("id", "title", "state"));
    record.set("title", "");
    save(record);
    return record;
  },
  "subset-unchanged": (app, save, tag) => {
    const record = app.findRecordById("items", idOf("one", tag), (query) => void query.select("id", "title", "state"));
    record.ignoreUnchangedFields(true);
    record.set("title", "");
    save(record);
    return record;
  },
  // The database still refuses what its own constraints do not allow.
  "duplicate": (app, save, tag) => {
    const record = new Record(app.findCachedCollectionByNameOrId("items"));
    record.set("id", idOf("one", tag));
    record.set("slug", "duplicate");
    save(record);
    return record;
  },
};

/** Saves a Record PocketBase's validation refuses. */
export function save(app: App, name: string, side: Side, outcome: string, tag: string) {
  fill(app, tag, name);
  app.store().set("ju_events", "");
  let calls: string[] = [];
  let same = false;
  let isNew: boolean | undefined;
  const refusedBy = errorOf(() => app.validate?.(invalid(app)));
  app.store().set("ju_events", "");
  mark(app, "start");
  const error = within(app, outcome, (own) => {
    const seen = watch(own);
    calls = seen.calls;
    const native = (record: Row) => seen.watched.saveNoValidate(record);
    const pbq = (record: Row) => createUnsafeRecords(seen.watched).saveNoValidate(ITEMS, record);
    let given: Row | undefined;
    const record = SAVES[name]?.(own, (target) => {
      given = target;
      (side === "native" ? native : pbq)(target);
    }, tag);
    same = given === record;
    isNew = record?.isNew();
  });
  mark(app, "done");
  return { error, calls, same, isNew, validated: refusedBy !== "", events: String(app.store().get("ju_events")), after: state(app) };
}

/** What a token says, without the token: its claims, its lifetime in seconds and whether PocketBase accepts it. */
function claims(app: App, token: string, type: string, tag: string) {
  const { exp, ...rest } = $security.parseUnverifiedJWT(token);
  return { rest: { ...rest }, lasts: Math.round((Number(exp) - Date.now() / 1000) / 60), valid: app.findAuthRecordByToken(token, type).id === idOf("ann", tag) };
}

interface Bypasses {
  getRaw(record: Row, name: "title" | "meta" | "marks"): unknown;
  getRawPassword(record: Row): unknown;
  setRaw(record: Row, name: "title" | "score", value: unknown): void;
  hash(record: Row): string;
  hide(record: Row): Row;
  unhide(record: Row): Row;
  unhideAccount(record: Row): Row;
  withCustomData(record: Row): Row;
  ignoreEmailVisibility(record: Row): Row;
  dbExport(record: Row): Data;
  dbExportAccount(record: Row): Data;
  fieldsData(record: Row): Data;
  fieldsDataAccount(record: Row): Data;
  postScan(record: Row): void;
  tokenKey(record: Row): string;
  setTokenKey(record: Row, key: string): void;
  refreshTokenKey(record: Row): void;
  setRandomPassword(record: Row): string;
  tokens(record: Row, duration: Duration): { readonly [name: string]: string };
}
function bypassesOf(app: App, side: Side): Bypasses {
  if (side === "pbq") {
    const unsafe = createUnsafeRecords(app);
    return {
      getRaw: (record, name) => unsafe.getRaw(ITEMS, record, ITEMS[name]),
      getRawPassword: (record) => unsafe.getRaw(ACCOUNTS, record, ACCOUNTS.password),
      setRaw: (record, name, value) => unsafe.setRaw(ITEMS, record, ITEMS[name], value),
      hash: (record) => unsafe.passwordHash(ACCOUNTS, record, ACCOUNTS.password),
      hide: (record) => unsafe.hide(ITEMS, record, ITEMS.title, ITEMS.score),
      unhide: (record) => unsafe.unhide(ITEMS, record, ITEMS.internal),
      unhideAccount: (record) => unsafe.unhide(ACCOUNTS, record, ACCOUNTS.private_note),
      withCustomData: (record) => unsafe.withCustomData(ITEMS, record, true),
      ignoreEmailVisibility: (record) => unsafe.ignoreEmailVisibility(ACCOUNTS, record, true),
      dbExport: (record) => unsafe.dbExport(ITEMS, record),
      dbExportAccount: (record) => unsafe.dbExport(ACCOUNTS, record),
      fieldsData: (record) => unsafe.fieldsData(ITEMS, record),
      fieldsDataAccount: (record) => unsafe.fieldsData(ACCOUNTS, record),
      postScan: (record) => unsafe.postScan(ITEMS, record),
      tokenKey: (record) => unsafe.tokenKey(ACCOUNTS, record),
      setTokenKey: (record, key) => unsafe.setTokenKey(ACCOUNTS, record, key),
      refreshTokenKey: (record) => unsafe.refreshTokenKey(ACCOUNTS, record),
      setRandomPassword: (record) => unsafe.setRandomPassword(ACCOUNTS, record),
      tokens: (record, duration) => ({
        auth: unsafe.newAuthToken(ACCOUNTS, record),
        static: unsafe.newStaticAuthToken(ACCOUNTS, record, 3600e9),
        staticDefault: unsafe.newStaticAuthToken(ACCOUNTS, record, 0),
        staticDuration: unsafe.newStaticAuthToken(ACCOUNTS, record, duration),
        verification: unsafe.newVerificationToken(ACCOUNTS, record),
        passwordReset: unsafe.newPasswordResetToken(ACCOUNTS, record),
        emailChange: unsafe.newEmailChangeToken(ACCOUNTS, record, "new@example.test"),
        file: unsafe.newFileToken(ACCOUNTS, record),
      }),
    };
  }
  return {
    getRaw: (record, name) => record.getRaw(name),
    getRawPassword: (record) => record.getRaw("password"),
    setRaw: (record, name, value) => record.setRaw(name, value),
    hash: (record) => record.getString("password:hash"),
    hide: (record) => record.hide("title", "score"),
    unhide: (record) => record.unhide("internal"),
    unhideAccount: (record) => record.unhide("private_note"),
    withCustomData: (record) => record.withCustomData(true),
    ignoreEmailVisibility: (record) => record.ignoreEmailVisibility(true),
    dbExport: (record) => record.dbExport(app),
    dbExportAccount: (record) => record.dbExport(app),
    fieldsData: (record) => record.fieldsData(),
    fieldsDataAccount: (record) => record.fieldsData(),
    postScan: (record) => record.postScan(),
    tokenKey: (record) => record.tokenKey(),
    setTokenKey: (record, key) => record.setTokenKey(key),
    refreshTokenKey: (record) => record.refreshTokenKey(),
    setRandomPassword: (record) => record.setRandomPassword(),
    tokens: (record, duration) => ({
      auth: record.newAuthToken(),
      static: record.newStaticAuthToken(3600e9),
      staticDefault: record.newStaticAuthToken(0),
      staticDuration: record.newStaticAuthToken(duration),
      verification: record.newVerificationToken(),
      passwordReset: record.newPasswordResetToken(),
      emailChange: record.newEmailChangeToken("new@example.test"),
      file: record.newFileToken(),
    }),
  };
}

const TYPES: { readonly [name: string]: string } = { static: "auth", staticDefault: "auth", staticDuration: "auth" };
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as { [key: string]: unknown };

/** Every bypass on a Record. Secrets are compared here and never returned. */
export function records(app: App, _name: string, side: Side, outcome: string, tag: string) {
  fill(app, tag, "records");
  const seen: { [name: string]: unknown } = {};
  mark(app, "start");
  const error = within(app, outcome, (own) => {
    const use = bypassesOf(own, side);
    const item = own.findRecordById("items", idOf("one", tag));
    item.set("internal", "inside");
    item.set("meta", { n: 1 });
    item.set("marks", ["a", "c"]);
    item.set("extra", "custom");
    seen.raw = (["title", "meta", "marks"] as const).map((name) => [typeof use.getRaw(item, name), JSON.stringify(use.getRaw(item, name))]);
    use.setRaw(item, "title", 5);
    use.setRaw(item, "score", "text");
    seen.setRaw = [typeof item.getRaw("title"), item.getString("title"), item.getRaw("score"), item.getFloat("score")];
    item.set("title", "changed");
    item.set("score", 4);
    const { title, score, internal, marks } = json(use.dbExport(item));
    seen.dbExport = { title, score, internal, marks };
    seen.fieldsData = json(use.fieldsData(item));
    const original = item.original().getString("title");
    use.postScan(item);
    item.ignoreUnchangedFields(true);
    seen.postScan = [original, item.original().getString("title"), Object.keys(use.dbExport(item))];
    seen.postScanNew = errorOf(() => use.postScan(new Record(own.findCachedCollectionByNameOrId("items"))));
    const visible = (record: Row) => ["title", "score", "internal", "extra", "email", "private_note"].filter((name) => name in json(record));
    const shown = [visible(item)];
    const same = [use.unhide(item) === item, use.withCustomData(item) === item];
    shown.push(visible(item));
    same.push(use.hide(item) === item);
    shown.push(visible(item));
    const ann = own.findRecordById("accounts", idOf("ann", tag));
    shown.push(visible(ann));
    same.push(use.ignoreEmailVisibility(ann) === ann, use.unhideAccount(ann) === ann);
    shown.push(visible(ann));
    seen.visibility = { shown, same, fresh: visible(own.findRecordById("accounts", ann.id)) };

    const hash = use.hash(ann);
    const exported = use.dbExportAccount(ann);
    seen.secrets = {
      hash: hash === ann.getString("password:hash") && hash.length === 60,
      raw: (use.getRawPassword(ann) as { hash: string }).hash === hash,
      exported: exported.password === hash && exported.tokenKey === ann.tokenKey(),
      tokenKey: use.tokenKey(ann) === ann.getString("tokenKey") && ann.tokenKey().length === 50,
    };
    ann.set("private_note", "noted");
    const { tokenKey, ...fields } = json(use.fieldsDataAccount(ann));
    seen.fieldsDataAccount = { ...fields, tokenKey: tokenKey === ann.tokenKey() };
    const tokens = use.tokens(ann, own.findCachedCollectionByNameOrId("accounts").authToken.durationTime());
    seen.tokens = Object.fromEntries(Object.keys(tokens).map((name) => [name, claims(own, tokens[name] as string, TYPES[name] ?? name, tag)]));
    const token = tokens.auth as string;
    const accepted = () => errorOf(() => own.findAuthRecordByToken(token)) === "";
    const before = ann.tokenKey();
    use.refreshTokenKey(ann);
    const refreshed = ann.tokenKey();
    const keys = [accepted(), refreshed !== before && refreshed.length === 50];
    own.save(ann);
    keys.push(accepted());
    use.setTokenKey(ann, "k".repeat(40));
    own.save(ann);
    keys.push(own.findRecordById("accounts", ann.id).tokenKey() === "k".repeat(40));
    const password = use.setRandomPassword(ann);
    own.save(ann);
    const stored = own.findRecordById("accounts", ann.id);
    keys.push(password.length === 30, stored.validatePassword(password), !stored.validatePassword("pb-query-test"), stored.tokenKey() !== "k".repeat(40));
    seen.keys = keys;
    seen.base = errorOf(() => (side === "native" ? item.newAuthToken() : createUnsafeRecords(own).newAuthToken(NO_AUTH, item)));
  });
  mark(app, "done");
  return { error, seen };
}

/** The native members pb-query leaves to the caller's app, after creating every factory from it or without them. */
export function members(app: App, _name: string, side: Side, outcome: string, tag: string) {
  fill(app, tag, "members");
  app.store().set("ju_events", "");
  const seen: unknown[] = [];
  mark(app, "start");
  const error = within(app, outcome, (own) => {
    if (side === "pbq") {
      createUnsafeRecords(own);
      createContext(own);
      createCollections(own);
      createAuthRecords(own);
      createRecordSql(own);
    }
    const record = invalid(own);
    own.saveNoValidateWithContext(new Context(), record);
    seen.push(record.isNew(), own.findRecordById("items", record.id).getString("slug"), String(own.store().get("ju_events")));
    own.store().set("ju_events", "");
    const silent = own.unsafeWithoutHooks();
    const found = silent.findRecordById("labels", idOf("red", tag));
    found.set("title", "silent");
    if (side === "pbq") createRecords(silent).save(LABELS, found);
    else silent.save(found);
    silent.delete(silent.findRecordById("groups", idOf("team", tag)));
    seen.push(own.findRecordById("labels", found.id).getString("title"), own.findAllRecords("groups").length, silent.isTransactional() === own.isTransactional(), String(own.store().get("ju_events")));
  });
  mark(app, "done");
  return { error, seen };
}

/** A hidden field, the password and the token key, each read by name in every way; no message may hold the key. */
export function secrets(app: App, _name: string, _side: Side, _outcome: string, tag: string) {
  fill(app, tag, "secrets");
  const [item, ann] = [idOf("one", tag), idOf("ann", tag)];
  const record = app.findRecordById("accounts", ann);
  record.set("private_note", "noted");
  app.save(record);
  const key = record.tokenKey();
  const records = createRecords(app);
  const read = (name: "private_note" | "password" | "tokenKey") => {
    const field = ACCOUNTS[name] as typeof ACCOUNTS.private_note;
    const ways: { readonly [way: string]: () => unknown } = {
      getField: () => getField(record, field),
      select: () => records.select(field).from(ACCOUNTS).where(ACCOUNTS.id.eq(ann)).fetchOne().private_note,
      expand: () => records.select(ITEMS.id).from(ITEMS).where(ITEMS.id.eq(item)).expand(ITEMS.owner, { select: [field] }).fetchOne().expand?.owner?.private_note,
      findById: () => records.select(field).findById(ACCOUNTS, ann).private_note,
      findByIds: () => records.select(field).findByIds(ACCOUNTS, [ann])[0]?.private_note,
    };
    return Object.fromEntries(
      Object.keys(ways).map((way) => {
        let value: unknown;
        const error = errorOf(() => (value = ways[way]?.()));
        return [way, error.includes(key) ? "the message holds the key" : error || (value === key ? "the key was read" : value)];
      }),
    );
  };
  return { hidden: read("private_note"), password: read("password"), tokenKey: read("tokenKey") };
}

/** What pb-query refuses, with the calls that reached the app. */
export function refusals(app: App, _name: string, _side: Side, _outcome: string, tag: string) {
  fill(app, tag, "refusals");
  const { watched, calls } = watch(app);
  const unsafe = createUnsafeRecords(watched);
  const item = app.findRecordById("items", idOf("one", tag));
  const plain = { id: item.id } as never;
  const attempts: { readonly [name: string]: () => unknown } = {
    "truncate-view": () => unsafe.truncate(ITEM_STATS as never),
    "save-view": () => unsafe.saveNoValidate(ITEM_STATS as never, item),
    "save-plain": () => unsafe.saveNoValidate(ITEMS, plain),
    "save-collection": () => unsafe.saveNoValidate(LABELS, item),
    "fields-plain": () => unsafe.fieldsData(ITEMS, plain),
    "fields-collection": () => unsafe.fieldsData(ACCOUNTS, item),
    "raw-plain": () => unsafe.getRaw(ITEMS, plain, ITEMS.title),
    "unhide-foreign": () => unsafe.unhide(ITEMS, item, ACCOUNTS.private_note as never),
    "token-base": () => unsafe.newAuthToken(ITEMS as never, item),
    "key-base": () => unsafe.tokenKey(ITEMS as never, item),
    "token-collection": () => unsafe.newAuthToken(ACCOUNTS, item),
  };
  const errors = Object.fromEntries(Object.keys(attempts).map((name) => [name, errorOf(attempts[name] as () => unknown)]));
  return { errors, calls };
}
