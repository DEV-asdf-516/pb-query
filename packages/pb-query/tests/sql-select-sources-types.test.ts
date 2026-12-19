import { describe, expectTypeOf, it } from "vitest";
import { alias, f, inSchema, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import {
  add,
  collate,
  count,
  countDistinct,
  fn,
  indexedBy,
  joinGroup,
  literal,
  mod,
  mul,
  notIndexed,
  select,
  star,
  starOf,
  values,
} from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;

const ITEMS = table("items", { ref: f.text(), score: f.number() });
const TAGS = table("tags", { ref: f.text(), label: f.text() });
const NOTES = table("notes", { ref: f.text(), body: f.text() });
const BODIES = table("bodies", { body: f.text() });
const T2 = alias(TAGS, "t2");
const I2 = alias(ITEMS, "i2");

describe("select without FROM types", () => {
  it("type rows of a select without FROM and reject columns of tables not in a FROM [cov:syntax.select-core.no-from]", () => {
    const check = () => {
      const row = createDbx(app).select(literal(1).as("one"), add(2, 3).as("sum")).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ one: number; sum: number }>();
      // @ts-expect-error: posts is not in a FROM
      select(POSTS.id).compile();
      // @ts-expect-error: a select without FROM has no joins
      select(literal(1).as("one")).innerJoin(POSTS);
    };
    void check;
  });
});

describe("star() and starOf() types", () => {
  it("type wildcard rows from the declared columns, null on the LEFT JOIN side, and reject repeated keys [cov:syntax.result-column.star] [cov:syntax.result-column.table-star]", () => {
    const check = () => {
      const db = createDbx(app);
      const all = db.select(star()).from(ITEMS).leftJoin(BODIES).on(BODIES.body.eq(ITEMS.ref)).fetchOne();
      expectTypeOf(all).toEqualTypeOf<{ ref: string; score: number; body: string | null }>();
      const one = db.select(starOf(TAGS), ITEMS.score).from(ITEMS).innerJoin(TAGS).on(TAGS.ref.eq(ITEMS.ref)).fetchOne();
      expectTypeOf(one).toEqualTypeOf<{ ref: string; label: string; score: number }>();
      // @ts-expect-error: items and tags both have ref
      db.select(star()).from(ITEMS, TAGS).fetch();
      // @ts-expect-error: starOf(items) already has ref
      select(starOf(ITEMS), TAGS.ref).from(ITEMS).innerJoin(TAGS).on(TAGS.ref.eq(ITEMS.ref)).compile();
      // @ts-expect-error: tags is not in FROM or JOIN
      select(starOf(TAGS)).from(ITEMS).compile();
    };
    void check;
  });
});

describe("values() types", () => {
  it("type column1..N from the cells, nullable when a cell is NULL, as a query and a derived table [cov:syntax.select-core.values]", () => {
    const check = () => {
      const rows = createDbx(app).values(["a", 1], ["b", literal(null)]).fetch();
      expectTypeOf(rows).toEqualTypeOf<{ column1: string; column2: number | null }[]>();
      const v = values(["a", 1], ["b", 2]).as("v");
      const row = createDbx(app).select(v.column1, v.column2.as("n")).from(v).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ column1: string; n: number }>();
      // @ts-expect-error: rows of different arity
      values(["a", 1], ["b"]);
    };
    void check;
  });
});

describe("schema-qualified table types", () => {
  it("keep the table's type, alias and columns through inSchema() [cov:syntax.table-or-subquery.schema-table] [cov:syntax.expr.schema-table-column]", () => {
    const check = () => {
      const items = inSchema("main", ITEMS);
      expectTypeOf(items).toEqualTypeOf<typeof ITEMS>();
      const row = createDbx(app).select(items.ref, TAGS.label).from(items).leftJoin(inSchema("main", TAGS)).on(TAGS.ref.eq(items.ref)).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ ref: string; label: string | null }>();
      // @ts-expect-error: tags is not in FROM
      select(TAGS.label).from(items).compile();
      // @ts-expect-error: inSchema takes a declared table
      inSchema("main", select(ITEMS.ref).from(ITEMS).as("d"));
    };
    void check;
  });
});

describe("FROM lists, join groups and index hints types", () => {
  it("scope several FROM sources and join group aliases, nullable inside a LEFT JOINed group [cov:syntax.select-core.from-multiple] [cov:syntax.join-operator.comma] [cov:syntax.join-clause.nested] [cov:syntax.table-or-subquery.parenthesized-join]", () => {
    const check = () => {
      const db = createDbx(app);
      const pair = db.select(ITEMS.ref, TAGS.label).from(ITEMS, TAGS).fetchOne();
      expectTypeOf(pair).toEqualTypeOf<{ ref: string; label: string }>();
      const group = joinGroup(TAGS).innerJoin(NOTES).on(NOTES.ref.eq(TAGS.ref));
      const row = db.select(ITEMS.ref, NOTES.body, TAGS.label).from(ITEMS).leftJoin(group).on(TAGS.ref.eq(ITEMS.ref)).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ ref: string; body: string | null; label: string | null }>();
      const inner = db.select(TAGS.label, T2.label.as("other")).from(joinGroup(TAGS).leftJoin(T2).on(T2.ref.eq(TAGS.ref))).fetchOne();
      expectTypeOf(inner).toEqualTypeOf<{ label: string; other: string | null }>();
      // @ts-expect-error: a FROM list repeats an alias
      select(ITEMS.ref).from(ITEMS, ITEMS);
      // @ts-expect-error: notes is not in FROM or JOIN
      select(NOTES.body).from(ITEMS, TAGS).compile();
      // @ts-expect-error: the group joins tags again
      select(TAGS.label).from(TAGS).innerJoin(joinGroup(TAGS));
    };
    void check;
  });

  it("keep the hinted table's alias and columns [cov:syntax.table-or-subquery.indexed-by] [cov:syntax.table-or-subquery.not-indexed]", () => {
    const check = () => {
      const row = createDbx(app).select(POSTS.id, MEMBERS.nickname).from(notIndexed(POSTS)).innerJoin(indexedBy(MEMBERS, "idx")).on(MEMBERS.id.eq(POSTS.author)).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ id: string; nickname: string }>();
      // @ts-expect-error: indexedBy takes a declared table
      indexedBy(select(POSTS.id).from(POSTS).as("d"), "idx");
    };
    void check;
  });
});

describe("table reference, select core and function argument types", () => {
  it("type rows of a table, an aliased table, a lone parenthesized source, a join and a compound member subquery, and reject sources outside FROM [cov:syntax.table-or-subquery.table] [cov:syntax.table-or-subquery.alias] [cov:syntax.table-or-subquery.parenthesized] [cov:syntax.table-or-subquery.subquery] [cov:syntax.join-clause.single] [cov:syntax.select-core.from-join]", () => {
    const check = () => {
      const db = createDbx(app);
      expectTypeOf(db.select(ITEMS.ref, ITEMS.score).from(ITEMS).fetch()).toEqualTypeOf<{ ref: string; score: number }[]>();
      expectTypeOf(db.select(I2.ref).from(I2).fetch()).toEqualTypeOf<{ ref: string }[]>();
      expectTypeOf(db.select(ITEMS.ref).from(joinGroup(ITEMS)).fetch()).toEqualTypeOf<{ ref: string }[]>();
      expectTypeOf(db.select(ITEMS.ref, TAGS.label).from(ITEMS).innerJoin(TAGS).on(TAGS.ref.eq(ITEMS.ref)).fetch()).toEqualTypeOf<{ ref: string; label: string }[]>();
      expectTypeOf(db.select(ITEMS.ref).from(ITEMS).orderBy(ITEMS.ref.desc()).limit(1).union(select(TAGS.ref).from(TAGS)).fetch()).toEqualTypeOf<{ ref: string }[]>();
      // @ts-expect-error: the aliased table is i2, not items
      select(ITEMS.ref).from(I2).compile();
      // @ts-expect-error: tags is not joined
      select(ITEMS.ref, TAGS.label).from(ITEMS).compile();
    };
    void check;
  });

  it("type DISTINCT, expression columns, GROUP BY and HAVING expressions, expression and COLLATE sort terms and compound output ordering [cov:syntax.select-core.distinct] [cov:syntax.result-column.expr] [cov:syntax.select-core.group-by-expr] [cov:syntax.select-core.having-without-group] [cov:syntax.ordering-term.expr] [cov:syntax.ordering-term.collate] [cov:syntax.simple-select-stmt.order-limit] [cov:syntax.factored-select-stmt.compound] [cov:syntax.expr.column]", () => {
    const check = () => {
      const db = createDbx(app);
      expectTypeOf(db.selectDistinct(TAGS.ref).from(TAGS).fetch()).toEqualTypeOf<{ ref: string }[]>();
      const grouped = db.select(mod(ITEMS.score, 2).as("odd"), count().as("n")).from(ITEMS).groupBy(mod(ITEMS.score, 2)).orderBy(mod(ITEMS.score, 2).asc()).fetch();
      expectTypeOf(grouped).toEqualTypeOf<{ odd: number | null; n: number }[]>();
      expectTypeOf(db.select(count().as("n")).from(ITEMS).having(count().gt(2)).fetch()).toEqualTypeOf<{ n: number }[]>();
      const sorted = db.select(ITEMS.ref).from(ITEMS).orderBy(mul(ITEMS.score, -1).asc(), collate(ITEMS.ref, "NOCASE").desc()).limit(2).offset(1).fetch();
      expectTypeOf(sorted).toEqualTypeOf<{ ref: string }[]>();
      expectTypeOf(db.select(ITEMS.ref).from(ITEMS).union(select(TAGS.ref).from(TAGS)).orderBy("ref").fetch()).toEqualTypeOf<{ ref: string }[]>();
      // @ts-expect-error: HAVING reads a table outside FROM
      select(count().as("n")).from(ITEMS).having(TAGS.label.eq("x")).compile();
      // @ts-expect-error: the compound has no output column label
      select(ITEMS.ref).from(ITEMS).union(select(TAGS.ref).from(TAGS)).orderBy("label");
    };
    void check;
  });

  it("type function calls with expression, no, *, DISTINCT and ORDER BY arguments [cov:syntax.expr.function-call] [cov:syntax.function-arguments.exprs] [cov:syntax.function-arguments.none] [cov:syntax.function-arguments.star] [cov:syntax.function-arguments.distinct] [cov:syntax.function-arguments.order-by] [cov:syntax.simple-function-invocation.args] [cov:syntax.simple-function-invocation.no-args] [cov:syntax.simple-function-invocation.star]", () => {
    const check = () => {
      const db = createDbx(app);
      const row = db
        .select(fn.upper(ITEMS.ref).as("u"), fn.pi().as("p"), count().as("n"), countDistinct(mod(ITEMS.score, 2)).as("k"), fn.jsonGroupArray(ITEMS.ref, { orderBy: [ITEMS.ref.desc()] }).as("refs"))
        .from(ITEMS)
        .fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ u: string; p: number; n: number; k: number; refs: string }>();
      // @ts-expect-error: the ORDER BY argument reads a table outside FROM
      select(fn.jsonGroupArray(ITEMS.ref, { orderBy: [TAGS.label.asc()] }).as("refs")).from(ITEMS).compile();
    };
    void check;
  });
});
