import { describe, expect, expectTypeOf, it } from "vitest";
import { PbQueryError, alias, dateToMs, nameOf } from "../src/index.js";
import { path, via } from "../src/filter.js";
import { count, select } from "../src/sql.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./schema-fixture.js";

describe("nameOf", () => {
  it("returns stored table and column names as exact literals, never the alias", () => {
    const author = alias(MEMBERS, "author");
    expect(nameOf(POSTS)).toBe("posts");
    expect(nameOf(POSTS.publish_at)).toBe("publish_at");
    expect(nameOf(author)).toBe("members");
    expect(nameOf(author.nickname)).toBe("nickname");
    expect(nameOf(DAILY_TOTALS)).toBe("daily_totals");
    expect(nameOf(MEMBERS.password)).toBe("password");
    expectTypeOf(nameOf(POSTS)).toEqualTypeOf<"posts">();
    expectTypeOf(nameOf(POSTS.publish_at)).toEqualTypeOf<"publish_at">();
    expectTypeOf(nameOf(author)).toEqualTypeOf<"members">();
    expectTypeOf(nameOf(author.nickname)).toEqualTypeOf<"nickname">();
  });

  it("rejects relation path and via fields at the type level", () => {
    // Type-only: never executed.
    const check = () => {
      // @ts-expect-error a relation path is not a stored column
      nameOf(path(POSTS.author, MEMBERS.nickname));
      // @ts-expect-error a back-relation path is not a stored column
      nameOf(via(POSTS.author, POSTS.title));
      // @ts-expect-error a one-argument via() handle names an expand key
      nameOf(via(POSTS.author));
      const ahead = select(count().as("n")).from(POSTS).as("ahead");
      // @ts-expect-error a derived-table field is a query output key
      nameOf(ahead.n);
    };
    void check;
  });
});

describe("dateToMs", () => {
  it("parses PocketBase datetime text as UTC epoch milliseconds", () => {
    expect(dateToMs("2026-01-02 03:04:05.678Z")).toBe(Date.parse("2026-01-02T03:04:05.678Z"));
    expect(dateToMs("2026-01-02 03:04:05Z")).toBe(Date.parse("2026-01-02T03:04:05Z"));
    expectTypeOf(dateToMs).returns.toEqualTypeOf<number | null>();
  });

  it("maps null and the empty string to null and rejects any other text", () => {
    expect(dateToMs(null)).toBeNull();
    expect(dateToMs("")).toBeNull();
    for (const bad of ["not a date", "2026-01-02T03:04:05Z", "2026-01-02 03:04:05.6Z", "2026-01-02 03:04:05.67Z", "2026-01-02 03:04:05", "2026-02-30 00:00:00Z", "2026-01-02 24:00:00Z"]) {
      expect(() => dateToMs(bad)).toThrow(PbQueryError);
    }
    expect(() => dateToMs("not a date")).toThrow(/"not a date"/);
  });
});
