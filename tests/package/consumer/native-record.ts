// REQ-003, REQ-007: read, judge, save and delete one native Record with the application's own app types, without casts.
import { collection, f } from "pb-query";
import { createContext, createRecordSql, dbxExp, prepareDbxExp, type JsvmApp, type JsvmWritableRecord, type NativeRecord } from "pb-query/jsvm";
import { param } from "pb-query/sql";

const NOTICES = collection("notices", "base", { id: f.text({ required: true }), title: f.text({ required: true }), published: f.bool(), views: f.number() });
const USERS = collection("users", "auth", { id: f.text({ required: true }), name: f.text(), blocked: f.bool() });
const STATS = collection("notice_stats", "view", { id: f.text({ required: true }) });

/** The application's types: every Record it declares has the auth members, and its queries take its own expressions. */
interface AppRecord extends JsvmWritableRecord {
  readonly id: string;
  email(): string;
}
interface MailRecord {
  readonly id: string;
  getString(name: string): string;
  email(): string;
}
interface Expression {
  build(db: object, params: object): string;
}
interface SelectQuery {
  andWhere(expression: Expression): SelectQuery;
  orderBy(...columns: string[]): SelectQuery;
  limit(count: number): SelectQuery;
  offset(count: number): SelectQuery;
  all(records: unknown): void;
}
interface App extends JsvmApp {
  recordQuery(collection: string): SelectQuery;
  findRecordById(collection: string, id: string): AppRecord;
}
interface Dbx {
  exp(sql: string, params?: Record<string, unknown>): Expression;
}
declare const arrayOf: (model: AppRecord) => ArrayLike<AppRecord>;
declare const Record: new () => AppRecord;

export function readNotice(app: App, id: string): string | null {
  const notice = createRecordSql(app).from(NOTICES).where(NOTICES.id.eq(id)).fetchFirst();
  if (notice === null || !notice.getBool("published")) return null;
  const saved = createContext(app).records.update(NOTICES, notice, { views: notice.get("views") + 1 }, { returning: "native" });
  return saved.id;
}

const byName = prepareDbxExp(USERS, USERS.name.eq(param.text("name")), "n");

export function renameUser(app: App, dbx: Dbx, name: string): string | null {
  const rows = arrayOf(new Record());
  app
    .recordQuery("users")
    .andWhere(dbxExp(dbx, USERS, USERS.blocked.eq(false), "u"))
    .andWhere(byName.bind(dbx, { name }))
    .limit(1)
    .all(rows);
  const user = rows[0];
  if (user === undefined) return null;
  createContext(app).records.update(USERS, user, { name: "renamed" }, { returning: "none" });
  return user.email();
}

export function deleteUser(app: App): void {
  const user = createRecordSql(app).from(USERS).where(USERS.blocked.eq(true)).fetchOne();
  const mail: MailRecord = user;
  void mail;
  app.runInTransaction((txApp) => createContext(txApp).records.delete(USERS, user));
}

export function refused(app: App, notice: NativeRecord<typeof NOTICES>, stat: NativeRecord<typeof STATS>): void {
  const { records } = createContext(app);
  // @ts-expect-error: a Record of a base collection has no email(), although the app's own Record type has one
  const mail: MailRecord = createRecordSql(app).from(NOTICES).fetchOne();
  void mail;
  // @ts-expect-error: a Record of a base collection has no email()
  notice.email();
  // @ts-expect-error: no such field
  notice.getString("tilte");
  // @ts-expect-error: views is a number
  notice.set("views", "1");
  // @ts-expect-error: a plain record is no native Record
  records.delete(NOTICES, records.from(NOTICES).fetchOne());
  // @ts-expect-error: views are read-only
  records.delete(STATS, stat);
}
