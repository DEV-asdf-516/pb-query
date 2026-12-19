import { describe, expect, it } from "vitest";
import { InvalidIdentifierError, PbQueryError, alias, f, table } from "../src/index.js";
import { patchNode } from "../src/ast/nodes.js";
import { insertValuesNode, sqlWriteNode, writeTableRef, type WriteNode } from "../src/ast/sql.js";
import { compileCondition, compileQuery, compileWrite, prepareCondition } from "../src/compiler/sql.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { cast, literal, param, scalar, select, type CastType } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

type Model = Record<string, unknown>;

const M2 = alias(MEMBERS, "m2");
const ITEMS = table("items", { ref: f.text(), score: f.number() });
const BYTES = [0, 255, 65];

/** A dbx whose every query scans the given rows; the DynamicModel shapes and the executed SQL are recorded. */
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
          execute: () => executed.push({ sql, params }),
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

/** The scanned value of a nullable slot: a Go wrapper whose valueOf() is the primitive. */
const wrapped = (value: unknown) => ({ valueOf: () => value });

describe("literal()", () => {
  it("serializes strings with doubled quotes, finite numbers, booleans as 1/0, NULL and bytes as X'hex', binding nothing [cov:syntax.expr.literal] [cov:syntax.literal-value.string] [cov:syntax.literal-value.numeric] [cov:syntax.literal-value.null] [cov:syntax.literal-value.blob] [cov:syntax.numeric-literal.integer] [cov:syntax.numeric-literal.decimal]", () => {
    const query = select(
      literal("it's; DROP TABLE posts; --").as("s"),
      literal(-1.5).as("n"),
      literal(9007199254740991).as("i"),
      literal(true).as("t"),
      literal(false).as("f"),
      literal(null).as("z"),
      literal(new Uint8Array(BYTES)).as("b"),
      literal(new Uint8Array(0)).as("e"),
    ).from(POSTS);
    expect(query.compile()).toEqual({
      sql:
        "SELECT 'it''s; DROP TABLE posts; --' AS [[s]], -1.5 AS [[n]], 9007199254740991 AS [[i]], 1 AS [[t]], 0 AS [[f]], NULL AS [[z]], " +
        "hex(X'00FF41') AS [[b]], hex(X'') AS [[e]] FROM {{posts}}",
      params: {},
    });
  });

  it("stays a literal in WHERE, so a comparison binds only the other operand", () => {
    const query = select(POSTS.id).from(POSTS).where(literal("a'b").eq(POSTS.title));
    expect(query.compile()).toEqual({ sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE 'a''b' = [[posts.title]]", params: {} });
  });

  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["an unsafe integer", 2 ** 53],
    ["an ArrayBuffer", new ArrayBuffer(2)],
    ["an array", [1, 2]],
    ["a Date", new Date(0)],
    ["a plain object", { x: 1 }],
    ["undefined", undefined],
    ["a bigint", 1n],
  ])("throws PbQueryError while building for %s", (_, value) => {
    expect(() => literal(value as never)).toThrow(PbQueryError);
  });

  it("rejects a string holding a dbx placeholder or quoting token with PbQueryError and keeps look-alikes", () => {
    for (const text of ["{:p0}", "a {{posts}} b", "[[posts.id]]", "x [[a b]] y", "{{a-b.c}}"]) {
      expect(() => literal(text)).toThrow(PbQueryError);
      expect(() => literal(text)).toThrow(/dbx rewrites/);
    }
    const query = select(literal("{p0} {: p} [x] {{}} [[]] {a}").as("s")).from(POSTS);
    expect(query.compile().sql).toBe("SELECT '{p0} {: p} [x] {{}} [[]] {a}' AS [[s]] FROM {{posts}}");
  });

  it("copies the bytes, so changing the caller's array later does not change the compiled SQL", () => {
    const bytes = new Uint8Array(BYTES);
    const query = select(literal(bytes).as("b")).from(POSTS);
    bytes[0] = 7;
    expect(query.compile().sql).toBe("SELECT hex(X'00FF41') AS [[b]] FROM {{posts}}");
  });
});

describe("cast()", () => {
  it("renders CAST(x AS type) for every type, binding a plain value, and wraps only the BLOB result column in hex() [cov:syntax.expr.cast] [cov:syntax.type-name.cast]", () => {
    const query = select(
      cast(POSTS.score, "TEXT").as("t"),
      cast("9007199254740993", "INTEGER").as("i"),
      cast(POSTS.title, "REAL").as("r"),
      cast(POSTS.title, "NUMERIC").as("n"),
      cast(POSTS.title, "BLOB").as("b"),
    )
      .from(POSTS)
      .where(cast(POSTS.score, "TEXT").eq("5"))
      .orderBy(cast(POSTS.title, "BLOB").asc());
    expect(query.compile()).toEqual({
      sql:
        "SELECT CAST([[posts.score]] AS TEXT) AS [[t]], CAST({:p0} AS INTEGER) AS [[i]], CAST([[posts.title]] AS REAL) AS [[r]], " +
        "CAST([[posts.title]] AS NUMERIC) AS [[n]], hex(CAST([[posts.title]] AS BLOB)) AS [[b]] FROM {{posts}} " +
        "WHERE CAST([[posts.score]] AS TEXT) = {:p1} ORDER BY CAST([[posts.title]] AS BLOB) ASC",
      params: { p0: "9007199254740993", p1: "5" },
    });
  });

  it("keeps NULL apart from a zero-length BLOB around hex() for a nullable operand and a LEFT JOIN column", () => {
    const query = select(cast(literal(null), "BLOB").as("z"), cast(M2.nickname, "BLOB").as("m"))
      .from(POSTS)
      .leftJoin(M2)
      .on(M2.id.eq(POSTS.author));
    expect(query.compile().sql).toBe(
      "SELECT CASE WHEN CAST(NULL AS BLOB) IS NULL THEN NULL ELSE hex(CAST(NULL AS BLOB)) END AS [[z]], " +
        "CASE WHEN CAST([[m2.nickname]] AS BLOB) IS NULL THEN NULL ELSE hex(CAST([[m2.nickname]] AS BLOB)) END AS [[m]] " +
        "FROM {{posts}} LEFT JOIN {{members}} [[m2]] ON [[m2.id]] = [[posts.author]]",
    );
  });

  it("binds a Uint8Array as one parameter, also under a nullable hex() wrapping, as a copy of the caller's bytes", () => {
    const bytes = new Uint8Array(BYTES);
    const plain = select(cast(bytes, "BLOB").as("b")).from(POSTS).compile();
    expect(plain.sql).toBe("SELECT hex(CAST({:p0} AS BLOB)) AS [[b]] FROM {{posts}}");
    expect(plain.params).toEqual({ p0: new Uint8Array(BYTES) });
    expect(plain.params["p0"]).not.toBe(bytes);
    const nullable = select(scalar(select(cast(bytes, "BLOB").as("b")).from(POSTS).limit(1)).as("s")).from(MEMBERS).compile();
    expect(nullable).toEqual({
      sql: "SELECT CASE WHEN (SELECT CAST({:p0} AS BLOB) AS [[b]] FROM {{posts}} LIMIT 1) IS NULL THEN NULL ELSE hex((SELECT CAST({:p0} AS BLOB) AS [[b]] FROM {{posts}} LIMIT 1)) END AS [[s]] FROM {{members}}",
      params: { p0: new Uint8Array(BYTES) },
    });
  });

  it("wraps the BLOB column of every compound member and no subquery column", () => {
    const query = select(cast(POSTS.title, "BLOB").as("b"))
      .from(POSTS)
      .where(POSTS.id.in(select(cast(MEMBERS.id, "TEXT").as("id")).from(MEMBERS)))
      .unionAll(select(cast(MEMBERS.nickname, "BLOB").as("b")).from(MEMBERS));
    expect(query.compile().sql).toBe(
      "SELECT hex(CAST([[posts.title]] AS BLOB)) AS [[b]] FROM {{posts}} WHERE [[posts.id]] IN (SELECT CAST([[members.id]] AS TEXT) AS [[id]] FROM {{members}}) " +
        "UNION ALL SELECT hex(CAST([[members.nickname]] AS BLOB)) AS [[b]] FROM {{members}}",
    );
  });

  it("throws InvalidIdentifierError for a type outside TEXT, INTEGER, REAL, NUMERIC, BLOB and for an alias that is no identifier", () => {
    for (const type of ["VARCHAR", "text", "TEXT) --", "BLOB; DROP TABLE posts"]) {
      expect(() => cast(POSTS.score, type as CastType)).toThrow(InvalidIdentifierError);
    }
    for (const name of ["x'y", "a;b", 'a"b', "a b", "1a"]) {
      expect(() => cast(POSTS.score, "TEXT").as(name)).toThrow(InvalidIdentifierError);
      expect(() => literal(1).as(name)).toThrow(InvalidIdentifierError);
    }
  });

  it("rejects an ArrayBuffer, an array and a slot as its operand with PbQueryError before anything compiles", () => {
    expect(() => cast(new ArrayBuffer(3) as never, "BLOB")).toThrow(PbQueryError);
    expect(() => cast([0, 255, 65] as never, "BLOB")).toThrow(PbQueryError);
    expect(() => cast(param.text("x") as never, "TEXT")).toThrow(/is not a plain value/);
  });
});

describe("plain values", () => {
  it("bind a Uint8Array as a copy and reject an ArrayBuffer or an array in comparisons, lists and writes", () => {
    const bytes = new Uint8Array(BYTES);
    const compiled = select(POSTS.id).from(POSTS).where(cast(POSTS.title, "BLOB").eq(bytes)).compile();
    expect(compiled).toEqual({ sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE CAST([[posts.title]] AS BLOB) = {:p0}", params: { p0: new Uint8Array(BYTES) } });
    const { db } = fakeDbx();
    expect(() => POSTS.title.eq(new ArrayBuffer(1) as never)).toThrow(PbQueryError);
    expect(() => POSTS.title.in([["a"]] as never)).toThrow(PbQueryError);
    expect(() => cast(POSTS.title, "BLOB").in([new ArrayBuffer(1)] as never)).toThrow(PbQueryError);
    expect(() => db.insertInto(POSTS).values({ title: ["a"] as never })).toThrow(PbQueryError);
    expect(() => db.insertInto(POSTS).values({ title: new ArrayBuffer(1) as never })).toThrow(PbQueryError);
  });

  it("reject a zero-length Uint8Array, which PocketBase binds as NULL, and point to literal(new Uint8Array(0))", () => {
    const { db } = fakeDbx();
    for (const build of [
      () => cast(new Uint8Array(0), "BLOB"),
      () => cast(POSTS.title, "BLOB").eq(new Uint8Array(0)),
      () => cast(POSTS.title, "BLOB").in([new Uint8Array(0)]),
      () => db.insertInto(POSTS).values({ title: new Uint8Array(0) as never }),
    ]) {
      expect(build).toThrow(PbQueryError);
      expect(build).toThrow(/literal\(new Uint8Array\(0\)\)/);
    }
    expect(select(POSTS.id).from(POSTS).where(cast(POSTS.title, "BLOB").eq(literal(new Uint8Array(0)))).compile()).toEqual({
      sql: "SELECT [[posts.id]] AS [[id]] FROM {{posts}} WHERE CAST([[posts.title]] AS BLOB) = X''",
      params: {},
    });
  });
});

describe("statement kinds", () => {
  const table = writeTableRef("posts", "posts", "base");
  const write = (kind: WriteNode["kind"]): WriteNode => {
    const node = sqlWriteNode(kind, table);
    return kind === "insert" ? patchNode(node, { values: insertValuesNode(["title"], ["a"]) }) : patchNode(node, { allRows: true });
  };

  it("compileQuery and compileWrite report the statement kind while compile() returns exactly { sql, params }", () => {
    const query = select(POSTS.id).from(POSTS);
    const compound = query.union(select(MEMBERS.id).from(MEMBERS));
    expect(compileQuery(query.node).kind).toBe("select");
    expect(compileQuery(compound.node).kind).toBe("compound");
    expect(compileWrite(write("insert")).kind).toBe("insert");
    expect(compileWrite(write("update")).kind).toBe("update");
    expect(compileWrite(write("delete")).kind).toBe("delete");
    expect(Object.keys(query.compile())).toEqual(["sql", "params"]);
    expect(Object.keys(compound.compile())).toEqual(["sql", "params"]);
    const { db } = fakeDbx();
    expect(db.insertInto(POSTS).values({ title: "a" }).compile()).toStrictEqual({ sql: "INSERT INTO {{posts}} ([[title]]) VALUES ({:p0})", params: { p0: "a" } });
    expect(db.deleteFrom(POSTS).allRows().compile()).toStrictEqual({ sql: "DELETE FROM {{posts}}", params: {} });
  });
});

describe("dbx BLOB columns", () => {
  it("scan the hex text into a Uint8Array, SQL NULL into null and a zero-length BLOB into an empty Uint8Array; no other column is decoded", () => {
    const { db, shapes, executed } = fakeDbx([{ b: "00FF41", e: "", z: null, m: wrapped("41"), t: "00FF41" }]);
    const rows = db
      .select(
        cast(POSTS.title, "BLOB").as("b"),
        literal(new Uint8Array(0)).as("e"),
        cast(literal(null), "BLOB").as("z"),
        cast(M2.nickname, "BLOB").as("m"),
        cast(POSTS.title, "TEXT").as("t"),
      )
      .from(POSTS)
      .leftJoin(M2)
      .on(M2.id.eq(POSTS.author))
      .fetch();
    expect(shapes).toEqual([{ b: "", e: "", z: { null: "string" }, m: { null: "string" }, t: "" }]);
    expect(rows).toEqual([{ b: new Uint8Array(BYTES), e: new Uint8Array(0), z: null, m: new Uint8Array([65]), t: "00FF41" }]);
    expect(rows[0]?.b).toBeInstanceOf(Uint8Array);
    expect(executed[0]?.sql).toContain("hex(CAST([[posts.title]] AS BLOB)) AS [[b]]");
  });

  it("keep a derived table's BLOB column a BLOB: the subquery returns it raw and the outer query wraps and decodes it", () => {
    const derived = select(POSTS.id, cast(POSTS.title, "BLOB").as("b")).from(POSTS).as("d");
    const query = select(derived.b, MEMBERS.id.as("mid")).from(MEMBERS).leftJoin(derived).on(derived.id.eq(MEMBERS.id));
    expect(query.compile().sql).toBe(
      "SELECT CASE WHEN [[d.b]] IS NULL THEN NULL ELSE hex([[d.b]]) END AS [[b]], [[members.id]] AS [[mid]] FROM {{members}} " +
        "LEFT JOIN (SELECT [[posts.id]] AS [[id]], CAST([[posts.title]] AS BLOB) AS [[b]] FROM {{posts}}) [[d]] ON [[d.id]] = [[members.id]]",
    );
    expect(select(derived.b).from(derived).compile().sql).toBe(
      "SELECT hex([[d.b]]) AS [[b]] FROM (SELECT [[posts.id]] AS [[id]], CAST([[posts.title]] AS BLOB) AS [[b]] FROM {{posts}}) [[d]]",
    );
    const { db, shapes } = fakeDbx([{ b: "00FF41", mid: "m1" }, { b: null, mid: "m2" }]);
    const rows = db.select(derived.b, MEMBERS.id.as("mid")).from(MEMBERS).leftJoin(derived).on(derived.id.eq(MEMBERS.id)).fetch();
    expect(shapes).toEqual([{ b: { null: "string" }, mid: "" }]);
    expect(rows).toEqual([
      { b: new Uint8Array(BYTES), mid: "m1" },
      { b: null, mid: "m2" },
    ]);
  });

  it("decode positional BLOB columns under their keys", () => {
    const { db, shapes } = fakeDbx([{ c0: "FF" }]);
    const rows = db.select(cast(POSTS.title, "BLOB").as("sF")).from(POSTS).fetch();
    expect(shapes).toEqual([{ c0: "" }]);
    expect(rows).toEqual([{ sF: new Uint8Array([255]) }]);
  });
});

describe("literal and cast nodes", () => {
  it("are frozen, every builder step returns a new frozen object and the same nodes compile to the same SQL and parameters twice", () => {
    const text = literal("a");
    const castText = cast(POSTS.score, "TEXT");
    for (const value of [text, text.node, castText, castText.node, literal(new Uint8Array(BYTES)).node]) expect(Object.isFrozen(value)).toBe(true);
    const base = select(castText.as("t")).from(POSTS);
    const left = base.where(castText.eq("1"));
    const right = base.where(text.eq(POSTS.title));
    expect(left).not.toBe(base);
    expect(Object.isFrozen(left)).toBe(true);
    expect(base.compile()).toEqual({ sql: "SELECT CAST([[posts.score]] AS TEXT) AS [[t]] FROM {{posts}}", params: {} });
    expect(right.compile().sql).toBe("SELECT CAST([[posts.score]] AS TEXT) AS [[t]] FROM {{posts}} WHERE 'a' = [[posts.title]]");
    const query = select(literal(new Uint8Array(BYTES)).as("b"), cast("9007199254740993", "INTEGER").as("i")).from(POSTS).where(cast(POSTS.title, "BLOB").eq(new Uint8Array(BYTES)));
    expect(compileQuery(query.node)).toEqual(compileQuery(query.node));
    expect(query.compile()).toEqual(query.compile());
  });

  it("compile through compileCondition and prepareCondition to the same SQL, parameters apart from slot names and errors", () => {
    const cases: [(v: unknown) => { node: never }, unknown, unknown][] = [
      [(v) => cast(ITEMS.score, "TEXT").eq(v as never) as never, param.text("t"), "5"],
      [(v) => cast(ITEMS.ref, "INTEGER").between(v as never, 9) as never, param.int("lo"), 3],
      [(v) => cast(ITEMS.ref, "BLOB").ne(v as never) as never, param.text("b"), "x"],
      [(v) => literal("x'y").eq(v as never).and(ITEMS.ref.eq("r")) as never, param.text("l"), "q"],
      [(v) => cast(ITEMS.score, "TEXT").in([v, "z"] as never) as never, param.text("i"), "a"],
    ];
    for (const [build, slot, value] of cases) {
      const plain = compileCondition(build(value).node, "s");
      const prepared = prepareCondition(build(slot).node, "s");
      expect(prepared.sql).toBe(plain.sql);
      const params = Object.fromEntries([...prepared.fixed, ...prepared.slotParams.map(([name]) => [name, value] as const)]);
      expect(params).toEqual(plain.params);
    }
    const literalOnly = literal(true).eq(literal(1) as never).node as never;
    expect(prepareCondition(literalOnly, "s").sql).toBe(compileCondition(literalOnly, "s").sql);
    expect(compileCondition(literalOnly, "s")).toEqual({ sql: "1 = 1", params: {} });
    const badType = () => cast(ITEMS.score, "DATE" as CastType);
    expect(badType).toThrow(InvalidIdentifierError);
    expect(() => compileCondition(cast(ITEMS.score, "TEXT").eq(param.text("t") as never).node as never, "s")).toThrow(/has no value/);
  });
});
