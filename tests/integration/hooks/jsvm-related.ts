import { collection, f } from "pb-query";
import { compileRule, eq, path, request, via } from "pb-query/filter";
import {
  createAuthRecords, createRecords,
  type JsvmApp, type JsvmRequestInfo, type JsvmWritableRecord, type NativeAuthOrigin, type NativeExternalAuth, type NativeMFA, type NativeOTP,
} from "pb-query/jsvm";

type Data = { readonly [field: string]: unknown };
interface Row extends JsvmWritableRecord {
  readonly id: string;
  isNew(): boolean;
}
interface Account extends Row {
  newAuthToken(): string;
  newFileToken(): string;
  newVerificationToken(): string;
  newPasswordResetToken(): string;
  newEmailChangeToken(email: string): string;
}
interface Info extends JsvmRequestInfo {
  auth?: Row;
}
interface Live {
  readonly id: string;
  readonly name: string;
  readonly viewRule: string;
  readonly mfa: { durationTime(): { nanoseconds(): number } };
}
type Fetch = (related: { readonly id: string; readonly name: string }, ids: string[]) => ArrayLike<Row>;
type Failed = { readonly [path: string]: { error(): string } };
/** The methods as PocketBase declares them. */
interface App extends JsvmApp {
  findCachedCollectionByNameOrId(name: string): Live;
  findRecordById(collection: string, id: string): Row;
  findRecordsByIds(collection: string, ids: string[]): ArrayLike<Row>;
  findAllRecords(collection: string, ...expressions: unknown[]): ArrayLike<Row>;
  expandRecord(record: JsvmWritableRecord, expands: string[], fetch: Fetch | null): Failed;
  expandRecords(records: ArrayLike<JsvmWritableRecord>, expands: string[], fetch: Fetch | null): Failed;
  canAccessRecord(record: JsvmWritableRecord, info: JsvmRequestInfo, rule: string | null): boolean;
  findAuthRecordByEmail(collection: string, email: string): Account;
  findAuthRecordByToken(token: string, ...types: string[]): Account;
  findAllExternalAuthsByRecord(record: Row): NativeExternalAuth[];
  findAllExternalAuthsByCollection(collection: Live): NativeExternalAuth[];
  findFirstExternalAuthByExpr(expression: unknown): NativeExternalAuth;
  deleteAllExternalAuthsByRecord(record: Row): void;
  findAllMFAsByRecord(record: Row): NativeMFA[];
  findAllMFAsByCollection(collection: Live): NativeMFA[];
  findMFAById(id: string): NativeMFA;
  deleteAllMFAsByRecord(record: Row): void;
  deleteExpiredMFAs(): void;
  findAllOTPsByRecord(record: Row): NativeOTP[];
  findAllOTPsByCollection(collection: Live): NativeOTP[];
  findOTPById(id: string): NativeOTP;
  deleteAllOTPsByRecord(record: Row): void;
  deleteExpiredOTPs(): void;
  findAllAuthOriginsByRecord(record: Row): NativeAuthOrigin[];
  findAllAuthOriginsByCollection(collection: Live): NativeAuthOrigin[];
  findAuthOriginById(id: string): NativeAuthOrigin;
  findAuthOriginByRecordAndFingerprint(record: Row, fingerprint: string): NativeAuthOrigin;
  deleteAllAuthOriginsByRecord(record: Row): void;
  store(): { get(key: string): unknown; set(key: string, value: unknown): void };
}

declare const $dbx: { exp(sql: string, params?: Data): unknown };
declare const Record: new (collection?: unknown) => Row;
declare const RequestInfo: new (init: object) => Info;
declare const Context: new () => object;

const id = (name: string): string => name.padEnd(15, "0");
const ABSENT = id("absent");

const ACCOUNTS = collection("accounts", "auth", { id: f.text({ required: true }), name: f.text(), group: f.relation<{ id: string }, "groups">("groups") });
const GROUPS = collection("groups", "base", { id: f.text({ required: true }), name: f.text({ required: true }) });
/** gone is declared here only, like a field removed since the module was generated. */
const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  active: f.bool(),
  owner: f.relation<{ id: string }, "accounts">("accounts"),
  labels: f.relation<{ id: string }, "labels">("labels", { multi: true }),
  gone: f.relation<{ id: string }, "groups">("groups"),
});
const REMARKS = collection("remarks", "base", { id: f.text({ required: true }), item: f.relation<{ id: string }, "items">("items"), author: f.relation<{ id: string }, "accounts">("accounts") });
const EXTERNAL_AUTHS = collection("_externalAuths", "base", { provider: f.text({ required: true }), providerId: f.text({ required: true }) });
const MFAS = collection("_mfas", "base", { method: f.text({ required: true }) });
const OTPS = collection("_otps", "base", { sentTo: f.text() });
const AUTH_ORIGINS = collection("_authOrigins", "base", { fingerprint: f.text({ required: true }) });
/** A base collection declared as an auth one. */
const NO_AUTH = collection("labels", "auth", { id: f.text({ required: true }) });

const LINKED = ["_externalAuths", "_mfas", "_otps", "_authOrigins"] as const;

function add(app: App, name: string, data: Data): Row {
  const record = new Record(app.findCachedCollectionByNameOrId(name));
  for (const key of Object.keys(data)) record.set(key, data[key]);
  app.save(record);
  return record;
}

/** What every case reads: an item with relations and one whose relations point at no records. */
export function seed(app: App) {
  add(app, "groups", { id: id("team"), name: "team" });
  for (const name of ["ann", "bob"]) add(app, "accounts", { id: id(name), email: `${name}@example.test`, password: "pb-query-test", name, group: name === "ann" ? id("team") : "" });
  add(app, "guarded_accounts", { id: id("gus"), email: "gus@example.test", password: "pb-query-test" });
  for (const title of ["red", "blue"]) add(app, "labels", { id: id(title), title });
  add(app, "items", { id: id("one"), title: "one", state: "live", owner: id("ann"), labels: [id("blue"), id("red")] });
  add(app, "items", { id: id("two"), title: "two", state: "live", active: true });
  app.db().newQuery("UPDATE items SET owner = {:absent}, labels = {:labels} WHERE title = 'two'").bind({ absent: ABSENT, labels: JSON.stringify([ABSENT, id("red")]) }).execute();
  for (const author of ["ann", "bob"]) add(app, "remarks", { id: id(`remark${author}`), item: id("one"), author: id(author), message: "m" });
  return { seeded: true };
}

/** Restores the linked auth data: for Ann and Bob, with one expired MFA and OTP. */
function link(app: App): void {
  for (const name of LINKED) app.db().newQuery(`DELETE FROM ${name}`).execute();
  const { id: collectionRef } = app.findCachedCollectionByNameOrId("accounts");
  const rows: [string, string, string, Data][] = [
    ["_externalAuths", "google", "ann", { provider: "google", providerId: "a1" }],
    ["_externalAuths", "github", "ann", { provider: "github", providerId: "a2" }],
    ["_externalAuths", "gitlab", "bob", { provider: "gitlab", providerId: "b1" }],
    ["_externalAuths", "discord", "bob", { provider: "discord", providerId: "b2" }],
    ["_mfas", "mfaold", "ann", { method: "password" }],
    ["_mfas", "mfanew", "ann", { method: "oauth2" }],
    ["_mfas", "mfabob", "bob", { method: "otp" }],
    ["_otps", "otpold", "ann", { password: "12345678", sentTo: "ann@example.test" }],
    ["_otps", "otpnew", "ann", { password: "12345678", sentTo: "ann@example.test" }],
    ["_otps", "otpbob", "bob", { password: "12345678" }],
    ["_authOrigins", "originold", "ann", { fingerprint: "laptop" }],
    ["_authOrigins", "originnew", "ann", { fingerprint: "phone" }],
    ["_authOrigins", "originbob", "bob", { fingerprint: "laptop" }],
  ];
  const now = Date.now();
  rows.forEach(([name, key, owner, data], i) => {
    add(app, name, { id: id(key), collectionRef, recordRef: id(owner), ...data });
    // Lists are ordered by created. The old MFA and OTP are past every duration.
    const created = key === "mfaold" || key === "otpold" ? "2020-01-01 00:00:00.000Z" : new Date(now - 60_000 + i * 1000).toISOString().replace("T", " ");
    app.db().newQuery(`UPDATE ${name} SET created = {:created} WHERE id = {:id}`).bind({ created, id: id(key) }).execute();
  });
}

interface Fixture {
  readonly one: Row;
  readonly two: Row;
  readonly ann: Row;
  readonly bob: Row;
  readonly tokens: { readonly [type: string]: string };
  readonly infos: readonly Info[];
  readonly viewRule: string;
}
/** The records of one side, read through the unwatched app. The last request is that of the route, sent by a superuser. */
function fixture(app: App, sent: Info): Fixture {
  const ann = app.findRecordById("accounts", id("ann")) as Account;
  const bob = app.findRecordById("accounts", id("bob"));
  const infoOf = (auth?: Row) => {
    const info = new RequestInfo({});
    if (auth !== undefined) info.auth = auth;
    return info;
  };
  const one = app.findRecordById("items", id("one"));
  return {
    one,
    two: app.findRecordById("items", id("two")),
    ann,
    bob,
    tokens: {
      auth: ann.newAuthToken(),
      file: ann.newFileToken(),
      verification: ann.newVerificationToken(),
      passwordReset: ann.newPasswordResetToken(),
      emailChange: ann.newEmailChangeToken("new@example.test"),
    },
    infos: [infoOf(), infoOf(ann), infoOf(bob), infoOf(app.findAllRecords("_superusers")[0]), sent],
    viewRule: (one.collection() as unknown as Live).viewRule,
  };
}

type Run = (app: App, fixture: Fixture) => unknown;
interface Case {
  readonly native: Run;
  readonly pbq: Run;
  /** Deletes linked auth data. */
  readonly writes?: boolean;
}

/** A failed path with its error, without the JavaScript stack a fetch function adds. */
const failures = (failed: Failed) => Object.fromEntries(Object.keys(failed).map((key) => [key, String(failed[key]?.error()).split("\n")[0]]));
const expanded = (failed: Failed, ...records: Row[]) => ({ failed: failures(failed), records });
const noGroups =
  (app: App): Fetch =>
  (related, ids) => {
    if (related.name === "groups") throw new Error("no groups");
    return app.findRecordsByIds(related.id, ids);
  };
/** Gives the red label only, and none of the other relations. */
const onlyRed =
  (app: App): Fetch =>
  (related) =>
    related.name === "labels" ? app.findRecordsByIds("labels", [id("red")]) : [];

const access = (native: (fixture: Fixture) => string | null, pbq: (fixture: Fixture) => Parameters<ReturnType<typeof createRecords>["canAccess"]>[2] = native): Case => ({
  native: (app, own) => own.infos.map((info) => app.canAccessRecord(own.one, info, native(own))),
  pbq: (app, own) => own.infos.map((info) => createRecords(app).canAccess(own.one, info, pbq(own))),
});
const token = (type: string, ...types: ("auth" | "file" | "verification" | "passwordReset" | "emailChange")[]): Case => ({
  native: (app, { tokens }) => app.findAuthRecordByToken(tokens[type] ?? type, ...types),
  pbq: (app, { tokens }) => createRecords(app).findByToken(ACCOUNTS, tokens[type] ?? type, ...types),
});
const owned = eq(ITEMS.owner, request.auth.id);

/** Each native call next to its pb-query form. */
export const CASES: { readonly [name: string]: Case } = {
  "expand-one": {
    native: (app, { one }) => expanded(app.expandRecord(one, ["owner.group", "labels", "remarks_via_item.author"], null), one),
    pbq: (app, { one }) => expanded(createRecords(app).expand(ITEMS, one, [path(ITEMS.owner, ACCOUNTS.group), ITEMS.labels, via(REMARKS.item, REMARKS.author)]), one),
  },
  "expand-many": {
    native: (app, { one, two }) => expanded(app.expandRecords([one, two], ["owner", "labels"], null), one, two),
    pbq: (app, { one, two }) => expanded(createRecords(app).expand(ITEMS, [one, two], [ITEMS.owner, ITEMS.labels]), one, two),
  },
  "expand-missing": {
    native: (app, { two }) => expanded(app.expandRecord(two, ["owner", "labels"], null), two),
    pbq: (app, { two }) => expanded(createRecords(app).expand(ITEMS, two, [ITEMS.owner, ITEMS.labels]), two),
  },
  "expand-failed": {
    native: (app, { one }) => expanded(app.expandRecord(one, ["gone", "owner"], null), one),
    pbq: (app, { one }) => expanded(createRecords(app).expand(ITEMS, one, [ITEMS.gone, ITEMS.owner]), one),
  },
  "expand-nothing": {
    native: (app, { one }) => [app.expandRecord(one, [], null), app.expandRecords([], ["owner"], null)].map(failures),
    pbq: (app, { one }) => [createRecords(app).expand(ITEMS, one, []), createRecords(app).expand(ITEMS, [], [ITEMS.owner])].map(failures),
  },
  "fetch-one": {
    native: (app, { one }) => expanded(app.expandRecord(one, ["labels", "owner"], onlyRed(app)), one),
    pbq: (app, { one }) => expanded(createRecords(app).expand(ITEMS, one, [ITEMS.labels, ITEMS.owner], { fetch: onlyRed(app) }), one),
  },
  "fetch-throws": {
    native: (app, { one, two }) => expanded(app.expandRecords([one, two], ["owner.group", "labels"], noGroups(app)), one, two),
    pbq: (app, { one, two }) => expanded(createRecords(app).expand(ITEMS, [one, two], [path(ITEMS.owner, ACCOUNTS.group), ITEMS.labels], { fetch: noGroups(app) }), one, two),
  },
  "access-null": access(() => null),
  "access-empty": access(() => ""),
  "access-text": access(() => "owner = @request.auth.id"),
  "access-live": access(({ viewRule }) => viewRule),
  "access-condition": access(() => "owner = @request.auth.id", () => owned),
  "access-compiled": access(() => "owner = @request.auth.id", () => compileRule(ITEMS, "view", owned)),
  "access-invalid": access(() => "missing = 1"),
  "email": { native: (app) => app.findAuthRecordByEmail("accounts", "ann@example.test"), pbq: (app) => createRecords(app).findByEmail(ACCOUNTS, "ann@example.test") },
  "email-missing": { native: (app) => app.findAuthRecordByEmail("accounts", "x@example.test"), pbq: (app) => createRecords(app).findByEmail(ACCOUNTS, "x@example.test") },
  "email-base": { native: (app) => app.findAuthRecordByEmail("labels", "ann@example.test"), pbq: (app) => createRecords(app).findByEmail(NO_AUTH, "ann@example.test") },
  "token-auth": token("auth", "auth"),
  "token-file": token("file", "file"),
  "token-verification": token("verification", "verification"),
  "token-passwordReset": token("passwordReset", "passwordReset"),
  "token-emailChange": token("emailChange", "emailChange"),
  "token-any": token("file"),
  "token-type": token("file", "auth", "verification"),
  "token-malformed": token("malformed"),
  "external-record": { native: (app, { ann }) => app.findAllExternalAuthsByRecord(ann), pbq: (app, { ann }) => createAuthRecords(app).findAllExternalAuthsByRecord(ACCOUNTS, ann) },
  "external-collection": {
    native: (app) => app.findAllExternalAuthsByCollection(app.findCachedCollectionByNameOrId("accounts")),
    pbq: (app) => createAuthRecords(app).findAllExternalAuthsByCollection(ACCOUNTS),
  },
  "external-first": {
    native: (app) => app.findFirstExternalAuthByExpr($dbx.exp("[[_externalAuths.provider]] <> {:p}", { p: "discord" })),
    pbq: (app) => createAuthRecords(app).findFirstExternalAuthByExpr(EXTERNAL_AUTHS.provider.ne("discord")),
  },
  "external-missing": {
    native: (app) => app.findFirstExternalAuthByExpr($dbx.exp("[[_externalAuths.provider]] = {:p}", { p: "none" })),
    pbq: (app) => createAuthRecords(app).findFirstExternalAuthByExpr(EXTERNAL_AUTHS.provider.eq("none")),
  },
  "external-delete": { writes: true, native: (app, { ann }) => app.deleteAllExternalAuthsByRecord(ann), pbq: (app, { ann }) => createAuthRecords(app).deleteAllExternalAuthsByRecord(ACCOUNTS, ann) },
  "external-delete-hook": { writes: true, native: (app, { bob }) => app.deleteAllExternalAuthsByRecord(bob), pbq: (app, { bob }) => createAuthRecords(app).deleteAllExternalAuthsByRecord(ACCOUNTS, bob) },
  "mfa-record": { native: (app, { ann }) => app.findAllMFAsByRecord(ann), pbq: (app, { ann }) => createAuthRecords(app).findAllMFAsByRecord(ACCOUNTS, ann) },
  "mfa-collection": { native: (app) => app.findAllMFAsByCollection(app.findCachedCollectionByNameOrId("accounts")), pbq: (app) => createAuthRecords(app).findAllMFAsByCollection(ACCOUNTS) },
  "mfa-id": { native: (app) => app.findMFAById(id("mfabob")), pbq: (app) => createAuthRecords(app).findMFAById(id("mfabob")) },
  "mfa-missing": { native: (app) => app.findMFAById(ABSENT), pbq: (app) => createAuthRecords(app).findMFAById(ABSENT) },
  "mfa-delete": { writes: true, native: (app, { ann }) => app.deleteAllMFAsByRecord(ann), pbq: (app, { ann }) => createAuthRecords(app).deleteAllMFAsByRecord(ACCOUNTS, ann) },
  "mfa-expired": { writes: true, native: (app) => app.deleteExpiredMFAs(), pbq: (app) => createAuthRecords(app).deleteExpiredMFAs() },
  "otp-record": { native: (app, { ann }) => app.findAllOTPsByRecord(ann), pbq: (app, { ann }) => createAuthRecords(app).findAllOTPsByRecord(ACCOUNTS, ann) },
  "otp-collection": { native: (app) => app.findAllOTPsByCollection(app.findCachedCollectionByNameOrId("accounts")), pbq: (app) => createAuthRecords(app).findAllOTPsByCollection(ACCOUNTS) },
  "otp-id": { native: (app) => app.findOTPById(id("otpbob")), pbq: (app) => createAuthRecords(app).findOTPById(id("otpbob")) },
  "otp-missing": { native: (app) => app.findOTPById(ABSENT), pbq: (app) => createAuthRecords(app).findOTPById(ABSENT) },
  "otp-delete": { writes: true, native: (app, { ann }) => app.deleteAllOTPsByRecord(ann), pbq: (app, { ann }) => createAuthRecords(app).deleteAllOTPsByRecord(ACCOUNTS, ann) },
  "otp-expired": { writes: true, native: (app) => app.deleteExpiredOTPs(), pbq: (app) => createAuthRecords(app).deleteExpiredOTPs() },
  "origin-record": { native: (app, { ann }) => app.findAllAuthOriginsByRecord(ann), pbq: (app, { ann }) => createAuthRecords(app).findAllAuthOriginsByRecord(ACCOUNTS, ann) },
  "origin-collection": {
    native: (app) => app.findAllAuthOriginsByCollection(app.findCachedCollectionByNameOrId("accounts")),
    pbq: (app) => createAuthRecords(app).findAllAuthOriginsByCollection(ACCOUNTS),
  },
  "origin-id": { native: (app) => app.findAuthOriginById(id("originbob")), pbq: (app) => createAuthRecords(app).findAuthOriginById(id("originbob")) },
  "origin-missing": { native: (app) => app.findAuthOriginById(ABSENT), pbq: (app) => createAuthRecords(app).findAuthOriginById(ABSENT) },
  "origin-fingerprint": {
    native: (app, { ann }) => app.findAuthOriginByRecordAndFingerprint(ann, "laptop"),
    pbq: (app, { ann }) => createAuthRecords(app).findAuthOriginByRecordAndFingerprint(ACCOUNTS, ann, "laptop"),
  },
  "origin-no-fingerprint": {
    native: (app, { bob }) => app.findAuthOriginByRecordAndFingerprint(bob, "phone"),
    pbq: (app, { bob }) => createAuthRecords(app).findAuthOriginByRecordAndFingerprint(ACCOUNTS, bob, "phone"),
  },
  "origin-delete": { writes: true, native: (app, { ann }) => app.deleteAllAuthOriginsByRecord(ann), pbq: (app, { ann }) => createAuthRecords(app).deleteAllAuthOriginsByRecord(ACCOUNTS, ann) },
};

const WATCHED = [
  "findCachedCollectionByNameOrId", "findRecordById", "findRecordsByIds", "save", "delete", "expandRecord", "expandRecords", "canAccessRecord", "findAuthRecordByEmail", "findAuthRecordByToken",
  "findAllExternalAuthsByRecord", "findAllExternalAuthsByCollection", "findFirstExternalAuthByExpr", "deleteAllExternalAuthsByRecord",
  "findAllMFAsByRecord", "findAllMFAsByCollection", "findMFAById", "deleteAllMFAsByRecord", "deleteExpiredMFAs",
  "findAllOTPsByRecord", "findAllOTPsByCollection", "findOTPById", "deleteAllOTPsByRecord", "deleteExpiredOTPs",
  "findAllAuthOriginsByRecord", "findAllAuthOriginsByCollection", "findAuthOriginById", "findAuthOriginByRecordAndFingerprint", "deleteAllAuthOriginsByRecord",
] as const;

/** Passes every call on to the native app and lists it. */
function watch(app: App) {
  const calls: string[] = [];
  const watched: { [name: string]: unknown } = {};
  for (const name of WATCHED) {
    watched[name] = (...args: never[]) => {
      calls.push(name);
      return (app[name] as (...args: never[]) => unknown)(...args);
    };
  }
  return { watched: watched as unknown as App, calls };
}

/** Plain JSON without the times, which differ between two runs. */
const shown = (value: unknown): unknown =>
  value === undefined ? null : (JSON.parse(JSON.stringify(value), (key, item: unknown) => (key === "created" || key === "updated" ? undefined : item)) as unknown);

/** The IDs that are left in the collections of linked auth data. */
const state = (app: App) => LINKED.map((name) => Array.from(app.findAllRecords(name), (row) => row.id).sort());

export interface Outcome {
  result?: unknown;
  error?: string;
  calls: string[];
  /** The delete hooks that ran, with whether their app was transactional. */
  events: string;
  state: string[][];
}
export interface Sides {
  native: Outcome;
  pbq: Outcome;
}

const mark = (app: App, text: string) => void app.db().newQuery(`SELECT 'jr:${text}'`).execute();

function outcome(app: App, sent: Info, name: string, side: "native" | "pbq"): Outcome {
  const own = CASES[name] as Case;
  const records = fixture(app, sent);
  const { watched, calls } = watch(app);
  app.store().set("jr_events", "");
  const seen: { result?: unknown; error?: string } = {};
  mark(app, `${name}:${side}`);
  try {
    seen.result = own[side](watched, records);
  } catch (error) {
    seen.error = String(error);
  }
  mark(app, `${name}:end`);
  if (seen.error === undefined) seen.result = shown(seen.result);
  const result = { ...seen, calls, events: String(app.store().get("jr_events")), state: state(app) };
  if (own.writes) link(app);
  return result;
}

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

/** Every case on both sides. nested: in a transaction of a transaction. left: the linked data after the rollback. */
export function run(app: App, mode: string, sent: Info): { results: { [name: string]: Sides }; left: string[][] } {
  link(app);
  const results: { [name: string]: Sides } = {};
  const compare = (own: App) => {
    for (const name of Object.keys(CASES)) results[name] = { native: outcome(own, sent, name, "native"), pbq: outcome(own, sent, name, "pbq") };
    createAuthRecords(own).deleteAllMFAsByRecord(ACCOUNTS, own.findRecordById("accounts", id("ann")));
  };
  if (mode === "direct") compare(app);
  else rolledBack(app, (tx) => (mode === "nested" ? tx.runInTransaction((inner) => compare(inner as App)) : compare(tx)));
  mark(app, `done:${mode}`);
  return { results, left: state(app) };
}

type Linked = NativeExternalAuth | NativeMFA | NativeOTP | NativeAuthOrigin;
type Find = Pick<App, "findMFAById" | "findOTPById" | "findAuthOriginById"> & { external(provider: string): NativeExternalAuth };

/** Reads and sets every member of the models one side returns; save stores them and the result is read back. */
function exercise(app: App, find: Find, save: (model: Linked, name: string) => void) {
  const { id: collectionRef, mfa: options } = app.findCachedCollectionByNameOrId("accounts");
  const shared = (model: Linked, other: Linked, name: string) => {
    model.preValidate(new Context(), app);
    const read = [model.id, model.proxyRecord().id, model.collection().name, model.collectionRef() === collectionRef, model.recordRef(), model.created().isZero(), model.updated().string() !== "", model.isNew(), model.tableName(), model.pk() === model.id, model.lastSavedPK() === model.id];
    model.setRecordRef(id("bob"));
    save(model, name);
    const stored = app.findRecordById(name, model.id).getString("recordRef");
    model.setCollectionRef("changed");
    const changed = model.collectionRef();
    model.setProxyRecord(other.proxyRecord());
    const proxied = model.id === other.id;
    model.setProxyRecord(app.findRecordById("items", id("one")));
    let invalid = "";
    try {
      model.preValidate(new Context(), app);
    } catch (error) {
      invalid = String(error);
    }
    return { read, stored, changed, proxied, invalid };
  };
  const external = find.external("google");
  const provider = [external.provider(), external.providerId()];
  external.setProvider("apple");
  external.setProviderId("a9");
  provider.push(external.provider(), external.providerId());
  const mfa = find.findMFAById(id("mfaold"));
  const recent = find.findMFAById(id("mfanew"));
  const expired = [mfa.hasExpired(options.durationTime()), recent.hasExpired(options.durationTime()), recent.hasExpired(1), recent.hasExpired(3.6e12)];
  const method = [mfa.method()];
  mfa.setMethod("otp");
  method.push(mfa.method());
  const otp = find.findOTPById(id("otpold"));
  expired.push(otp.hasExpired(options.durationTime()), find.findOTPById(id("otpnew")).hasExpired(3.6e12));
  const sentTo = [otp.sentTo()];
  otp.setSentTo("new@example.test");
  sentTo.push(otp.sentTo());
  const origin = find.findAuthOriginById(id("originold"));
  const fingerprint = [origin.fingerprint()];
  origin.setFingerprint("tablet");
  fingerprint.push(origin.fingerprint());
  const models = [
    shared(external, find.external("github"), "_externalAuths"),
    shared(mfa, recent, "_mfas"),
    shared(otp, find.findOTPById(id("otpnew")), "_otps"),
    shared(origin, find.findAuthOriginById(id("originnew")), "_authOrigins"),
  ];
  return { provider, expired, method, sentTo, fingerprint, models };
}

/** The members of native models next to those pb-query returns, which records.save() stores too. */
export function models(app: App) {
  const results: { [side: string]: unknown } = {};
  rolledBack(app, (tx) => {
    link(tx);
    const native: Find = {
      external: (provider) => tx.findFirstExternalAuthByExpr($dbx.exp("[[_externalAuths.provider]] = {:provider}", { provider })),
      findMFAById: (own) => tx.findMFAById(own),
      findOTPById: (own) => tx.findOTPById(own),
      findAuthOriginById: (own) => tx.findAuthOriginById(own),
    };
    results.native = exercise(tx, native, (model) => tx.save(model));
    link(tx);
    const auth = createAuthRecords(tx);
    const records = createRecords(tx);
    const declared: { [name: string]: typeof EXTERNAL_AUTHS | typeof MFAS | typeof OTPS | typeof AUTH_ORIGINS } = { _externalAuths: EXTERNAL_AUTHS, _mfas: MFAS, _otps: OTPS, _authOrigins: AUTH_ORIGINS };
    const typed: Find = { ...auth, external: (provider) => auth.findFirstExternalAuthByExpr(EXTERNAL_AUTHS.provider.eq(provider)) };
    results.pbq = exercise(tx, typed, (model, name) => records.save(declared[name] as typeof MFAS, model));
  });
  return results;
}

/** What pb-query refuses, with the calls that reached the app. */
export function refusals(app: App): { [name: string]: { error: string; calls: string[] } } {
  const { watched, calls } = watch(app);
  const records = createRecords(watched);
  const auth = createAuthRecords(watched);
  const item = app.findRecordById("items", id("one"));
  const gus = app.findRecordById("guarded_accounts", id("gus")) as Account;
  const info = new RequestInfo({});
  const plain = { id: id("ann") } as never;
  const attempts: { [name: string]: () => unknown } = {
    "expand-plain": () => records.expand(ITEMS, plain, [ITEMS.owner]),
    "expand-plain-list": () => records.expand(ITEMS, [item, plain], [ITEMS.owner]),
    "expand-collection": () => records.expand(ITEMS, gus, [ITEMS.owner]),
    "access-plain": () => records.canAccess(plain, info, ""),
    "access-empty-record": () => records.canAccess(new Record(), info, "title != ''"),
    "access-foreign": () => records.canAccess(item, info, eq(GROUPS.name, "team")),
    "email-base": () => records.findByEmail(ITEMS as never, "ann@example.test"),
    "token-collection": () => records.findByToken(ACCOUNTS, gus.newAuthToken(), "auth"),
    "mfa-plain": () => auth.findAllMFAsByRecord(ACCOUNTS, plain),
    "mfa-collection": () => auth.findAllMFAsByRecord(ACCOUNTS, gus),
    "external-delete-base": () => auth.deleteAllExternalAuthsByRecord(ITEMS as never, item),
  };
  const seen: { [name: string]: { error: string; calls: string[] } } = {};
  for (const name of Object.keys(attempts)) {
    calls.length = 0;
    let error = "accepted";
    try {
      attempts[name]?.();
    } catch (thrown) {
      error = `${(thrown as Error).name}: ${(thrown as Error).message}`;
    }
    seen[name] = { error, calls: calls.slice() };
  }
  return seen;
}
