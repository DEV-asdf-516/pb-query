import { describe, expectTypeOf, it } from "vitest";
import { collection, f, table } from "../src/index.js";
import { createContext, createDbx, createRecords, createSchemaSql, type JsvmApp, type JsvmDb, type JsvmWritableRecord, type NativeRecord } from "../src/jsvm.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const STATS = collection("stats", "view", { id: f.text({ required: true }) });
const TOTALS = table("totals", { total: f.number() });

/** The members of the native app that pb-query leaves to the caller, with their native signatures. */
interface NativeModel {
  tableName(): string;
}
interface NativeApp extends JsvmApp {
  concurrentDB(): JsvmDb;
  nonconcurrentDB(): JsvmDb;
  modelQuery(model: NativeModel): { all(rows: unknown): void };
  txInfo(): { onComplete(fn: (error: Error) => void): void };
  saveWithContext(context: object, model: NativeModel): void;
  deleteWithContext(context: object, model: NativeModel): void;
  validateWithContext(context: object, model: NativeModel): void;
}

// Type-only: the checks are never executed.
describe("types of the native write path", () => {
  it("build takes create data and gives a typed native Record", () => {
    const check = (app: JsvmApp) => {
      const records = createRecords(app);
      const post = records.build(POSTS, { title: "t", "score+": 1 });
      expectTypeOf(post).toEqualTypeOf<NativeRecord<typeof POSTS>>();
      expectTypeOf(records.build(MEMBERS, { nickname: "n" }).email()).toEqualTypeOf<string>();
      // @ts-expect-error: title is required
      records.build(POSTS, {});
      // @ts-expect-error: no such field
      records.build(POSTS, { title: "t", tilte: "x" });
      // @ts-expect-error: score takes a number
      records.build(POSTS, { title: "t", score: "1" });
      // @ts-expect-error: views are read-only
      records.build(STATS, {});
      // @ts-expect-error: an SQL table has no Records
      records.build(TOTALS, { total: 1 });
    };
    void check;
  });

  it("load, validate, save and delete take native Records and return nothing [api:jsvm.App.save] [api:jsvm.App.validate] [api:jsvm.App.delete]", () => {
    const check = (app: JsvmApp, own: JsvmWritableRecord) => {
      const records = createRecords(app);
      const post = records.findById(POSTS, "p");
      expectTypeOf(records.load(POSTS, post, { title: "t", "tags+": "news" })).toEqualTypeOf<void>();
      expectTypeOf(records.validate(POSTS, post)).toEqualTypeOf<void>();
      expectTypeOf(records.save(POSTS, post)).toEqualTypeOf<void>();
      expectTypeOf(records.delete(POSTS, post)).toEqualTypeOf<void>();
      records.save(POSTS, own);
      const partial = records.select(POSTS.id).findById(POSTS, "p");
      // @ts-expect-error: a partial record
      records.load(POSTS, partial, { title: "t" });
      // @ts-expect-error: a partial record
      records.validate(POSTS, partial);
      // @ts-expect-error: a partial record
      records.save(POSTS, partial);
      // @ts-expect-error: a plain record
      records.save(POSTS, records.from(POSTS).fetchOne());
      // @ts-expect-error: an ID would need a read
      records.save(POSTS, "p");
      // @ts-expect-error: not a value of the select
      records.load(POSTS, post, { status: "gone" });
      // @ts-expect-error: views are read-only
      records.save(STATS, records.findById(STATS, "s"));
    };
    void check;
  });

  it("runInTransaction and isTransactional are part of the app type [api:jsvm.App.runInTransaction] [api:jsvm.runInTransaction.commit] [api:jsvm.runInTransaction.nested] [api:jsvm.runInTransaction.rollback] [api:jsvm.App.isTransactional] [api:jsvm.App.db]", () => {
    const check = (app: JsvmApp) => {
      expectTypeOf(app.isTransactional()).toEqualTypeOf<boolean>();
      expectTypeOf(app.db()).toEqualTypeOf<JsvmDb>();
      app.runInTransaction((txApp) => {
        expectTypeOf(txApp).toEqualTypeOf<JsvmApp>();
        createDbx(txApp);
        createSchemaSql(txApp);
        txApp.runInTransaction((inner) => createContext(inner).records.save(POSTS, createRecords(inner).build(POSTS, { title: "t" })));
      });
    };
    void check;
  });

  it("the native members keep their own types on the app of the caller [api:jsvm.App.concurrentDB] [api:jsvm.App.nonconcurrentDB] [api:jsvm.App.modelQuery] [api:jsvm.App.txInfo] [api:jsvm.App.saveWithContext] [api:jsvm.App.deleteWithContext] [api:jsvm.App.validateWithContext]", () => {
    const check = (app: NativeApp, context: object) => {
      createContext(app);
      expectTypeOf(app).toEqualTypeOf<NativeApp>();
      // A Record pb-query gives is a model for them.
      const post = createRecords(app).build(POSTS, { title: "t" });
      app.validateWithContext(context, post);
      app.saveWithContext(context, post);
      app.deleteWithContext(context, post);
      app.modelQuery(post).all([]);
      app.txInfo().onComplete(() => undefined);
      createDbx({ db: () => app.concurrentDB() });
      createDbx({ db: () => app.nonconcurrentDB() });
    };
    void check;
  });
});
