import { describe, expect, it } from "vitest";
import { PbQueryError } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { POSTS } from "./schema-fixture.js";

const app = {
  db: () => {
    throw new Error("a rejected write reaches no database");
  },
} as unknown as JsvmApp;

describe("type errors that need exactOptionalPropertyTypes", () => {
  it("rejects undefined write values at compile time and at build time", () => {
    const db = createDbx(app);
    // @ts-expect-error undefined is a type error as well as a runtime error
    expect(() => db.insertInto(POSTS).values({ title: undefined })).toThrow(PbQueryError);
    // @ts-expect-error undefined is a type error as well as a runtime error
    expect(() => db.update(POSTS).set({ score: undefined })).toThrow(PbQueryError);
  });
});
