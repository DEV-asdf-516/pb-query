import { describe, expectTypeOf, it } from "vitest";
import { collection, f } from "../src/index.js";
import { createDbx, createRecords as createJsvmRecords, type JsvmApp, type JsvmDbx } from "../src/jsvm.js";
import { createRecords, type CreateOf, type ReadOf, type SdkClient, type UpdateOf } from "../src/sdk.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./schema-fixture.js";

declare const pb: SdkClient;
declare const app: JsvmApp;
declare const dbx: JsvmDbx;

const POST_STATS = collection("post_stats", "view", { id: f.text({ required: true }), comment_count: f.number() });

const ACCOUNTS = collection("accounts", "auth", {
  id: f.text({ required: true }),
  email: f.email({ required: true }),
  tokenKey: f.text({ required: true, autogenerate: true }),
  password: f.password({ required: true }),
  name: f.text(),
});

describe("write types", () => {
  it("types auth email and tokenKey as optional on reads and never exposes the password", () => {
    expectTypeOf<ReadOf<typeof ACCOUNTS>>().toEqualTypeOf<{ id: string; email?: string; tokenKey?: string; name: string }>();
    const check = () => {
      const item = createRecords(pb).select(ACCOUNTS.id, ACCOUNTS.email).from(ACCOUNTS).fetchFirst();
      expectTypeOf(item).resolves.toEqualTypeOf<{ id: string; email?: string } | null>();
    };
    void check;
  });

  it("makes server-generated required fields optional on create", () => {
    expectTypeOf<CreateOf<typeof ACCOUNTS>>().toEqualTypeOf<{
      email: string;
      password: string;
      id?: string;
      tokenKey?: string;
      name?: string;
    }>();
  });

  it("derives create, update and read payloads from the collection", () => {
    expectTypeOf<CreateOf<typeof MEMBERS>>().toEqualTypeOf<{
      nickname: string;
      id?: string;
      email?: string;
      password?: string;
      level?: number;
    }>();
    expectTypeOf<UpdateOf<typeof POSTS>>().toHaveProperty("title").toEqualTypeOf<string | undefined>();
    expectTypeOf<UpdateOf<typeof POSTS>>().not.toHaveProperty("id");
    expectTypeOf<UpdateOf<typeof POSTS>>().not.toHaveProperty("created");
    expectTypeOf<ReadOf<typeof MEMBERS>>().toEqualTypeOf<{ id: string; email?: string; nickname: string; level: number }>();
    // Type-only: never executed.
    const check = async () => {
      expectTypeOf(await createRecords(pb).create(MEMBERS, { nickname: "a" })).toEqualTypeOf<ReadOf<typeof MEMBERS>>();
      expectTypeOf(createJsvmRecords(app).update(POSTS, "p1", { score: 1 })).toEqualTypeOf<ReadOf<typeof POSTS>>();
      createRecords(pb).update(POSTS, "p1", { cover: "a.png" });
    };
    void check;
  });

  it("rejects invalid Record and SQL writes", () => {
    // Type-only cases: never executed, checked by tsc.
    const invalid = () => {
      // @ts-expect-error required field missing on create
      void createRecords(pb).create(MEMBERS, { level: 1 });
      // @ts-expect-error autodate fields are server-set
      void createRecords(pb).update(POSTS, "p1", { created: "2026-01-01" });
      // @ts-expect-error wrong value type
      void createRecords(pb).update(POSTS, "p1", { score: "1" });
      // @ts-expect-error views are read-only
      void createRecords(pb).delete(POST_STATS, "x");
      // @ts-expect-error SQL-only tables have no Record API
      void createRecords(pb).delete(DAILY_TOTALS, "x");
      // @ts-expect-error JSVM payloads exclude file fields
      createJsvmRecords(app).update(POSTS, "p1", { cover: "a.png" });
      // @ts-expect-error unknown SQL column
      createDbx(app, dbx).insertInto(POSTS).values({ nope: 1 });
      // @ts-expect-error SQL values use storage form: multi columns take JSON text
      createDbx(app, dbx).update(POSTS).set({ tags: ["news"] });
      // @ts-expect-error insert has no where
      createDbx(app, dbx).insertInto(POSTS).values({ title: "t" }).where(POSTS.id.eq("x"));
    };
    void invalid;
  });
});
