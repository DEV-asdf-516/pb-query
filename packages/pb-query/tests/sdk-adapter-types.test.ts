import { describe, expectTypeOf, it } from "vitest";
import { createRecords, type CreateOf, type SdkClient, type SdkCreateOf, type SdkUpdateOf, type UpdateOf } from "../src/sdk.js";
import { POSTS } from "./record-fixture.js";
import { POSTS as FILE_POSTS } from "./schema-fixture.js";

declare const pb: SdkClient;

describe("SDK adapter types", () => {
  it("types getOne from the select and expand, and accepts extra request-only keys", () => {
    // Type-only: never executed.
    const check = async () => {
      const one = await createRecords(pb).select(POSTS.id, POSTS.title).from(POSTS).getOne("p1");
      expectTypeOf(one).toEqualTypeOf<{ id: string; title: string }>();
      const expanded = await createRecords(pb).select(POSTS.id).from(POSTS).expand(POSTS.author).getOne("p1");
      const fetched = await createRecords(pb).select(POSTS.id).from(POSTS).expand(POSTS.author).fetchOne();
      expectTypeOf(expanded).toEqualTypeOf(fetched);
      expectTypeOf(expanded).toHaveProperty("expand");
      await createRecords(pb).create(POSTS, { title: "t" }, { extra: { reason: "import" } });
      await createRecords(pb).update(POSTS, "p1", { score: 1 }, { extra: { reason: "fix", attempt: 2 } });
    };
    void check;
  });

  it("rejects extra keys that are collection fields or id", () => {
    // Type-only: never executed.
    const check = async () => {
      // @ts-expect-error title is a field of posts; it belongs in data
      await createRecords(pb).update(POSTS, "p1", {}, { extra: { title: "x" } });
      // @ts-expect-error id is not a request-only field
      await createRecords(pb).create(POSTS, { title: "t" }, { extra: { id: "forced" } });
      // @ts-expect-error data keeps the CreateOf contract; unknown keys are not widened in
      await createRecords(pb).create(POSTS, { title: "t", reason: "x" });
    };
    void check;
  });

  it("accepts File and Blob uploads in SDK file fields", () => {
    expectTypeOf<SdkCreateOf<typeof FILE_POSTS>>().toEqualTypeOf<CreateOf<typeof FILE_POSTS, never, Blob>>();
    expectTypeOf<SdkUpdateOf<typeof FILE_POSTS>>().toEqualTypeOf<UpdateOf<typeof FILE_POSTS, never, Blob>>();
    expectTypeOf<SdkCreateOf<typeof FILE_POSTS>>().toHaveProperty("cover").toEqualTypeOf<string | Blob | undefined>();
    expectTypeOf<SdkUpdateOf<typeof FILE_POSTS>>().toHaveProperty("attachments").toEqualTypeOf<(string | Blob)[] | undefined>();
    // Type-only: never executed.
    const check = async (file: File, blob: Blob) => {
      const records = createRecords(pb);
      await records.create(FILE_POSTS, { title: "t", cover: file, attachments: [file, blob, "old.png"] });
      await records.create(FILE_POSTS, { title: "t", cover: blob, attachments: [file] });
      await records.create(FILE_POSTS, { title: "t", cover: "a.png", attachments: [blob] });
      await records.create(FILE_POSTS, { title: "t", attachments: ["a.png", "b.png"] });
      await records.update(FILE_POSTS, "p1", { cover: file, attachments: [file, file] });
      await records.update(FILE_POSTS, "p1", { cover: blob, attachments: [blob, blob] });
      await records.update(FILE_POSTS, "p1", { cover: "a.png", attachments: ["a.png", file, blob] });
      await records.update(FILE_POSTS, "p1", { cover: "", attachments: [] }, { extra: { reason: "clear" } });
    };
    void check;
  });

  it("rejects upload values outside the file field shape", () => {
    // Type-only: never executed.
    const check = async (file: File, blob: Blob) => {
      const records = createRecords(pb);
      // @ts-expect-error a single file field takes one value
      await records.create(FILE_POSTS, { title: "t", cover: [file] });
      // @ts-expect-error a single file field takes one value
      await records.update(FILE_POSTS, "p1", { cover: [blob] });
      // @ts-expect-error a multi file field takes an array
      await records.create(FILE_POSTS, { title: "t", attachments: file });
      // @ts-expect-error a multi file field takes an array
      await records.update(FILE_POSTS, "p1", { attachments: "a.png" });
      // @ts-expect-error a file field takes no number
      await records.update(FILE_POSTS, "p1", { cover: 1 });
      // @ts-expect-error a file field takes no number
      await records.update(FILE_POSTS, "p1", { attachments: [1] });
      // @ts-expect-error a text field takes no upload
      await records.create(FILE_POSTS, { title: blob });
      // @ts-expect-error a typed json field takes no upload
      await records.update(FILE_POSTS, "p1", { meta: blob });
    };
    void check;
  });
});
