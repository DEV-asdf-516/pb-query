import { describe, expect, it } from "vitest";
import { EMPTY_CONDITION, InvalidIdentifierError, PbQueryError, and, collection, f, not, or, table } from "../src/index.js";
import { compileCondition } from "../src/compiler/sql.js";
import { compileFilter, compileRecordQuery, filter, recordQuery } from "../src/filter.js";
import { createDbx, createRecordSql, createRecords as jsvmRecords, dbxExp, type JsvmApp, type JsvmDbx, type JsvmRecordQuery } from "../src/jsvm.js";
import { createRecords as sdkRecords } from "../src/sdk.js";
import { add, caseWhen, collate, exists, fn, glob, keyset, match, notGlob, param, select, sql, unaryPlus } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const FTS = table("items_fts", { title: f.text(), ref: f.text() });
const ITEMS = table("items", { kind: f.select(["a", "b", "c"]), score: f.number(), at: f.date() });

const query = param.text("query");
const kind = param.oneOf("kind", ["a", "b"]);

/** Every value passed on to a native call, so a test can check that no slot, undefined or object reached it. */
function recorder() {
  const args: unknown[] = [];
  const node: object = new Proxy(function () {}, {
    get: () => (...values: unknown[]) => (args.push(...values), node),
    apply: () => node,
  });
  return { args, app: { db: () => node, recordQuery: () => node } as unknown as JsvmApp, dbx: { exp: (...values: unknown[]) => (args.push(...values), node) } as JsvmDbx };
}

function expectNoLeak(args: readonly unknown[]): void {
  for (const value of args) {
    if (typeof value !== "object" || value === null) continue;
    for (const entry of Object.values(value)) {
      expect(entry).not.toBeUndefined();
      expect(typeof entry === "object" && entry !== null).toBe(false);
    }
  }
}

describe("param", () => {
  it("builds frozen slots with frozen nodes and a frozen copy of the allowed values", () => {
    const list = ["a", "b"];
    const slot = param.oneOf("kind", list as unknown as readonly ["a", "b"]);
    list[0] = "z";
    expect(slot.node).toEqual({ kind: "param", name: "kind", slot: "oneOf", values: ["a", "b"] });
    expect(Object.isFrozen(slot)).toBe(true);
    expect(Object.isFrozen(slot.node)).toBe(true);
    expect(Object.isFrozen(slot.node.values)).toBe(true);
    expect(Object.keys(slot)).toEqual(["node"]);
    expect(param.int("n").node).toEqual({ kind: "param", name: "n", slot: "int" });
    expect(param.oneOf("n", [1, 2]).node.values).toEqual([1, 2]);
    expect(Object.isFrozen(param)).toBe(true);
  });

  it("rejects invalid names and allowed values", () => {
    expect(() => param.text("a-b")).toThrow(InvalidIdentifierError);
    expect(() => param.text("__proto__")).toThrow(InvalidIdentifierError);
    expect(() => param.oneOf("__proto__", ["a"])).toThrow(InvalidIdentifierError);
    expect(param.text("constructor").node.name).toBe("constructor");
    expect(() => param.oneOf("k", [] as never)).toThrow(PbQueryError);
    expect(() => param.oneOf("k", ["a", 1] as never)).toThrow(PbQueryError);
    expect(() => param.oneOf("k", [1, Number.NaN] as never)).toThrow(PbQueryError);
    expect(() => param.oneOf("k", undefined as never)).toThrow(PbQueryError);
  });
});

describe("slot placement", () => {
  it("places slots at SQL-only value positions", () => {
    expect(ITEMS.kind.eq(kind).node).toEqual({ kind: "exprCompare", op: "eq", left: ITEMS.kind.node, right: kind.node });
    expect(FTS.title.ne(query).node.kind).toBe("exprCompare");
    expect(unaryPlus(ITEMS.score).gte(param.int("min")).node).toMatchObject({ kind: "exprCompare", right: { kind: "param", name: "min" } });
    expect(collate(FTS.title, "NOCASE").lt(query).node).toMatchObject({ kind: "exprCompare", right: { name: "query" } });
    expect(ITEMS.score.between(param.int("lo"), 9).node).toMatchObject({ kind: "between", low: { kind: "param" }, high: { kind: "value", value: 9 } });
    expect(unaryPlus(ITEMS.score).notBetween(1, param.number("hi")).node).toMatchObject({ kind: "between", negated: true, high: { kind: "param" } });
    expect(glob(FTS.title, query).node).toMatchObject({ kind: "glob", pattern: { kind: "param" } });
    expect(notGlob(FTS.title, query).node).toMatchObject({ kind: "glob", negated: true, pattern: { kind: "param" } });
    expect(match(FTS, query).node).toMatchObject({ kind: "match", column: "items_fts", query: query.node });
    expect(match(FTS.title, query).node).toMatchObject({ kind: "match", column: "title", query: query.node });
  });

  it("builds a fixed-length exprIn for lists with a slot and keeps the other lists", () => {
    expect(ITEMS.kind.in(["c", kind]).node).toEqual({ kind: "exprIn", negated: false, expr: ITEMS.kind.node, values: ["c", kind.node] });
    expect(collate(FTS.title, "NOCASE").notIn([query]).node).toMatchObject({ kind: "exprIn", negated: true, values: [query.node] });
    expect(ITEMS.kind.in(["a"]).node.kind).toBe("in");
    expect(ITEMS.kind.notIn([])).toBe(EMPTY_CONDITION);
    expect(collate(FTS.title, "NOCASE").notIn([])).toBe(EMPTY_CONDITION);
  });

  it("rejects a slot that does not fit its field, MATCH query or GLOB pattern, as the types do", () => {
    for (const build of [
      () => ITEMS.kind.eq(query as never),
      () => ITEMS.kind.eq(param.oneOf("k", ["a", "z"]) as never),
      () => unaryPlus(ITEMS.kind).eq(param.oneOf("k", ["a", "d"]) as never),
      () => collate(FTS.title, "NOCASE").eq(param.int("n") as never),
      () => ITEMS.score.gt(query as never),
      () => ITEMS.kind.in(["a", param.text("k")] as never),
      () => unaryPlus(ITEMS.score).between(param.text("lo") as never, 9),
      () => match(FTS, param.int("n") as never),
      () => match(FTS.title, param.oneOf("n", [1, 2]) as never),
      () => glob(FTS.title, param.bool("b") as never),
    ]) {
      expect(build).toThrow(PbQueryError);
    }
    expect(ITEMS.at.lt(param.text("t")).node.kind).toBe("exprCompare");
    expect(match(FTS, param.oneOf("q", ["a", "b"])).node.kind).toBe("match");
  });

  it("keeps a slot below an operand of an empty notIn() list", () => {
    const withSlot = caseWhen(ITEMS.kind.eq(kind), 1).else(0);
    expect(withSlot.notIn([]).node).toMatchObject({ kind: "exprIn", negated: true, values: [] });
    expect(withSlot.in([]).node).toMatchObject({ kind: "exprIn", negated: false, values: [] });
    expect(caseWhen(ITEMS.kind.eq("a"), 1).else(0).notIn([])).toBe(EMPTY_CONDITION);
  });

  it("mixes slots with plain conditions under and(), or() and not()", () => {
    const both = and(ITEMS.score.gt(1), ITEMS.kind.eq(kind), FTS.title.eq(query).not());
    expect(both.node.kind).toBe("and");
    expect(or(ITEMS.score.gt(1), ITEMS.kind.eq(kind)).node.kind).toBe("or");
    expect(not(ITEMS.kind.eq(kind)).node.kind).toBe("not");
  });

  it("keeps or() over an empty branch when another branch holds a slot, and collapses it otherwise", () => {
    const slotted = or(ITEMS.kind.notIn([]), ITEMS.kind.eq(kind));
    expect(slotted.node).toEqual({ kind: "or", conditions: [EMPTY_CONDITION.node, ITEMS.kind.eq(kind).node] });
    expect(Object.isFrozen(slotted.node)).toBe(true);
    const nested = exists(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.nickname.eq(query)));
    expect(or(EMPTY_CONDITION, nested).node.kind).toBe("or");
    expect(or(EMPTY_CONDITION, ITEMS.kind.eq("a"))).toBe(EMPTY_CONDITION);
    expect(or(EMPTY_CONDITION, EMPTY_CONDITION)).toBe(EMPTY_CONDITION);
  });
});

describe("unbound slots", () => {
  const conditions = [
    ITEMS.kind.eq(kind),
    ITEMS.kind.in(["c", kind]),
    ITEMS.score.between(param.int("lo"), 9),
    glob(FTS.title, query),
    match(FTS, query),
    or(EMPTY_CONDITION, ITEMS.kind.eq(kind)),
    caseWhen(ITEMS.kind.eq(kind), 1).else(0).notIn([]),
    exists(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.nickname.eq(query))),
    and(ITEMS.score.gt(1), ITEMS.kind.eq(kind)),
  ];

  it("are rejected by compileCondition with and without a prefix, IN list paths included", () => {
    for (const condition of conditions) {
      expect(() => compileCondition(condition.node)).toThrow(PbQueryError);
      expect(() => compileCondition(condition.node)).toThrow(/has no value/);
      expect(() => compileCondition(condition.node, "a")).toThrow(/has no value/);
    }
    expect(() => compileCondition(ITEMS.kind.in([kind]).node)).toThrow(/slot kind/);
  });

  it("are rejected by dbxExp, createRecordSql, createDbx selects and writes and the Record API, before any native call", () => {
    for (const condition of conditions) {
      const { args, app, dbx } = recorder();
      expect(() => dbxExp(dbx, [ITEMS, FTS] as never, condition as never, "a")).toThrow(/has no value/);
      expect(() => createRecordSql(app as never, dbx).from(POSTS).where(condition as never).fetch()).toThrow(PbQueryError);
      expect(() => createDbx(app).select(ITEMS.score).from(ITEMS).where(condition as never).fetch()).toThrow(PbQueryError);
      expect(() => createDbx(app).deleteFrom(ITEMS).where(condition as never).execute()).toThrow(PbQueryError);
      expect(() => compileFilter(condition as never)).toThrow(PbQueryError);
      expect(() => compileRecordQuery(recordQuery().select(POSTS.id).from(POSTS).where(condition as never))).toThrow(PbQueryError);
      expect(() => select(ITEMS.score).from(ITEMS).where(condition as never).compile()).toThrow(PbQueryError);
      expectNoLeak(args);
    }
  });

  it("are rejected as plain values by every other builder", () => {
    const { args, app } = recorder();
    const leaks: (() => unknown)[] = [
      () => fn.lower(query as never),
      () => add(ITEMS.score, param.int("n") as never),
      () => caseWhen(ITEMS.score.gt(1), query as never),
      () => FTS.title.contains(query as never),
      () => POSTS.tags.any().eq(query as never),
      () => sql`${query as never}`,
      () => filter`${query as never}`,
      () => keyset([ITEMS.score.asc()] as const, { score: param.int("n") as never }),
      () => ITEMS.kind.inJson([kind as never]),
      () => createDbx(app).insertInto(ITEMS).values({ kind: kind as never, score: 1, at: "2024-01-01" }),
      () => createDbx(app).update(ITEMS).set({ score: param.int("n") as never }).allRows(),
    ];
    for (const leak of leaks) expect(leak).toThrow(PbQueryError);
    expectNoLeak(args);
  });
});

describe("Record writes", () => {
  const DOCS = collection("docs", "base", { data: f.json(), tags: f.select(["a", "b"], { multi: true }) });

  it("reject a slot or a slotted condition anywhere in a field, nested arrays and plain objects included, before any native call or request", async () => {
    const calls: string[] = [];
    const record = { set: () => calls.push("set"), collection: () => ({ name: "docs" }) };
    const app = { findCachedCollectionByNameOrId: () => calls.push("find"), findRecordById: () => (calls.push("find"), record), save: () => calls.push("save") };
    const pb = { collection: () => ({ create: async () => calls.push("create"), update: async () => calls.push("update") }) };
    for (const data of [{ data: query }, { tags: ["a"], data: ITEMS.kind.eq(kind) }, { data: { ...ITEMS.kind.eq(kind) } }, { tags: ["a", query] }, { data: { nested: query } }, { data: { list: [{ deep: [ITEMS.kind.eq(kind)] }] } }, { data: query.node }]) {
      expect(() => jsvmRecords(app as never).create(DOCS as never, data as never)).toThrow(/cannot be written/);
      expect(() => jsvmRecords(app as never).update(DOCS as never, "r1", data as never)).toThrow(/cannot be written/);
      expect(() => sdkRecords(pb as never).create(DOCS as never, data as never)).toThrow(/cannot be written/);
      expect(() => sdkRecords(pb as never).update(DOCS as never, "r1", data as never)).toThrow(/cannot be written/);
    }
    expect(calls).toEqual([]);
    const plain = { data: { node: { kind: "param", name: "q", slot: "text" } } };
    jsvmRecords(app as never).update(DOCS as never, "r1", plain as never, { returning: "none" });
    await sdkRecords(pb as never).update(DOCS as never, "r1", plain as never);
    expect(calls).toEqual(["find", "set", "save", "update"]);
    const cyclic: Record<string, unknown> = { node: { kind: "param", name: "q", slot: "text" } };
    cyclic.self = [cyclic];
    jsvmRecords(app as never).update(DOCS as never, "r1", { data: cyclic } as never, { returning: "none" });
    expect(calls).toEqual(["find", "set", "save", "update", "find", "set", "save"]);
  });

  it("reject a slot anywhere in the SDK extra fields before any request", async () => {
    const sent: unknown[] = [];
    const pb = { collection: () => ({ create: async (body: unknown) => sent.push(body), update: async (_id: string, body: unknown) => sent.push(body) }) };
    const cases = [
      { extra: { baseRevision: query }, key: "baseRevision" },
      { extra: { meta: { list: [{ deep: ITEMS.kind.eq(kind) }] } }, key: "meta" },
      { extra: { raw: query.node }, key: "raw" },
    ];
    for (const { extra, key } of cases) {
      const written = new RegExp(`cannot be written to ${key}`);
      expect(() => sdkRecords(pb as never).create(DOCS as never, { tags: ["a"] } as never, { extra } as never)).toThrow(written);
      expect(() => sdkRecords(pb as never).update(DOCS as never, "r1", {} as never, { extra } as never)).toThrow(written);
    }
    expect(sent).toEqual([]);
    const plain = { meta: { node: { kind: "param", name: "q", slot: "text" } } };
    await sdkRecords(pb as never).create(DOCS as never, { tags: ["a"] } as never, { extra: plain } as never);
    await sdkRecords(pb as never).update(DOCS as never, "r1", {} as never, { extra: plain } as never);
    expect(sent).toEqual([{ tags: ["a"], ...plain }, plain]);
  });
});

describe("native query stub", () => {
  it("records no call for a rejected Record query", () => {
    const calls: unknown[] = [];
    const query: JsvmRecordQuery = { andWhere: () => (calls.push(1), query), orderBy: () => query, limit: () => query, offset: () => query, all: () => undefined };
    const dbx: JsvmDbx = { exp: (...args: unknown[]) => (calls.push(args), args) };
    expect(() => createRecordSql({ recordQuery: () => query }, dbx).from(POSTS).where(POSTS.title.eq(param.text("t")) as never).fetch()).toThrow(PbQueryError);
    expect(calls).toEqual([]);
  });
});
