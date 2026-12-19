import { collection, f, or } from "pb-query";
import { createDbx, type JsvmApp } from "pb-query/jsvm";
import { add, cte, literal, recursiveCte, select } from "pb-query/sql";
import { attempt, rawRows, type RawApp } from "./raw-sql.js";

type App = JsvmApp & RawApp;

/** A hierarchy by name: parent names the parent row, "" at a root. */
const NODES = collection("cte_nodes", "base", { name: f.text({ required: true }), parent: f.text(), rank: f.number() });

const pair = (pbq: () => unknown, hand: () => unknown) => ({ pbq: attempt(pbq), hand: attempt(hand) });

function cases(app: App) {
  const db = createDbx(app);
  const named = { name: "" };
  const ancestors = recursiveCte("anc", select(NODES.name, NODES.parent).from(NODES).where(NODES.name.eq("c")), (self) =>
    select(NODES.name, NODES.parent).from(NODES).innerJoin(self).on(NODES.name.eq(self.parent)),
  );
  // Each row joins itself again: UNION ALL would never end, UNION drops the repeated rows and stops.
  const closure = recursiveCte(
    "anc",
    select(NODES.name, NODES.parent).from(NODES).where(NODES.name.eq("c")),
    (self) => select(NODES.name, NODES.parent).from(NODES).innerJoin(self).on(or(NODES.name.eq(self.parent), NODES.name.eq(self.name))),
    { distinct: true },
  );
  const walk = recursiveCte(
    "walk",
    select(NODES.name, literal(0).as("depth")).from(NODES).where(NODES.parent.eq("")),
    (self) => select(NODES.name, add(self.d, 1).as("depth")).from(NODES).innerJoin(self).on(NODES.parent.eq(self.n)),
    { columns: ["n", "d"] },
  );
  // Two recursive members: n + 1 while n < 3 and n + 10 while n < 2.
  const branches = recursiveCte("r", select(literal(1).as("n")), (self) => [
    select(add(self.n, 1).as("n")).from(self).where(self.n.lt(3)),
    select(add(self.n, 10).as("n")).from(self).where(self.n.lt(2)),
  ]);
  // No WHERE: the recursive query's LIMIT ends the walk; OFFSET skips the first row it emits.
  const counted = recursiveCte("r", select(literal(1).as("n")), (self) => select(add(self.m, 1).as("n")).from(self), {
    columns: ["m"],
    orderBy: ["n"],
    limit: 4,
    offset: 1,
  });
  const top = cte("top", select(NODES.name, NODES.rank).from(NODES).where(NODES.rank.gte(2)));
  const doubled = cte("doubled", select(top.name, add(top.rank, top.rank).as("twice")).from(top));
  const materialized = cte("m", select(NODES.name).from(NODES).where(NODES.rank.gt(0)), { materialized: true });
  const pairs = cte("pairs", select(NODES.name, NODES.rank).from(NODES).where(NODES.rank.gt(2)), { columns: ["k", "v"] });
  const inline = cte("m", select(NODES.name).from(NODES).where(NODES.rank.gt(0)), { materialized: false });
  return {
    ancestors: pair(
      () => db.withCtes(ancestors).select(ancestors.name).from(ancestors).orderBy(ancestors.name.asc()).fetch(),
      () =>
        rawRows(
          app,
          "WITH RECURSIVE anc AS (SELECT name, parent FROM cte_nodes WHERE name = {:a} UNION ALL SELECT n.name, n.parent FROM cte_nodes n INNER JOIN anc ON n.name = anc.parent) SELECT name FROM anc ORDER BY name",
          { a: "c" },
          named,
        ),
    ),
    distinct: pair(
      () => db.withCtes(closure).select(closure.name).from(closure).orderBy(closure.name.asc()).fetch(),
      () =>
        rawRows(
          app,
          "WITH RECURSIVE anc AS (SELECT name, parent FROM cte_nodes WHERE name = {:a} UNION SELECT n.name, n.parent FROM cte_nodes n INNER JOIN anc ON n.name = anc.parent OR n.name = anc.name) SELECT name FROM anc ORDER BY name",
          { a: "c" },
          named,
        ),
    ),
    walk: pair(
      () => db.withCtes(walk).select(walk.n, walk.d).from(walk).orderBy(walk.d.asc(), walk.n.asc()).limit(4).fetch(),
      () =>
        rawRows(
          app,
          "WITH RECURSIVE walk (n, d) AS (SELECT name, 0 FROM cte_nodes WHERE parent = {:a} UNION ALL SELECT c.name, walk.d + {:b} FROM cte_nodes c INNER JOIN walk ON c.parent = walk.n) SELECT n, d FROM walk ORDER BY d, n LIMIT 4",
          { a: "", b: 1 },
          { n: "", d: -0 },
        ),
    ),
    multipleMembers: pair(
      () => db.withCtes(branches).select(branches.n).from(branches).orderBy(branches.n.asc()).fetch(),
      () =>
        rawRows(
          app,
          "WITH RECURSIVE r (n) AS (SELECT 1 UNION ALL SELECT n + {:a} FROM r WHERE n < {:b} UNION ALL SELECT n + {:c} FROM r WHERE n < {:d}) SELECT n FROM r ORDER BY n",
          { a: 1, b: 3, c: 10, d: 2 },
          { n: -0 },
        ),
    ),
    orderLimit: pair(
      () => db.withCtes(counted).select(counted.m).from(counted).orderBy(counted.m.asc()).fetch(),
      () =>
        rawRows(app, "WITH RECURSIVE r (m) AS (SELECT 1 AS n UNION ALL SELECT m + {:a} FROM r ORDER BY n LIMIT 4 OFFSET 1) SELECT m FROM r ORDER BY m", { a: 1 }, { m: -0 }),
    ),
    chained: pair(
      () => db.withCtes(top, doubled).select(doubled.name, doubled.twice).from(doubled).orderBy(doubled.name.asc()).fetch(),
      () =>
        rawRows(
          app,
          "WITH top AS (SELECT name, rank FROM cte_nodes WHERE rank >= {:a}), doubled AS (SELECT name, rank + rank AS twice FROM top) SELECT name, twice FROM doubled ORDER BY name",
          { a: 2 },
          { name: "", twice: -0 },
        ),
    ),
    basic: pair(
      () => db.withCtes(top).select(top.name, top.rank).from(top).orderBy(top.name.asc()).limit(5).fetch(),
      () => rawRows(app, "WITH top AS (SELECT name, rank FROM cte_nodes WHERE rank >= {:a}) SELECT name, rank FROM top ORDER BY name LIMIT 5", { a: 2 }, { name: "", rank: -0 }),
    ),
    columnList: pair(
      () => db.withCtes(pairs).select(pairs.k, pairs.v).from(pairs).orderBy(pairs.v.desc()).fetch(),
      () => rawRows(app, "WITH pairs (k, v) AS (SELECT name, rank FROM cte_nodes WHERE rank > {:a}) SELECT k, v FROM pairs ORDER BY v DESC", { a: 2 }, { k: "", v: -0 }),
    ),
    materialized: pair(
      () => db.withCtes(materialized).select(materialized.name).from(materialized).orderBy(materialized.name.asc()).fetch(),
      () => rawRows(app, "WITH m AS MATERIALIZED (SELECT name FROM cte_nodes WHERE rank > {:a}) SELECT name FROM m ORDER BY name", { a: 0 }, named),
    ),
    notMaterialized: pair(
      () => db.withCtes(inline).select(inline.name).from(inline).orderBy(inline.name.asc()).fetch(),
      () => rawRows(app, "WITH m AS NOT MATERIALIZED (SELECT name FROM cte_nodes WHERE rank > {:a}) SELECT name FROM m ORDER BY name", { a: 0 }, named),
    ),
    compound: pair(
      () => db.withCtes(top).select(top.name).from(top).union(select(NODES.name).from(NODES).where(NODES.rank.eq(0))).orderBy("name").fetch(),
      () =>
        rawRows(
          app,
          "WITH top AS (SELECT name, rank FROM cte_nodes WHERE rank >= {:a}) SELECT name FROM top UNION SELECT name FROM cte_nodes WHERE rank = {:b} ORDER BY name",
          { a: 2, b: 0 },
          named,
        ),
    ),
    fetchOne: pair(
      () => db.withCtes(ancestors).select(ancestors.name).from(ancestors).where(ancestors.parent.eq("")).fetchOne(),
      () =>
        rawRows(
          app,
          "WITH RECURSIVE anc AS (SELECT name, parent FROM cte_nodes WHERE name = {:a} UNION ALL SELECT n.name, n.parent FROM cte_nodes n INNER JOIN anc ON n.name = anc.parent) SELECT name FROM anc WHERE parent = {:b}",
          { a: "c", b: "" },
          named,
        )[0],
    ),
    undeclared: attempt(() => db.select(doubled.name).from(doubled).fetch()),
    outOfOrder: attempt(() => db.withCtes(doubled, top).select(doubled.name).from(doubled).fetch()),
  };
}

export function run(app: App, name: string): unknown {
  try {
    if (name === "cases") return cases(app);
    return { error: `unknown case ${name}` };
  } catch (error) {
    return { error: String(error) };
  }
}
