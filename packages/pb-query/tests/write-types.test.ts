import { describe, expectTypeOf, it } from "vitest";
import { collection, f } from "../src/index.js";
import { createDbx, createRecords as createJsvmRecords, type JsvmApp, type JsvmCreateOf, type JsvmFile, type JsvmUpdateOf, type JsvmReturning, type JsvmWritableRecord, type JsvmWriteOptions, type NativeRecord } from "../src/jsvm.js";
import { createRecords, type CreateOf, type ReadOf, type SdkClient, type UpdateOf } from "../src/sdk.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./schema-fixture.js";

declare const pb: SdkClient;
declare const app: JsvmApp;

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
    expectTypeOf<ReadOf<typeof ACCOUNTS>>().toEqualTypeOf<{ collectionId: string; collectionName: string; id: string; email?: string; tokenKey?: string; name: string }>();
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
      "tokenKey:autogenerate"?: string;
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
      "level+"?: number;
      "level-"?: number;
    }>();
    expectTypeOf<UpdateOf<typeof POSTS>>().toHaveProperty("title").toEqualTypeOf<string | undefined>();
    expectTypeOf<UpdateOf<typeof POSTS>>().toHaveProperty("status").toEqualTypeOf<"draft" | "review" | "live" | "" | undefined>();
    expectTypeOf<ReadOf<typeof POSTS>>().toHaveProperty("status").toEqualTypeOf<"draft" | "review" | "live" | "">();
    expectTypeOf<UpdateOf<typeof POSTS>>().not.toHaveProperty("id");
    expectTypeOf<UpdateOf<typeof POSTS>>().not.toHaveProperty("created");
    expectTypeOf<ReadOf<typeof MEMBERS>>().toEqualTypeOf<{ collectionId: string; collectionName: string; id: string; email?: string; nickname: string; level: number }>();
    // Type-only: never executed.
    const check = async () => {
      expectTypeOf(await createRecords(pb).create(MEMBERS, { nickname: "a" })).toEqualTypeOf<ReadOf<typeof MEMBERS>>();
      expectTypeOf(createJsvmRecords(app).update(POSTS, "p1", { score: 1 })).toEqualTypeOf<ReadOf<typeof POSTS>>();
      createRecords(pb).update(POSTS, "p1", { cover: "a.png" });
    };
    void check;
  });

  it("infers the JSVM write result from the returning option", () => {
    type Post = ReadOf<typeof POSTS>;
    type Native = NativeRecord<typeof POSTS>;
    // Type-only: never executed.
    const check = (loaded: JsvmWritableRecord, mode: JsvmReturning, options: JsvmWriteOptions, optional: { returning?: "native" }, some: "native" | "none", flag: boolean) => {
      const records = createJsvmRecords(app);
      expectTypeOf(records.create(POSTS, { title: "t" })).toEqualTypeOf<Post>();
      expectTypeOf(records.create(POSTS, { title: "t" }, undefined)).toEqualTypeOf<Post>();
      expectTypeOf(records.create(POSTS, { title: "t" }, {})).toEqualTypeOf<Post>();
      expectTypeOf(records.create(POSTS, { title: "t" }, { returning: undefined })).toEqualTypeOf<Post>();
      expectTypeOf(records.create(POSTS, { title: "t" }, { returning: "plain" })).toEqualTypeOf<Post>();
      expectTypeOf(records.create(POSTS, { title: "t" }, { returning: "native" })).toEqualTypeOf<Native>();
      expectTypeOf(records.create(POSTS, { title: "t" }, { returning: "none" })).toEqualTypeOf<void>();
      expectTypeOf(records.update(POSTS, "p1", { score: 1 }, { returning: "plain" })).toEqualTypeOf<Post>();
      expectTypeOf(records.update(POSTS, "p1", { score: 1 }, { returning: "native" })).toEqualTypeOf<Native>();
      expectTypeOf(records.update(POSTS, loaded, { score: 1 }, { returning: "none" })).toEqualTypeOf<void>();

      expectTypeOf(records.create(POSTS, { title: "t" }, { returning: mode })).toEqualTypeOf<Post | Native | void>();
      expectTypeOf(records.create(POSTS, { title: "t" }, options)).toEqualTypeOf<Post | Native | void>();
      expectTypeOf(records.update(POSTS, "p1", { score: 1 }, { returning: some })).toEqualTypeOf<Native | void>();
      expectTypeOf(records.update(POSTS, "p1", { score: 1 }, optional)).toEqualTypeOf<Post | Native>();
      expectTypeOf(records.update(POSTS, "p1", { score: 1 }, flag ? { returning: "none" } : undefined)).toEqualTypeOf<Post | void>();
      expectTypeOf(records.update(POSTS, "p1", { score: 1 }, { returning: flag ? "native" : undefined })).toEqualTypeOf<Post | Native>();
    };
    void check;
  });

  it("rejects invalid JSVM write options", () => {
    // Type-only: never executed.
    const invalid = (text: string, flag: boolean) => {
      const records = createJsvmRecords(app);
      // @ts-expect-error unknown mode
      records.create(POSTS, { title: "t" }, { returning: "record" });
      // @ts-expect-error a string is not known to be a mode
      records.update(POSTS, "p1", { score: 1 }, { returning: text });
      // @ts-expect-error unknown option
      records.create(POSTS, { title: "t" }, { returnin: "none" });
      // @ts-expect-error unknown option beside a valid one
      records.create(POSTS, { title: "t" }, { returning: "none", returnin: "native" });
      // @ts-expect-error unknown option beside a valid one
      records.update(POSTS, "p1", { score: 1 }, { returning: "none", returnin: "native" });
      const stored = { returning: "none", returnin: "native" } as const;
      // @ts-expect-error unknown option in a variable
      records.create(POSTS, { title: "t" }, stored);
      // @ts-expect-error unknown option in one branch
      records.update(POSTS, "p1", { score: 1 }, flag ? stored : undefined);
      // @ts-expect-error the mode belongs in an options object
      records.create(POSTS, { title: "t" }, "none");
      // @ts-expect-error null is not an options object
      records.create(POSTS, { title: "t" }, null);
      // @ts-expect-error the payload is checked with options too
      records.create(POSTS, { score: 1 }, { returning: "none" });
      // @ts-expect-error a write without a result has no fields
      void records.create(POSTS, { title: "t" }, { returning: "none" }).id;
    };
    void invalid;
  });

  it("rejects invalid Record and SQL writes [cov:syntax.insert-stmt.insert-values]", () => {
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
      // @ts-expect-error a JSVM file field takes native files and stored names, no Blob
      createJsvmRecords(app).update(POSTS, "p1", { cover: new Blob([]) });
      // @ts-expect-error unknown SQL column
      createDbx(app).insertInto(POSTS).values({ nope: 1 });
      // @ts-expect-error SQL values use storage form: multi columns take JSON text
      createDbx(app).update(POSTS).set({ tags: ["news"] });
      // @ts-expect-error insert has no where
      createDbx(app).insertInto(POSTS).values({ title: "t" }).where(POSTS.id.eq("x"));
    };
    void invalid;
  });

  it("keeps write and read types of file fields when no upload type is given", () => {
    expectTypeOf<CreateOf<typeof ACCOUNTS, never, never>>().toEqualTypeOf<CreateOf<typeof ACCOUNTS>>();
    expectTypeOf<CreateOf<typeof MEMBERS, never, never>>().toEqualTypeOf<{
      nickname: string;
      id?: string;
      email?: string;
      password?: string;
      level?: number;
      "level+"?: number;
      "level-"?: number;
    }>();
    expectTypeOf<UpdateOf<typeof MEMBERS>>().toEqualTypeOf<{ email?: string; password?: string; nickname?: string; level?: number; "level+"?: number; "level-"?: number }>();
    expectTypeOf<UpdateOf<typeof MEMBERS, never, never>>().toEqualTypeOf<UpdateOf<typeof MEMBERS>>();
    expectTypeOf<CreateOf<typeof POSTS>>().toHaveProperty("cover").toEqualTypeOf<string | undefined>();
    expectTypeOf<CreateOf<typeof POSTS, never, never>>().toHaveProperty("attachments").toEqualTypeOf<string[] | undefined>();
    expectTypeOf<UpdateOf<typeof POSTS>>().toHaveProperty("cover").toEqualTypeOf<string | undefined>();
    expectTypeOf<UpdateOf<typeof POSTS, never, never>>().toHaveProperty("attachments").toEqualTypeOf<string[] | undefined>();
    expectTypeOf<CreateOf<typeof POSTS, never, never>>().toEqualTypeOf<CreateOf<typeof POSTS>>();
    expectTypeOf<UpdateOf<typeof POSTS, never, never>>().toEqualTypeOf<UpdateOf<typeof POSTS>>();
    expectTypeOf<keyof JsvmCreateOf<typeof POSTS>>().toEqualTypeOf<keyof CreateOf<typeof POSTS>>();
    expectTypeOf<keyof JsvmUpdateOf<typeof POSTS>>().toEqualTypeOf<keyof UpdateOf<typeof POSTS>>();
    expectTypeOf<keyof UpdateOf<typeof POSTS, "file">>().toEqualTypeOf<Exclude<keyof UpdateOf<typeof POSTS>, `${"" | "+"}${"cover" | "attachments"}` | `${"cover" | "attachments"}${"+" | "-"}`>>();
    expectTypeOf<JsvmUpdateOf<typeof POSTS>>().toHaveProperty("cover").toEqualTypeOf<string | JsvmFile | undefined>();
    expectTypeOf<JsvmUpdateOf<typeof POSTS>>().toHaveProperty("attachments").toEqualTypeOf<(string | JsvmFile | undefined)[] | undefined>();
    expectTypeOf<JsvmCreateOf<typeof POSTS>>().toHaveProperty("+attachments").toEqualTypeOf<string | JsvmFile | (string | JsvmFile | undefined)[] | undefined>();
    expectTypeOf<ReadOf<typeof POSTS>>().toHaveProperty("cover").toEqualTypeOf<string>();
    expectTypeOf<ReadOf<typeof POSTS>>().toHaveProperty("attachments").toEqualTypeOf<string[]>();
    // Type-only: never executed.
    const check = async (file: File, native: JsvmFile, uploaded: (JsvmFile | undefined)[]) => {
      const created = await createRecords(pb).create(POSTS, { title: "t", cover: file });
      const updated = await createRecords(pb).update(POSTS, "p1", { attachments: [file] });
      expectTypeOf(created.cover).toEqualTypeOf<string>();
      expectTypeOf(updated.attachments).toEqualTypeOf<string[]>();
      createJsvmRecords(app).create(POSTS, { title: "t", cover: native, attachments: uploaded });
      createJsvmRecords(app).update(POSTS, "p1", { cover: "", attachments: ["a.png", native] });
      // @ts-expect-error a browser File is no native file
      createJsvmRecords(app).create(POSTS, { title: "t", cover: file });
      // @ts-expect-error a single file field takes one value
      createJsvmRecords(app).update(POSTS, "p1", { cover: [native] });
    };
    void check;
  });
});
