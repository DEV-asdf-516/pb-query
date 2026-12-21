import { describe, expect, it } from "vitest";
import { NoRowsError, PbQueryError, TooManyRowsError } from "../src/index.js";
import { createRecords, type SdkClient, type SdkListOptions, type SdkListResult, type SdkOneOptions } from "../src/sdk.js";
import { POSTS } from "./record-fixture.js";
import { POSTS as FILE_POSTS } from "./schema-fixture.js";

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
      getOne: async (id: string, options: SdkOneOptions) => {
        calls.push(["getOne", name, id, options]);
        if (failure) throw failure;
        return { id };
      },
      create: async (body: Record<string, unknown>) => {
        calls.push(["create", name, body]);
        if (failure) throw failure;
        return { id: "new", ...body };
      },
      update: async (id: string, body: Record<string, unknown>) => {
        calls.push(["update", name, id, body]);
        if (failure) throw failure;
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
  it("getOne passes only the query's fields and expand, rejects where/orderBy and propagates SDK errors", async () => {
    const { pb, calls } = stubClient([]);
    expect(await createRecords(pb).select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author).getOne("p1")).toEqual({ id: "p1" });
    expect(await createRecords(pb).from(POSTS).getOne("p2")).toEqual({ id: "p2" });
    expect(calls).toEqual([
      ["getOne", "posts", "p1", { fields: "id,title,expand.author", expand: "author" }],
      ["getOne", "posts", "p2", {}],
    ]);
    expect(() => createRecords(pb).from(POSTS).where(POSTS.title.eq("x")).getOne("p1")).toThrow(PbQueryError);
    expect(() => createRecords(pb).from(POSTS).orderBy(POSTS.id.asc()).getOne("p1")).toThrow(PbQueryError);
    const missing = Object.assign(new Error("The requested resource wasn't found."), { status: 404 });
    await expect(createRecords(stubClient([], missing).pb).from(POSTS).getOne("nope")).rejects.toBe(missing);
  });

  it("fetchPage passes skipTotal only when given and returns the SDK totals as received", async () => {
    const { pb, calls } = stubClient([{ id: "a" }]);
    await createRecords(pb).from(POSTS).fetchPage(1, 5, { skipTotal: true });
    await createRecords(pb).from(POSTS).fetchPage(1, 5, { skipTotal: false });
    await createRecords(pb).from(POSTS).fetchPage(1, 5);
    expect(calls.map((call) => call[4])).toEqual([{ skipTotal: true }, { skipTotal: false }, {}]);
  });

  it("passes the caller's options on next to the compiled ones", async () => {
    const { pb, calls } = stubClient([{ id: "a" }]);
    const options: object = { requestKey: null, headers: { a: "1" } };
    const posts = createRecords(pb).select(POSTS.id).from(POSTS).where(POSTS.title.eq("x"));
    await posts.fetchPage(1, 5, options);
    await posts.fetchAll(options);
    await posts.fetchFirst(options);
    await posts.fetchOne(options);
    await createRecords(pb).select(POSTS.id).from(POSTS).getOne("p1", options);
    const compiled = { filter: "filtered(title = {:p0})", fields: "id" };
    expect(calls.filter(([method]) => method !== "filter")).toEqual([
      ["getList", "posts", 1, 5, { ...options, ...compiled }],
      ["getFullList", "posts", { ...options, ...compiled }],
      ["getList", "posts", 1, 1, { ...options, ...compiled, skipTotal: true }],
      ["getList", "posts", 1, 2, { ...options, ...compiled, skipTotal: true }],
      ["getOne", "posts", "p1", { ...options, fields: "id" }],
    ]);
    expect(options).toEqual({ requestKey: null, headers: { a: "1" } });
  });

  it("merges request-only extra fields into create and update bodies and rejects collection fields and id", async () => {
    const { pb, calls } = stubClient([]);
    await createRecords(pb).create(POSTS, { title: "t" }, { extra: { reason: "import" } });
    await createRecords(pb).update(POSTS, "p1", { score: 2 }, { extra: { reason: "fix", attempt: 2 } });
    expect(calls).toEqual([
      ["create", "posts", { title: "t", reason: "import" }],
      ["update", "posts", "p1", { score: 2, reason: "fix", attempt: 2 }],
    ]);
    expect(() => createRecords(pb).update(POSTS, "p1", {}, { extra: { title: "x" } as never })).toThrow(PbQueryError);
    expect(() => createRecords(pb).create(POSTS, { title: "t" }, { extra: { id: "forced" } as never })).toThrow(PbQueryError);
    expect(calls).toHaveLength(2);
  });

  it("accepts request-only keys that exist on Object.prototype", async () => {
    const { pb, calls } = stubClient([]);
    await createRecords(pb).create(POSTS, { title: "t" }, { extra: { toString: "hook-value" } });
    expect(calls).toEqual([["create", "posts", { title: "t", toString: "hook-value" }]]);
  });

  it("sends an own __proto__ extra key as a body field and keeps the body's prototype", async () => {
    const { pb, calls } = stubClient([]);
    const extra = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    await createRecords(pb).create(POSTS, { title: "t" }, { extra });
    await createRecords(pb).update(POSTS, "p1", { score: 2 }, { extra });
    const bodies = calls.map((call) => call[call.length - 1] as Record<string, unknown>);
    expect(bodies.map((body) => JSON.stringify(body))).toEqual(['{"title":"t","__proto__":{"polluted":true}}', '{"score":2,"__proto__":{"polluted":true}}']);
    for (const body of bodies) {
      expect(Object.getPrototypeOf(body)).toBe(Object.prototype);
      expect(body.polluted).toBeUndefined();
    }
  });

  it("keeps an own __proto__ key of data as a body field without changing the body's prototype", async () => {
    const { pb, calls } = stubClient([]);
    const data = JSON.parse('{"title":"t","__proto__":{"polluted":true}}') as { title: string };
    await createRecords(pb).create(POSTS, data);
    await createRecords(pb).update(POSTS, "p1", data, { extra: { reason: "fix" } });
    for (const call of calls) {
      const body = call[call.length - 1] as Record<string, unknown>;
      expect(Object.getPrototypeOf(body)).toBe(Object.prototype);
      expect(Object.keys(body)).toContain("__proto__");
      expect(body.polluted).toBeUndefined();
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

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

  it("passes File and Blob values to the native create and update by reference", async () => {
    const { pb, calls } = stubClient([]);
    const records = createRecords(pb);
    const file = new File(["cover"], "cover.png", { type: "image/png" });
    const blob = new Blob(["note"], { type: "text/plain" });
    const attachments = ["old.txt", file, blob];
    const createData = { title: "t", published: true, cover: file, attachments };
    const updateData = { cover: blob, attachments: [blob, "kept.txt", file] };
    await records.create(FILE_POSTS, createData, { extra: { reason: "import" } });
    await records.update(FILE_POSTS, "p1", updateData, { extra: { reason: "fix" } });

    expect(calls.map((call) => call.slice(0, -1))).toEqual([
      ["create", "posts"],
      ["update", "posts", "p1"],
    ]);
    const [created, updated] = calls.map((call) => call[call.length - 1] as Record<string, unknown>);
    expect(created).toEqual({ title: "t", published: true, cover: file, attachments, reason: "import" });
    expect(created?.cover).toBe(file);
    expect(created?.attachments).toBe(attachments);
    expect(attachments[1]).toBe(file);
    expect(attachments[2]).toBe(blob);
    expect(updated).toEqual({ cover: blob, attachments: [blob, "kept.txt", file], reason: "fix" });
    expect(updated?.cover).toBe(blob);
    expect(updated?.attachments).toBe(updateData.attachments);
    expect((updated?.attachments as unknown[])[0]).toBe(blob);
    expect((updated?.attachments as unknown[])[2]).toBe(file);

    expect(createData).toEqual({ title: "t", published: true, cover: file, attachments: ["old.txt", file, blob] });
    expect(createData.attachments).toBe(attachments);
    expect(updateData).toEqual({ cover: blob, attachments: [blob, "kept.txt", file] });
    expect(created).not.toBe(createData);
    expect(updated).not.toBe(updateData);
  });

  it("rejects conflicting extra keys and propagates SDK errors on file writes", async () => {
    const { pb, calls } = stubClient([]);
    const file = new File(["cover"], "cover.png");
    expect(() => createRecords(pb).create(FILE_POSTS, { title: "t", cover: file }, { extra: { title: "x" } as never })).toThrow(PbQueryError);
    expect(() => createRecords(pb).update(FILE_POSTS, "p1", { cover: file }, { extra: { id: "forced" } as never })).toThrow(PbQueryError);
    expect(calls).toHaveLength(0);

    const failure = Object.assign(new Error("Failed to create record."), { status: 400 });
    const failing = createRecords(stubClient([], failure).pb);
    await expect(failing.create(FILE_POSTS, { title: "t", cover: file })).rejects.toBe(failure);
    await expect(failing.update(FILE_POSTS, "p1", { attachments: [file] })).rejects.toBe(failure);
  });
});
