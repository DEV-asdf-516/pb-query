// Hook code typed with PocketBase's own types.d.ts. native-app-types.spec.ts compiles it, with and without strict; nothing runs it.
import { collection, dynamicCollection, f } from "pb-query";
import { via } from "pb-query/filter";
import {
  createAuthRecords,
  createCollections,
  createContext,
  createDbx,
  createRecordSql,
  createRecords,
  createSchemaSql,
  createUnsafeRecords,
  getField,
  setField,
  type JsvmContext,
  type JsvmRecordInput,
  type JsvmRecordsAppInput,
  type JsvmWritableRecordInput,
  type SyncRecords,
} from "pb-query/jsvm";

const USERS = collection("users", "auth", {
  id: f.text({ required: true }),
  name: f.text(),
  note: f.text({ hidden: true }),
  password: f.password({ hidden: true }),
  tokenKey: f.text({ hidden: true }),
});
const POSTS = collection("posts", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  cover: f.file(),
  author: f.relation<{ id: string; name: string }, "users">("users"),
});
const NOTES = dynamicCollection("notes", "base", ["title"]);

export function factories(app: core.App) {
  createDbx(app).select(POSTS.title).from(POSTS).fetch();
  createRecordSql(app).from(POSTS).fetch();
  createSchemaSql(app);
  createCollections(app).rules(POSTS);
  const records: SyncRecords = createRecords(app);
  const context: JsvmContext = createContext(app);
  createAuthRecords(app).deleteExpiredMFAs();
  createUnsafeRecords(app).truncate(POSTS);
  const input: JsvmRecordsAppInput = app;
  app.runInTransaction((txApp) => {
    createContext(txApp).records.create(POSTS, { title: "t" });
    createRecords(txApp).save(POSTS, createRecords(txApp).build(POSTS, { title: "t" }));
    createUnsafeRecords(txApp).truncate(POSTS);
    createAuthRecords(txApp).deleteExpiredOTPs();
  });
  return [records, context, input];
}

export function writes(app: core.App, record: core.Record) {
  const records = createRecords(app);
  records.load(POSTS, record, { title: "t" });
  records.validate(POSTS, record);
  records.save(POSTS, record);
  records.update(POSTS, record, { score: 1 });
  records.update(POSTS, record, { "score+": 1 }, { returning: "native" });
  records.delete(POSTS, record);
  const input: JsvmWritableRecordInput = record;
  return input;
}

export function related(e: core.RecordRequestEvent, record: core.Record) {
  const records = createRecords(e.app);
  const failed = records.expand(POSTS, record, [POSTS.author]);
  records.expand(POSTS, [record], [POSTS.author], { fetch: (relation, ids) => e.app.findRecordsByIds(relation.id, ids) });
  records.expand(USERS, e.app.findRecordsByFilter("users", "", "", 10, 0), [via(POSTS.author)]);
  const seen: boolean = records.canAccess(record, e.requestInfo(), "");
  return [Object.keys(failed), seen];
}

export function accessors(record: core.Record, file: filesystem.File) {
  const input: JsvmRecordInput = record;
  const title: string = getField(record, POSTS.title);
  const note: string = getField(record, USERS.note);
  const unknown: unknown = getField(record, NOTES.title);
  setField(record, POSTS.title, "t");
  setField(record, POSTS.cover, file);
  setField(record, POSTS.score, 1, "add");
  // @ts-expect-error: the score is a number
  setField(record, POSTS.score, "1");
  // @ts-expect-error: a password is not read
  getField(record, USERS.password);
  // @ts-expect-error: the token key is not read
  getField(record, USERS.tokenKey);
  return [input, title, note, unknown];
}

export function signedIn(e: core.RequestEvent) {
  if (!e.auth) return [];
  const auth = createAuthRecords(e.app);
  const unsafe = createUnsafeRecords(e.app);
  auth.deleteAllMFAsByRecord(USERS, e.auth);
  auth.deleteAllOTPsByRecord(USERS, e.auth);
  auth.deleteAllExternalAuthsByRecord(USERS, e.auth);
  auth.deleteAllAuthOriginsByRecord(USERS, e.auth);
  auth.findAuthOriginByRecordAndFingerprint(USERS, e.auth, "print");
  const linked = [auth.findAllMFAsByRecord(USERS, e.auth), auth.findAllOTPsByRecord(USERS, e.auth), auth.findAllExternalAuthsByRecord(USERS, e.auth), auth.findAllAuthOriginsByRecord(USERS, e.auth)];
  unsafe.saveNoValidate(USERS, e.auth);
  unsafe.setRaw(USERS, e.auth, USERS.name, "n");
  unsafe.postScan(USERS, e.auth);
  unsafe.setTokenKey(USERS, e.auth, "key");
  unsafe.refreshTokenKey(USERS, e.auth);
  const same: core.Record[] = [
    unsafe.hide(USERS, e.auth, USERS.name),
    unsafe.unhide(USERS, e.auth, USERS.note),
    unsafe.withCustomData(USERS, e.auth, true),
    unsafe.ignoreEmailVisibility(USERS, e.auth, true),
  ];
  const texts: string[] = [
    unsafe.fieldsData(USERS, e.auth).note,
    unsafe.fieldsData(USERS, e.auth).tokenKey,
    unsafe.passwordHash(USERS, e.auth, USERS.password),
    unsafe.tokenKey(USERS, e.auth),
    unsafe.setRandomPassword(USERS, e.auth),
    unsafe.newAuthToken(USERS, e.auth),
    unsafe.newStaticAuthToken(USERS, e.auth, 0),
    unsafe.newVerificationToken(USERS, e.auth),
    unsafe.newPasswordResetToken(USERS, e.auth),
    unsafe.newEmailChangeToken(USERS, e.auth, "new@example.test"),
    unsafe.newFileToken(USERS, e.auth),
  ];
  return [linked, same, texts, unsafe.getRaw(USERS, e.auth, USERS.name), unsafe.dbExport(USERS, e.auth)];
}

export function refusals(app: core.App, record: core.Record, field: core.Field) {
  // @ts-expect-error: a Record is no app
  createRecords(record);
  // @ts-expect-error: a Record is no app
  createContext(record);
  // @ts-expect-error: no methods of the Record API
  createRecords({ db: () => app.db() });
  // @ts-expect-error: nothing saves
  createRecords({ ...app, save: "no" });
  const records = createRecords(app);
  // @ts-expect-error: a field is no Record
  records.save(POSTS, field);
  // @ts-expect-error: an app is no Record
  records.delete(POSTS, app);
  // @ts-expect-error: a plain object
  records.update(POSTS, { id: "a" }, { title: "t" });
  // @ts-expect-error: the title is a text
  records.update(POSTS, record, { title: 1 });
  // @ts-expect-error: a plain object
  records.canAccess({ id: "a" }, new RequestInfo(), "");
  // @ts-expect-error: a plain object
  createAuthRecords(app).findAllMFAsByRecord(USERS, { id: "a" });
  // @ts-expect-error: a plain object
  createUnsafeRecords(app).fieldsData(POSTS, { id: "a" });
  // @ts-expect-error: a plain object
  getField({ title: "t" }, POSTS.title);
}
