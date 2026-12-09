import { describe, expect, it } from "vitest";
import { NoRowsError, TooManyRowsError } from "../src/index.js";
import { createRecords, type SdkClient, type SdkListOptions, type SdkListResult } from "../src/sdk.js";
import { POSTS } from "./record-fixture.js";

function stubClient(items: unknown[], failure?: Error) {
  const calls: unknown[][] = [];
  const pb: SdkClient = {
    filter: (raw, params) => {
      calls.push(["filter", raw, params]);
      return `filtered(${raw})`;
    },
    collection: (name) => ({
      getList: async (page: number, perPage: number, options: SdkListOptions): Promise<SdkListResult<unknown>> => {
        calls.push(["getList", name, page, perPage, options]);
        if (failure) throw failure;
        return { page, perPage, totalItems: items.length, totalPages: 1, items: items.slice(0, perPage) };
      },
      getFullList: async (options: SdkListOptions) => {
        calls.push(["getFullList", name, options]);
        return items;
      },
      create: async (body: Record<string, unknown>) => {
        calls.push(["create", name, body]);
        if (failure) throw failure;
        return { id: "new", ...body };
      },
      update: async (id: string, body: Record<string, unknown>) => {
        calls.push(["update", name, id, body]);
        return { id, ...body };
      },
      delete: async (id: string) => {
        calls.push(["delete", name, id]);
        return true;
      },
    }),
  };
  return { pb, calls };
}

describe("createRecords (SDK)", () => {
  it("fetchPage makes one getList call with filter, sort, fields and expand and returns the native result", async () => {
    const { pb, calls } = stubClient([{ id: "a" }, { id: "b" }]);
    const result = await createRecords(pb)
      .select(POSTS.id)
      .from(POSTS)
      .where(POSTS.title.contains("x"))
      .expand(POSTS.author)
      .orderBy(POSTS.id.desc())
      .fetchPage(2, 10);
    expect(result).toEqual({ page: 2, perPage: 10, totalItems: 2, totalPages: 1, items: [{ id: "a" }, { id: "b" }] });
    expect(calls).toEqual([
      ["filter", "title ~ {:p0}", { p0: "%x%" }],
      ["getList", "posts", 2, 10, { filter: "filtered(title ~ {:p0})", sort: "-id", fields: "id,expand.author", expand: "author" }],
    ]);
  });

  it("omits empty options and never calls pb.filter without a condition", async () => {
    const { pb, calls } = stubClient([{ id: "a" }]);
    expect(await createRecords(pb).from(POSTS).fetchAll()).toEqual([{ id: "a" }]);
    expect(calls).toEqual([["getFullList", "posts", {}]]);
  });

  it("fetchFirst asks for one row without totals and returns it or null", async () => {
    const one = stubClient([{ id: "a" }, { id: "b" }]);
    expect(await createRecords(one.pb).from(POSTS).fetchFirst()).toEqual({ id: "a" });
    expect(one.calls).toEqual([["getList", "posts", 1, 1, { skipTotal: true }]]);
    expect(await createRecords(stubClient([]).pb).from(POSTS).fetchFirst()).toBeNull();
  });

  it("fetchOne asks for two rows and enforces exactly one", async () => {
    const single = stubClient([{ id: "a" }]);
    expect(await createRecords(single.pb).from(POSTS).fetchOne()).toEqual({ id: "a" });
    expect(single.calls).toEqual([["getList", "posts", 1, 2, { skipTotal: true }]]);
    await expect(createRecords(stubClient([]).pb).from(POSTS).fetchOne()).rejects.toThrow(NoRowsError);
    await expect(createRecords(stubClient([{ id: "a" }, { id: "b" }]).pb).from(POSTS).fetchOne()).rejects.toThrow(TooManyRowsError);
  });

  it("propagates native SDK errors unchanged", async () => {
    const failure = new Error("403 forbidden");
    await expect(createRecords(stubClient([], failure).pb).from(POSTS).fetchPage(1, 5)).rejects.toBe(failure);
  });

  it("keeps builder steps immutable", async () => {
    const { pb, calls } = stubClient([]);
    const base = createRecords(pb).from(POSTS);
    await base.where(POSTS.score.gt(1)).fetchAll();
    await base.fetchAll();
    expect(calls.filter((c) => c[0] === "getFullList")).toEqual([
      ["getFullList", "posts", { filter: "filtered(score > {:p0})" }],
      ["getFullList", "posts", {}],
    ]);
  });

  it("writes through the native create, update and delete and returns their results", async () => {
    const { pb, calls } = stubClient([]);
    const records = createRecords(pb);
    expect(await records.create(POSTS, { title: "t", score: 2 })).toEqual({ id: "new", title: "t", score: 2 });
    expect(await records.update(POSTS, "p1", { published: true })).toEqual({ id: "p1", published: true });
    expect(await records.delete(POSTS, "p1")).toBeUndefined();
    expect(calls).toEqual([
      ["create", "posts", { title: "t", score: 2 }],
      ["update", "posts", "p1", { published: true }],
      ["delete", "posts", "p1"],
    ]);
    const failure = new Error("validation_required");
    await expect(createRecords(stubClient([], failure).pb).create(POSTS, { title: "t" })).rejects.toBe(failure);
  });
});
