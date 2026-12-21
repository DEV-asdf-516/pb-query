import { describe, expectTypeOf, it } from "vitest";
import { and, collection, f, table } from "../src/index.js";
import { dbxExp, prepareDbxExp, type JsvmDbx, type PreparedDbxExp } from "../src/jsvm.js";
import { match, param, unaryPlus } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const dbx: JsvmDbx;

const ENTRIES = collection("entries", "base", { kind: f.select(["a", "b", "c"]), title: f.text(), score: f.number() });
const ENTRIES_FTS = table("entries_fts", { title: f.text(), ref: f.text() });

type BindingsOf<P> = P extends PreparedDbxExp<infer B> ? B : never;

describe("prepareDbxExp() types", () => {
  it("infers the bindings of the FTS search plan", () => {
    // Type-only: never executed.
    const check = () => {
      const plan = prepareDbxExp(
        [ENTRIES, ENTRIES_FTS],
        and(match(ENTRIES_FTS, param.text("query")), unaryPlus(ENTRIES.kind).eq(param.oneOf("kind", ["a", "b", "c"]))),
        "s",
      );
      expectTypeOf<BindingsOf<typeof plan>>().toEqualTypeOf<{ query: string; kind: "a" | "b" | "c" }>();
      expectTypeOf(plan.sql).toEqualTypeOf<string>();
      expectTypeOf(plan.slots).toEqualTypeOf<readonly string[]>();
      plan.bind(dbx, { query: "q", kind: "a" });
      // @ts-expect-error kind outside the allowed values
      plan.bind(dbx, { query: "q", kind: "d" });
      // @ts-expect-error a plain string is wider than the allowed values
      plan.bind(dbx, { query: "q", kind: "a" as string });
      // @ts-expect-error no slot accepts null
      plan.bind(dbx, { query: null, kind: "a" });
      // @ts-expect-error kind is missing
      plan.bind(dbx, { query: "q" });
      // @ts-expect-error extra is not a slot
      plan.bind(dbx, { query: "q", kind: "a", extra: 1 });

      const join = prepareDbxExp([ENTRIES, ENTRIES_FTS], ENTRIES_FTS.ref.eq(ENTRIES.title), "j");
      join.bind(dbx, {});
      // @ts-expect-error a slot-free plan binds an empty object
      join.bind(dbx, { query: "q" });
      prepareDbxExp(ENTRIES, ENTRIES.score.gt(param.int("min")), "c").bind(dbx, { min: 1 });
      prepareDbxExp(ENTRIES, ENTRIES.title.eq(param.text("x")).and(ENTRIES.kind.eq(param.oneOf("k", ["a"]))), "c");
      // @ts-expect-error one name used as text and as int
      prepareDbxExp(ENTRIES, ENTRIES.title.eq(param.text("x")).and(ENTRIES.score.eq(param.int("x"))), "c");
    };
    void check;
  });

  it("returns what the exp() of the given dbx returns", () => {
    interface Expression {
      build(db: object, params: object): string;
    }
    // Type-only: never executed.
    const check = (typed: { exp(sql: string, params?: Record<string, unknown>): Expression }) => {
      const plan = prepareDbxExp(ENTRIES, ENTRIES.score.gt(param.int("min")), "c");
      expectTypeOf(plan.bind(typed, { min: 1 })).toEqualTypeOf<Expression>();
      expectTypeOf(plan.bind(dbx, { min: 1 })).toEqualTypeOf<unknown>();
      // @ts-expect-error an unknown expression is no Expression
      const wrong: Expression = plan.bind(dbx, { min: 1 });
      void wrong;
    };
    void check;
  });

  it("checks the scope and prefix as dbxExp() does", () => {
    // Type-only: never executed.
    const check = () => {
      prepareDbxExp(POSTS, POSTS.title.eq(param.text("t")), "a");
      dbxExp(dbx, POSTS, POSTS.title.eq("t"), "a");
      // @ts-expect-error a condition on another table
      prepareDbxExp(POSTS, MEMBERS.level.gt(param.int("n")), "a");
      // @ts-expect-error a condition on another table
      dbxExp(dbx, POSTS, MEMBERS.level.gt(1), "a");
      // @ts-expect-error the FTS table is not in the scope
      prepareDbxExp([ENTRIES], match(ENTRIES_FTS, param.text("q")), "m");
      // @ts-expect-error the prefix must be an identifier
      prepareDbxExp(POSTS, POSTS.title.eq(param.text("t")), "a-b");
      // @ts-expect-error the prefix is required
      prepareDbxExp(POSTS, POSTS.title.eq(param.text("t")));
      // @ts-expect-error the scope is not empty
      prepareDbxExp([], POSTS.id.eq("a"), "m");
      // @ts-expect-error a slot condition still needs prepareDbxExp()
      dbxExp(dbx, POSTS, POSTS.title.eq(param.text("t")), "a");
    };
    void check;
  });
});
