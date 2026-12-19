import { describe, expectTypeOf, it } from "vitest";
import { createDbx, type JsvmApp, type SqlWriteNode } from "../src/jsvm.js";
import { fn, jsonRows, scalar, select } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;

describe("jsonRows and INSERT ... SELECT types", () => {
  it("types jsonRows columns by their declared kinds and scopes them to the alias [cov:fn.json_each/1] [cov:syntax.table-or-subquery.table-function]", () => {
    // Type-only: never executed.
    const check = () => {
      const src = jsonRows("src", [{ id: "a", n: 1, ok: true, note: null }], { id: "text", n: "number", ok: "bool", note: "text?" });
      const row = createDbx(app).select(src.id.as("id"), src.n.as("n"), src.ok.as("ok"), src.note.as("note")).from(src).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ id: string; n: number; ok: boolean; note: string | null }>();
      // @ts-expect-error a row value of the wrong kind
      jsonRows("src", [{ n: "1" }], { n: "number" });
    };
    void check;
  });

  it("accepts per-key updates through coalesce(scalar(), column) and inserts whose keys and values match the table", () => {
    const check = () => {
      const db = createDbx(app);
      const src = jsonRows("src", [{ id: "p1", title: "t", score: 2 }], { id: "text", title: "text", score: "number" });
      db.update(POSTS)
        .set({
          title: fn.coalesce(scalar(select(src.title.as("title")).from(src).where(src.id.eq(POSTS.id))), POSTS.title),
          score: fn.coalesce(scalar(select(src.score.as("score")).from(src).where(src.id.eq(POSTS.id))), POSTS.score),
        })
        .where(POSTS.id.in(["p1"]));
      db.insertInto(POSTS).select(select(src.title.as("title"), src.score.as("score")).from(src));
    };
    void check;
  });

  it("types columns declared by fields so a select field takes them without a cast, and keeps plain text out of it [cov:syntax.insert-stmt.select]", () => {
    const check = () => {
      const db = createDbx(app);
      const src = jsonRows("src", [{ status: "live", meta: null }], { status: POSTS.status, meta: POSTS.meta });
      const row = db.select(src.status.as("status"), src.meta.as("meta")).from(src).fetchOne();
      expectTypeOf(row).toEqualTypeOf<{ status: "draft" | "review" | "live"; meta: string | null }>();
      db.insertInto(POSTS).select(select(src.status.as("status"), src.meta.as("meta")).from(src));
      // @ts-expect-error not a value of the select field
      jsonRows("src", [{ status: "gone" }], { status: POSTS.status });
      const text = jsonRows("src", [{ status: "live" }], { status: "text" });
      // @ts-expect-error any string into a select column
      db.insertInto(POSTS).select(select(text.status.as("status")).from(text));
    };
    void check;
  });

  it("rejects a bare scalar() on a NOT NULL column and invalid INSERT ... SELECT queries", () => {
    const invalid = () => {
      const db = createDbx(app);
      const src = jsonRows("src", [{ id: "p1", title: "t", n: 1, maybe: null }], { id: "text", title: "text", n: "number", maybe: "text?" });
      // @ts-expect-error scalar() is nullable and title is NOT NULL
      db.update(POSTS).set({ title: scalar(select(src.title.as("title")).from(src).where(src.id.eq(POSTS.id))) }).allRows();
      // @ts-expect-error nope is not a field of posts
      db.insertInto(POSTS).select(select(src.title.as("nope")).from(src));
      // @ts-expect-error a number into a text column
      db.insertInto(POSTS).select(select(src.n.as("title")).from(src));
      // @ts-expect-error a nullable value into a NOT NULL column
      db.insertInto(POSTS).select(select(src.maybe.as("title")).from(src));
      // @ts-expect-error the select references members, which it never joins
      db.insertInto(POSTS).select(select(src.title.as("title")).from(src).where(MEMBERS.nickname.eq("x")));
    };
    void invalid;
  });
});

describe("SqlWriteNode", () => {
  it("keeps the exported 0.1.0 shape", () => {
    expectTypeOf<SqlWriteNode["rows"][number][number]>().toEqualTypeOf<SqlWriteNode["set"][number]>();
    expectTypeOf<SqlWriteNode["rows"][number][number][0]>().toEqualTypeOf<string>();
    expectTypeOf<SqlWriteNode["rows"][number][number][1]["kind"]>().toEqualTypeOf<"value">();
  });
});
