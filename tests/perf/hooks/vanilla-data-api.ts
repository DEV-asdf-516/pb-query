// Hand-written PocketBase calls of the data-* fixtures (finders, related data, live metadata, filters, writes and bypasses), and
// what both sides of a fixture share: its data, its reset and the values it runs with. The calls, their order and the filter text
// are those a hook without pb-query would hold for the same work.
import {
  EVENT_TIME,
  deletedEventId,
  createdItemId,
  itemId,
  itemIds,
  itemNumber,
  ownerId,
  ownerNumber,
  recordResets,
  resets,
  wideItem,
  widePatch,
  writtenRecord,
  type Ctx,
  type Fixture,
  type Fixtures,
  type RawDb,
} from "./shared.js";

type Values = Record<string, unknown>;

export interface DataRecord {
  collection(): { id: string; name: string };
  set(name: string, value: unknown): void;
  load(data: Values): void;
  isNew(): boolean;
  ignoreUnchangedFields(state: boolean): unknown;
  postScan(): void;
  get(name: string): unknown;
  getRaw(name: string): unknown;
  getString(name: string): string;
  getFloat(name: string): number;
  getBool(name: string): boolean;
  getStringSlice(name: string): ArrayLike<string>;
  expandedOne(name: string): DataRecord | null;
  expandedAll(name: string): ArrayLike<DataRecord>;
  fieldsData(): unknown;
  hide(...names: string[]): unknown;
  newAuthToken(): string;
}

interface FinderQuery {
  select(...columns: string[]): FinderQuery;
  andWhere(expression: unknown): FinderQuery;
  andOrderBy(...columns: string[]): FinderQuery;
  limit(count: number): FinderQuery;
}
type FinderFilter = (query: FinderQuery) => void;

interface LiveField {
  type(): string;
}
interface LiveCollection {
  id: string;
  name: string;
  type: string;
  system: boolean;
  fields: ArrayLike<LiveField>;
  listRule: unknown;
  viewRule: unknown;
  createRule: unknown;
  updateRule: unknown;
  deleteRule: unknown;
}

interface App {
  db(): RawDb;
  findCachedCollectionByNameOrId(name: string): LiveCollection;
  findRecordById(collection: string, id: string, ...filters: FinderFilter[]): DataRecord;
  findRecordsByIds(collection: string, ids: string[], ...filters: FinderFilter[]): ArrayLike<DataRecord>;
  findAllRecords(collection: string, ...expressions: unknown[]): ArrayLike<DataRecord>;
  findFirstRecordByData(collection: string, field: string, value: unknown): DataRecord;
  findFirstRecordByFilter(collection: string, filter: string, params: Values): DataRecord;
  findRecordsByFilter(collection: string, filter: string, sort: string, limit: number, offset: number, params: Values): ArrayLike<DataRecord>;
  countRecords(collection: string, ...expressions: unknown[]): number;
  findRecordByViewFile(view: string, field: string, filename: string): DataRecord;
  findAuthRecordByEmail(collection: string, email: string): DataRecord;
  findAuthRecordByToken(token: string, ...types: string[]): DataRecord;
  expandRecord(record: DataRecord, paths: string[], fetch: null): object;
  expandRecords(records: ArrayLike<DataRecord>, paths: string[], fetch: null): object;
  canAccessRecord(record: DataRecord, info: object, rule: unknown): boolean;
  isTransactional(): boolean;
  validate(record: DataRecord): void;
  save(model: unknown): void;
  saveNoValidate(record: DataRecord): void;
  delete(record: DataRecord): void;
  truncateCollection(collection: LiveCollection): void;
  findAllExternalAuthsByRecord(record: DataRecord): ArrayLike<DataRecord>;
  findAllMFAsByRecord(record: DataRecord): ArrayLike<DataRecord>;
  findAllOTPsByRecord(record: DataRecord): ArrayLike<DataRecord>;
  findAllAuthOriginsByRecord(record: DataRecord): ArrayLike<DataRecord>;
  findAllExternalAuthsByCollection(collection: LiveCollection): ArrayLike<DataRecord>;
  findAllMFAsByCollection(collection: LiveCollection): ArrayLike<DataRecord>;
  findAllOTPsByCollection(collection: LiveCollection): ArrayLike<DataRecord>;
  findAllAuthOriginsByCollection(collection: LiveCollection): ArrayLike<DataRecord>;
  findFirstExternalAuthByExpr(expression: unknown): DataRecord;
  findMFAById(id: string): DataRecord;
  findOTPById(id: string): DataRecord;
  findAuthOriginById(id: string): DataRecord;
  findAuthOriginByRecordAndFingerprint(record: DataRecord, fingerprint: string): DataRecord;
  deleteAllExternalAuthsByRecord(record: DataRecord): void;
  deleteAllMFAsByRecord(record: DataRecord): void;
  deleteAllOTPsByRecord(record: DataRecord): void;
  deleteAllAuthOriginsByRecord(record: DataRecord): void;
  deleteExpiredMFAs(): void;
  deleteExpiredOTPs(): void;
}

declare const $dbx: { exp(sql: string, params?: Values): unknown };
declare const Record: new (collection: unknown) => DataRecord;
declare const Collection: new (data: Values) => { id: string };
declare const RequestInfo: new (data: Values) => { readonly context: string; readonly method: string; hasSuperuserAuth(): boolean };

const app = (ctx: Ctx) => ctx.app as App;
const exec = (ctx: Ctx, sql: string, params: Values = {}) => void app(ctx).db().newQuery(sql).bind(params).execute();

/** The superuser the test server creates; _superusers is the auth collection of these fixtures. */
export const EMAIL = "superuser@pb-query.test";
export const COVER = "cover.txt";
export const LINKED_IDS = { mfa: "mfa000000000000", otp: "otp000000000000", origin: "origin000000000", external: "external0000000" };
export const FINGERPRINT = "print";

export const itemOf = (ctx: Ctx, i: number) => itemId(itemNumber(ctx.scale, i));
export const codeOf = (ctx: Ctx, i: number) => `C${("0000000" + itemNumber(ctx.scale, i)).slice(-7)}`;
export const ownerOf = (ctx: Ctx, i: number) => ownerId(ownerNumber(ctx.scale, i));
export const guestInfo = () => new RequestInfo({ context: "default", method: "GET", query: {}, headers: {}, body: {} });
export const modified = { "score+": 1.5, "tags+": "c" as const };

/** pf_files with one row and the view pf_file_views over it, which the perf schema has no file field for. */
function ensureFiles(ctx: Ctx): void {
  try {
    app(ctx).findCachedCollectionByNameOrId("pf_file_views");
    return;
  } catch {
    // The first fixture that needs them creates them.
  }
  app(ctx).save(new Collection({ type: "base", name: "pf_files", fields: [{ name: "title", type: "text" }, { name: "cover", type: "file", maxSelect: 1, maxSize: 1000 }] }));
  addFile(ctx);
  app(ctx).save(new Collection({ type: "view", name: "pf_file_views", viewQuery: "SELECT id, cover FROM pf_files" }));
}
const addFile = (ctx: Ctx) => exec(ctx, "INSERT OR IGNORE INTO pf_files (id, title, cover) VALUES ('file00000000000', 'file', {:cover})", { cover: COVER });

/** One external auth, MFA, OTP and auth origin of the superuser, whom it returns. */
function linkSuperuser(ctx: Ctx): DataRecord {
  const superuser = app(ctx).findAuthRecordByEmail("_superusers", EMAIL);
  const link = { collection: superuser.collection().id, record: superuser.getString("id"), t: EVENT_TIME };
  const add = (table: string, id: string, columns: Values) => {
    const names = Object.keys(columns);
    exec(
      ctx,
      `INSERT OR IGNORE INTO ${table} (id, collectionRef, recordRef, created, updated, ${names.join(", ")}) VALUES ({:id}, {:collection}, {:record}, {:t}, {:t}, ${names.map((name) => `{:${name}}`).join(", ")})`,
      { ...link, id, ...columns },
    );
  };
  add("_externalAuths", LINKED_IDS.external, { provider: "oidc", providerId: "p1" });
  add("_mfas", LINKED_IDS.mfa, { method: "password" });
  add("_otps", LINKED_IDS.otp, { password: "none", sentTo: EMAIL });
  add("_authOrigins", LINKED_IDS.origin, { fingerprint: FINGERPRINT });
  // The sign-in of the test server left one of its own.
  exec(ctx, "DELETE FROM _authOrigins WHERE recordRef = {:record} AND id <> {:id}", { record: link.record, id: LINKED_IDS.origin });
  return superuser;
}

/** The Records of operations [from, to), loaded outside the timed interval. */
const loading =
  (collection: string, idOf: (ctx: Ctx, i: number) => string, before?: (ctx: Ctx, from: number, to: number) => void): NonNullable<Fixture["prepare"]> =>
  (ctx, from, to) => {
    before?.(ctx, from, to);
    const loaded: DataRecord[] = [];
    for (let i = from; i < to; i++) loaded.push(app(ctx).findRecordById(collection, idOf(ctx, i)));
    return { from, loaded };
  };
export const loadedAt = (state: unknown, i: number): DataRecord => {
  const { from, loaded } = state as { from: number; loaded: DataRecord[] };
  return loaded[i - from] as DataRecord;
};

const changedItem = { reset: recordResets.wide.updated, verify: (ctx: Ctx, i: number) => writtenRecord(ctx, "pf_items", itemOf(ctx, i)) };
const eventsLeft: NonNullable<Fixture["verify"]> = (ctx, i) => app(ctx).countRecords("pf_events", $dbx.exp("id = {:id}", { id: deletedEventId(i) }));
/** tags+ and score+ change columns the wide reset leaves out. */
const modifiedItem: NonNullable<Fixture["reset"]> = (ctx, from, to) => {
  recordResets.wide.updated(ctx, from, to);
  for (let i = from; i < to; i++) exec(ctx, "UPDATE pf_items SET score = ((CAST(substr(id, 2) AS INTEGER) * 37) % 1000) / 10.0 WHERE id = {:id}", { id: itemOf(ctx, i) });
};
const linked = { prepare: linkSuperuser };

/** What surrounds run() of a data-* fixture; both sides use it. */
const SETUPS: Record<string, Omit<Fixture, "run">> = {
  "data-find-view-file": { prepare: ensureFiles },
  "data-find-token": { prepare: (ctx) => app(ctx).findAuthRecordByEmail("_superusers", EMAIL).newAuthToken() },
  "data-build-save": { reset: recordResets.wide.created, verify: (ctx, i) => writtenRecord(ctx, "pf_items", createdItemId(i)) },
  "data-load-save": { prepare: loading("pf_items", itemOf), ...changedItem },
  "data-modifiers": { reset: modifiedItem, verify: changedItem.verify },
  "data-delete-id": { prepare: resets.prepareDeletes, reset: resets.deletedEvents, verify: eventsLeft },
  "data-delete-record": { prepare: loading("pf_events", (_, i) => deletedEventId(i), resets.prepareDeletes), reset: resets.deletedEvents, verify: eventsLeft },
  "data-unsafe-save": { prepare: loading("pf_items", itemOf), ...changedItem },
  "data-truncate": { prepare: ensureFiles, reset: addFile, verify: (ctx) => app(ctx).countRecords("pf_files") },
  "data-auth-linked-record": linked,
  "data-auth-linked-collection": linked,
  "data-auth-linked-one": linked,
  "data-auth-linked-delete": { ...linked, reset: (ctx) => void linkSuperuser(ctx) },
};

/** Fixtures from the run functions of one side. */
export const withSetups = (runs: Record<string, Fixture["run"]>): Fixtures => Object.fromEntries(Object.keys(runs).map((id) => [id, { ...SETUPS[id], run: runs[id] as Fixture["run"] }]));

const GRAMMAR =
  "score >= {:p0} && score < {:p1} && (status = {:p2} || title ~ {:p3}) && (note != {:p4}) && category != {:p5} && tags:each ?!= {:p6} && owner.tier = {:p7}";
const OPERANDS =
  "code:lower = {:p0} && tags:length > {:p1} && tags:each ?= {:p2} && payload.label != {:p3} && strftime({:p4}, starts) = {:p5} && starts < @now && @collection.pf_owners.id ?= owner";
const RULES = ["listRule", "viewRule", "createRule", "updateRule", "deleteRule"] as const;

/** plain=false returns the native values, plain=true what pb-query returns. */
export function vanillaDataApi(plain: boolean): Fixtures {
  const listed = (records: ArrayLike<DataRecord>): DataRecord[] => {
    const out: DataRecord[] = [];
    for (let r = 0; r < records.length; r++) out.push(records[r] as DataRecord);
    return out;
  };
  const partial = (record: DataRecord) => (plain ? { id: record.getString("id"), title: record.getString("title"), score: record.getFloat("score") } : record);
  const columns: FinderFilter = (query) => void query.select("pf_items.id", "pf_items.title", "pf_items.score");
  const rulesOf = (live: LiveCollection) => Object.fromEntries(RULES.map((name) => [name, live[name] === null ? null : String(live[name])]));
  const setAll = (record: DataRecord, data: Values) => {
    for (const key of Object.keys(data)) record.set(key, data[key]);
  };

  return withSetups({
    "data-find-id": (ctx, i) => app(ctx).findRecordById("pf_items", itemOf(ctx, i)),
    "data-find-id-filter": (ctx, i) =>
      app(ctx).findRecordById(
        "pf_items",
        itemOf(ctx, i),
        (query) => void query.andWhere($dbx.exp("[[pf_items.score]] >= {:a}", { a: 0 })),
        (query) => void query.andWhere($dbx.exp("[[pf_items.rank]] >= {:b}", { b: 0 })).andOrderBy("[[pf_items.title]] ASC"),
      ),
    "data-find-ids-20": (ctx, i) => listed(app(ctx).findRecordsByIds("pf_items", itemIds(ctx.scale, 20, i))),
    "data-find-ids-filter": (ctx, i) =>
      listed(
        app(ctx).findRecordsByIds(
          "pf_items",
          itemIds(ctx.scale, 20, i),
          (query) => void query.andWhere($dbx.exp("[[pf_items.score]] > {:a}", { a: 20 })),
          (query) => void query.andOrderBy("[[pf_items.score]] DESC", "[[pf_items.id]] ASC").limit(5),
        ),
      ),
    "data-find-all": (ctx, i) =>
      listed(app(ctx).findAllRecords("pf_items", $dbx.exp("[[pf_items.owner]] = {:a}", { a: ownerOf(ctx, i + 1) }), $dbx.exp("[[pf_items.active]] = {:b}", { b: true }))),
    "data-find-by-data": (ctx, i) => app(ctx).findFirstRecordByData("pf_items", "code", codeOf(ctx, i)),
    "data-find-first-filter": (ctx, i) => app(ctx).findFirstRecordByFilter("pf_items", "code = {:p0} && score >= {:p1}", { p0: codeOf(ctx, i), p1: 0 }),
    "data-find-filter": (ctx, i) => listed(app(ctx).findRecordsByFilter("pf_items", "score > {:p0}", "-score,id", 20, 20, { p0: i % 50 })),
    "data-find-partial": (ctx, i) => partial(app(ctx).findRecordById("pf_items", itemOf(ctx, i), columns)),
    "data-find-partial-20": (ctx, i) => listed(app(ctx).findRecordsByIds("pf_items", itemIds(ctx.scale, 20, i), columns)).map(partial),
    "data-count": (ctx, i) => app(ctx).countRecords("pf_items", $dbx.exp("[[pf_items.owner]] = {:a}", { a: ownerOf(ctx, i + 1) })),
    "data-find-view-file": (ctx) => app(ctx).findRecordByViewFile("pf_file_views", "cover", COVER),
    "data-find-email": (ctx) => app(ctx).findAuthRecordByEmail("_superusers", EMAIL),
    "data-find-token": (ctx, _, token) => app(ctx).findAuthRecordByToken(token as string, "auth"),
    "data-expand-1": (ctx, i) => {
      const record = app(ctx).findRecordById("pf_items", itemOf(ctx, i));
      const failed = app(ctx).expandRecord(record, ["owner", "pf_events_via_item"], null);
      return [record, Object.keys(failed)];
    },
    "data-expand-20": (ctx, i) => {
      const records = app(ctx).findRecordsByIds("pf_items", itemIds(ctx.scale, 20, i));
      const failed = app(ctx).expandRecords(records, ["owner", "pf_events_via_item"], null);
      return [listed(records), Object.keys(failed)];
    },
    "data-query-expand": (ctx, i) => {
      const records = app(ctx).findRecordsByFilter("pf_items", "score > {:p0}", "-score,id", 20, 0, { p0: i % 50 });
      app(ctx).expandRecords(records, ["owner"], null);
      if (!plain) return records;
      return listed(records).map((record) => {
        const owner = record.expandedOne("owner");
        const expand = owner === null ? {} : { owner: { id: owner.getString("id"), name: owner.getString("name") } };
        return { id: record.getString("id"), title: record.getString("title"), expand };
      });
    },
    "data-dynamic-select": (ctx, i) => {
      const records = app(ctx).findRecordsByFilter("pf_items", "score > {:p0}", "-score,id", 20, 0, { p0: i % 50 });
      return plain ? listed(records).map((record) => ({ title: record.getString("title"), score: record.getFloat("score") })) : records;
    },
    "data-collection-get": (ctx, i) => {
      const record = app(ctx).findRecordById("pf_owners", ownerOf(ctx, i));
      const live = app(ctx).findCachedCollectionByNameOrId("pf_items");
      if (!plain) return [record, live.name];
      const fields: unknown[] = [];
      for (let k = 0; k < live.fields.length; k++) {
        const field = live.fields[k] as LiveField;
        fields.push({ ...(JSON.parse(JSON.stringify(field)) as Values), kind: field.type() });
      }
      return [record, { id: live.id, name: live.name, kind: live.type, system: live.system, fields }];
    },
    "data-collection-rules": (ctx, i) => {
      const record = app(ctx).findRecordById("pf_items", itemOf(ctx, i));
      const rules = rulesOf(app(ctx).findCachedCollectionByNameOrId("pf_items"));
      return [rules, app(ctx).canAccessRecord(record, guestInfo(), rules.viewRule)];
    },
    "data-access-rule": (ctx, i) => app(ctx).canAccessRecord(app(ctx).findRecordById("pf_items", itemOf(ctx, i)), guestInfo(), "active = true && owner.tier >= 0"),
    "data-filter-grammar": (ctx) =>
      listed(app(ctx).findRecordsByFilter("pf_items", GRAMMAR, "-score,title:lower,id", 20, 0, { p0: 10, p1: 90, p2: "live", p3: "Item 1%", p4: "x", p5: "cat1", p6: "c", p7: 2 })),
    "data-filter-operands": (ctx, i) =>
      listed(app(ctx).findRecordsByFilter("pf_items", OPERANDS, "-score,title:lower,id", 20, 0, { p0: codeOf(ctx, 2 * i).toLowerCase(), p1: 0, p2: "b", p3: "none", p4: "%Y", p5: "2026" })),
    "data-fields": (ctx, i) => {
      const record = app(ctx).findRecordById("pf_items", itemOf(ctx, i));
      record.set("score+", 2);
      record.set("note", "set");
      const payload = record.getString("payload");
      const tags = record.getStringSlice("tags");
      return [record.getString("title"), record.getFloat("score"), record.getBool("active"), plain ? Array.from(tags) : tags, payload === "" ? null : JSON.parse(payload), record.getString("starts"), record.getString("note")];
    },
    "data-build-save": (ctx, i) => {
      const record = new Record(app(ctx).findCachedCollectionByNameOrId("pf_items"));
      setAll(record, wideItem(i));
      app(ctx).save(record);
      return record;
    },
    "data-load-save": (ctx, i, state) => {
      const record = loadedAt(state, i);
      record.load(widePatch(i));
      app(ctx).validate(record);
      app(ctx).save(record);
      return record;
    },
    "data-modifiers": (ctx, i) => {
      const record = app(ctx).findRecordById("pf_items", itemOf(ctx, i));
      setAll(record, modified);
      app(ctx).save(record);
    },
    "data-delete-id": (ctx, i) => app(ctx).delete(app(ctx).findRecordById("pf_events", deletedEventId(i))),
    "data-delete-record": (ctx, i, state) => app(ctx).delete(loadedAt(state, i)),
    "data-unsafe-save": (ctx, i, state) => {
      const record = loadedAt(state, i);
      record.set("title", "");
      app(ctx).saveNoValidate(record);
    },
    "data-unsafe-read": (ctx, i) => {
      const record = app(ctx).findRecordById("pf_items", itemOf(ctx, i));
      record.hide("title", "body");
      return [record, record.fieldsData(), record.getRaw("tags")];
    },
    "data-truncate": (ctx) => app(ctx).truncateCollection(app(ctx).findCachedCollectionByNameOrId("pf_files")),
    "data-auth-linked-record": (ctx, _, state) => {
      const superuser = state as DataRecord;
      const native = app(ctx);
      return [native.findAllExternalAuthsByRecord(superuser), native.findAllMFAsByRecord(superuser), native.findAllOTPsByRecord(superuser), native.findAllAuthOriginsByRecord(superuser)].map(listed);
    },
    "data-auth-linked-collection": (ctx) => {
      const native = app(ctx);
      const live = () => native.findCachedCollectionByNameOrId("_superusers");
      return [native.findAllExternalAuthsByCollection(live()), native.findAllMFAsByCollection(live()), native.findAllOTPsByCollection(live()), native.findAllAuthOriginsByCollection(live())].map(listed);
    },
    "data-auth-linked-one": (ctx, _, state) => {
      const native = app(ctx);
      return [
        native.findFirstExternalAuthByExpr($dbx.exp("[[_externalAuths.provider]] = {:a}", { a: "oidc" })),
        native.findMFAById(LINKED_IDS.mfa),
        native.findOTPById(LINKED_IDS.otp),
        native.findAuthOriginById(LINKED_IDS.origin),
        native.findAuthOriginByRecordAndFingerprint(state as DataRecord, FINGERPRINT),
      ];
    },
    "data-auth-linked-delete": (ctx, _, state) => {
      const superuser = state as DataRecord;
      const native = app(ctx);
      native.deleteAllExternalAuthsByRecord(superuser);
      native.deleteAllMFAsByRecord(superuser);
      native.deleteAllOTPsByRecord(superuser);
      native.deleteAllAuthOriginsByRecord(superuser);
      native.deleteExpiredMFAs();
      native.deleteExpiredOTPs();
    },
  });
}
