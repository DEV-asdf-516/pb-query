import { describe, expectTypeOf, it } from "vitest";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { POSTS } from "./record-fixture.js";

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
});
