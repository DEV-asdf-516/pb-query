import { describe, expectTypeOf, it } from "vitest";
import { path, via } from "../src/filter.js";
import { add, caseWhen, collate, fn, glob, match, max, min, neg, select, sql, unaryPlus } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

describe("untyped sql`...` through scan-keeping wrappers", () => {
  it("cannot be aliased into a select list when it is declared as a non-string", () => {
    // Type-only: never executed.
    const check = () => {
      const raw = sql<number>`42`;
      const when = POSTS.score.gt(1);
      // @ts-expect-error: sql`...` scans as text
      raw.as("n");
      // @ts-expect-error: collate() scans as its operand
      collate(raw, "NOCASE").as("n");
      // @ts-expect-error: unaryPlus() scans as its operand
      unaryPlus(raw).as("n");
      // @ts-expect-error: nested wrappers keep the scan
      collate(unaryPlus(raw), "BINARY").as("n");
      // @ts-expect-error: coalesce() scans as its first argument
      fn.coalesce(raw, 0).as("n");
      // @ts-expect-error: nullif() scans as its first argument
      fn.nullif(raw, 0).as("n");
      // @ts-expect-error: min() scans as its argument
      min(raw).as("n");
      // @ts-expect-error: max() scans as its argument
      max(raw).as("n");
      // @ts-expect-error: CASE scans as its first branch
      caseWhen(when, raw).as("n");
      // @ts-expect-error: when() keeps the first branch's scan
      caseWhen(when, raw).when(when, raw).as("n");
      // @ts-expect-error: else() keeps the first branch's scan
      caseWhen(when, raw).else(raw).as("n");
    };
    void check;
  });

  it("keeps the wrapped expression usable outside the select list, and the typed tags, strings and fixed-scan functions aliasable", () => {
    const check = () => {
      const raw = sql<number>`42`;
      const when = POSTS.score.gt(1);
      select(POSTS.id.as("id")).from(POSTS).where(collate(raw, "BINARY").eq(1).and(unaryPlus(raw).between(1, 2))).orderBy(unaryPlus(raw).asc());
      expectTypeOf(add(raw, 1).as("n")).not.toBeNever();
      expectTypeOf(neg(raw).as("n")).not.toBeNever();
      expectTypeOf(collate(sql<string>`'a'`, "NOCASE").as("s")).not.toBeNever();
      expectTypeOf(collate(sql.int`1`, "BINARY").as("i")).not.toBeNever();
      expectTypeOf(fn.coalesce(sql.real`1`, 0).as("r")).not.toBeNever();
      expectTypeOf(caseWhen(when, sql.int`1`).else(2).as("c")).not.toBeNever();
      expectTypeOf(min(POSTS.score).as("m")).not.toBeNever();
    };
    void check;
  });
});

describe("path() and via() fields as SQL operands", () => {
  it("are rejected by the SQL expression functions", () => {
    const check = () => {
      const nickname = path(POSTS.author, MEMBERS.nickname);
      // @ts-expect-error: a Record API path is not an SQL column
      collate(nickname, "NOCASE");
      // @ts-expect-error: a Record API path is not an SQL column
      unaryPlus(nickname);
      // @ts-expect-error: a Record API path is not an SQL column
      glob(nickname, "Ann*");
      // @ts-expect-error: a Record API path is not an SQL pattern
      glob(POSTS.title, nickname);
      // @ts-expect-error: a Record API path is not an SQL column
      match(nickname, "Ann");
      // @ts-expect-error: a Record API path is not an SQL column
      fn.lower(nickname);
      // @ts-expect-error: a Record API path is not an SQL column
      fn.coalesce(nickname, "x");
      // @ts-expect-error: a back-relation is not an SQL column
      min(via(POSTS.author));
    };
    void check;
  });
});
