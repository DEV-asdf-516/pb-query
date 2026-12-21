import { describe, expectTypeOf, it } from "vitest";
import { alias, collection, f } from "../src/index.js";
import { createDbx, createRecords as createJsvmRecords, type JsvmApp, type JsvmCreateOf, type JsvmUpdateOf } from "../src/jsvm.js";
import { createRecords, type CreateOf, type ReadOf, type SdkClient, type UpdateOf } from "../src/sdk.js";

declare const app: JsvmApp;
declare const pb: SdkClient;

const NOTICES = collection("notices", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  category: f.select(["hr", "deployment", "event"]),
  secret: f.select(["x"], { hidden: true }),
  state: f.select(["draft", "live"], { required: true }),
  channels: f.select(["mail", "web"], { multi: true }),
  body: f.text(),
  owner: f.relation("users"),
  cover: f.file(),
  score: f.number(),
  active: f.bool(),
  meta: f.json<{ n: number }>(),
});
const REPLIES = collection("replies", "base", { id: f.text({ required: true }), notice: f.relation<ReadOf<typeof NOTICES>, "notices">("notices") });

type Category = "hr" | "deployment" | "event" | "";

describe("optional value types", () => {
  it("read types hold the empty string of an optional single select only [api:field.select-single.read]", () => {
    expectTypeOf<ReadOf<typeof NOTICES>>().toEqualTypeOf<{
      collectionId: string;
      collectionName: string;
      id: string;
      title: string;
      category: Category;
      secret?: "x" | "";
      state: "draft" | "live";
      channels: ("mail" | "web")[];
      body: string;
      owner: string;
      cover: string;
      score: number;
      active: boolean;
      meta: { n: number } | null;
    }>();
    // Type-only: never executed.
    const check = async () => {
      expectTypeOf(createJsvmRecords(app).select(NOTICES.category, NOTICES.state).from(NOTICES).fetchOne()).toEqualTypeOf<{ category: Category; state: "draft" | "live" }>();
      expectTypeOf((await createRecords(pb).from(NOTICES).fetchOne()).category).toEqualTypeOf<Category>();
      expectTypeOf(createJsvmRecords(app).from(alias(NOTICES, "n")).fetchOne().category).toEqualTypeOf<Category>();
    };
    void check;
  });

  it("expanded records hold it too", () => {
    // Type-only: never executed.
    const check = () => {
      const reply = createJsvmRecords(app).from(REPLIES).expand(REPLIES.notice, { select: [NOTICES.category, NOTICES.state] }).fetchOne();
      expectTypeOf(reply.expand?.notice).toEqualTypeOf<{ category: Category; state: "draft" | "live" } | undefined>();
    };
    void check;
  });

  it("write types take a listed value or the empty string [api:field.select-single.set] [api:field.select-single.clear]", () => {
    expectTypeOf<NonNullable<UpdateOf<typeof NOTICES>["category"]>>().toEqualTypeOf<Category>();
    expectTypeOf<NonNullable<CreateOf<typeof NOTICES>["category"]>>().toEqualTypeOf<Category>();
    expectTypeOf<NonNullable<JsvmUpdateOf<typeof NOTICES>["category"]>>().toEqualTypeOf<Category>();
    expectTypeOf<NonNullable<JsvmCreateOf<typeof NOTICES>["category"]>>().toEqualTypeOf<Category>();
    // Type-only: never executed.
    const check = () => {
      const records = createJsvmRecords(app);
      expectTypeOf(records.update(NOTICES, "n1", { category: "" }).category).toEqualTypeOf<Category>();
      records.update(NOTICES, "n1", { category: "hr", channels: [], owner: "", meta: null });
      void createRecords(pb).update(NOTICES, "n1", { category: "", cover: "" });
      // @ts-expect-error: not a listed value
      records.update(NOTICES, "n1", { category: "other" });
      // @ts-expect-error: not a listed value
      void createRecords(pb).update(NOTICES, "n1", { category: "other" });
      // @ts-expect-error: null is not the empty value of a select
      records.update(NOTICES, "n1", { category: null });
      // @ts-expect-error: a multiple select has no empty element
      records.update(NOTICES, "n1", { channels: [""] });
      // @ts-expect-error: a multiple select is cleared with an empty array
      records.update(NOTICES, "n1", { channels: "" });
      // @ts-expect-error: a number is cleared with 0
      records.update(NOTICES, "n1", { score: "" });
    };
    void check;
  });

  it("a required select takes no empty string [api:field.select-single.refused-empty]", () => {
    expectTypeOf<NonNullable<UpdateOf<typeof NOTICES>["state"]>>().toEqualTypeOf<"draft" | "live">();
    expectTypeOf<CreateOf<typeof NOTICES>["state"]>().toEqualTypeOf<"draft" | "live">();
    // Type-only: never executed.
    const check = () => {
      // @ts-expect-error: required
      createJsvmRecords(app).update(NOTICES, "n1", { state: "" });
      // @ts-expect-error: required
      createJsvmRecords(app).create(NOTICES, { title: "t", state: "" });
      // @ts-expect-error: required
      void createRecords(pb).update(NOTICES, "n1", { state: "" });
    };
    void check;
  });

  it("every key of an update may be left out, and an unknown key is refused [api:field.omitted-key] [api:field.unknown-key]", () => {
    expectTypeOf<Record<never, never>>().toExtend<UpdateOf<typeof NOTICES>>();
    // Type-only: never executed.
    const check = () => {
      createJsvmRecords(app).update(NOTICES, "n1", { title: "t" });
      // @ts-expect-error: no such field
      createJsvmRecords(app).update(NOTICES, "n1", { title: "t", nickname: "n" });
      // @ts-expect-error: no such field
      createJsvmRecords(app).create(NOTICES, { title: "t", state: "draft", nickname: "n" });
    };
    void check;
  });

  it("SQL rows and values keep the listed values", () => {
    // Type-only: never executed.
    const check = () => {
      expectTypeOf(createDbx(app).select(NOTICES.category).from(NOTICES).fetchOne()).toEqualTypeOf<{ category: "hr" | "deployment" | "event" }>();
      // @ts-expect-error: SQL types are unchanged
      createDbx(app).update(NOTICES).set({ category: "" });
    };
    void check;
  });
});
