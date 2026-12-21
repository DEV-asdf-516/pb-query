import { describe, expectTypeOf, it } from "vitest";
import { collection, f, table, type AnyRecordCollection } from "../src/index.js";
import { createRecordSql, createRecords, dbxExp, type JsvmApp, type JsvmDbx, type JsvmWritableRecord, type NativeRecord } from "../src/jsvm.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;
declare const dbx: JsvmDbx;

const ACCOUNTS = collection("accounts", "auth", { id: f.text({ required: true }), tokenKey: f.text({ hidden: true }), password: f.password(), blocked: f.bool() });
const STATS = collection("stats", "view", { id: f.text({ required: true }), total: f.number() });
const TOTALS = table("totals", { total: f.number() });

/** A consumer's own Record and query types, as an application declares them for its hooks. */
interface ConsumerRecord {
  readonly id: string;
  getString(name: string): string;
  getBool(name: string): boolean;
  set(name: string, value: unknown): void;
}
interface ConsumerAuthRecord extends ConsumerRecord {
  email(): string;
}
interface ConsumerExpression {
  build(db: object, params: object): string;
}

describe("native Record types", () => {
  it("type the ID, getters and setters by the collection's fields", () => {
    // Type-only: never executed.
    const check = (post: NativeRecord<typeof POSTS>, name: string) => {
      expectTypeOf(post.id).toEqualTypeOf<string>();
      expectTypeOf(post.isNew()).toEqualTypeOf<boolean>();
      expectTypeOf(post.get("title")).toEqualTypeOf<string>();
      expectTypeOf(post.get("score")).toEqualTypeOf<number>();
      expectTypeOf(post.get("published")).toEqualTypeOf<boolean>();
      expectTypeOf(post.get("status")).toEqualTypeOf<"draft" | "review" | "live" | "">();
      expectTypeOf(post.get("tags")).toEqualTypeOf<ArrayLike<"news" | "guide">>();
      expectTypeOf(post.get("editors")).toEqualTypeOf<ArrayLike<string>>();
      expectTypeOf(post.get("publish_at").string()).toEqualTypeOf<string>();
      expectTypeOf(post.get("meta").string()).toEqualTypeOf<string>();
      expectTypeOf(post.get("location")).toEqualTypeOf<{ lon: number; lat: number }>();
      expectTypeOf(post.get("cover")).toEqualTypeOf<unknown>();
      expectTypeOf(post.get(name)).toEqualTypeOf<unknown>();
      expectTypeOf(post.getString("score")).toEqualTypeOf<string>();
      expectTypeOf(post.getBool("published")).toEqualTypeOf<boolean>();
      expectTypeOf(post.getFloat("score")).toEqualTypeOf<number>();
      expectTypeOf(post.getStringSlice("tags")).toEqualTypeOf<string[]>();
      expectTypeOf(post.getString(name)).toEqualTypeOf<string>();
      post.set("title", "t");
      post.set("score", 1);
      post.set("score+", 1);
      post.set("tags", ["news"]);
      post.set("publish_at", post.get("created"));
      post.set(name, 1);

      // @ts-expect-error: no such field
      post.getString("tilte");
      // @ts-expect-error: no such field
      post.get("tilte");
      // @ts-expect-error: title is no bool
      post.getBool("title");
      // @ts-expect-error: title is no number
      post.getFloat("title");
      // @ts-expect-error: score holds no list
      post.getStringSlice("score");
      // @ts-expect-error: no such field
      post.set("tilte", "t");
      // @ts-expect-error: score takes a number
      post.set("score", "1");
      // @ts-expect-error: not a value of the select
      post.set("status", "gone");
      // @ts-expect-error: autodate fields are set by PocketBase
      post.set("created", "2026-01-01");
    };
    void check;
  });

  it("have the auth members for auth collections only, and no secrets", () => {
    // Type-only: never executed.
    const check = (post: NativeRecord<typeof POSTS>, stat: NativeRecord<typeof STATS>) => {
      const account = createRecordSql(app).from(ACCOUNTS).fetchOne();
      expectTypeOf(account).toEqualTypeOf<NativeRecord<typeof ACCOUNTS>>();
      expectTypeOf(account.email()).toEqualTypeOf<string>();
      expectTypeOf(account.verified()).toEqualTypeOf<boolean>();
      expectTypeOf(account.getBool("blocked")).toEqualTypeOf<boolean>();
      account.set("password", "secret-value");
      // @ts-expect-error: a base Record has no email()
      post.email();
      // @ts-expect-error: a base Record has no verified()
      post.verified();
      // @ts-expect-error: a view Record has no email()
      stat.email();
      // @ts-expect-error: the password hash is not read
      account.get("password");
      // @ts-expect-error: the token key is not read
      account.getString("tokenKey");
      // @ts-expect-error: the token key is not read
      account.tokenKey();
      const named = (name: string, hashName: `${string}:hash`) => {
        // @ts-expect-error: a name known at run time could be the token key
        account.getString(name);
        // @ts-expect-error: a name known at run time could be the token key
        account.get(name);
        // @ts-expect-error: a password hash is not read
        account.getString(hashName);
      };
      const either = (name: "blocked" | "tokenKey") => {
        // @ts-expect-error: one of the names is the token key
        account.getString(name);
      };
      const unknownKind = (record: NativeRecord<AnyRecordCollection>, name: string) => {
        // @ts-expect-error: the collection could be an auth collection
        record.getString(name);
      };
      void named;
      void either;
      void unknownKind;
      // @ts-expect-error: tokens are not created here
      account.newAuthToken();
    };
    void check;
  });

  it("fit a consumer's own Record interface by structure", () => {
    // Type-only: never executed.
    const check = (consumerApp: JsvmApp & { findRecordById(collection: string, id: string): JsvmWritableRecord & ConsumerAuthRecord }) => {
      const post = createRecordSql(consumerApp, dbx).from(POSTS).fetchOne();
      const member = createRecordSql(consumerApp, dbx).from(MEMBERS).fetchFirst();
      const base: ConsumerRecord = post;
      const auth: ConsumerAuthRecord | null = member;
      const updated: ConsumerAuthRecord = createRecords(consumerApp).update(MEMBERS, "m", { level: 1 }, { returning: "native" });
      // @ts-expect-error: a Record of a base collection has no email()
      const wrong: ConsumerAuthRecord = post;
      // @ts-expect-error: the app's Record type adds no members to the result
      const widened: ConsumerAuthRecord = createRecords(consumerApp).update(POSTS, "p", { score: 1 }, { returning: "native" });
      void [base, auth, updated, wrong, widened];
      // A Record the consumer read itself stays an input.
      createRecords(consumerApp).update(POSTS, consumerApp.findRecordById("posts", "p"), { score: 1 });
      createRecords(consumerApp).delete(POSTS, consumerApp.findRecordById("posts", "p"));
    };
    void check;
  });

  it("stay usable in functions generic over the collection", () => {
    const first = <C extends typeof POSTS | typeof MEMBERS>(from: C): JsvmWritableRecord | null => createRecordSql(app, dbx).from(from).fetchFirst();
    void first;
  });

  it("let update and delete take native Records and refuse other targets [api:record.shape.unchanged-columns] [api:jsvm.delete.refused-view]", () => {
    // Type-only: never executed.
    const check = (post: NativeRecord<typeof POSTS>, stat: NativeRecord<typeof STATS>) => {
      const records = createRecords(app);
      expectTypeOf(records.update(POSTS, post, { score: 1 }, { returning: "native" })).toEqualTypeOf<NativeRecord<typeof POSTS>>();
      expectTypeOf(records.delete(POSTS, post)).toEqualTypeOf<void>();
      expectTypeOf(records.delete(POSTS, "p1")).toEqualTypeOf<void>();
      const plain = records.from(POSTS).fetchOne();
      const partial = records.select(POSTS.id, POSTS.title).from(POSTS).fetchOne();
      // @ts-expect-error: a plain record
      records.delete(POSTS, plain);
      // @ts-expect-error: a partial record
      records.delete(POSTS, partial);
      // @ts-expect-error: a plain record
      records.update(POSTS, plain, { score: 1 });
      // @ts-expect-error: a partial record
      records.update(POSTS, partial, { score: 1 });
      // @ts-expect-error: a missing record
      records.delete(POSTS, createRecordSql(app).from(POSTS).fetchFirst());
      // @ts-expect-error: views are read-only
      records.delete(STATS, stat);
      // @ts-expect-error: an SQL table has no Records
      records.delete(TOTALS, "t1");
    };
    void check;
  });

  it("pass dbxExp() to a native query without a cast", () => {
    // Type-only: never executed.
    const check = (typed: { exp(sql: string, params?: Record<string, unknown>): ConsumerExpression }, query: { andWhere(e: ConsumerExpression): void }) => {
      query.andWhere(dbxExp(typed, POSTS, POSTS.published.eq(true), "a"));
      query.andWhere(dbxExp(typed, [POSTS, MEMBERS], POSTS.author.eq(MEMBERS.id), "b"));
      expectTypeOf(dbxExp(dbx, POSTS, POSTS.published.eq(true), "a")).toEqualTypeOf<unknown>();
      // @ts-expect-error: the expression of an untyped dbx stays unknown
      query.andWhere(dbxExp(dbx, POSTS, POSTS.published.eq(true), "a"));
      // @ts-expect-error: a condition on another table
      dbxExp(typed, POSTS, MEMBERS.level.gt(1), "a");
    };
    void check;
  });
});
