import { describe, expectTypeOf, it } from "vitest";
import { collection, f, table } from "../src/index.js";
import { createDbx, createRecordSql, type JsvmApp } from "../src/jsvm.js";
import { add, count, literal, scalar, select, star, values } from "../src/sql.js";

declare const app: JsvmApp;

const A = table("cp_a", { title: f.text(), rank: f.number() });
const B = table("cp_b", { title: f.text(), rank: f.number() });
const POSTS = collection("posts", "base", { title: f.text(), rank: f.number() });

describe("INTERSECT, EXCEPT and compound ORDER BY types", () => {
  it("type intersect like union and reject members of another row type [cov:syntax.compound-operator.intersect] [cov:syntax.compound-select-stmt.branch-limit]", () => {
    const check = () => {
      const rows = createDbx(app).select(A.title).from(A).limit(2).intersect(select(B.title).from(B)).fetch();
      expectTypeOf(rows).toEqualTypeOf<{ title: string }[]>();
      // @ts-expect-error: the member's row has rank, not title
      select(A.title).from(A).intersect(select(B.rank).from(B));
    };
    void check;
  });

  it("type except and a compound ORDER BY over output keys only [cov:syntax.compound-operator.except] [cov:syntax.compound-select-stmt.order-by] [cov:syntax.compound-select-stmt.limit] [cov:syntax.compound-select-stmt.limit-offset]", () => {
    const check = () => {
      const compound = createDbx(app).select(A.title, A.rank).from(A).except(select(B.title, B.rank).from(B));
      expectTypeOf(compound.orderBy("title", { key: "rank", direction: "desc", nulls: "first" }).limit(3).offset(add(0, 1)).fetch()).toEqualTypeOf<
        { title: string; rank: number }[]
      >();
      // @ts-expect-error: nope is not an output key
      compound.orderBy("nope");
      // @ts-expect-error: nulls takes first or last
      select(A.title).from(A).union(select(B.title).from(B)).orderBy({ key: "title", nulls: "middle" });
    };
    void check;
  });
});

describe("VALUES compound member types", () => {
  it("check VALUES column types against the first member's columns by position [cov:syntax.compound-select-stmt.values-branch]", () => {
    const check = () => {
      const rows = createDbx(app).select(A.title, A.rank).from(A).unionAll(createDbx(app).values(["z", 9])).fetch();
      expectTypeOf(rows).toEqualTypeOf<{ title: string; rank: number }[]>();
      select(A.title, A.rank).from(A).union(values(["z", 9], ["y", add(1, 2)]));
      // @ts-expect-error: column1 is a number where title is text
      select(A.title, A.rank).from(A).union(values([1, 9]));
      // @ts-expect-error: one column where the select has two
      select(A.title, A.rank).from(A).except(values(["z"]));
      // @ts-expect-error: a NULL cell where title is not nullable
      select(A.title, A.rank).from(A).intersect(values([literal(null), 9]));
      // @ts-expect-error: star() columns have no position in the type
      select(star()).from(A).union(values(["z", 9]));
      // Later compound steps check VALUES members against the first member's columns too.
      const chained = createDbx(app).select(A.title, A.rank).from(A).union(select(B.title, B.rank).from(B)).except(values(["z", 9])).orderBy("title");
      expectTypeOf(chained.fetch()).toEqualTypeOf<{ title: string; rank: number }[]>();
      // @ts-expect-error: column2 is text where rank is a number
      select(A.title, A.rank).from(A).union(select(B.title, B.rank).from(B)).unionAll(values(["z", "9"]));
      // @ts-expect-error: three columns where the compound has two
      createDbx(app).select(A.title, A.rank).from(A).intersect(select(B.title, B.rank).from(B)).limit(1).union(createDbx(app).values(["z", 9, 1]));
    };
    void check;
  });
});

describe("NULLS FIRST/LAST and paging expression types", () => {
  it("accept NULLS sorts in SQL orderBy and reject them in Record API orderBy [cov:syntax.ordering-term.nulls-first] [cov:syntax.ordering-term.nulls-last]", () => {
    const check = () => {
      select(A.title).from(A).orderBy(A.rank.asc().nullsFirst(), add(A.rank, 1).desc().nullsLast());
      // @ts-expect-error: a NULLS sort is SQL-only
      createRecordSql(app, {} as never).from(POSTS).orderBy(POSTS.rank.asc().nullsFirst());
    };
    void check;
  });

  it("accept integer counts and numeric expressions over no table as LIMIT/OFFSET [cov:syntax.select-stmt.limit-expr] [cov:syntax.select-stmt.limit-offset]", () => {
    const check = () => {
      select(A.title).from(A).limit(add(1, 1)).offset(scalar(select(count().as("n")).from(B)));
      select(A.title).from(A).limit(literal(2));
      // @ts-expect-error: a text expression is no count
      select(A.title).from(A).limit(literal("2"));
      // @ts-expect-error: a column of the query is no count
      select(A.title).from(A).limit(A.rank);
    };
    void check;
  });
});
