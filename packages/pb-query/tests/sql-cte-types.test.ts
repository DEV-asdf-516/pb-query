import { describe, expectTypeOf, it } from "vitest";
import { f, table } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { add, cte, literal, recursiveCte, select, star, values, withCtes } from "../src/sql.js";

declare const app: JsvmApp;

const NODES = table("cte_nodes", { id: f.text(), parent: f.text(), name: f.text(), rank: f.number() });
const OTHER = table("cte_other", { id: f.text(), score: f.number() });

describe("CTE types", () => {
  it("type a CTE's fields from its query and read them in withCtes statements [cov:syntax.with-clause.with] [cov:syntax.common-table-expression.basic] [cov:syntax.select-stmt.with]", () => {
    const check = () => {
      const named = cte("named", select(NODES.id, NODES.name).from(NODES).leftJoin(OTHER).on(OTHER.id.eq(NODES.id)));
      const rows = createDbx(app).withCtes(named).select(named.name).from(named).where(named.id.ne("a")).fetch();
      expectTypeOf(rows).toEqualTypeOf<{ name: string }[]>();
      const withScore = cte("ws", select(NODES.id, OTHER.score).from(NODES).leftJoin(OTHER).on(OTHER.id.eq(NODES.id)));
      expectTypeOf(withCtes(withScore).select(withScore.score).from(withScore).row).toEqualTypeOf<{ score: number | null } | undefined>();
      expectTypeOf(withCtes(named).select(star()).from(named).row).toEqualTypeOf<{ id: string; name: string } | undefined>();
      // @ts-expect-error: named is not in FROM
      withCtes(named).select(named.name).from(NODES).compile();
      // @ts-expect-error: a CTE body references no enclosing table
      cte("outer", select(NODES.id).from(OTHER));
      // @ts-expect-error: withCtes takes cte() declarations only
      withCtes(NODES);
    };
    void check;
  });

  it("type a column list by position and reject one of another length or with a repeated name [cov:syntax.common-table-expression.column-list]", () => {
    const check = () => {
      const pairs = cte("pairs", select(NODES.id, NODES.rank).from(NODES), { columns: ["k", "v"] });
      expectTypeOf(withCtes(pairs).select(pairs.k, pairs.v).from(pairs).row).toEqualTypeOf<{ k: string; v: number } | undefined>();
      expectTypeOf(cte("vals", values(["a", 1]), { columns: ["s", "n"] }).n.node.kind).toEqualTypeOf<"field">();
      // @ts-expect-error: one name for two columns
      cte("short", select(NODES.id, NODES.rank).from(NODES), { columns: ["k"] });
      // @ts-expect-error: k twice
      cte("twice", select(NODES.id, NODES.rank).from(NODES), { columns: ["k", "k"] });
      // @ts-expect-error: a star() select has no positional column types
      cte("starred", select(star()).from(NODES), { columns: ["a", "b", "c", "d"] });
    };
    void check;
  });

  it("type MATERIALIZED as a boolean option [cov:syntax.common-table-expression.materialized] [cov:syntax.with-clause.materialized]", () => {
    const check = () => {
      cte("m", select(NODES.id).from(NODES), { materialized: true });
      // @ts-expect-error: materialized is a boolean
      cte("m", select(NODES.id).from(NODES), { materialized: "yes" });
    };
    void check;
  });

  it("type NOT MATERIALIZED as materialized: false [cov:syntax.common-table-expression.not-materialized] [cov:syntax.with-clause.not-materialized]", () => {
    const check = () => {
      const m = cte("m", select(NODES.id).from(NODES), { materialized: false });
      expectTypeOf(withCtes(m).select(m.id).from(m).row).toEqualTypeOf<{ id: string } | undefined>();
    };
    void check;
  });

  it("type several CTEs where one reads another, and reject two with the same name [cov:syntax.common-table-expression.multiple] [cov:syntax.with-clause.multiple]", () => {
    const check = () => {
      const top = cte("top", select(NODES.id, NODES.rank).from(NODES));
      const doubled = cte("doubled", select(top.id, add(top.rank, top.rank).as("twice")).from(top));
      expectTypeOf(withCtes(top, doubled).select(doubled.twice).from(doubled).row).toEqualTypeOf<{ twice: number } | undefined>();
      // @ts-expect-error: two CTEs named top
      withCtes(top, cte("top", select(NODES.name).from(NODES)));
    };
    void check;
  });

  it("type WITH before a compound by the first member's row [cov:syntax.compound-select-stmt.with] [cov:syntax.simple-select-stmt.with]", () => {
    const check = () => {
      const c = cte("c", select(literal(1).as("x")));
      const rows = createDbx(app).withCtes(c).select(c.x).from(c).orderBy(c.x.asc()).limit(1).union(select(literal(2).as("x"))).fetch();
      expectTypeOf(rows).toEqualTypeOf<{ x: number }[]>();
    };
    void check;
  });
});

describe("recursive CTE types", () => {
  it("type self with the anchor's columns and the CTE by the anchor's row [cov:syntax.with-clause.recursive] [cov:syntax.select-stmt.with-recursive] [cov:syntax.recursive-cte.union-all] [cov:syntax.cte-table-name.name]", () => {
    const check = () => {
      const anc = recursiveCte("anc", select(NODES.id, NODES.parent).from(NODES).where(NODES.id.eq("c")), (self) => {
        expectTypeOf(self.parent.node.alias).toEqualTypeOf<string>();
        return select(NODES.id, NODES.parent).from(NODES).innerJoin(self).on(NODES.id.eq(self.parent));
      });
      expectTypeOf(createDbx(app).withCtes(anc).select(anc.id, anc.parent).from(anc).fetch()).toEqualTypeOf<{ id: string; parent: string }[]>();
    };
    void check;
  });

  it("reject a recursive member whose column types or count differ from the anchor's", () => {
    const check = () => {
      const anchor = select(NODES.id, NODES.parent).from(NODES);
      // @ts-expect-error: rank is a number where the anchor's parent is text
      recursiveCte("anc", anchor, (self) => select(self.id, NODES.rank).from(self).crossJoin(NODES).withoutOn());
      // @ts-expect-error: one column where the anchor has two
      recursiveCte("anc", anchor, (self) => select(self.id).from(self));
      // @ts-expect-error: the member references a table missing from its FROM
      recursiveCte("anc", anchor, (self) => select(self.id, OTHER.id.as("p")).from(self));
    };
    void check;
  });

  it("type distinct as a boolean option of recursiveCte only [cov:syntax.recursive-cte.union]", () => {
    const check = () => {
      const walk = recursiveCte("w", select(NODES.id).from(NODES), (self) => select(self.id).from(self), { distinct: true });
      expectTypeOf(withCtes(walk).select(walk.id).from(walk).row).toEqualTypeOf<{ id: string } | undefined>();
      // @ts-expect-error: distinct is a boolean
      recursiveCte("w", select(NODES.id).from(NODES), (self) => select(self.id).from(self), { distinct: "yes" });
      // @ts-expect-error: cte() has no recursive member to join
      cte("c", select(NODES.id).from(NODES), { distinct: true });
    };
    void check;
  });

  it("type a recursive column list by position in self and in the CTE [cov:syntax.cte-table-name.column-list] [cov:syntax.factored-select-stmt.with-recursive]", () => {
    const check = () => {
      const counter = recursiveCte("r", select(literal(1).as("n")), (self) => select(add(self.m, 1).as("n")).from(self).where(self.m.lt(3)), { columns: ["m"] });
      expectTypeOf(withCtes(counter).select(counter.m).from(counter).orderBy(counter.m.asc()).limit(2).row).toEqualTypeOf<{ m: number } | undefined>();
      // @ts-expect-error: two names for one column
      recursiveCte("r", select(literal(1).as("n")), (self) => select(add(self.a, 1).as("n")).from(self), { columns: ["a", "b"] });
    };
    void check;
  });

  it("type several recursive members as a non-empty tuple, each fitting the anchor's columns [cov:syntax.recursive-cte.multiple-recursive-selects]", () => {
    const check = () => {
      const r = recursiveCte("r", select(literal(1).as("n")), (self) => [
        select(add(self.n, 1).as("n")).from(self).where(self.n.lt(3)),
        select(add(self.n, 10).as("n")).from(self).where(self.n.lt(2)),
      ]);
      expectTypeOf(createDbx(app).withCtes(r).select(r.n).from(r).fetch()).toEqualTypeOf<{ n: number }[]>();
      const anchor = select(NODES.id, NODES.parent).from(NODES);
      // @ts-expect-error: the second member reads rank, a number, where the anchor's parent is text
      recursiveCte("anc", anchor, (self) => [select(self.id, self.parent).from(self), select(self.id, NODES.rank).from(self).crossJoin(NODES).withoutOn()]);
      // @ts-expect-error: the second member has one column where the anchor has two
      recursiveCte("anc", anchor, (self) => [select(self.id, self.parent).from(self), select(self.id).from(self)]);
      // @ts-expect-error: at least one member
      recursiveCte("anc", anchor, () => []);
    };
    void check;
  });

  it("type the recursive query's ORDER BY by the anchor's output keys and LIMIT/OFFSET as counts [cov:syntax.recursive-cte.order-limit]", () => {
    const check = () => {
      const r = recursiveCte("r", select(literal(1).as("n")), (self) => select(add(self.m, 1).as("n")).from(self), {
        columns: ["m"],
        orderBy: ["n", { key: "n", direction: "desc", nulls: "first" }],
        limit: 5,
        offset: 1,
      });
      expectTypeOf(withCtes(r).select(r.m).from(r).row).toEqualTypeOf<{ m: number } | undefined>();
      // @ts-expect-error: m names the CTE's column; the recursive query orders by the anchor's output key n
      recursiveCte("r", select(literal(1).as("n")), (self) => select(add(self.m, 1).as("n")).from(self), { columns: ["m"], orderBy: ["m"] });
      // @ts-expect-error: a count is a number
      recursiveCte("r", select(literal(1).as("n")), (self) => select(add(self.n, 1).as("n")).from(self), { limit: "5" });
      // @ts-expect-error: cte() has no recursive query to order
      cte("c", select(NODES.id).from(NODES), { orderBy: ["id"] });
    };
    void check;
  });
});
