import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoRowsError, PbQueryError, alias, and, collection, excerpt, f } from "../src/index.js";
import { createRecordSql, createRecords, type JsvmRecordsApp, type JsvmWritableRecord, type RecordConstructor } from "../src/jsvm.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

const STATS = collection("stats", "view", { id: f.text({ required: true }), cover: f.file() });
const P2 = alias(POSTS, "p2");

type Call = unknown[];
type NativeFilter = (query: unknown) => unknown;

const values: { readonly [name: string]: unknown } = { id: "a", title: "t", score: 2, tags: ["news"], meta: '{"views":3}' };
const native = (id: string) =>
  ({
    id,
    getString: (name: string) => (name === "id" ? id : String(values[name])),
    getFloat: (name: string) => values[name],
    getStringSlice: (name: string) => values[name],
  }) as unknown as JsvmWritableRecord;

/** An app that logs each finder call with what its filters do to the query, and answers with the given Records. */
function stub(records: JsvmWritableRecord[] = [native("a"), native("b")]) {
  const calls: Call[] = [];
  const applied = (filters: unknown[]): Call[] => {
    const steps: Call[] = [];
    const step = (name: string) => (...args: unknown[]) => {
      steps.push([name, ...args]);
      return query;
    };
    const query = { select: step("select"), andWhere: step("andWhere"), andOrderBy: step("andOrderBy"), limit: step("limit"), offset: step("offset") };
    for (const filter of filters) (filter as NativeFilter)(query);
    return steps;
  };
  const logged = (name: string, result: unknown) => (...args: unknown[]) => {
    calls.push([name, ...args]);
    return result;
  };
  const app = {
    findRecordById: (name: string, id: string, ...filters: unknown[]) => {
      calls.push(["findRecordById", name, id, ...applied(filters)]);
      return records[0];
    },
    findRecordsByIds: (name: string, ids: string[], ...filters: unknown[]) => {
      calls.push(["findRecordsByIds", name, ids, ...applied(filters)]);
      return records;
    },
    findAllRecords: logged("findAllRecords", records),
    findFirstRecordByData: logged("findFirstRecordByData", records[0]),
    findFirstRecordByFilter: logged("findFirstRecordByFilter", records[0]),
    findRecordsByFilter: logged("findRecordsByFilter", records),
    countRecords: logged("countRecords", 7),
    findRecordByViewFile: logged("findRecordByViewFile", records[0]),
  } as unknown as JsvmRecordsApp;
  return { app, calls, records, finders: createRecords(app) };
}

const expression = (sql: string, params: object) => ({ sql, params });

describe("native finders of createRecords()", () => {
  beforeEach(() => void vi.stubGlobal("$dbx", { exp: expression }));
  afterEach(() => void vi.unstubAllGlobals());

  it("findById passes the ID on and returns the native Record itself [api:jsvm.App.findRecordById]", () => {
    const { calls, records, finders } = stub();
    expect(finders.findById(POSTS, "a")).toBe(records[0]);
    expect(calls).toEqual([["findRecordById", "posts", "a"]]);
  });

  it("findById applies conditions and callbacks in their order, each with its own parameters [api:jsvm.findRecordById.filters]", () => {
    const { calls, finders } = stub();
    finders.findById(POSTS, "a", POSTS.published.eq(true), (q) => q.where(POSTS.score.gt(1)).orderBy(POSTS.score.desc(), POSTS.id.asc()).limit(2).offset(1), POSTS.title.ne("x"));
    expect(calls).toEqual([
      [
        "findRecordById",
        "posts",
        "a",
        ["andWhere", expression("[[posts.published]] = {:f0_p0}", { f0_p0: true })],
        ["andWhere", expression("[[posts.score]] > {:f1_p0}", { f1_p0: 1 })],
        ["andOrderBy", "[[posts.score]] DESC", "[[posts.id]] ASC"],
        ["limit", 2],
        ["offset", 1],
        ["andWhere", expression("[[posts.title]] <> {:f2_p0}", { f2_p0: "x" })],
      ],
    ]);
  });

  it("passes the errors of the app and of filters on unchanged [api:jsvm.findRecordById.not-found] [api:jsvm.findFirstRecordByFilter.not-found] [api:jsvm.findFirstRecordByData.refused-field]", () => {
    const failure = new Error("sql: no rows in result set");
    const fail = () => {
      throw failure;
    };
    const finders = createRecords({ findRecordById: fail, findFirstRecordByFilter: fail, findFirstRecordByData: fail } as unknown as JsvmRecordsApp);
    expect(() => finders.findById(POSTS, "a")).toThrow(failure);
    expect(() => finders.findFirstByFilter(POSTS, and())).toThrow(failure);
    expect(() => finders.findFirstByData(POSTS, POSTS.title, "x")).toThrow(failure);
    expect(() => stub().finders.findById(POSTS, "a", fail)).toThrow(failure);
  });

  it("findByIds makes one call and keeps the native order [api:jsvm.App.findRecordsByIds] [api:jsvm.findRecordsByIds.order] [api:jsvm.findRecordsByIds.filters]", () => {
    const { calls, records, finders } = stub();
    const found = finders.findByIds(POSTS, ["b", "x", "a", "b"], POSTS.score.gt(1), (q) => q.limit(0));
    expect(found).toHaveLength(2);
    found.forEach((record, i) => expect(record).toBe(records[i]));
    expect(calls).toEqual([["findRecordsByIds", "posts", ["b", "x", "a", "b"], ["andWhere", expression("[[posts.score]] > {:f0_p0}", { f0_p0: 1 })], ["limit", 0]]]);
  });

  it("findAll and count pass every condition as an expression [api:jsvm.App.findAllRecords] [api:jsvm.findAllRecords.expressions] [api:jsvm.App.countRecords] [api:jsvm.countRecords.expressions]", () => {
    const { calls, records, finders } = stub();
    expect(finders.findAll(POSTS)).toEqual(records);
    finders.findAll(POSTS, POSTS.score.gt(1), POSTS.score.lt(5));
    expect(finders.count(POSTS)).toBe(7);
    expect(finders.count(POSTS, POSTS.score.gt(1), POSTS.published.eq(true))).toBe(7);
    expect(calls).toEqual([
      ["findAllRecords", "posts"],
      ["findAllRecords", "posts", expression("[[posts.score]] > {:f0_p0}", { f0_p0: 1 }), expression("[[posts.score]] < {:f1_p0}", { f1_p0: 5 })],
      ["countRecords", "posts"],
      ["countRecords", "posts", expression("[[posts.score]] > {:f0_p0}", { f0_p0: 1 }), expression("[[posts.published]] = {:f1_p0}", { f1_p0: true })],
    ]);
  });

  it("findFirstByData passes the field name and the value [api:jsvm.App.findFirstRecordByData]", () => {
    const { calls, records, finders } = stub();
    expect(finders.findFirstByData(POSTS, POSTS.title, "t")).toBe(records[0]);
    finders.findFirstByData(POSTS, POSTS.score, 0);
    expect(calls).toEqual([["findFirstRecordByData", "posts", "title", "t"], ["findFirstRecordByData", "posts", "score", 0]]);
  });

  it("findFirstByData refuses foreign fields and kinds whose stored text is not the value before any call [api:jsvm.findFirstRecordByData.refused-field]", () => {
    const { calls, finders } = stub();
    expect(() => finders.findFirstByData(POSTS, MEMBERS.nickname as never, "x" as never)).toThrow("members.nickname is no field of posts");
    for (const field of [POSTS.tags, POSTS.meta, POSTS.location]) expect(() => finders.findFirstByData(POSTS, field as never, "x" as never)).toThrow(PbQueryError);
    expect(() => finders.findFirstByData(MEMBERS, MEMBERS.password as never, "x" as never)).toThrow(PbQueryError);
    expect(calls).toEqual([]);
  });

  it("findFirstByFilter and findByFilter bind the values of a Record condition [api:jsvm.App.findFirstRecordByFilter] [api:jsvm.App.findRecordsByFilter] [api:jsvm.findRecordsByFilter.params] [api:jsvm.findRecordsByFilter.empty-filter]", () => {
    const { calls, records, finders } = stub();
    expect(finders.findFirstByFilter(POSTS, POSTS.title.eq("t"))).toBe(records[0]);
    expect(finders.findByFilter(POSTS, POSTS.title.eq("t"))).toEqual(records);
    finders.findByFilter(POSTS, and());
    expect(calls).toEqual([
      ["findFirstRecordByFilter", "posts", "title = {:p0}", { p0: "t" }],
      ["findRecordsByFilter", "posts", "title = {:p0}", "", 0, 0, { p0: "t" }],
      ["findRecordsByFilter", "posts", "", "", 0, 0, {}],
    ]);
  });

  it("findByFilter sorts and pages, passes a limit of 0 on as native reads it, and refuses negative or fractional ones [api:jsvm.findRecordsByFilter.sort] [api:jsvm.findRecordsByFilter.limit] [api:jsvm.findRecordsByFilter.offset]", () => {
    const { calls, finders } = stub();
    finders.findByFilter(POSTS, and(), { orderBy: [POSTS.score.desc(), POSTS.id.asc()], limit: 3, offset: 4 });
    expect(calls).toEqual([["findRecordsByFilter", "posts", "", "-score,id", 3, 4, {}]]);
    finders.findByFilter(POSTS, and(), { limit: 0 });
    expect(calls[1]).toEqual(["findRecordsByFilter", "posts", "", "", 0, 0, {}]);
    for (const options of [{ limit: -1 }, { limit: 1.5 }, { offset: -1 }]) expect(() => finders.findByFilter(POSTS, and(), options)).toThrow(PbQueryError);
    expect(calls).toHaveLength(2);
  });

  it("findByViewFile passes the view, field and file name [api:jsvm.App.findRecordByViewFile]", () => {
    const { calls, records, finders } = stub();
    expect(finders.findByViewFile(STATS, STATS.cover, "a.png")).toBe(records[0]);
    expect(() => finders.findByViewFile(STATS, POSTS.cover as never, "a.png")).toThrow(PbQueryError);
    expect(calls).toEqual([["findRecordByViewFile", "stats", "cover", "a.png"]]);
  });

  it("createRecordSql reads one or all Records in one record query [api:jsvm.App.recordQuery] [api:jsvm.recordQuery.one] [api:jsvm.recordQuery.all]", () => {
    const steps: Call[] = [];
    let rows = [native("a")];
    const step = (name: string) => (...args: unknown[]) => {
      steps.push([name, ...args]);
      return query;
    };
    const query = { andWhere: step("andWhere"), orderBy: step("orderBy"), limit: step("limit"), offset: step("offset"), all: (target: unknown) => void (target as unknown[]).push(...rows) };
    const helpers = { Record: function () {} as unknown as RecordConstructor, arrayOf: () => [] };
    const posts = createRecordSql({ recordQuery: step("recordQuery") as never }, { helpers }).from(POSTS).where(POSTS.score.gt(1));
    expect(posts.fetchFirst()).toBe(rows[0]);
    expect(steps).toEqual([["recordQuery", "posts"], ["andWhere", expression("[[posts.score]] > {:p0}", { p0: 1 })], ["limit", 1]]);
    steps.length = 0;
    expect(posts.fetch()).toEqual(rows);
    expect(steps).toHaveLength(2);
    rows = [];
    expect(posts.fetchFirst()).toBeNull();
    expect(() => posts.fetchOne()).toThrow(NoRowsError);
  });

  it("select() reads the columns in the same call and returns frozen plain objects that writes refuse", () => {
    const { calls, finders } = stub();
    const columns = finders.select(POSTS.id, POSTS.score, POSTS.tags, POSTS.meta);
    const partial = columns.findById(POSTS, "a", POSTS.score.gt(1));
    expect(partial).toEqual({ id: "a", score: 2, tags: ["news"], meta: { views: 3 } });
    expect(Object.isFrozen(partial)).toBe(true);
    const list = columns.findByIds(POSTS, ["a", "b"]);
    expect(list.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(list.every((item) => Object.isFrozen(item))).toBe(true);
    const select = ["select", "posts.id", "posts.score", "posts.tags", "posts.meta"];
    expect(calls).toEqual([
      ["findRecordById", "posts", "a", select, ["andWhere", expression("[[posts.score]] > {:f0_p0}", { f0_p0: 1 })]],
      ["findRecordsByIds", "posts", ["a", "b"], select],
    ]);
    expect(() => finders.update(POSTS, partial as never, { title: "x" })).toThrow("partial records cannot be updated");
    expect(() => finders.delete(POSTS, partial as never)).toThrow("partial records cannot be deleted");
    expect(() => finders.select(excerpt(POSTS.title, 3) as never).findById(POSTS, "a")).toThrow(PbQueryError);
    expect(calls).toHaveLength(2);
  });

  it("needs an app member and $dbx only in the finder that uses them", () => {
    const { app } = stub();
    const finders = createRecords({ findRecordById: app.findRecordById } as unknown as JsvmRecordsApp);
    expect(finders.findById(POSTS, "a").id).toBe("a");
    const missing: [string, () => unknown][] = [
      ["findRecordsByIds", () => finders.findByIds(POSTS, [])],
      ["findRecordsByIds", () => finders.select(POSTS.id).findByIds(POSTS, [])],
      ["findAllRecords", () => finders.findAll(POSTS)],
      ["findFirstRecordByData", () => finders.findFirstByData(POSTS, POSTS.title, "t")],
      ["findFirstRecordByFilter", () => finders.findFirstByFilter(POSTS, and())],
      ["countRecords", () => finders.count(POSTS)],
      ["findRecordByViewFile", () => finders.findByViewFile(STATS, STATS.cover, "a")],
    ];
    for (const [name, find] of missing) {
      expect(find, name).toThrow(PbQueryError);
      expect(find, name).toThrow(`${name}()`);
    }
    vi.unstubAllGlobals();
    expect(() => stub().finders.findAll(POSTS, POSTS.score.gt(1))).toThrow("$dbx");
    expect(stub().finders.findAll(POSTS)).toHaveLength(2);
  });

  it("refuses conditions on an alias, other sorts and negative limits in filters", () => {
    const { finders } = stub();
    expect(finders.findById(P2, "a").id).toBe("a");
    expect(() => finders.findAll(P2, P2.score.gt(1))).toThrow("not on the alias p2");
    expect(() => finders.findByIds(POSTS, ["a"], (q) => q.orderBy({ node: { kind: "sort", expr: { kind: "agg" }, direction: "asc" } } as never))).toThrow(PbQueryError);
    expect(() => finders.findByIds(POSTS, ["a"], (q) => q.limit(-1))).toThrow(PbQueryError);
  });
});
