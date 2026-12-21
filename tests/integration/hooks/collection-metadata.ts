import { collection, collectionIdOf, f, nameOf, type CollectionKind } from "pb-query";
import { createCollections, createContext, createRecordSql, createRecords, type JsvmApp, type JsvmDbx, type JsvmWritableRecord } from "pb-query/jsvm";

interface NativeCollection {
  readonly id: string;
  readonly name: string;
  readonly created: unknown;
  readonly updated: unknown;
  readonly mfa: { readonly rule: unknown };
  readonly [rule: `${string}Rule`]: unknown;
  viewRule: unknown;
  tableName(): string;
  baseFilesPath(): string;
  isBase(): boolean;
  isAuth(): boolean;
  isView(): boolean;
}
interface NativeExternalAuth {
  providerId(): string;
}
interface NativeApp extends JsvmApp {
  findCollectionByNameOrId(name: string): NativeCollection;
  findAllExternalAuthsByCollection(collection: NativeCollection): ArrayLike<NativeExternalAuth>;
  save(model: JsvmWritableRecord | NativeCollection): void;
  collectionQuery(): { all(rows: ArrayLike<NativeCollection>): void };
  findAllCollections(...types: string[]): ArrayLike<NativeCollection>;
  findCachedCollectionByNameOrId(name: string): NativeCollection;
  findCollectionReferences(collection: NativeCollection): object;
  findCachedCollectionReferences(collection: NativeCollection): object;
  countRecords(collection: string | NativeCollection): number;
}
declare const Record: new (collection: NativeCollection) => JsvmWritableRecord;
declare const Collection: new () => NativeCollection;
declare const arrayOf: (model: NativeCollection) => ArrayLike<NativeCollection>;

const EXTERNAL_AUTHS = collection("_externalAuths", "base", {
  id: f.text({ required: true }),
  collectionRef: f.text({ required: true }),
  recordRef: f.text({ required: true }),
  provider: f.text({ required: true }),
  providerId: f.text({ required: true }),
});

/** Links one external auth to a record of each named auth collection. */
export function setup(app: NativeApp, links: { collection: string; record: string }[]) {
  for (const link of links) {
    const record = new Record(app.findCollectionByNameOrId("_externalAuths"));
    record.set("collectionRef", app.findCollectionByNameOrId(link.collection).id);
    record.set("recordRef", link.record);
    record.set("provider", "google");
    record.set("providerId", `${link.collection}-google`);
    app.save(record);
  }
  return {};
}

/** The external auths of the accounts collection: by the static ID of the generated module and by the native lookup. */
export function externalAuths(app: NativeApp, staticId: string) {
  const ACCOUNTS = collection("accounts", "auth", { id: f.text({ required: true }) }, { id: staticId });
  const found = createRecords(app).from(EXTERNAL_AUTHS).where(EXTERNAL_AUTHS.collectionRef.eq(collectionIdOf(ACCOUNTS))).fetchAll();
  const native = app.findAllExternalAuthsByCollection(app.findCollectionByNameOrId("accounts"));
  return { pbq: found.map((auth) => auth.providerId), native: Array.from(native, (auth) => auth.providerId()) };
}

/** collectionIdOf() of a declaration without an ID, inside PocketBase. */
export function withoutId() {
  const MANUAL = collection("accounts", "auth", { id: f.text({ required: true }) });
  try {
    return { id: collectionIdOf(MANUAL as never) };
  } catch (error) {
    return { error: (error as Error).name };
  }
}

const declare = (name: string, kind: string) => collection(name, kind as CollectionKind, { id: f.text({ required: true }) });
const textOrNull = (value: unknown) => (value === null ? null : String(value));
/** Ends the statement log of a request. */
const mark = (app: NativeApp) => void app.db().newQuery("SELECT 'cm_done'").execute();

/** The live metadata and rules of a collection next to its native rules as text, with the type of every rule value. */
export function live(app: NativeApp, name: string, kind: string) {
  const declared = declare(name, kind);
  app.findCachedCollectionByNameOrId(name);
  app.db().newQuery("SELECT 'cm_start'").execute();
  const collections = createCollections(app);
  const metadata = collections.get(declared);
  const rules: { [rule: string]: unknown } = { ...collections.rules(declared) };
  mark(app);
  const native = app.findCollectionByNameOrId(name);
  const names = Object.keys(rules);
  return {
    metadata,
    rules,
    native: Object.fromEntries(names.map((rule) => [rule, textOrNull(rule === "mfaRule" ? native.mfa.rule : native[rule as "listRule"])])),
    types: Object.fromEntries(names.map((rule) => [rule, rules[rule] === null ? "null" : typeof rules[rule]])),
  };
}

/** Saves a view rule in a transaction that commits or rolls back, and reads it through every app around the save. */
export function changeRule(app: NativeApp, name: string, rule: string, outcome: string) {
  const declared = declare(name, "base");
  const read = (from: NativeApp) => ({ pbq: createCollections(from).rules(declared).viewRule, native: textOrNull(from.findCachedCollectionByNameOrId(name).viewRule) });
  const before = read(app);
  let inside: unknown;
  let error = "";
  try {
    app.runInTransaction((tx) => {
      const txApp = tx as NativeApp;
      const changed = txApp.findCollectionByNameOrId(name);
      changed.viewRule = rule;
      txApp.save(changed);
      inside = { tx: read(txApp), outer: read(app) };
      if (outcome === "rollback") throw new Error("rolled back");
    });
  } catch (e) {
    error = String((e as Error).message);
  }
  return { before, inside, after: read(app), error };
}

/** The error of a missing collection through createCollections and through the native lookup. */
export function missing(app: NativeApp) {
  const errorOf = (run: () => unknown) => {
    try {
      run();
      return null;
    } catch (error) {
      return `${(error as Error).name} ${String(error)}`;
    }
  };
  const collections = createCollections(app);
  const absent = declare("absent", "base");
  return { get: errorOf(() => collections.get(absent)), rules: errorOf(() => collections.rules(absent)), native: errorOf(() => app.findCachedCollectionByNameOrId("absent")) };
}

/** Calls the native collection members of the app, after creating every pb-query adapter from it or without them. */
export function members(app: NativeApp, dbx: JsvmDbx, adapters: string) {
  if (adapters === "with") {
    createCollections(app);
    createContext(app);
    createRecordSql(app, dbx);
  }
  const names = (list: ArrayLike<NativeCollection>) => Array.from(list, (c) => c.name);
  const queried = arrayOf(new Collection());
  app.collectionQuery().all(queried);
  const accounts = app.findCollectionByNameOrId("accounts");
  const describeModel = (c: NativeCollection) => ({
    id: c.id,
    created: String(c.created),
    updated: String(c.updated),
    tableName: c.tableName(),
    baseFilesPath: c.baseFilesPath(),
    kinds: [c.isBase(), c.isAuth(), c.isView()],
  });
  const result = {
    queried: names(queried),
    all: names(app.findAllCollections()),
    views: names(app.findAllCollections("view")),
    found: describeModel(accounts),
    cached: describeModel(app.findCachedCollectionByNameOrId("item_stats")),
    references: [app.findCollectionReferences(accounts), app.findCachedCollectionReferences(accounts)].map((map) => `${typeof map} ${String(map)}`),
  };
  mark(app);
  return result;
}

/** One collection named by name, ID and model to the same native call, next to the adapter's own read. */
export function collectionArgument(app: NativeApp, staticId: string) {
  const SUPERUSERS = collection("_superusers", "auth", { id: f.text({ required: true }) }, { id: staticId });
  return {
    adapter: createRecords(app).from(SUPERUSERS).fetchAll().length,
    name: app.countRecords(nameOf(SUPERUSERS)),
    id: app.countRecords(collectionIdOf(SUPERUSERS)),
    model: app.countRecords(app.findCachedCollectionByNameOrId(nameOf(SUPERUSERS))),
  };
}
