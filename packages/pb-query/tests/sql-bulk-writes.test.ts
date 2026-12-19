import { describe, expect, it } from "vitest";
import { PbQueryError, UnsafeWriteError } from "../src/index.js";
import { createDbx, type JsvmApp } from "../src/jsvm.js";
import { fn, jsonRows, scalar, select } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const db = createDbx({} as JsvmApp);

describe("jsonRows bulk writes", () => {
  it("inserts from a jsonRows select as one statement with one JSON binding [cov:syntax.insert-stmt.select] [cov:fn.json_each/1] [cov:syntax.table-or-subquery.table-function]", () => {
    const rows = [
      { title: "a", score: 1, published: true },
      { title: "it's", score: 2.5, published: false },
    ];
    const src = jsonRows("src", rows, { title: "text", score: "number", published: "bool" });
    expect(db.insertInto(POSTS).select(select(src.title.as("title"), src.score.as("score"), src.published.as("published")).from(src)).compile()).toEqual({
      sql:
        "INSERT INTO {{posts}} ([[title]], [[score]], [[published]]) SELECT (json_extract([[src.value]], '$.title')) AS [[title]], " +
        "(json_extract([[src.value]], '$.score')) AS [[score]], (json_extract([[src.value]], '$.published')) AS [[published]] FROM json_each({:p0}) [[src]]",
      params: { p0: JSON.stringify(rows) },
    });
  });

  it("updates per key through coalesce(scalar()) over jsonRows, keeping values bound", () => {
    const src = jsonRows("src", [{ id: "p1", title: "x'); DROP TABLE posts; --" }], { id: "text", title: "text" });
    expect(
      db
        .update(POSTS)
        .set({ title: fn.coalesce(scalar(select(src.title.as("title")).from(src).where(src.id.eq(POSTS.id))), POSTS.title) })
        .where(POSTS.id.in(["p1", "p2"]))
        .compile(),
    ).toEqual({
      sql:
        "UPDATE {{posts}} SET [[title]] = COALESCE((SELECT (json_extract([[src.value]], '$.title')) AS [[title]] FROM json_each({:p0}) [[src]] " +
        "WHERE (json_extract([[src.value]], '$.id')) = [[posts.id]]), [[posts.title]]) WHERE [[posts.id]] IN ({:p1}, {:p2})",
      params: { p0: '[{"id":"p1","title":"x\'); DROP TABLE posts; --"}]', p1: "p1", p2: "p2" },
    });
  });

  it("declares columns by table fields: stored type, NULL-ability and select values are checked at runtime", () => {
    const rows = [{ status: "live" as const, score: 1, meta: null, tags: '["news"]' }];
    const columns = { status: POSTS.status, score: POSTS.score, meta: POSTS.meta, tags: POSTS.tags };
    const src = jsonRows("src", rows, columns);
    const query = select(src.status.as("status"), src.score.as("score"), src.meta.as("meta"), src.tags.as("tags")).from(src);
    const byKind = jsonRows("src", rows, { status: "text", score: "number", meta: "text?", tags: "text" });
    const kindQuery = select(byKind.status.as("status"), byKind.score.as("score"), byKind.meta.as("meta"), byKind.tags.as("tags")).from(byKind);
    expect(db.insertInto(POSTS).select(query).compile()).toEqual(db.insertInto(POSTS).select(kindQuery as never).compile());
    const row = rows[0] as (typeof rows)[0];
    const invalid = (change: object) => () => jsonRows("src", [row, { ...row, ...change } as never], columns);
    expect(invalid({ status: "gone" })).toThrow('jsonRows() row 1 column status must be one of draft, review, live, got "gone"');
    expect(invalid({ status: null })).toThrow("got null");
    expect(invalid({ score: "1" })).toThrow("must be number, got string");
    expect(invalid({ score: null })).toThrow(PbQueryError);
    expect(invalid({ meta: { views: 1 } })).toThrow("must be text, got object");
    expect(() => jsonRows("src", [], { a: undefined as never })).toThrow("unknown kind undefined");
  });

  it("rejects numbers whose JSON digits SQLite would store as another integer", () => {
    for (const kind of ["number", "number?", POSTS.score] as const) {
      for (const n of [127801656723022460, -(2 ** 53), 2 ** 53, 1e300, Number.POSITIVE_INFINITY, Number.NaN]) {
        expect(() => jsonRows("src", [{ n: 1 }, { n }], { n: kind }), String(n)).toThrow(`row 1 column n (${n}) has no exact JSON form`);
      }
      expect(() => jsonRows("src", [{ n: Number.MAX_SAFE_INTEGER }, { n: Number.MIN_SAFE_INTEGER }, { n: 1e-300 }, { n: 0.1 }], { n: kind })).not.toThrow();
    }
  });

  it("serializes the values it checked, not what toJSON() or a second getter read returns", () => {
    const params = (rows: readonly { readonly status: "live" | "draft" }[]) => {
      const src = jsonRows("src", rows, { status: POSTS.status });
      return select(src.status.as("status")).from(src).compile().params;
    };
    const withToJson = { status: "live" as const, toJSON: () => ({ status: "gone" }) };
    class Row {
      readonly status = "live" as const;
      toJSON() {
        return { status: "gone" };
      }
    }
    let reads = 0;
    const changing = {
      get status() {
        return (reads++ === 0 ? "live" : "gone") as "live";
      },
    };
    expect(params([withToJson, new Row(), changing])).toEqual({ p0: '[{"status":"live"},{"status":"live"},{"status":"live"}]' });
    expect(reads).toBe(1);
    const inherited = Object.create({ status: "draft" }) as { status: "draft" };
    expect(params([inherited])).toEqual({ p0: '[{"status":"draft"}]' });
    expect(params([{ status: "live", secret: "x" } as { status: "live" }])).toEqual({ p0: '[{"status":"live"}]' });
    const proto = jsonRows("src", [JSON.parse('{"__proto__":"x"}') as { ["__proto__"]: string }], { ["__proto__"]: "text" });
    expect(select(scalar(select(POSTS.id).from(POSTS)).as("id")).from(proto).compile().params).toEqual({ p0: '[{"__proto__":"x"}]' });
  });

  it("serializes the checked rows of an Array subclass, whatever its toJSON() or map() is", () => {
    type Row = { readonly status: "live" | "draft" };
    class WithToJson extends Array<Row> {
      toJSON() {
        return [{ status: "gone" }];
      }
    }
    class WithMap extends Array<Row> {
      override map(): never[] {
        return [];
      }
    }
    for (const rows of [new WithToJson(), new WithMap()]) {
      rows.push({ status: "live" }, { status: "draft" });
      const src = jsonRows("src", rows, { status: POSTS.status });
      expect(select(src.status.as("status")).from(src).compile().params).toEqual({ p0: '[{"status":"live"},{"status":"draft"}]' });
    }
  });

  it("rejects mismatched row values, bad identifiers, unknown insert keys and keeps the write guards", () => {
    expect(() => jsonRows("src", [{ n: "1" as never }], { n: "number" })).toThrow(PbQueryError);
    expect(() => jsonRows("src", [{ n: null as never }], { n: "number" })).toThrow(PbQueryError);
    expect(() => jsonRows("src", [{ n: null }], { n: "number?" })).not.toThrow();
    expect(() => jsonRows("src", [{ n: Number.NaN }], { n: "number" })).toThrow(PbQueryError);
    expect(() => jsonRows("s; drop", [], { n: "text" })).toThrow(PbQueryError);
    expect(() => jsonRows("src", [], { "a') --": "text" })).toThrow(PbQueryError);
    const src = jsonRows("src", [{ nope: "x" }], { nope: "text" });
    expect(() => db.insertInto(POSTS).select(select(src.nope.as("nope")).from(src) as never)).toThrow(PbQueryError);
    const nick = jsonRows("src", [{ nickname: "x" }], { nickname: "text" });
    expect(() => db.insertInto(MEMBERS).select(select(nick.nickname.as("nickname")).from(nick)).compile()).toThrow(UnsafeWriteError);
  });
});
