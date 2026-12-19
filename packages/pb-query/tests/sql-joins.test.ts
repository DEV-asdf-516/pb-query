import { describe, expect, it } from "vitest";
import { InvalidIdentifierError, PbQueryError, alias, and, f, table } from "../src/index.js";
import { compileQuery } from "../src/compiler/sql.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { joinGroup, jsonRows, select, star, starOf } from "../src/sql.js";

type Model = Record<string, unknown>;

const L = table("jl", { k: f.text(), lv: f.number() });
const R = table("jr", { k: f.text(), rv: f.number() });
const NUM = table("jnum", { k: f.number(), nv: f.number() });
const OTHER = table("jo", { o: f.text() });
const R2 = alias(R, "r2");

/** A dbx whose queries scan no rows; the DynamicModel shapes and the executed SQL are recorded. */
function fakeDbx() {
  const shapes: Model[] = [];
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

describe("RIGHT and FULL joins", () => {
  it("compile RIGHT JOIN ... ON and scan the sources already in scope as nullable [cov:syntax.join-operator.right]", () => {
    const query = select(L.lv, R.rv).from(L).rightJoin(R).on(R.k.eq(L.k));
    expect(query.compile().sql).toBe("SELECT [[jl.lv]] AS [[lv]], [[jr.rv]] AS [[rv]] FROM {{jl}} RIGHT JOIN {{jr}} ON [[jr.k]] = [[jl.k]]");
    const { db, shapes, executed } = fakeDbx();
    db.select(L.lv, R.rv, OTHER.o).from(L).innerJoin(R).on(R.k.eq(L.k)).rightJoin(OTHER).on(OTHER.o.eq(L.k)).fetch();
    expect(executed[0]).toBe(
      "SELECT [[jl.lv]] AS [[lv]], [[jr.rv]] AS [[rv]], [[jo.o]] AS [[o]] FROM {{jl}} INNER JOIN {{jr}} ON [[jr.k]] = [[jl.k]] RIGHT JOIN {{jo}} ON [[jo.o]] = [[jl.k]]",
    );
    expect(shapes).toEqual([{ lv: { null: "float" }, rv: { null: "float" }, o: "" }]);
  });

  it("compile FULL JOIN ... ON and scan both sides as nullable [cov:syntax.join-operator.full]", () => {
    expect(select(L.lv, R.rv).from(L).fullJoin(R).on(R.k.eq(L.k)).compile().sql).toBe(
      "SELECT [[jl.lv]] AS [[lv]], [[jr.rv]] AS [[rv]] FROM {{jl}} FULL JOIN {{jr}} ON [[jr.k]] = [[jl.k]]",
    );
    const { db, shapes } = fakeDbx();
    db.select(L.lv, R.rv).from(L).fullJoin(R).on(R.k.eq(L.k)).fetch();
    expect(shapes).toEqual([{ lv: { null: "float" }, rv: { null: "float" } }]);
  });
});

describe("USING, NATURAL and joins without ON", () => {
  it("compile USING with one merged star() column, read as COALESCE when the wildcard is expanded [cov:syntax.join-constraint.using]", () => {
    expect(select(star()).from(L).innerJoin(R).using("k").compile().sql).toBe("SELECT * FROM {{jl}} INNER JOIN {{jr}} USING ([[k]])");
    expect(select(L.lv).from(L).leftJoin(R2).using("k").compile().sql).toBe("SELECT [[jl.lv]] AS [[lv]] FROM {{jl}} LEFT JOIN {{jr}} [[r2]] USING ([[k]])");
    const right = select(star()).from(L).rightJoin(R).using("k");
    expect(compileQuery(right.node, true).sql).toBe(
      "SELECT COALESCE([[jl.k]], [[jr.k]]) AS [[c0]], [[jl.lv]] AS [[c1]], [[jr.rv]] AS [[c2]] FROM {{jl}} RIGHT JOIN {{jr}} USING ([[k]])",
    );
    const { db, shapes } = fakeDbx();
    db.select(star()).from(L).innerJoin(R).using("k").fetch();
    db.select(star()).from(L).leftJoin(R).using("k").fetch();
    db.select(star()).from(L).rightJoin(R).using("k").fetch();
    db.select(star()).from(L).fullJoin(R).using("k").fetch();
    db.select(starOf(L)).from(L).rightJoin(R).using("k").fetch();
    expect(shapes).toEqual([
      { k: "", lv: -0, rv: -0 },
      { k: "", lv: -0, rv: { null: "float" } },
      { k: "", lv: { null: "float" }, rv: -0 },
      { k: { null: "string" }, lv: { null: "float" }, rv: { null: "float" } },
      { k: { null: "string" }, lv: { null: "float" } },
    ]);
  });

  it("compile NATURAL joins of every kind, merging the declared columns both sides share [cov:syntax.join-operator.natural] [cov:syntax.join-operator.natural-left] [cov:syntax.join-operator.natural-right] [cov:syntax.join-operator.natural-full]", () => {
    expect(select(star()).from(L).naturalJoin(R).compile().sql).toBe("SELECT * FROM {{jl}} NATURAL JOIN {{jr}}");
    expect(select(L.lv).from(L).naturalLeftJoin(R).compile().sql).toBe("SELECT [[jl.lv]] AS [[lv]] FROM {{jl}} NATURAL LEFT JOIN {{jr}}");
    expect(select(L.lv).from(L).naturalRightJoin(R).compile().sql).toBe("SELECT [[jl.lv]] AS [[lv]] FROM {{jl}} NATURAL RIGHT JOIN {{jr}}");
    expect(select(L.lv).from(L).naturalFullJoin(R).compile().sql).toBe("SELECT [[jl.lv]] AS [[lv]] FROM {{jl}} NATURAL FULL JOIN {{jr}}");
    const keys = (query: { node: { items: readonly { kind: string; columns?: readonly { kind: string }[] }[] } }) => query.node.items[0]?.columns?.map((c) => c.kind);
    expect(keys(select(star()).from(L).naturalRightJoin(R))).toEqual(["exprAlias", "field", "field"]);
    expect(keys(select(star()).from(L).naturalJoin(OTHER))).toEqual(["field", "field", "field"]);
  });

  it("compile joins without ON for every kind and chain them [cov:syntax.join-constraint.none] [cov:syntax.join-clause.chain]", () => {
    const query = select(L.lv, R.rv, OTHER.o).from(L).innerJoin(R).withoutOn().leftJoin(OTHER).withoutOn();
    expect(query.compile().sql).toBe("SELECT [[jl.lv]] AS [[lv]], [[jr.rv]] AS [[rv]], [[jo.o]] AS [[o]] FROM {{jl}} INNER JOIN {{jr}} LEFT JOIN {{jo}}");
    expect(select(L.lv).from(L).crossJoin(R).withoutOn().compile().sql).toBe("SELECT [[jl.lv]] AS [[lv]] FROM {{jl}} CROSS JOIN {{jr}}");
    expect(select(L.lv).from(L).rightJoin(R).withoutOn().fullJoin(OTHER).withoutOn().compile().sql).toBe(
      "SELECT [[jl.lv]] AS [[lv]] FROM {{jl}} RIGHT JOIN {{jr}} FULL JOIN {{jo}}",
    );
    // An empty ON condition keeps its 0.5.0 text; only withoutOn() drops the clause.
    expect(select(L.lv).from(L).innerJoin(R).on(and()).compile().sql).toBe("SELECT [[jl.lv]] AS [[lv]] FROM {{jl}} INNER JOIN {{jr}} ON 1 = 1");
  });
});

describe("join runtime rejections", () => {
  it("throws PbQueryError when star() reads a RIGHT or FULL merged column whose sides scan differently, and runs source-qualified columns", () => {
    expect(() => select(star()).from(L).rightJoin(NUM).using("k")).toThrow(/merged column k of a RIGHT JOIN/);
    expect(() => select(star()).from(L).naturalFullJoin(NUM)).toThrow(PbQueryError);
    expect(select(L.k.as("lk"), NUM.k.as("nk")).from(L).fullJoin(NUM).using("k").compile().sql).toBe(
      "SELECT [[jl.k]] AS [[lk]], [[jnum.k]] AS [[nk]] FROM {{jl}} FULL JOIN {{jnum}} USING ([[k]])",
    );
    expect(select(star()).from(L).innerJoin(NUM).using("k").compile().sql).toBe("SELECT * FROM {{jl}} INNER JOIN {{jnum}} USING ([[k]])");
  });

  it("throws for USING columns not declared on both sides or not valid identifiers, and for joins without FROM", () => {
    expect(() => select(L.lv).from(L).innerJoin(R).using("lv" as never)).toThrow(/USING column lv is not declared on both sides/);
    expect(() => select(L.lv).from(L).innerJoin(R).using(...([] as unknown as ["k"]))).toThrow(PbQueryError);
    expect(() => select(L.lv).from(L).innerJoin(R).using("k]]" as never)).toThrow(InvalidIdentifierError);
    expect(() => select(L.lv).from(jsonRows("j", [{ k: "x" }], { k: "text" })).innerJoin(R).using("k" as never)).toThrow(PbQueryError);
    const step = select(L.lv) as unknown as { naturalJoin(t: unknown): unknown; rightJoin(t: unknown): unknown };
    expect(() => step.naturalJoin(R)).toThrow(/without FROM cannot join/);
    expect(() => step.rightJoin(R)).toThrow(PbQueryError);
    expect(() => select(L.lv).from(L).rightJoin(L as never)).toThrow(/already in the query/);
  });

  it("merges through a join group on the right side", () => {
    const group = joinGroup(R).innerJoin(OTHER).on(OTHER.o.eq(R.k));
    expect(select(star()).from(L).innerJoin(group).using("k").compile().sql).toBe(
      "SELECT * FROM {{jl}} INNER JOIN ({{jr}} INNER JOIN {{jo}} ON [[jo.o]] = [[jr.k]]) USING ([[k]])",
    );
  });
});

describe("join builders and determinism", () => {
  it("freeze every new step and node, keep branches apart and compile the same input to the same SQL twice", () => {
    const base = select(star()).from(L);
    const step = base.rightJoin(R);
    const using = step.using("k");
    const bare = select(L.lv, R.rv).from(L).rightJoin(R).withoutOn();
    const natural = base.naturalFullJoin(R);
    for (const value of [step, using, using.node, using.node.joins[0], using.node.joins[0]?.using, bare, bare.node.joins[0], natural, natural.node.items[0]]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
    expect(base.node.joins).toEqual([]);
    expect(bare.compile().sql).toBe("SELECT [[jl.lv]] AS [[lv]], [[jr.rv]] AS [[rv]] FROM {{jl}} RIGHT JOIN {{jr}}");
    expect(using.compile()).toEqual(using.compile());
    expect(natural.compile()).toEqual(natural.compile());
    expect(Object.keys(select(L.lv).from(L).innerJoin(R).on(R.k.eq(L.k)).node.joins[0] as object)).toEqual(["kind", "table", "on"]);
  });
});
