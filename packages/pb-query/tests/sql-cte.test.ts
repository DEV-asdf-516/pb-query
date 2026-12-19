import { describe, expect, it } from "vitest";
import { PbQueryError, f, or, table } from "../src/index.js";
import { compileQuery } from "../src/compiler/sql.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { add, count, cte, literal, recursiveCte, scalar, select, star, values, withCtes } from "../src/sql.js";
import { CTE as CTE_KEY } from "../src/dsl/sql-with.js";

type Model = Record<string, unknown>;

const NODES = table("cte_nodes", { id: f.text(), parent: f.text(), name: f.text(), rank: f.number() });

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

const ancestors = recursiveCte("anc", select(NODES.id, NODES.parent).from(NODES).where(NODES.id.eq("c")), (self) =>
  select(NODES.id, NODES.parent).from(NODES).innerJoin(self).on(NODES.id.eq(self.parent)),
);

const ANC_SQL =
  "WITH RECURSIVE [[anc]] AS (SELECT [[cte_nodes.id]] AS [[id]], [[cte_nodes.parent]] AS [[parent]] FROM {{cte_nodes}} WHERE [[cte_nodes.id]] = {:p0} " +
  "UNION ALL SELECT [[cte_nodes.id]] AS [[id]], [[cte_nodes.parent]] AS [[parent]] FROM {{cte_nodes}} INNER JOIN [[anc]] ON [[cte_nodes.id]] = [[anc.parent]])";

describe("WITH and CTE references", () => {
  it("compile a CTE declared by withCtes and read through its fields [cov:syntax.with-clause.with] [cov:syntax.common-table-expression.basic] [cov:syntax.select-stmt.with]", () => {
    const named = cte("named", select(NODES.id, NODES.name).from(NODES).where(NODES.rank.gt(1)));
    const query = withCtes(named).select(named.name).from(named).where(named.id.ne("a"));
    expect(query.compile()).toEqual({
      sql: "WITH [[named]] AS (SELECT [[cte_nodes.id]] AS [[id]], [[cte_nodes.name]] AS [[name]] FROM {{cte_nodes}} WHERE [[cte_nodes.rank]] > {:p0}) SELECT [[named.name]] AS [[name]] FROM [[named]] WHERE [[named.id]] <> {:p1}",
      params: { p0: 1, p1: "a" },
    });
    expect(compileQuery(query.node).kind).toBe("select");
  });

  it("compile a column list, which renames the CTE's columns by position [cov:syntax.common-table-expression.column-list]", () => {
    const pairs = cte("pairs", select(NODES.id, NODES.rank).from(NODES), { columns: ["k", "v"] });
    expect(Object.keys(pairs).sort()).toEqual(["k", "v"]);
    expect(withCtes(pairs).select(pairs.k, pairs.v).from(pairs).compile().sql).toBe(
      "WITH [[pairs]] ([[k]], [[v]]) AS (SELECT [[cte_nodes.id]] AS [[id]], [[cte_nodes.rank]] AS [[rank]] FROM {{cte_nodes}}) SELECT [[pairs.k]] AS [[k]], [[pairs.v]] AS [[v]] FROM [[pairs]]",
    );
  });

  it("compile AS MATERIALIZED [cov:syntax.common-table-expression.materialized] [cov:syntax.with-clause.materialized]", () => {
    const m = cte("m", select(NODES.id).from(NODES), { materialized: true });
    expect(withCtes(m).select(star()).from(m).compile().sql).toBe("WITH [[m]] AS MATERIALIZED (SELECT [[cte_nodes.id]] AS [[id]] FROM {{cte_nodes}}) SELECT * FROM [[m]]");
  });

  it("compile AS NOT MATERIALIZED [cov:syntax.common-table-expression.not-materialized] [cov:syntax.with-clause.not-materialized]", () => {
    const m = cte("m", select(NODES.id).from(NODES), { materialized: false });
    expect(withCtes(m).select(m.id).from(m).compile().sql).toBe(
      "WITH [[m]] AS NOT MATERIALIZED (SELECT [[cte_nodes.id]] AS [[id]] FROM {{cte_nodes}}) SELECT [[m.id]] AS [[id]] FROM [[m]]",
    );
  });

  it("compile two CTEs where the second reads the first [cov:syntax.common-table-expression.multiple] [cov:syntax.with-clause.multiple]", () => {
    const top = cte("top", select(NODES.id, NODES.rank).from(NODES).where(NODES.rank.gte(2)));
    const doubled = cte("doubled", select(top.id, add(top.rank, top.rank).as("twice")).from(top));
    expect(withCtes(top, doubled).select(doubled.id, doubled.twice).from(doubled).compile()).toEqual({
      sql:
        "WITH [[top]] AS (SELECT [[cte_nodes.id]] AS [[id]], [[cte_nodes.rank]] AS [[rank]] FROM {{cte_nodes}} WHERE [[cte_nodes.rank]] >= {:p0}), " +
        "[[doubled]] AS (SELECT [[top.id]] AS [[id]], ([[top.rank]] + [[top.rank]]) AS [[twice]] FROM [[top]]) SELECT [[doubled.id]] AS [[id]], [[doubled.twice]] AS [[twice]] FROM [[doubled]]",
      params: { p0: 2 },
    });
  });

  it("compile WITH before a select with ORDER BY and LIMIT [cov:syntax.simple-select-stmt.with]", () => {
    const c = cte("c", select(literal(1).as("x")));
    expect(withCtes(c).select(c.x).from(c).orderBy(c.x.asc()).limit(1).compile().sql).toBe(
      "WITH [[c]] AS (SELECT 1 AS [[x]]) SELECT [[c.x]] AS [[x]] FROM [[c]] ORDER BY [[c.x]] ASC LIMIT 1",
    );
  });

  it("compile WITH before a compound, whose later members and final ORDER BY see the CTE [cov:syntax.compound-select-stmt.with]", () => {
    const c = cte("c", select(literal(1).as("x")));
    const query = withCtes(c).select(c.x).from(c).orderBy(c.x.asc()).limit(1).union(select(c.x).from(c)).orderBy("x");
    expect(query.compile().sql).toBe(
      "WITH [[c]] AS (SELECT 1 AS [[x]]) SELECT * FROM (SELECT [[c.x]] AS [[x]] FROM [[c]] ORDER BY [[c.x]] ASC LIMIT 1) UNION SELECT [[c.x]] AS [[x]] FROM [[c]] ORDER BY [[x]] ASC",
    );
    const own = withCtes(c).select(c.x).from(c);
    expect(select(literal(2).as("x")).union(own).compile().sql).toBe(
      "SELECT 2 AS [[x]] UNION SELECT * FROM (WITH [[c]] AS (SELECT 1 AS [[x]]) SELECT [[c.x]] AS [[x]] FROM [[c]])",
    );
  });

  it("compile WITH before a VALUES query and inside subqueries", () => {
    const c = cte("c", values([1], [2]));
    expect(withCtes(c).values([scalar(select(count().as("n")).from(c))]).compile().sql).toBe(
      "WITH [[c]] AS (VALUES ({:p0}), ({:p1})) VALUES ((SELECT COUNT(*) AS [[n]] FROM [[c]]))",
    );
    const inner = withCtes(c).select(c.column1).from(c);
    expect(select(star()).from(inner.as("d")).compile().sql).toBe(
      "SELECT * FROM (WITH [[c]] AS (VALUES ({:p0}), ({:p1})) SELECT [[c.column1]] AS [[column1]] FROM [[c]]) [[d]]",
    );
  });
});

describe("WITH RECURSIVE", () => {
  it("compile anchor UNION ALL a member over the CTE itself [cov:syntax.with-clause.recursive] [cov:syntax.select-stmt.with-recursive] [cov:syntax.recursive-cte.union-all] [cov:syntax.cte-table-name.name]", () => {
    expect(withCtes(ancestors).select(ancestors.id).from(ancestors).compile()).toEqual({
      sql: `${ANC_SQL} SELECT [[anc.id]] AS [[id]] FROM [[anc]]`,
      params: { p0: "c" },
    });
  });

  it("compile anchor UNION member with distinct: true, so a repeated row ends the walk [cov:syntax.recursive-cte.union]", () => {
    const closure = recursiveCte(
      "anc",
      select(NODES.id, NODES.parent).from(NODES).where(NODES.id.eq("c")),
      (self) => select(NODES.id, NODES.parent).from(NODES).innerJoin(self).on(or(NODES.id.eq(self.parent), NODES.id.eq(self.id))),
      { distinct: true },
    );
    expect(withCtes(closure).select(closure.id).from(closure).compile().sql).toBe(
      "WITH RECURSIVE [[anc]] AS (SELECT [[cte_nodes.id]] AS [[id]], [[cte_nodes.parent]] AS [[parent]] FROM {{cte_nodes}} WHERE [[cte_nodes.id]] = {:p0} " +
        "UNION SELECT [[cte_nodes.id]] AS [[id]], [[cte_nodes.parent]] AS [[parent]] FROM {{cte_nodes}} INNER JOIN [[anc]] ON [[cte_nodes.id]] = [[anc.parent]] OR [[cte_nodes.id]] = [[anc.id]]) " +
        "SELECT [[anc.id]] AS [[id]] FROM [[anc]]",
    );
    const explicit = recursiveCte("anc", select(NODES.id, NODES.parent).from(NODES), (self) => select(self.id, self.parent).from(self), { distinct: false });
    expect(explicit[CTE_KEY].query).toMatchObject({ rest: [{ all: true }] });
    expect(ancestors[CTE_KEY].query).toMatchObject({ rest: [{ all: true }] });
  });

  it("compile a recursive CTE with a column list and a final ORDER BY and LIMIT [cov:syntax.cte-table-name.column-list] [cov:syntax.factored-select-stmt.with-recursive]", () => {
    const counter = recursiveCte("r", select(literal(1).as("n")), (self) => select(add(self.m, 1).as("n")).from(self).where(self.m.lt(3)), { columns: ["m"] });
    expect(withCtes(counter).select(counter.m).from(counter).orderBy(counter.m.asc()).limit(2).compile()).toEqual({
      sql: "WITH RECURSIVE [[r]] ([[m]]) AS (SELECT 1 AS [[n]] UNION ALL SELECT ([[r.m]] + {:p0}) AS [[n]] FROM [[r]] WHERE [[r.m]] < {:p1}) SELECT [[r.m]] AS [[m]] FROM [[r]] ORDER BY [[r.m]] ASC LIMIT 2",
      params: { p0: 1, p1: 3 },
    });
  });

  it("compile several recursive members joined to the anchor in order [cov:syntax.recursive-cte.multiple-recursive-selects]", () => {
    const r = recursiveCte("r", select(literal(1).as("n")), (self) => [
      select(add(self.n, 1).as("n")).from(self).where(self.n.lt(3)),
      select(add(self.n, 10).as("n")).from(self).where(self.n.lt(2)),
    ]);
    expect(withCtes(r).select(r.n).from(r).compile()).toEqual({
      sql:
        "WITH RECURSIVE [[r]] AS (SELECT 1 AS [[n]] UNION ALL SELECT ([[r.n]] + {:p0}) AS [[n]] FROM [[r]] WHERE [[r.n]] < {:p1} " +
        "UNION ALL SELECT ([[r.n]] + {:p2}) AS [[n]] FROM [[r]] WHERE [[r.n]] < {:p3}) SELECT [[r.n]] AS [[n]] FROM [[r]]",
      params: { p0: 1, p1: 3, p2: 10, p3: 2 },
    });
    const distinct = recursiveCte("r", select(literal(1).as("n")), (self) => [select(self.n).from(self), select(add(self.n, 1).as("n")).from(self)], { distinct: true });
    expect(withCtes(distinct).select(distinct.n).from(distinct).compile().sql).toBe(
      "WITH RECURSIVE [[r]] AS (SELECT 1 AS [[n]] UNION SELECT [[r.n]] AS [[n]] FROM [[r]] UNION SELECT ([[r.n]] + {:p0}) AS [[n]] FROM [[r]]) SELECT [[r.n]] AS [[n]] FROM [[r]]",
    );
    const single = recursiveCte("anc", select(NODES.id, NODES.parent).from(NODES).where(NODES.id.eq("c")), (self) => [
      select(NODES.id, NODES.parent).from(NODES).innerJoin(self).on(NODES.id.eq(self.parent)),
    ]);
    expect(withCtes(single).select(single.id).from(single).compile().sql).toBe(`${ANC_SQL} SELECT [[anc.id]] AS [[id]] FROM [[anc]]`);
    expect(Object.isFrozen(r[CTE_KEY].query)).toBe(true);
  });

  it("compile ORDER BY and LIMIT/OFFSET of the recursive query after its last member [cov:syntax.recursive-cte.order-limit]", () => {
    const r = recursiveCte("r", select(literal(1).as("n")), (self) => select(add(self.m, 1).as("n")).from(self), {
      columns: ["m"],
      orderBy: [{ key: "n", direction: "desc", nulls: "last" }],
      limit: 5,
      offset: 1,
    });
    expect(withCtes(r).select(r.m).from(r).compile()).toEqual({
      sql: "WITH RECURSIVE [[r]] ([[m]]) AS (SELECT 1 AS [[n]] UNION ALL SELECT ([[r.m]] + {:p0}) AS [[n]] FROM [[r]] ORDER BY [[n]] DESC NULLS LAST LIMIT 5 OFFSET 1) SELECT [[r.m]] AS [[m]] FROM [[r]]",
      params: { p0: 1 },
    });
    const two = recursiveCte("r", select(literal(1).as("n")), (self) => [select(add(self.n, 1).as("n")).from(self), select(add(self.n, 2).as("n")).from(self)], {
      orderBy: ["n"],
      limit: 3,
    });
    expect(withCtes(two).select(two.n).from(two).compile().sql).toBe(
      "WITH RECURSIVE [[r]] AS (SELECT 1 AS [[n]] UNION ALL SELECT ([[r.n]] + {:p0}) AS [[n]] FROM [[r]] UNION ALL SELECT ([[r.n]] + {:p1}) AS [[n]] FROM [[r]] ORDER BY [[n]] ASC LIMIT 3) SELECT [[r.n]] AS [[n]] FROM [[r]]",
    );
    expect("orderBy" in ancestors[CTE_KEY].query).toBe(false);
    expect("limit" in ancestors[CTE_KEY].query).toBe(false);
  });

  it("run the WITH clause through createDbx fetch, fetchFirst and fetchOne", () => {
    const { db, executed } = fakeDbx();
    const query = db.withCtes(ancestors).select(ancestors.id).from(ancestors);
    query.fetch();
    query.fetchFirst();
    expect(() => query.fetchOne()).toThrow(/no anc row matched/);
    db.withCtes(ancestors).select(ancestors.id).from(ancestors).union(select(NODES.id).from(NODES)).fetch();
    db.withCtes(ancestors).values([1]).fetch();
    expect(executed).toEqual([
      `${ANC_SQL} SELECT [[anc.id]] AS [[id]] FROM [[anc]]`,
      `${ANC_SQL} SELECT [[anc.id]] AS [[id]] FROM [[anc]] LIMIT 1`,
      `${ANC_SQL} SELECT [[anc.id]] AS [[id]] FROM [[anc]] LIMIT 2`,
      `${ANC_SQL} SELECT [[anc.id]] AS [[id]] FROM [[anc]] UNION SELECT [[cte_nodes.id]] AS [[id]] FROM {{cte_nodes}}`,
      `${ANC_SQL} VALUES ({:p1})`,
    ]);
  });

  it("reject a recursive member that does not read the CTE or whose columns differ from the anchor's", () => {
    const anchor = select(NODES.id, NODES.parent).from(NODES);
    expect(() => recursiveCte("anc", anchor, () => select(NODES.id, NODES.parent).from(NODES))).toThrow(/does not reference anc/);
    expect(() => recursiveCte("anc", anchor, (self) => select(self.id).from(self) as never)).toThrow(/has 1 columns; its anchor has 2/);
    expect(() => recursiveCte("anc", anchor, (self) => select(self.id, NODES.rank).from(self).crossJoin(NODES).withoutOn() as never)).toThrow(
      /reads rank as NUMERIC, but the anchor column parent at its position scans as TEXT/,
    );
  });

  it("reject any of several recursive members that does not read the CTE or whose columns differ from the anchor's, and an empty member list", () => {
    const anchor = select(NODES.id, NODES.parent).from(NODES);
    expect(() => recursiveCte("anc", anchor, (self) => [select(self.id, self.parent).from(self), select(NODES.id, NODES.parent).from(NODES)])).toThrow(
      /The recursive member 2 of CTE anc does not reference anc/,
    );
    expect(() => recursiveCte("anc", anchor, (self) => [select(self.id, self.parent).from(self), select(self.id).from(self) as never])).toThrow(
      /recursive member 2 of CTE anc has 1 columns; its anchor has 2/,
    );
    expect(() =>
      recursiveCte("anc", anchor, (self) => [select(self.id, NODES.rank).from(self).crossJoin(NODES).withoutOn() as never, select(self.id, self.parent).from(self)]),
    ).toThrow(/recursive member 1 of CTE anc reads rank as NUMERIC, but the anchor column parent at its position scans as TEXT/);
    expect(() => recursiveCte("anc", anchor, () => [] as never)).toThrow(PbQueryError);
    expect(() => recursiveCte("anc", anchor, () => [] as never)).toThrow(/needs at least one recursive member/);
  });

  it("reject a recursive ORDER BY key that is not an anchor output key, and a negative, fractional or unsafe count", () => {
    const anchor = select(literal(1).as("n"));
    const build = (options: object) => () => recursiveCte("r", anchor, (self) => select(add(self.n, 1).as("n")).from(self), options as never);
    expect(build({ orderBy: ["m"] })).toThrow(/orderBy key m is not an output column of the recursive CTE r \(n\)/);
    expect(build({ orderBy: [{ key: "n", direction: "up" }] })).toThrow(/direction must be "asc" or "desc"/);
    expect(build({ orderBy: [{ key: "n", nulls: "middle" }] })).toThrow(/nulls must be "first" or "last"/);
    expect(build({ limit: -1 })).toThrow(PbQueryError);
    expect(build({ limit: -1 })).toThrow(/limit must be a non-negative integer, got -1/);
    expect(build({ limit: 1.5 })).toThrow(/limit must be a non-negative integer, got 1.5/);
    expect(build({ limit: 2 ** 53 })).toThrow(/limit must be a non-negative integer/);
    expect(build({ offset: -2 })).toThrow(/offset must be a non-negative integer, got -2/);
  });
});

describe("CTE scope and validation", () => {
  it("throw when a CTE is read outside a WITH clause that declares it, or before it is declared", () => {
    const c = cte("c", select(NODES.id).from(NODES));
    const d = cte("d", select(c.id).from(c));
    expect(() => select(c.id).from(c).compile()).toThrow(PbQueryError);
    expect(() => select(c.id).from(c).compile()).toThrow(/CTE c is not declared here/);
    expect(() => withCtes(d).select(d.id).from(d).compile()).toThrow(/CTE c is not declared here/);
    expect(() => withCtes(d, c).select(d.id).from(d).compile()).toThrow(/CTE c is not declared here/);
    expect(withCtes(c).select(c.id).from(c).union(select(NODES.id).from(NODES).where(NODES.id.in(select(c.id).from(c)))).compile().sql).toBe(
      "WITH [[c]] AS (SELECT [[cte_nodes.id]] AS [[id]] FROM {{cte_nodes}}) SELECT [[c.id]] AS [[id]] FROM [[c]] UNION SELECT [[cte_nodes.id]] AS [[id]] FROM {{cte_nodes}} WHERE [[cte_nodes.id]] IN (SELECT [[c.id]] AS [[id]] FROM [[c]])",
    );
    const { db } = fakeDbx();
    expect(() => db.select(c.id).from(c).fetch()).toThrow(/CTE c is not declared here/);
  });

  it("reject bad names, column lists, duplicate CTEs and other withCtes arguments", () => {
    const query = select(NODES.id, NODES.name).from(NODES);
    expect(() => cte("bad name", query)).toThrow(PbQueryError);
    expect(() => cte("c", query, { columns: ["a"] } as never)).toThrow(/lists 1 columns; its query has 2/);
    expect(() => cte("c", query, { columns: ["a", "a"] } as never)).toThrow(/lists the column a twice/);
    expect(() => cte("c", query, { columns: ["a", "b c"] })).toThrow(PbQueryError);
    const c = cte("c", query);
    expect(() => withCtes(c, cte("c", query) as never)).toThrow(/declares the CTE c twice/);
    expect(() => withCtes(NODES as never)).toThrow(/takes cte\(\) and recursiveCte\(\) declarations/);
    expect(() => (withCtes as () => unknown)()).toThrow(/needs at least one/);
  });
});

describe("CTE immutability and determinism", () => {
  it("freeze CTE sources, nodes and the starters, and leave the plain starters without WITH", () => {
    const c = cte("c", select(NODES.id).from(NODES), { columns: ["k"], materialized: true });
    const starts = withCtes(c);
    const query = starts.select(c.k).from(c);
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(starts)).toBe(true);
    expect(Object.isFrozen(query.node.with)).toBe(true);
    expect(Object.isFrozen(query.node.with?.ctes[0])).toBe(true);
    expect(Object.isFrozen(query.node.with?.ctes[0]?.columns)).toBe(true);
    expect(Object.isFrozen(ancestors)).toBe(true);
    const where = query.where(c.k.eq("x"));
    expect(where).not.toBe(query);
    expect(query.node.where.kind).toBe("empty");
    expect(where.node.with).toBe(query.node.with);
    expect("with" in select(NODES.id).from(NODES).node).toBe(false);
    expect("with" in values([1]).node).toBe(false);
  });

  it("compile the same WITH query to the same SQL every time", () => {
    const query = withCtes(ancestors).select(ancestors.id).from(ancestors);
    expect(query.compile()).toEqual(query.compile());
    expect(withCtes(ancestors).select(ancestors.id).from(ancestors).compile()).toEqual(query.compile());
  });
});
