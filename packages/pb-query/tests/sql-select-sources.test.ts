import { describe, expect, it } from "vitest";
import { InvalidIdentifierError, PbQueryError, alias, f, inSchema, table } from "../src/index.js";
import { compileQuery } from "../src/compiler/sql.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import {
  add,
  cast,
  collate,
  count,
  countDistinct,
  fn,
  indexedBy,
  joinGroup,
  jsonRows,
  literal,
  mod,
  mul,
  notIndexed,
  scalar,
  select,
  selectDistinct,
  star,
  starOf,
  values,
} from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

type Model = Record<string, unknown>;

const ITEMS = table("items", { ref: f.text(), score: f.number() });
const TAGS = table("tags", { ref: f.text(), label: f.text() });
const NOTES = table("notes", { ref: f.text(), body: f.text() });
const BODIES = table("bodies", { body: f.text() });
const M2 = alias(MEMBERS, "m2");
const T2 = alias(TAGS, "t2");
const I2 = alias(ITEMS, "i2");

/** A dbx whose queries scan the given rows; the DynamicModel shapes and the executed SQL are recorded. */
function fakeDbx(rows: Model[] = []) {
  const shapes: Model[] = [];
  const executed: { sql: string; params: Model }[] = [];
  const app = {
    db: () => ({
      newQuery: (sql: string) => ({
        bind: (params: Model) => ({
          all: (out: Model[]) => {
            executed.push({ sql, params });
            out.push(...rows);
          },
        }),
      }),
    }),
  } as unknown as JsvmApp;
  const db = createDbx(app, {
    helpers: {
      DynamicModel: function (this: Model, shape: Model) {
        shapes.push(shape);
      } as never,
      arrayOf: () => [] as Model[],
      nullString: () => ({ null: "string" }),
      nullInt: () => ({ null: "int" }),
      nullFloat: () => ({ null: "float" }),
      nullBool: () => ({ null: "bool" }),
    },
  });
  return { db, shapes, executed };
}

describe("select without FROM", () => {
  it("compiles and runs select(...) without from() [cov:syntax.select-core.no-from]", () => {
    const query = select(literal(1).as("one"), add(2, 3).as("sum"), cast("x", "TEXT").as("text"));
    expect(query.compile()).toEqual({ sql: "SELECT 1 AS [[one]], ({:p0} + {:p1}) AS [[sum]], CAST({:p2} AS TEXT) AS [[text]]", params: { p0: 2, p1: 3, p2: "x" } });
    expect(compileQuery(query.node).kind).toBe("select");
    const { db, executed, shapes } = fakeDbx([{ one: 1, sum: 5, text: "x" }]);
    expect(db.select(literal(1).as("one"), add(2, 3).as("sum"), cast("x", "TEXT").as("text")).fetchOne()).toEqual({ one: 1, sum: 5, text: "x" });
    expect(executed[0]?.sql).toBe("SELECT 1 AS [[one]], ({:p0} + {:p1}) AS [[sum]], CAST({:p2} AS TEXT) AS [[text]] LIMIT 2");
    expect(shapes).toEqual([{ one: -0, sum: -0, text: "" }]);
  });

  it("keeps the same step usable with from(), and a scalar subquery of it", () => {
    const step = select(count().as("n"));
    expect(step.compile().sql).toBe("SELECT COUNT(*) AS [[n]]");
    expect(step.from(POSTS).compile().sql).toBe("SELECT COUNT(*) AS [[n]] FROM {{posts}}");
    expect(select(scalar(select(count().as("n")).from(POSTS)).as("total")).compile().sql).toBe("SELECT (SELECT COUNT(*) AS [[n]] FROM {{posts}}) AS [[total]]");
    const { from } = step;
    expect(from(MEMBERS).compile().sql).toBe("SELECT COUNT(*) AS [[n]] FROM {{members}}");
  });

  it("rejects a join without from() with PbQueryError", () => {
    const query = select(literal(1).as("one")).where(literal(1).eq(literal(1)) as never);
    expect(() => (query as unknown as { innerJoin(t: unknown): unknown }).innerJoin(POSTS)).toThrow(PbQueryError);
  });
});

describe("star() and starOf()", () => {
  it("render * over every source and alias.* over one, with the declared columns as output keys [cov:syntax.result-column.star] [cov:syntax.result-column.table-star]", () => {
    expect(select(star()).from(ITEMS).compile().sql).toBe("SELECT * FROM {{items}}");
    const joined = select(starOf(ITEMS), TAGS.label).from(ITEMS).leftJoin(TAGS).on(TAGS.ref.eq(ITEMS.ref));
    expect(joined.compile().sql).toBe("SELECT [[items]].*, [[tags.label]] AS [[label]] FROM {{items}} LEFT JOIN {{tags}} ON [[tags.ref]] = [[items.ref]]");
    const { db, shapes } = fakeDbx();
    db.select(starOf(ITEMS), TAGS.label).from(ITEMS).leftJoin(TAGS).on(TAGS.ref.eq(ITEMS.ref)).fetch();
    db.select(star()).from(ITEMS).leftJoin(BODIES).on(BODIES.body.eq(ITEMS.ref)).where(ITEMS.score.gt(1)).fetch();
    expect(shapes).toEqual([
      { ref: "", score: -0, label: { null: "string" } },
      { ref: "", score: -0, body: { null: "string" } },
    ]);
  });

  it("throws PbQueryError when a wildcard repeats an output key, at the step that adds the source", () => {
    expect(() => select(star()).from(ITEMS, TAGS)).toThrow(/Duplicate output key ref/);
    expect(() => select(star()).from(ITEMS).innerJoin(TAGS).on(TAGS.ref.eq(ITEMS.ref))).toThrow(PbQueryError);
    expect(() => select(starOf(ITEMS), TAGS.ref).from(ITEMS)).toThrow(/Duplicate output key ref/);
    expect(() => select(star(), ITEMS.ref.as("score")).from(ITEMS)).toThrow(PbQueryError);
    expect(() => select(star()).from(jsonRows("j", [{ a: "x" }], { a: "text" }))).toThrow(/jsonRows/);
    expect(() => starOf({} as never)).toThrow(PbQueryError);
  });

  it("names each column positionally or wraps BLOB columns by expanding the wildcard", () => {
    const UPPER = table("upper", { sF: f.text(), ok: f.text() });
    const { db, executed } = fakeDbx([{ c0: "a", c1: "b" }]);
    expect(db.select(star()).from(UPPER).fetch()).toEqual([{ sF: "a", ok: "b" }]);
    expect(executed[0]?.sql).toBe("SELECT [[upper.sF]] AS [[c0]], [[upper.ok]] AS [[c1]] FROM {{upper}}");
    const blobs = select(ITEMS.ref, cast(ITEMS.ref, "BLOB").as("bytes")).from(ITEMS).as("d");
    expect(select(starOf(blobs)).from(blobs).compile().sql).toBe(
      "SELECT [[d.ref]] AS [[ref]], hex([[d.bytes]]) AS [[bytes]] FROM (SELECT [[items.ref]] AS [[ref]], CAST([[items.ref]] AS BLOB) AS [[bytes]] FROM {{items}}) [[d]]",
    );
  });
});

describe("values()", () => {
  it("compiles VALUES rows with bound cells and runs as a query and a derived table [cov:syntax.select-core.values]", () => {
    const rows = values(["a", 1], ["b", literal(null)]);
    expect(rows.compile()).toEqual({ sql: "VALUES ({:p0}, {:p1}), ({:p2}, NULL)", params: { p0: "a", p1: 1, p2: "b" } });
    expect(compileQuery(rows.node).kind).toBe("values");
    const v = rows.as("v");
    expect(select(v.column1, v.column2).from(v).where(v.column1.ne("z")).compile()).toEqual({
      sql: "SELECT [[v.column1]] AS [[column1]], [[v.column2]] AS [[column2]] FROM (VALUES ({:p1}, {:p2}), ({:p3}, NULL)) [[v]] WHERE [[v.column1]] <> {:p0}",
      params: { p0: "z", p1: "a", p2: 1, p3: "b" },
    });
    const { db, shapes } = fakeDbx([{ column1: "a", column2: 1 }]);
    expect(db.values(["a", 1], ["b", literal(null)]).fetchFirst()).toEqual({ column1: "a", column2: 1 });
    expect(shapes).toEqual([{ column1: "", column2: { null: "float" } }]);
  });

  it("reads BLOB cells through hex() and rejects rows of different arity or mixed column kinds", () => {
    expect(values([literal(new Uint8Array([1]))]).compile().sql).toBe("SELECT hex([[column1]]) AS [[column1]] FROM (VALUES (X'01'))");
    expect(() => values(["a", 1], ["b"] as never)).toThrow(PbQueryError);
    expect(() => (values as (...rows: unknown[]) => unknown)()).toThrow(PbQueryError);
    expect(() => values(["a"], [1] as never)).toThrow(/mixes/);
  });
});

describe("several FROM sources, join groups and index hints", () => {
  it("renders FROM a, b and a parenthesized join group with nullable LEFT JOIN columns [cov:syntax.select-core.from-multiple] [cov:syntax.join-operator.comma] [cov:syntax.join-clause.nested] [cov:syntax.table-or-subquery.parenthesized-join]", () => {
    expect(select(ITEMS.ref, TAGS.label).from(ITEMS, TAGS).where(TAGS.ref.eq(ITEMS.ref)).compile().sql).toBe(
      "SELECT [[items.ref]] AS [[ref]], [[tags.label]] AS [[label]] FROM {{items}}, {{tags}} WHERE [[tags.ref]] = [[items.ref]]",
    );
    const group = joinGroup(TAGS).innerJoin(NOTES).on(NOTES.ref.eq(TAGS.ref));
    const query = select(ITEMS.ref, NOTES.body).from(ITEMS).leftJoin(group).on(TAGS.ref.eq(ITEMS.ref));
    expect(query.compile().sql).toBe(
      "SELECT [[items.ref]] AS [[ref]], [[notes.body]] AS [[body]] FROM {{items}} LEFT JOIN ({{tags}} INNER JOIN {{notes}} ON [[notes.ref]] = [[tags.ref]]) ON [[tags.ref]] = [[items.ref]]",
    );
    const { db, shapes } = fakeDbx();
    db.select(ITEMS.ref, NOTES.body).from(ITEMS).leftJoin(group).on(TAGS.ref.eq(ITEMS.ref)).fetch();
    db.select(TAGS.label, T2.label.as("other")).from(joinGroup(TAGS).leftJoin(T2).on(T2.ref.eq(TAGS.ref))).fetch();
    expect(shapes).toEqual([
      { ref: "", body: { null: "string" } },
      { label: "", other: { null: "string" } },
    ]);
  });

  it("renders INDEXED BY and NOT INDEXED after the alias and validates the index name [cov:syntax.table-or-subquery.indexed-by] [cov:syntax.table-or-subquery.not-indexed]", () => {
    expect(select(M2.id).from(indexedBy(M2, "idx_nick")).compile().sql).toBe("SELECT [[m2.id]] AS [[id]] FROM {{members}} [[m2]] INDEXED BY [[idx_nick]]");
    expect(select(POSTS.id).from(notIndexed(POSTS)).innerJoin(indexedBy(MEMBERS, "idx_m")).on(MEMBERS.id.eq(POSTS.author)).compile().sql).toBe(
      "SELECT [[posts.id]] AS [[id]] FROM {{posts}} NOT INDEXED INNER JOIN {{members}} INDEXED BY [[idx_m]] ON [[members.id]] = [[posts.author]]",
    );
    for (const name of ["a b", "x]]", "i;DROP"]) expect(() => indexedBy(POSTS, name)).toThrow(InvalidIdentifierError);
    expect(() => indexedBy(select(POSTS.id).from(POSTS).as("d") as never, "i")).toThrow(PbQueryError);
  });

  it("rejects a repeated alias across FROM sources and join groups", () => {
    expect(() => select(ITEMS.ref).from(ITEMS, ITEMS as never)).toThrow(/already in the query/);
    expect(() => joinGroup(TAGS).innerJoin(TAGS as never)).toThrow(/already in the join group/);
    expect(() => select(ITEMS.ref).from(ITEMS).innerJoin(joinGroup(ITEMS as never) as never)).toThrow(/already in the query/);
  });
});

describe("schema-qualified tables", () => {
  const MAIN_ITEMS = inSchema("main", ITEMS);
  const MAIN_TAGS = inSchema("main", TAGS);

  it("renders inSchema() tables as schema.name in FROM and JOIN [cov:syntax.table-or-subquery.schema-table]", () => {
    expect(select(star()).from(MAIN_ITEMS).compile().sql).toBe("SELECT * FROM {{main.items}}");
    expect(select(T2.label).from(MAIN_ITEMS).innerJoin(inSchema("main", T2)).on(T2.ref.eq(MAIN_ITEMS.ref)).compile().sql).toBe(
      "SELECT [[t2.label]] AS [[label]] FROM {{main.items}} INNER JOIN {{main.tags}} [[t2]] ON [[t2.ref]] = [[main.items.ref]]",
    );
    expect(select(MAIN_ITEMS.ref).from(indexedBy(MAIN_ITEMS, "idx_i")).compile().sql).toBe(
      "SELECT [[main.items.ref]] AS [[ref]] FROM {{main.items}} INDEXED BY [[idx_i]]",
    );
    expect(select(ITEMS.ref).from(ITEMS).compile().sql).toBe("SELECT [[items.ref]] AS [[ref]] FROM {{items}}");
  });

  it("renders the columns of a table named by its name as schema.name.column, also in subqueries, but not where a source shadows it [cov:syntax.expr.schema-table-column]", () => {
    const query = select(MAIN_ITEMS.ref, MAIN_TAGS.label)
      .from(MAIN_ITEMS)
      .leftJoin(MAIN_TAGS)
      .on(MAIN_TAGS.ref.eq(MAIN_ITEMS.ref))
      .where(MAIN_ITEMS.score.gt(scalar(select(count().as("n")).from(T2).where(T2.ref.eq(MAIN_ITEMS.ref)))))
      .orderBy(MAIN_ITEMS.score.desc());
    expect(query.compile()).toEqual({
      sql:
        "SELECT [[main.items.ref]] AS [[ref]], [[main.tags.label]] AS [[label]] FROM {{main.items}} LEFT JOIN {{main.tags}} ON [[main.tags.ref]] = [[main.items.ref]] " +
        "WHERE [[main.items.score]] > (SELECT COUNT(*) AS [[n]] FROM {{tags}} [[t2]] WHERE [[t2.ref]] = [[main.items.ref]]) ORDER BY [[main.items.score]] DESC",
      params: {},
    });
    expect(select(ITEMS.ref).from(MAIN_ITEMS).where(ITEMS.ref.in(select(ITEMS.ref).from(ITEMS))).compile().sql).toBe(
      "SELECT [[main.items.ref]] AS [[ref]] FROM {{main.items}} WHERE [[main.items.ref]] IN (SELECT [[items.ref]] AS [[ref]] FROM {{items}})",
    );
  });

  it("rejects a schema that is not a plain identifier and a non-table argument [cov:syntax.table-or-subquery.schema-table]", () => {
    for (const name of ["a b", "main.x", "x]]", ""]) expect(() => inSchema(name, ITEMS)).toThrow(PbQueryError);
    expect(() => inSchema("a b", ITEMS)).toThrow(InvalidIdentifierError);
    expect(() => inSchema("main", {} as never)).toThrow(/takes a table\(\) or collection\(\)/);
    expect(Object.isFrozen(MAIN_ITEMS)).toBe(true);
  });
});

describe("builders and determinism", () => {
  it("freeze every new builder and node, keep branches apart and compile the same input to the same SQL twice", () => {
    const step = select(star());
    const group = joinGroup(TAGS);
    const grouped = group.innerJoin(NOTES).on(NOTES.ref.eq(TAGS.ref));
    const hinted = indexedBy(ITEMS, "i");
    const rows = values([1, "a"]);
    for (const value of [step, step.node, group, grouped, hinted, rows, rows.node, star(), starOf(ITEMS)]) expect(Object.isFrozen(value)).toBe(true);
    const a = step.from(ITEMS);
    const b = step.from(TAGS);
    expect(a.compile().sql).toBe("SELECT * FROM {{items}}");
    expect(b.compile().sql).toBe("SELECT * FROM {{tags}}");
    expect(group).not.toBe(grouped);
    const query = select(ITEMS.ref).from(hinted, grouped).where(ITEMS.score.gt(1));
    expect(query.compile()).toEqual(query.compile());
    expect(rows.compile()).toEqual(rows.compile());
  });

  it("leaves 0.5.0 select SQL unchanged", () => {
    expect(select(POSTS.id).from(POSTS).leftJoin(MEMBERS).on(MEMBERS.id.eq(POSTS.author)).compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} LEFT JOIN {{members}} ON [[members.id]] = [[posts.author]]",
      params: {},
    });
    expect(Object.keys(select(POSTS.id).from(POSTS).node)).toEqual(["kind", "distinct", "items", "from", "joins", "where", "groupBy", "having", "orderBy"]);
  });
});

describe("table references, select cores and function arguments", () => {
  it("renders a table, an aliased table, a lone parenthesized source, a join and an unaliased compound member subquery [cov:syntax.table-or-subquery.table] [cov:syntax.table-or-subquery.alias] [cov:syntax.table-or-subquery.parenthesized] [cov:syntax.table-or-subquery.subquery] [cov:syntax.join-clause.single] [cov:syntax.select-core.from-join]", () => {
    expect(select(ITEMS.ref).from(ITEMS).compile().sql).toBe("SELECT [[items.ref]] AS [[ref]] FROM {{items}}");
    expect(select(I2.ref).from(I2).compile().sql).toBe("SELECT [[i2.ref]] AS [[ref]] FROM {{items}} [[i2]]");
    expect(select(ITEMS.ref).from(joinGroup(ITEMS)).compile().sql).toBe("SELECT [[items.ref]] AS [[ref]] FROM ({{items}} )");
    expect(select(ITEMS.ref, TAGS.label).from(ITEMS).innerJoin(TAGS).on(TAGS.ref.eq(ITEMS.ref)).compile().sql).toBe(
      "SELECT [[items.ref]] AS [[ref]], [[tags.label]] AS [[label]] FROM {{items}} INNER JOIN {{tags}} ON [[tags.ref]] = [[items.ref]]",
    );
    expect(select(ITEMS.ref).from(ITEMS).orderBy(ITEMS.ref.desc()).limit(1).union(select(TAGS.ref).from(TAGS)).compile().sql).toBe(
      "SELECT * FROM (SELECT [[items.ref]] AS [[ref]] FROM {{items}} ORDER BY [[items.ref]] DESC LIMIT 1) UNION SELECT [[tags.ref]] AS [[ref]] FROM {{tags}}",
    );
  });

  it("renders DISTINCT, expression result columns and GROUP BY, HAVING without GROUP BY, expression and COLLATE sort terms with LIMIT and OFFSET, and a compound ordered by an output column [cov:syntax.select-core.distinct] [cov:syntax.result-column.expr] [cov:syntax.select-core.group-by-expr] [cov:syntax.select-core.having-without-group] [cov:syntax.ordering-term.expr] [cov:syntax.ordering-term.collate] [cov:syntax.simple-select-stmt.order-limit] [cov:syntax.factored-select-stmt.compound] [cov:syntax.expr.column]", () => {
    expect(selectDistinct(TAGS.ref).from(TAGS).compile().sql).toBe("SELECT DISTINCT [[tags.ref]] AS [[ref]] FROM {{tags}}");
    expect(select(mod(ITEMS.score, 2).as("odd"), count().as("n")).from(ITEMS).groupBy(mod(ITEMS.score, 2)).orderBy(mod(ITEMS.score, 2).asc()).compile()).toEqual({
      sql: "SELECT ([[items.score]] % {:p0}) AS [[odd]], COUNT(*) AS [[n]] FROM {{items}} GROUP BY ([[items.score]] % {:p1}) ORDER BY ([[items.score]] % {:p2}) ASC",
      params: { p0: 2, p1: 2, p2: 2 },
    });
    expect(select(count().as("n")).from(ITEMS).having(count().gt(2)).compile()).toEqual({
      sql: "SELECT COUNT(*) AS [[n]] FROM {{items}} HAVING COUNT(*) > {:p0}",
      params: { p0: 2 },
    });
    expect(select(ITEMS.ref).from(ITEMS).orderBy(mul(ITEMS.score, -1).asc(), collate(ITEMS.ref, "NOCASE").desc()).limit(2).offset(1).compile()).toEqual({
      sql: "SELECT [[items.ref]] AS [[ref]] FROM {{items}} ORDER BY ([[items.score]] * {:p0}) ASC, ([[items.ref]] COLLATE NOCASE) DESC LIMIT 2 OFFSET 1",
      params: { p0: -1 },
    });
    expect(select(ITEMS.ref).from(ITEMS).union(select(TAGS.ref).from(TAGS)).orderBy("ref").compile().sql).toBe(
      "SELECT [[items.ref]] AS [[ref]] FROM {{items}} UNION SELECT [[tags.ref]] AS [[ref]] FROM {{tags}} ORDER BY [[ref]] ASC",
    );
  });

  it("renders function calls with expression, no, * , DISTINCT and ORDER BY arguments [cov:syntax.expr.function-call] [cov:syntax.function-arguments.exprs] [cov:syntax.function-arguments.none] [cov:syntax.function-arguments.star] [cov:syntax.function-arguments.distinct] [cov:syntax.function-arguments.order-by] [cov:syntax.simple-function-invocation.args] [cov:syntax.simple-function-invocation.no-args] [cov:syntax.simple-function-invocation.star]", () => {
    expect(select(fn.upper(ITEMS.ref).as("u"), fn.substr(ITEMS.ref, 1, 1).as("s")).from(ITEMS).compile()).toEqual({
      sql: "SELECT UPPER([[items.ref]]) AS [[u]], SUBSTR([[items.ref]], {:p0}, {:p1}) AS [[s]] FROM {{items}}",
      params: { p0: 1, p1: 1 },
    });
    const aggregates = select(fn.pi().as("p"), count().as("n"), countDistinct(mod(ITEMS.score, 2)).as("k"), fn.jsonGroupArray(ITEMS.ref, { orderBy: [ITEMS.ref.desc()] }).as("refs")).from(ITEMS);
    expect(aggregates.compile()).toEqual({
      sql:
        "SELECT PI() AS [[p]], COUNT(*) AS [[n]], COUNT(DISTINCT ([[items.score]] % {:p0})) AS [[k]], " +
        "JSON_GROUP_ARRAY([[items.ref]] ORDER BY [[items.ref]] DESC) AS [[refs]] FROM {{items}}",
      params: { p0: 2 },
    });
  });
});
