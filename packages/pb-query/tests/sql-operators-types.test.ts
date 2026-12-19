import { describe, expectTypeOf, it } from "vitest";
import { alias, f, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import {
  add,
  bitAnd,
  bitNot,
  bitOr,
  caseOf,
  concat,
  currentDate,
  currentTime,
  currentTimestamp,
  fn,
  is,
  isDistinctFrom,
  isNot,
  isNotDistinctFrom,
  jsonPart,
  jsonValue,
  like,
  mod,
  mul,
  notExists,
  notLike,
  row,
  select,
  shiftLeft,
  shiftRight,
  sub,
  value,
  windowSpec,
} from "../src/sql.js";
import { POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;

const ITEMS = table("items", { ref: f.text(), score: f.number(), size: f.number({ required: true }), doc: f.text() });
const OTHER = table("other", { ref: f.text(), n: f.number() });
const I2 = alias(ITEMS, "i2");

describe("operator types", () => {
  it("type %, the bit operators and || by their SQL results, % nullable and the others nullable with their operands [cov:syntax.expr.modulo] [cov:syntax.expr.bit-and] [cov:syntax.expr.bit-or] [cov:syntax.expr.bitwise-not] [cov:syntax.expr.shift-left] [cov:syntax.expr.shift-right] [cov:syntax.expr.concat]", () => {
    // Type-only: never executed.
    const check = () => {
      const result = createDbx(app)
        .select(
          mod(ITEMS.size, 2).as("m"),
          bitAnd(ITEMS.size, 1).as("a"),
          bitOr(ITEMS.size, I2.size).as("o"),
          bitNot(ITEMS.size).as("n"),
          shiftLeft(ITEMS.size, 1).as("l"),
          shiftRight(ITEMS.size, 1).as("r"),
          concat(ITEMS.ref, "-", ITEMS.size).as("c"),
          concat(ITEMS.ref, I2.ref).as("j"),
        )
        .from(ITEMS)
        .leftJoin(I2)
        .on(I2.ref.eq(ITEMS.ref))
        .fetchOne();
      expectTypeOf(result).toEqualTypeOf<{ m: number | null; a: number; o: number | null; n: number; l: number; r: number; c: string; j: string | null }>();
    };
    void check;
  });

  it("accept only numbers for % and the bit operators and text or numbers for ||", () => {
    const check = () => {
      // @ts-expect-error: % takes numbers
      mod(ITEMS.ref, 2);
      // @ts-expect-error: & takes numbers
      bitAnd(ITEMS.size, "1");
      // @ts-expect-error: ~ takes a number
      bitNot(ITEMS.ref);
      // @ts-expect-error: || takes text or numbers
      concat(ITEMS.ref, true);
      // @ts-expect-error: || needs two operands
      concat(ITEMS.ref);
      // @ts-expect-error: a % result compares to numbers
      mod(ITEMS.size, 2).eq("1");
      // @ts-expect-error: the other table is not in FROM
      select(ITEMS.ref).from(ITEMS).where(shiftLeft(OTHER.n, 1).gt(1)).compile();
    };
    void check;
  });
});

describe("comparison, arithmetic and logical form types", () => {
  it("type *, - and parenthesized arithmetic as numbers and >, <, <=, OR, NOT and the negated forms as conditions over the tables in scope [cov:syntax.expr.table-column] [cov:syntax.expr.multiply] [cov:syntax.expr.subtract] [cov:syntax.expr.parenthesized] [cov:syntax.expr.greater] [cov:syntax.expr.less] [cov:syntax.expr.less-equal] [cov:syntax.expr.or] [cov:syntax.expr.not] [cov:syntax.expr.not-between] [cov:syntax.expr.not-exists] [cov:syntax.expr.not-in-select]", () => {
    const check = () => {
      const rows = createDbx(app)
        .select(ITEMS.ref, mul(ITEMS.size, 2).as("m"), sub(ITEMS.size, 1).as("s"), mul(add(ITEMS.size, 1), 2).as("p"))
        .from(ITEMS)
        .where(ITEMS.size.gt(0).and(ITEMS.size.lt(9).or(ITEMS.size.lte(1))).not())
        .fetch();
      expectTypeOf(rows).toEqualTypeOf<{ ref: string; m: number; s: number; p: number }[]>();
      select(ITEMS.ref)
        .from(ITEMS)
        .where(ITEMS.score.notBetween(1, 2).and(notExists(select(I2.ref).from(I2).where(I2.size.eq(ITEMS.score))), ITEMS.size.notIn(select(I2.score).from(I2))))
        .compile();
      // @ts-expect-error: a text column compared with a number
      ITEMS.ref.gt(1);
      // @ts-expect-error: NOT BETWEEN with text bounds on a number column
      ITEMS.size.notBetween("a", "b");
      // @ts-expect-error: the other table is not in FROM
      select(ITEMS.ref).from(ITEMS).where(OTHER.n.lt(1)).compile();
    };
    void check;
  });
});

describe("IS family types", () => {
  it("take a value or expression of the left operand's type or null [cov:syntax.expr.is] [cov:syntax.expr.is-not] [cov:syntax.expr.is-distinct-from] [cov:syntax.expr.is-not-distinct-from] [cov:syntax.expr.bind-parameter-question]", () => {
    const check = () => {
      select(ITEMS.ref)
        .from(ITEMS)
        .where(is(ITEMS.score, null).and(isNot(ITEMS.ref, "a"), isDistinctFrom(ITEMS.score, ITEMS.size), isNotDistinctFrom(ITEMS.size, 1)))
        .compile();
      // @ts-expect-error: a text column IS a number
      is(ITEMS.ref, 1);
      // @ts-expect-error: a plain value on the left
      isNot("a", ITEMS.ref);
      // @ts-expect-error: the other table is not in FROM
      select(ITEMS.ref).from(ITEMS).where(isDistinctFrom(ITEMS.ref, OTHER.ref)).compile();
      const rank = fn.rank().over(windowSpec().orderBy(ITEMS.size.asc()));
      // @ts-expect-error: a window expression in WHERE
      select(ITEMS.ref).from(ITEMS).where(is(rank, 1)).compile();
    };
    void check;
  });
});

describe("like() types", () => {
  it("take text operands and a { escape } option [cov:syntax.expr.like] [cov:syntax.expr.not-like] [cov:syntax.expr.like-escape]", () => {
    const check = () => {
      select(ITEMS.ref)
        .from(ITEMS)
        .where(like(ITEMS.ref, "a%").and(notLike(ITEMS.ref, ITEMS.doc, { escape: "!" })))
        .compile();
      // @ts-expect-error: LIKE matches text
      like(ITEMS.size, "1%");
      // @ts-expect-error: the pattern is text
      like(ITEMS.ref, 1);
      // @ts-expect-error: escape is a string
      like(ITEMS.ref, "a", { escape: 1 });
      // @ts-expect-error: the other table is not in FROM
      select(ITEMS.ref).from(ITEMS).where(notLike(OTHER.ref, "a")).compile();
    };
    void check;
  });
});

describe("JSON operator types", () => {
  it("type -> and ->> as nullable text over a text operand [cov:syntax.expr.json-extract-arrow] [cov:syntax.expr.json-extract-arrow2]", () => {
    const check = () => {
      const result = createDbx(app)
        .select(jsonPart(ITEMS.doc, "$.a").as("a"), jsonValue(ITEMS.doc, 0).as("v"), jsonValue(jsonPart(ITEMS.doc, "a"), "$.b").as("b"))
        .from(ITEMS)
        .fetchOne();
      expectTypeOf(result).toEqualTypeOf<{ a: string | null; v: string | null; b: string | null }>();
      // @ts-expect-error: the path is a string or an index
      jsonPart(ITEMS.doc, true);
      // @ts-expect-error: the operand is JSON text
      jsonValue(ITEMS.size, "$");
      // @ts-expect-error: ->> reads text
      jsonValue(ITEMS.doc, "$.n").eq(1);
    };
    void check;
  });
});

describe("row value types", () => {
  it("check arity and position types of row comparisons, IN lists and subqueries [cov:syntax.expr.row-value]", () => {
    const check = () => {
      const pair = row(ITEMS.ref, ITEMS.size);
      select(ITEMS.ref)
        .from(ITEMS)
        .where(pair.eq(row("a", 1)).or(pair.gt(row(ITEMS.doc, ITEMS.score)), pair.in([row("b", 2)]), pair.notIn(select(POSTS.title, POSTS.score).from(POSTS))))
        .compile();
      // @ts-expect-error: a row of 2 against a row of 3
      pair.eq(row("a", 1, 2));
      // @ts-expect-error: position 2 is a number
      pair.lt(row("a", "b"));
      // @ts-expect-error: a row IN list holds rows of the same arity
      pair.in([row("a", 1), row("b")]);
      // @ts-expect-error: a subquery of one column against a row of 2
      pair.in(select(POSTS.title).from(POSTS));
      // @ts-expect-error: a row compares with a row
      pair.eq("a");
      // @ts-expect-error: a row is no select item
      select(pair).from(ITEMS);
      // @ts-expect-error: the other table is not in FROM
      select(ITEMS.ref).from(ITEMS).where(pair.eq(row(OTHER.ref, 1))).compile();
    };
    void check;
  });
});

describe("caseOf() types", () => {
  it("type the result as the union of the results, nullable until else(), with when() values of the operand's type [cov:syntax.expr.case-simple]", () => {
    const check = () => {
      const open = caseOf(ITEMS.size).when(1, "one").when(ITEMS.score, ITEMS.ref);
      const result = createDbx(app).select(open.as("o"), open.else("x").as("e"), caseOf(ITEMS.ref).when("a", ITEMS.size).else(2).as("n")).from(ITEMS).fetchOne();
      expectTypeOf(result).toEqualTypeOf<{ o: string | null; e: string; n: number }>();
      // @ts-expect-error: a number operand is matched with numbers
      caseOf(ITEMS.size).when("1", "one");
      // @ts-expect-error: results share one kind
      caseOf(ITEMS.size).when(1, "one").when(2, 2);
      // @ts-expect-error: else() keeps the results' kind
      caseOf(ITEMS.size).when(1, "one").else(true);
      // @ts-expect-error: caseOf() before when() is no expression
      caseOf(ITEMS.size).as("x");
      // @ts-expect-error: the other table is not in FROM
      select(caseOf(OTHER.n).when(1, "a").else("b").as("c")).from(ITEMS).compile();
    };
    void check;
  });
});

describe("value() and current-time types", () => {
  it("type value() by its value and CURRENT_DATE/TIME/TIMESTAMP as text [cov:syntax.literal-value.current-date] [cov:syntax.literal-value.current-time] [cov:syntax.literal-value.current-timestamp]", () => {
    const check = () => {
      const result = createDbx(app)
        .select(value(5).as("n"), value("a").as("s"), value(null).as("z"), value(new Uint8Array([1])).as("b"), currentDate().as("d"), currentTime().as("t"), currentTimestamp().as("ts"))
        .from(ITEMS)
        .fetchOne();
      expectTypeOf(result).toEqualTypeOf<{ n: number; s: string; z: null; b: Uint8Array; d: string; t: string; ts: string }>();
      // @ts-expect-error: CURRENT_DATE compares to text
      currentDate().gt(1);
      // @ts-expect-error: undefined is no value
      value(undefined);
      // @ts-expect-error: an array is no value
      value([1]);
    };
    void check;
  });
});
