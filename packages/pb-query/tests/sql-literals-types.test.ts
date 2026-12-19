import { describe, expectTypeOf, it } from "vitest";
import { alias } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { cast, literal, select, type CastType, type SqlLiteral } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;

const M2 = alias(MEMBERS, "m2");

describe("cast() types", () => {
  it("type the result by the cast type and keep the operand's NULL-ability and LEFT JOIN NULL-ability [cov:syntax.expr.cast] [cov:syntax.type-name.cast]", () => {
    // Type-only: never executed.
    const check = () => {
      const row = createDbx(app)
        .select(
          cast(POSTS.score, "TEXT").as("t"),
          cast("9007199254740993", "INTEGER").as("i"),
          cast(POSTS.title, "REAL").as("r"),
          cast(POSTS.title, "NUMERIC").as("n"),
          cast(POSTS.title, "BLOB").as("b"),
          cast(new Uint8Array([1]), "BLOB").as("v"),
          cast(M2.nickname, "BLOB").as("m"),
          cast(literal(null), "BLOB").as("z"),
        )
        .from(POSTS)
        .leftJoin(M2)
        .on(M2.id.eq(POSTS.author))
        .fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ t: string; i: number; r: number; n: number; b: Uint8Array; v: Uint8Array; m: Uint8Array | null; z: Uint8Array | null }>();
      expectTypeOf<CastType>().toEqualTypeOf<"TEXT" | "INTEGER" | "REAL" | "NUMERIC" | "BLOB">();
    };
    void check;
  });

  it("accept only the five cast types, bindable operands and comparisons of the cast value type", () => {
    const check = () => {
      // @ts-expect-error: not a cast type of pb-query
      cast(POSTS.score, "VARCHAR");
      // @ts-expect-error: an ArrayBuffer is not bindable
      cast(new ArrayBuffer(1), "BLOB");
      // @ts-expect-error: an array is not bindable
      cast([1, 2], "BLOB");
      // @ts-expect-error: a TEXT cast compares to text
      cast(POSTS.score, "TEXT").eq(1);
      // @ts-expect-error: the members table is not in FROM or JOIN
      select(POSTS.id).from(POSTS).where(cast(MEMBERS.nickname, "TEXT").eq("x")).compile();
    };
    void check;
  });
});

describe("derived BLOB column types", () => {
  it("keep Uint8Array through a derived table and add null on its LEFT JOIN side", () => {
    const check = () => {
      const derived = select(POSTS.id, cast(POSTS.title, "BLOB").as("b")).from(POSTS).as("d");
      const row = createDbx(app).select(derived.b, MEMBERS.id.as("mid")).from(MEMBERS).leftJoin(derived).on(derived.id.eq(MEMBERS.id)).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ b: Uint8Array | null; mid: string }>();
    };
    void check;
  });
});

describe("literal() types", () => {
  it("type each literal by its value, NULL as a nullable column [cov:syntax.expr.literal] [cov:syntax.literal-value.string] [cov:syntax.literal-value.numeric] [cov:syntax.literal-value.null] [cov:syntax.literal-value.blob] [cov:syntax.numeric-literal.integer] [cov:syntax.numeric-literal.decimal]", () => {
    const check = () => {
      const row = createDbx(app)
        .select(literal("a").as("s"), literal(1.5).as("n"), literal(true).as("t"), literal(new Uint8Array([1])).as("b"), literal(null).as("z"))
        .from(POSTS)
        .fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ s: string; n: number; t: boolean; b: Uint8Array; z: null }>();
      expectTypeOf(literal("a")).toEqualTypeOf<SqlLiteral<"a">>();
      expectTypeOf(literal(9)).toEqualTypeOf<SqlLiteral<9>>();
      expectTypeOf(literal(12.5)).toEqualTypeOf<SqlLiteral<12.5>>();
    };
    void check;
  });

  it("accept only strings, numbers, booleans, Uint8Array and null", () => {
    const check = () => {
      // @ts-expect-error: an ArrayBuffer is no literal
      literal(new ArrayBuffer(1));
      // @ts-expect-error: an array is no literal
      literal([1]);
      // @ts-expect-error: a Date is no literal
      literal(new Date());
      // @ts-expect-error: undefined is no literal
      literal(undefined);
      // @ts-expect-error: a text literal compares to text
      literal("a").eq(1);
    };
    void check;
  });
});
