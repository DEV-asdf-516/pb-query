import { describe, expect, it } from "vitest";
import { InvalidIdentifierError, PbQueryError, and, f, not, or, table } from "../src/index.js";
import { filter } from "../src/filter.js";
import { dbxExp, type JsvmDbx } from "../src/jsvm.js";
import { add, caseWhen, collate, exists, glob, keyset, match, notGlob, select, sql, unaryPlus } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const FTS = table("items_fts", { title: f.text(), ref: f.text() });

function expectDeepFrozen(value: unknown, seen = new Set<unknown>()): void {
  if (typeof value !== "object" || value === null || seen.has(value)) return;
  seen.add(value);
  expect(Object.isFrozen(value)).toBe(true);
  for (const key of Object.keys(value)) expectDeepFrozen((value as Record<string, unknown>)[key], seen);
}

describe("DSL objects and nodes", () => {
  it("are frozen for every builder", () => {
    const sorts = [POSTS.score.desc(), POSTS.id.asc()] as const;
    const built: { readonly node: unknown }[] = [
      POSTS.score.eq(1),
      POSTS.score.gt(POSTS.score),
      POSTS.score.eq(add(POSTS.score, 1)),
      POSTS.status.in(["draft", "live"]),
      POSTS.status.notIn([]),
      POSTS.status.in(select(POSTS.status).from(POSTS)),
      POSTS.status.inJson(["draft"]),
      POSTS.status.inJson([]),
      POSTS.score.between(1, 2),
      POSTS.title.contains("a"),
      POSTS.tags.any().eq("news"),
      POSTS.body.isEmpty(),
      POSTS.author.isNull(),
      collate(POSTS.title, "NOCASE"),
      collate(POSTS.title, "NOCASE").eq("a"),
      collate(POSTS.title, "NOCASE").in(["a"]),
      collate(POSTS.title, "NOCASE").between("a", "b"),
      unaryPlus(POSTS.score).isNull(),
      caseWhen(POSTS.score.gt(1), 1),
      caseWhen(POSTS.score.gt(1), 1).when(POSTS.score.gt(0), 2),
      caseWhen(POSTS.score.gt(1), 1).else(0),
      sql`1 = 1`,
      sql.int`${POSTS.score}`,
      filter`score > ${1}`,
      keyset(sorts, { score: 1, id: "a" }),
      keyset([POSTS.score.asc()] as const, { score: 1 }),
      and(POSTS.score.gt(1), POSTS.score.lt(5)),
      or(POSTS.score.gt(1), POSTS.score.lt(5)),
      not(POSTS.score.gt(1)),
      POSTS.score.gt(1).and(POSTS.score.lt(5)),
      POSTS.score.gt(1).or(POSTS.score.lt(5)),
      POSTS.score.gt(1).not(),
      exists(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.id.eq(POSTS.author))),
      glob(POSTS.title, "a*"),
      notGlob(POSTS.title, "a*"),
      match(FTS, "a*"),
    ];
    for (const value of built) {
      expect(Object.isFrozen(value)).toBe(true);
      expectDeepFrozen(value.node);
    }
  });
});

describe("dbxExp() output", () => {
  const calls: unknown[][] = [];
  const dbx: JsvmDbx = {
    exp: (...args: unknown[]) => {
      calls.push(args);
      return { sql: args[0], params: args[1] };
    },
  };

  it("passes the compiled SQL and params to dbx.exp for a collection and a joined scope", () => {
    calls.length = 0;
    expect(dbxExp(dbx, POSTS, POSTS.score.gt(5).and(POSTS.status.in(["live"])), "b")).toEqual({
      sql: "[[posts.score]] > {:b_p0} AND [[posts.status]] IN ({:b_p1})",
      params: { b_p0: 5, b_p1: "live" },
    });
    expect(dbxExp(dbx, [POSTS, FTS], and(match(FTS, "a*"), FTS.ref.eq(POSTS.id)), "m")).toEqual({
      sql: "[[items_fts.items_fts]] MATCH {:m_p0} AND [[items_fts.ref]] = [[posts.id]]",
      params: { m_p0: "a*" },
    });
    expect(calls.every((args) => args.length === 2)).toBe(true);
  });

  it("throws the same errors for an empty scope, an undeclared slot and an invalid prefix", () => {
    expect(() => dbxExp(dbx, [] as never, POSTS.score.gt(1) as never, "a")).toThrow(new PbQueryError("dbxExp() scope must list at least one declared table"));
    expect(() => dbxExp(dbx, [POSTS, {}] as never, POSTS.score.gt(1) as never, "a")).toThrow(new PbQueryError("dbxExp() scope must list at least one declared table"));
    expect(() => dbxExp(dbx, [POSTS, null] as never, POSTS.score.gt(1) as never, "a")).toThrow(PbQueryError);
    const dynamic: string = "x;--";
    expect(() => dbxExp(dbx, POSTS, POSTS.score.gt(1), dynamic as never)).toThrow(InvalidIdentifierError);
    expect(() => dbxExp(dbx, [] as never, POSTS.score.gt(1) as never, dynamic as never)).toThrow(InvalidIdentifierError);
  });
});
