import { describe, expect, it } from "vitest";
import { PbQueryError, alias, asc, randomSort, rowidSort, type RecordCondition } from "../src/index.js";
import { compileFilter, compileRecordQuery, lower, path, recordQuery } from "../src/filter.js";
import {
  createRecords as createJsvmRecords,
  createRecordSql,
  type JsvmDbx,
  type JsvmRecordQuery,
  type JsvmRecordsApp,
  type JsvmWritableRecord,
  type RecordConstructor,
} from "../src/jsvm.js";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { collate, fn, glob, match, select, unaryPlus } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const P2 = alias(POSTS, "p2");
const notCalled = () => {
  throw new Error("the guard must fail before any request");
};
const pb = { filter: notCalled, collection: () => ({ getFullList: notCalled }) } as unknown as SdkClient;
const app = { findRecordsByFilter: notCalled, expandRecords: notCalled } as unknown as JsvmRecordsApp;

const sqlOnly = [
  ["exprIn", collate(POSTS.title, "NOCASE").in(["a"])],
  ["exprInQuery", collate(POSTS.title, "NOCASE").in(select(P2.title).from(P2))],
  ["between", POSTS.score.between(1, 2)],
  ["glob", glob(POSTS.title, "a*")],
  ["match", match(POSTS.title, "a")],
] as const;

describe("Record API isolation", () => {
  it.each(sqlOnly)("rejects a %s condition in Record filters and adapters", (kind, condition) => {
    const cast = condition as unknown as RecordCondition<"posts">;
    const message = new RegExp(`^${kind} conditions are SQL-only`);
    expect(() => compileFilter(cast)).toThrow(PbQueryError);
    expect(() => compileFilter(cast)).toThrow(message);
    expect(() => createRecords(pb).from(POSTS).where(cast).fetchAll()).toThrow(message);
    expect(() => createJsvmRecords(app).from(POSTS).where(cast).fetchAll()).toThrow(message);
  });

  it.each([
    ["collate", collate(POSTS.title, "NOCASE").asc()],
    ["fn", fn.lower(POSTS.title).asc()],
    ["unaryPlus", unaryPlus(POSTS.score).desc()],
  ] as const)("rejects a %s expression sort when the Record query compiles", (kind, sort) => {
    const message = `Record API sorts take fields; ${kind} sorts are SQL-only`;
    expect(() => compileRecordQuery(recordQuery().from(POSTS).orderBy(sort as never))).toThrow(new PbQueryError(message));
    expect(() => createRecords(pb).from(POSTS).orderBy(sort as never).fetchAll()).toThrow(message);
    expect(() => createJsvmRecords(app).from(POSTS).orderBy(sort as never).fetchAll()).toThrow(message);
  });

  it("compiles field and path sorts as before", () => {
    expect(compileRecordQuery(recordQuery().from(POSTS).orderBy(path(POSTS.author, MEMBERS.nickname).asc(), POSTS.score.desc())).sort).toBe(
      "author.nickname,-score",
    );
  });

  it.each([
    ["randomSort", randomSort],
    ["rowidSort", rowidSort.desc()],
    ["asc", asc(lower(POSTS.title))],
  ] as const)("keeps the Record sort %s out of createRecordSql", (_, sort) => {
    const native = { recordQuery: notCalled } as never;
    expect(() => createRecordSql(native, { exp: notCalled }, {}).from(POSTS).orderBy(sort as never)).toThrow("createRecordSql orderBy() takes field sorts");
  });

  it("compiles the new conditions in createRecordSql.where", () => {
    const calls: unknown[][] = [];
    const native: JsvmRecordQuery = {
      andWhere: (expression) => (calls.push(["andWhere", expression]), native),
      orderBy: () => native,
      limit: () => native,
      offset: () => native,
      all: () => undefined,
    };
    const dbx: JsvmDbx = { exp: (sql, params) => ({ sql, params }) };
    const helpers = { Record: function () {} as unknown as RecordConstructor, arrayOf: () => [] as unknown as JsvmWritableRecord[] };
    createRecordSql({ recordQuery: () => native }, dbx, { helpers })
      .from(POSTS)
      .where(collate(POSTS.title, "NOCASE").eq("a").and(glob(POSTS.title, "a*"), unaryPlus(POSTS.status).eq("live"), POSTS.score.between(1, 2)))
      .fetch();
    expect(calls).toEqual([
      [
        "andWhere",
        {
          sql: "([[posts.title]] COLLATE NOCASE) = {:p0} AND [[posts.title]] GLOB {:p1} AND (+[[posts.status]]) = {:p2} AND [[posts.score]] BETWEEN {:p3} AND {:p4}",
          params: { p0: "a", p1: "a*", p2: "live", p3: 1, p4: 2 },
        },
      ],
    ]);
  });
});
