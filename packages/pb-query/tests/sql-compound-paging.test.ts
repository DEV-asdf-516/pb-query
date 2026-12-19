import { describe, expect, it } from "vitest";
import { PbQueryError, f, table } from "../src/index.js";
import { compileCondition, compileQuery, prepareCondition } from "../src/compiler/sql.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { add, cast, count, literal, scalar, select, star, values } from "../src/sql.js";

type Model = Record<string, unknown>;

const A = table("cp_a", { title: f.text(), note: f.number() });
const B = table("cp_b", { title: f.text(), note: f.number() });

/** A dbx whose queries scan no rows; the executed SQL is recorded. */
function fakeDbx() {
  const executed: string[] = [];
  const app = {
    db: () => ({
      newQuery: (sql: string) => ({
        bind: () => ({
          all: () => {
            executed.push(sql);
          },
        }),
      }),
    }),
  } as unknown as JsvmApp;
  const db = createDbx(app, {
    helpers: {
      DynamicModel: function () {} as never,
      arrayOf: () => [] as Model[],
      nullString: () => ({ null: "string" }),
      nullInt: () => ({ null: "int" }),
      nullFloat: () => ({ null: "float" }),
      nullBool: () => ({ null: "bool" }),
    },
  });
  return { db, executed };
}

const a = select(A.title).from(A);
const b = select(B.title).from(B);

describe("INTERSECT and EXCEPT", () => {
  it("compile INTERSECT and keep a branch limit inside its member [cov:syntax.compound-operator.intersect] [cov:syntax.compound-select-stmt.branch-limit]", () => {
    expect(a.limit(2).intersect(b).compile().sql).toBe(
      "SELECT * FROM (SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} LIMIT 2) INTERSECT SELECT [[cp_b.title]] AS [[title]] FROM {{cp_b}}",
    );
    expect(compileQuery(a.intersect(b).node).kind).toBe("compound");
  });

  it("compile EXCEPT with a final ORDER BY and LIMIT after the last member [cov:syntax.compound-operator.except] [cov:syntax.compound-select-stmt.order-by] [cov:syntax.compound-select-stmt.limit]", () => {
    expect(a.except(b).orderBy("title").limit(3).compile().sql).toBe(
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} EXCEPT SELECT [[cp_b.title]] AS [[title]] FROM {{cp_b}} ORDER BY [[title]] ASC LIMIT 3",
    );
    expect(a.union(b).except(b).intersect(a).compile().sql).toBe(
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} UNION SELECT [[cp_b.title]] AS [[title]] FROM {{cp_b}} EXCEPT SELECT [[cp_b.title]] AS [[title]] FROM {{cp_b}} INTERSECT SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}}",
    );
  });

  it("orders a compound by key with direction and NULL placement, positionally when the keys are renamed [cov:syntax.compound-select-stmt.limit-offset]", () => {
    const query = select(A.note).from(A).unionAll(select(B.note).from(B)).orderBy({ key: "note", direction: "desc", nulls: "last" }).limit(2).offset(add(0, 1));
    expect(query.compile()).toEqual({
      sql: "SELECT [[cp_a.note]] AS [[note]] FROM {{cp_a}} UNION ALL SELECT [[cp_b.note]] AS [[note]] FROM {{cp_b}} ORDER BY [[note]] DESC NULLS LAST LIMIT 2 OFFSET ({:p0} + {:p1})",
      params: { p0: 0, p1: 1 },
    });
    expect(compileQuery(query.node, true).sql).toBe(
      "SELECT [[cp_a.note]] AS [[c0]] FROM {{cp_a}} UNION ALL SELECT [[cp_b.note]] AS [[note]] FROM {{cp_b}} ORDER BY [[c0]] DESC NULLS LAST LIMIT 2 OFFSET ({:p0} + {:p1})",
    );
  });

  it("throws PbQueryError for an unknown compound ORDER BY key, direction or NULL placement", () => {
    const compound = a.union(b);
    expect(() => compound.orderBy("nope" as never)).toThrow(/nope is not an output column/);
    expect(() => compound.orderBy({ key: "title", direction: "up" as never })).toThrow(PbQueryError);
    expect(() => compound.orderBy({ key: "title", nulls: "middle" as never })).toThrow(PbQueryError);
  });

  it("leaves 0.5.0 union SQL unchanged", () => {
    expect(a.union(b).limit(1).offset(2).compile().sql).toBe(
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} UNION SELECT [[cp_b.title]] AS [[title]] FROM {{cp_b}} LIMIT 1 OFFSET 2",
    );
    expect(Object.keys(a.unionAll(b).node.rest[0] as object)).toEqual(["all", "query"]);
    expect(Object.keys(a.union(b).limit(1).node)).toEqual(["kind", "first", "rest", "limit"]);
  });
});

describe("VALUES compound members", () => {
  it("compile a VALUES member after a select and read its columns under the first member's keys [cov:syntax.compound-select-stmt.values-branch]", () => {
    const query = select(A.title, A.note).from(A).unionAll(values(["z", 9], [literal("y"), literal(1)]));
    expect(query.compile()).toEqual({
      sql: "SELECT [[cp_a.title]] AS [[title]], [[cp_a.note]] AS [[note]] FROM {{cp_a}} UNION ALL VALUES ({:p0}, {:p1}), ('y', 1)",
      params: { p0: "z", p1: 9 },
    });
    expect(query.node.rest[0]?.query.kind).toBe("sqlValues");
    // SQLite takes no ORDER BY or LIMIT after a bare VALUES, so a trailing VALUES member is wrapped then.
    expect(select(A.title).from(A).union(values(["z"])).orderBy("title").limit(2).compile().sql).toBe(
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} UNION SELECT * FROM (VALUES ({:p0})) ORDER BY [[title]] ASC LIMIT 2",
    );
    const blob = select(cast(A.title, "BLOB").as("bytes")).from(A).union(values([literal(new Uint8Array([1]))]));
    expect(compileQuery(blob.node).sql).toBe(
      "SELECT hex(CAST([[cp_a.title]] AS BLOB)) AS [[bytes]] FROM {{cp_a}} UNION SELECT hex([[column1]]) AS [[column1]] FROM (VALUES (X'01'))",
    );
  });

  it("throws PbQueryError for a VALUES member of another column count or scan kind, and lets a NULL column fit any", () => {
    expect(() => select(A.title, A.note).from(A).union(values(["z"]) as never)).toThrow(/has 1 columns; the compound query has 2/);
    expect(() => select(A.title, A.note).from(A).except(values([1, 2]) as never)).toThrow(/VALUES column1 scans as NUMERIC/);
    expect(() => select(A.title).from(A).union(select(B.title).from(B)).intersect(values([3]) as never)).toThrow(PbQueryError);
    expect(select(A.title, A.note).from(A).intersect(values([literal(null), 1]) as never).compile().sql).toContain("INTERSECT VALUES (NULL, {:p0})");
    expect(() => select(star()).from(A).union(values(["z", 1]) as never)).not.toThrow();
  });
});

describe("NULLS FIRST/LAST", () => {
  it("render NULLS FIRST on field and expression sorts [cov:syntax.ordering-term.nulls-first]", () => {
    expect(select(A.title).from(A).orderBy(A.note.asc().nullsFirst()).compile().sql).toBe(
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} ORDER BY [[cp_a.note]] ASC NULLS FIRST",
    );
    expect(select(A.title).from(A).orderBy(add(A.note, 1).asc().nullsFirst()).compile().sql).toBe(
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} ORDER BY ([[cp_a.note]] + {:p0}) ASC NULLS FIRST",
    );
  });

  it("render NULLS LAST, the last placement call winning, and keep plain sorts unchanged [cov:syntax.ordering-term.nulls-last]", () => {
    const sort = A.note.desc();
    expect(select(A.title).from(A).orderBy(sort.nullsFirst().nullsLast()).compile().sql).toBe(
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} ORDER BY [[cp_a.note]] DESC NULLS LAST",
    );
    expect(sort.node).toEqual({ kind: "sort", expr: A.note.node, direction: "desc" });
    expect(select(A.title).from(A).orderBy(sort).compile().sql).toBe("SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} ORDER BY [[cp_a.note]] DESC");
  });
});

describe("LIMIT/OFFSET expressions", () => {
  it("render integer expressions as LIMIT and OFFSET and keep them for fetchFirst [cov:syntax.select-stmt.limit-expr] [cov:syntax.select-stmt.limit-offset]", () => {
    const query = select(A.title).from(A).limit(add(1, 1)).offset(scalar(select(count().as("n")).from(B)));
    expect(query.compile()).toEqual({
      sql: "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} LIMIT ({:p0} + {:p1}) OFFSET (SELECT COUNT(*) AS [[n]] FROM {{cp_b}})",
      params: { p0: 1, p1: 1 },
    });
    expect(query.limit(5).compile().sql).toBe("SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} LIMIT 5 OFFSET (SELECT COUNT(*) AS [[n]] FROM {{cp_b}})");
    const { db, executed } = fakeDbx();
    db.select(A.title).from(A).limit(add(1, 1)).fetchFirst();
    expect(() => db.select(A.title).from(A).limit(add(1, 1)).fetchOne()).toThrow(/no cp_a row/);
    db.select(A.title).from(A).union(select(B.title).from(B)).limit(literal(3)).fetchFirst();
    db.select(A.title).from(A).limit(4).fetchFirst();
    expect(executed).toEqual([
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} LIMIT ({:p0} + {:p1})",
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} LIMIT 2",
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} UNION SELECT [[cp_b.title]] AS [[title]] FROM {{cp_b}} LIMIT 3",
      "SELECT [[cp_a.title]] AS [[title]] FROM {{cp_a}} LIMIT 1",
    ]);
  });

  it("throws PbQueryError for negative or fractional literal counts and non-numeric expressions", () => {
    expect(() => select(A.title).from(A).limit(-1)).toThrow(PbQueryError);
    expect(() => select(A.title).from(A).offset(1.5)).toThrow(PbQueryError);
    expect(() => a.union(b).limit(-2)).toThrow(/non-negative integer/);
    expect(() => select(A.title).from(A).limit(literal("2") as never)).toThrow(/numeric expression/);
    expect(() => select(A.title).from(A).limit("2" as never)).toThrow(PbQueryError);
  });
});

describe("compound and paging builders", () => {
  it("freeze every new node and builder, keep branches apart and compile deterministically", () => {
    const base = a.union(b);
    const ordered = base.orderBy("title");
    const limited = ordered.limit(add(1, 1));
    const sort = A.note.asc().nullsLast();
    for (const value of [base, ordered, ordered.node, ordered.node.orderBy, ordered.node.orderBy?.[0], limited, limited.node, sort, sort.node, a.except(b).node.rest[0]]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
    expect(base.node.orderBy).toBeUndefined();
    expect(limited.compile()).toEqual(limited.compile());
  });

  it("keeps compileCondition and prepareCondition equal for a NULLS-sorted scalar subquery condition", () => {
    const condition = scalar(select(B.title).from(B).orderBy(B.note.asc().nullsFirst()).limit(add(0, 1))).eq("x");
    const plain = compileCondition(condition.node, "w");
    const prepared = prepareCondition(condition.node, "w");
    expect(prepared.sql).toBe(plain.sql);
    expect(Object.fromEntries(prepared.fixed)).toEqual(plain.params);
  });
});
