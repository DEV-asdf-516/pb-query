import { describe, expect, it } from "vitest";
import { createRecords, type JsvmApp, type JsvmWritableRecord, type RecordConstructor } from "../src/jsvm.js";
import { createRecords as createSdkRecords, type SdkClient } from "../src/sdk.js";
import { POSTS } from "./schema-fixture.js";

function stub(save: () => void = () => undefined) {
  const sets: [string, unknown][] = [];
  let saves = 0;
  const record = {
    collection: () => ({ id: "id_posts", name: "posts", fields: [] }),
    isNew: () => false,
    set: (name: string, value: unknown) => void sets.push([name, value]),
  } as unknown as JsvmWritableRecord;
  const app = {
    findRecordById: () => record,
    findCachedCollectionByNameOrId: () => ({}),
    save: () => {
      saves++;
      save();
    },
  } as unknown as JsvmApp;
  const Record = function () {
    return record;
  } as unknown as RecordConstructor;
  return { record, sets, saves: () => saves, records: createRecords(app, { helpers: { Record } }) };
}

describe("optional values in JSVM writes", () => {
  it("update sets the given keys only and skips undefined [api:field.omitted-key]", () => {
    const { record, records, sets, saves } = stub();
    for (const target of ["p1", record]) {
      sets.length = 0;
      records.update(POSTS, target, { title: "t", status: undefined, score: undefined } as never, { returning: "none" });
      expect(sets).toEqual([["title", "t"]]);
    }
    sets.length = 0;
    records.update(POSTS, "p1", { status: undefined } as never, { returning: "none" });
    expect(sets).toEqual([]);
    expect(saves()).toBe(3);
  });

  it("create skips undefined too", () => {
    const { records, sets, saves } = stub();
    records.create(POSTS, { title: "t", status: undefined } as never, { returning: "none" });
    expect(sets).toEqual([["title", "t"]]);
    expect(saves()).toBe(1);
  });

  it("passes every other value as given, empty ones included [api:field.select-single.read] [api:field.select-single.set] [api:field.select-single.clear]", () => {
    const { records, sets } = stub();
    const data = { status: "" as const, body: "", score: 0, published: false, tags: [], meta: null };
    records.update(POSTS, "p1", data, { returning: "none" });
    expect(Object.fromEntries(sets)).toEqual(data);
    expect(sets).toHaveLength(Object.keys(data).length);
    sets.length = 0;
    records.update(POSTS, "p1", { status: "live" }, { returning: "none" });
    records.update(POSTS, "p1", { status: null } as never, { returning: "none" });
    expect(sets).toEqual([["status", "live"], ["status", null]]);
  });

  it("passes a key without a field on to record.set [api:field.unknown-key]", () => {
    const { records, sets } = stub();
    records.update(POSTS, "p1", { nickname: "n" } as never, { returning: "none" });
    expect(sets).toEqual([["nickname", "n"]]);
  });

  it("passes an empty required select to native and its refusal back [api:field.select-single.refused-empty]", () => {
    const refusal = new Error("status: cannot be blank.");
    const { records, sets } = stub(() => {
      throw refusal;
    });
    expect(() => records.update(POSTS, "p1", { status: "" })).toThrow(refusal);
    expect(sets).toEqual([["status", ""]]);
  });

  it("the SDK adapter leaves undefined in the body for the SDK", async () => {
    const bodies: unknown[] = [];
    const update = (_: string, body: unknown) => Promise.resolve(void bodies.push(body));
    const pb = { collection: () => ({ update }) } as unknown as SdkClient;
    await createSdkRecords(pb).update(POSTS, "p1", { score: undefined, status: "" } as never);
    expect(bodies).toStrictEqual([{ score: undefined, status: "" }]);
  });
});
