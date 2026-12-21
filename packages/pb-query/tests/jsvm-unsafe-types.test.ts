import { describe, expectTypeOf, it } from "vitest";
import { collection, f, table } from "../src/index.js";
import { path } from "../src/filter.js";
import {
  createRecords, createUnsafeRecords,
  type AuthRecords, type Collections, type Dbx, type JsvmApp, type JsvmContext, type JsvmWritableRecord, type NativeRecord, type RecordSql, type SyncRecords, type UnsafeRecords,
} from "../src/jsvm.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const STATS = collection("stats", "view", { id: f.text({ required: true }) });
const TOTALS = table("totals", { total: f.number() });
type Post = NativeRecord<typeof POSTS>;
type Member = NativeRecord<typeof MEMBERS>;

/** The app as PocketBase declares it, with the members pb-query leaves to the caller. */
interface NativeApp extends JsvmApp {
  saveNoValidate(model: { tableName(): string }): void;
  saveNoValidateWithContext(context: object, model: { tableName(): string }): void;
  unsafeWithoutHooks(): NativeApp;
  truncateCollection(collection: { name: string; isView(): boolean }): void;
}
declare const app: NativeApp;

describe("types of createUnsafeRecords()", () => {
  it("is the only place with the bypasses", () => {
    type Bypass = keyof UnsafeRecords | "saveNoValidateWithContext" | "unsafeWithoutHooks" | "truncateCollection";
    expectTypeOf<Extract<keyof Post | keyof Member, Bypass>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof SyncRecords | keyof JsvmContext | keyof Dbx | keyof RecordSql | keyof AuthRecords | keyof Collections, Bypass>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof JsvmApp, Bypass>>().toEqualTypeOf<never>();
  });

  it("saves and truncates base and auth collections only [api:jsvm.App.saveNoValidate] [api:jsvm.App.truncateCollection]", () => {
    // Type-only: never executed.
    const check = (post: Post, own: JsvmWritableRecord, plain: JsvmApp) => {
      const unsafe = createUnsafeRecords(app);
      createUnsafeRecords(plain);
      expectTypeOf(unsafe.saveNoValidate(POSTS, post)).toEqualTypeOf<void>();
      unsafe.saveNoValidate(MEMBERS, own);
      expectTypeOf(unsafe.truncate(POSTS)).toEqualTypeOf<void>();
      unsafe.truncate(MEMBERS);
      // @ts-expect-error: a view stores no records
      unsafe.truncate(STATS);
      // @ts-expect-error: an SQL table has no Records
      unsafe.truncate(TOTALS);
      // @ts-expect-error: a name is no collection
      unsafe.truncate("posts");
      // @ts-expect-error: a view stores no records
      unsafe.saveNoValidate(STATS, own);
      // @ts-expect-error: a partial record
      unsafe.saveNoValidate(POSTS, createRecords(app).select(POSTS.id).findById(POSTS, "a"));
    };
    void check;
  });

  it("takes raw values and visibility by fields of the collection [api:jsvm.Record.getRaw] [api:jsvm.Record.setRaw] [api:jsvm.Record.dbExport] [api:jsvm.Record.fieldsData] [api:jsvm.Record.postScan] [api:field.password.hash] [api:jsvm.Record.hide] [api:jsvm.Record.unhide] [api:jsvm.Record.ignoreEmailVisibility] [api:jsvm.Record.withCustomData]", () => {
    // Type-only: never executed.
    const check = (post: Post, member: Member) => {
      const unsafe = createUnsafeRecords(app);
      expectTypeOf(unsafe.getRaw(POSTS, post, POSTS.meta)).toEqualTypeOf<unknown>();
      expectTypeOf(unsafe.setRaw(POSTS, post, POSTS.title, 5)).toEqualTypeOf<void>();
      expectTypeOf(unsafe.passwordHash(MEMBERS, member, MEMBERS.password)).toEqualTypeOf<string>();
      expectTypeOf(unsafe.dbExport(POSTS, post).title).toEqualTypeOf<unknown>();
      expectTypeOf(unsafe.postScan(POSTS, post)).toEqualTypeOf<void>();
      const all = unsafe.fieldsData(POSTS, post);
      expectTypeOf([all.id, all.title]).toEqualTypeOf<string[]>();
      expectTypeOf(all.score).toEqualTypeOf<number>();
      expectTypeOf(unsafe.fieldsData(MEMBERS, member).tokenKey).toEqualTypeOf<string>();
      // @ts-expect-error: a base collection has no token key
      void all.tokenKey;
      // @ts-expect-error: the password in the object is empty
      void unsafe.fieldsData(MEMBERS, member).password;
      // @ts-expect-error: a plain object
      unsafe.fieldsData(POSTS, { id: "a" });
      expectTypeOf(unsafe.hide(POSTS, post, POSTS.title, POSTS.score)).toEqualTypeOf<Post>();
      expectTypeOf(unsafe.unhide(MEMBERS, member, MEMBERS.email)).toEqualTypeOf<Member>();
      expectTypeOf(unsafe.ignoreEmailVisibility(MEMBERS, member, true)).toEqualTypeOf<Member>();
      expectTypeOf(unsafe.withCustomData(POSTS, post, true)).toEqualTypeOf<Post>();
      // @ts-expect-error: a field of another collection
      unsafe.getRaw(POSTS, post, MEMBERS.nickname);
      // @ts-expect-error: a field behind a relation
      unsafe.setRaw(POSTS, post, path(POSTS.author, MEMBERS.nickname), "x");
      // @ts-expect-error: a field of another collection
      unsafe.unhide(POSTS, post, POSTS.title, MEMBERS.email);
      // @ts-expect-error: no password field
      unsafe.passwordHash(MEMBERS, member, MEMBERS.nickname);
      // @ts-expect-error: no column of posts
      void unsafe.dbExport(POSTS, post).missing;
      // @ts-expect-error: a base collection has no email visibility
      unsafe.ignoreEmailVisibility(POSTS, post, true);
    };
    void check;
  });

  it("limits keys, passwords and tokens to auth collections [api:jsvm.Record.tokenKey] [api:jsvm.Record.setTokenKey] [api:jsvm.Record.refreshTokenKey] [api:jsvm.Record.setRandomPassword] [api:jsvm.Record.newAuthToken] [api:jsvm.Record.newStaticAuthToken] [api:jsvm.Record.newVerificationToken] [api:jsvm.Record.newPasswordResetToken] [api:jsvm.Record.newEmailChangeToken] [api:jsvm.Record.newFileToken]", () => {
    // Type-only: never executed.
    const check = (post: Post, member: Member, duration: { nanoseconds(): number }) => {
      const unsafe = createUnsafeRecords(app);
      expectTypeOf([unsafe.tokenKey(MEMBERS, member), unsafe.setRandomPassword(MEMBERS, member)]).toEqualTypeOf<string[]>();
      expectTypeOf([unsafe.setTokenKey(MEMBERS, member, "key"), unsafe.refreshTokenKey(MEMBERS, member)]).toEqualTypeOf<void[]>();
      expectTypeOf([
        unsafe.newAuthToken(MEMBERS, member),
        unsafe.newStaticAuthToken(MEMBERS, member, 1e9),
        unsafe.newStaticAuthToken(MEMBERS, member, duration),
        unsafe.newVerificationToken(MEMBERS, member),
        unsafe.newPasswordResetToken(MEMBERS, member),
        unsafe.newEmailChangeToken(MEMBERS, member, "new@x.test"),
        unsafe.newFileToken(MEMBERS, member),
      ]).toEqualTypeOf<string[]>();
      // @ts-expect-error: a base collection
      unsafe.tokenKey(POSTS, post);
      // @ts-expect-error: a base collection
      unsafe.setTokenKey(POSTS, post, "key");
      // @ts-expect-error: a base collection
      unsafe.refreshTokenKey(POSTS, post);
      // @ts-expect-error: a base collection
      unsafe.setRandomPassword(POSTS, post);
      // @ts-expect-error: a base collection
      unsafe.newAuthToken(POSTS, post);
      // @ts-expect-error: a base collection
      unsafe.newStaticAuthToken(POSTS, post, 1);
      // @ts-expect-error: a base collection
      unsafe.newVerificationToken(POSTS, post);
      // @ts-expect-error: a base collection
      unsafe.newPasswordResetToken(POSTS, post);
      // @ts-expect-error: a base collection
      unsafe.newEmailChangeToken(POSTS, post, "new@x.test");
      // @ts-expect-error: a base collection
      unsafe.newFileToken(POSTS, post);
    };
    void check;
  });

  it("the native members keep their own types on the app of the caller [api:jsvm.App.saveNoValidateWithContext] [api:jsvm.App.unsafeWithoutHooks]", () => {
    // Type-only: never executed.
    const check = (post: Post) => {
      expectTypeOf(app.unsafeWithoutHooks()).toEqualTypeOf<NativeApp>();
      expectTypeOf(app.saveNoValidateWithContext({}, post)).toEqualTypeOf<void>();
      createRecords(app.unsafeWithoutHooks()).save(POSTS, post);
      // @ts-expect-error: createUnsafeRecords() leaves it to the app
      void createUnsafeRecords(app).unsafeWithoutHooks;
    };
    void check;
  });
});
