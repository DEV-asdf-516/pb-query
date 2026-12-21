import { describe, expect, it } from "vitest";
import { PbQueryError, collection, f, table } from "../src/index.js";
import { createContext, createRecords, type JsvmApp, type JsvmWritableRecord, type RecordConstructor } from "../src/jsvm.js";

const POSTS = collection("posts", "base", { id: f.text({ required: true }), title: f.text(), score: f.number() });
const STATS = collection("stats", "view", { id: f.text({ required: true }), total: f.number() });
const TOTALS = table("totals", { id: f.text(), total: f.number() });

function stub() {
  const calls: unknown[][] = [];
  const called = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
  const record = (name: string | null, isNew: boolean): JsvmWritableRecord =>
    ({
      collection: () => (name === null ? null : { id: `id_${name}`, name, fields: [] }),
      isNew: () => isNew,
      set: called("set"),
      ignoreUnchangedFields: called("ignoreUnchangedFields"),
    }) as unknown as JsvmWritableRecord;
  const found = record("posts", false);
  const app = {
    findRecordById: (...args: unknown[]) => {
      calls.push(["findRecordById", ...args]);
      return found;
    },
    findCachedCollectionByNameOrId: (name: string) => ({ name }),
    save: called("save"),
    delete: called("delete"),
  } as unknown as JsvmApp;
  const created = record("posts", true);
  const Record = function () {
    return created;
  } as unknown as RecordConstructor;
  return { calls, record, found, created, records: createRecords(app, { helpers: { Record } }), app };
}

describe("native Records in update() and delete()", () => {
  it("delete passes the same Record to app.delete without a find and returns undefined", () => {
    const { calls, record, app } = stub();
    const loaded = record("posts", false);
    expect(createContext(app).records.delete(POSTS, loaded)).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("delete");
    expect(calls[0]?.[1]).toBe(loaded);
  });

  it("delete by ID keeps one find and one delete", () => {
    const { calls, found, records } = stub();
    expect(records.delete(POSTS, "p1")).toBeUndefined();
    expect(calls).toEqual([["findRecordById", "posts", "p1"], ["delete", found]]);
  });

  it("update saves a loaded Record and one by ID as app.save does, and leaves ignoreUnchangedFields to the caller [api:record.shape.unchanged-columns]", () => {
    const { calls, record, found, created, records } = stub();
    const loaded = record("posts", false);
    expect(records.update(POSTS, loaded, { title: "a" }, { returning: "native" })).toBe(loaded);
    expect(calls).toEqual([["set", "title", "a"], ["save", loaded]]);
    expect(calls[1]?.[1]).toBe(loaded);
    calls.length = 0;
    records.update(POSTS, "p1", { title: "b" }, { returning: "none" });
    expect(calls).toEqual([["findRecordById", "posts", "p1"], ["set", "title", "b"], ["save", found]]);
    calls.length = 0;
    records.create(POSTS, { title: "c" }, { returning: "none" });
    expect(calls).toEqual([["set", "title", "c"], ["save", created]]);
  });

  const targets: [string, (stubbed: ReturnType<typeof stub>) => unknown, string][] = [
    ["a Record of another collection", ({ record }) => record("members", false), "belongs to members, not posts"],
    ["an unsaved Record", ({ record }) => record("posts", true), "not saved yet"],
    ["a Record without a collection", ({ record }) => record(null, true), "no collection"],
    ["a plain object", () => ({ id: "p1", collectionId: "id_posts", collectionName: "posts", title: "a" }), "native Record"],
    ["a partial record", () => Object.freeze({ id: "p1", title: "a" }), "native Record"],
    ["a record with a field named collection", () => ({ id: "p1", collection: "posts", set: "x" }), "native Record"],
    ["null", () => null, "native Record"],
    ["undefined", () => undefined, "native Record"],
  ];
  it.each(targets)("refuses %s before any native call", (_, target, message) => {
    const stubbed = stub();
    const refusals = [() => stubbed.records.delete(POSTS, target(stubbed) as never), () => stubbed.records.update(POSTS, target(stubbed) as never, { title: "x" })];
    for (const refused of refusals) {
      expect(refused).toThrow(PbQueryError);
      expect(refused).toThrow(message);
    }
    expect(stubbed.calls).toEqual([]);
  });

  it("refuses views with the reason native gives, and SQL tables, before any native call [api:jsvm.delete.refused-view]", () => {
    const { calls, record, records } = stub();
    for (const target of ["s1", record("stats", false)]) {
      expect(() => records.delete(STATS as never, target)).toThrow(PbQueryError);
      expect(() => records.delete(STATS as never, target)).toThrow("view records cannot be deleted");
      expect(() => records.update(STATS as never, target, {})).toThrow("view records cannot be updated");
      expect(() => records.delete(TOTALS as never, target)).toThrow("table records cannot be deleted");
      expect(() => records.update(TOTALS as never, target, {})).toThrow("table records cannot be updated");
    }
    expect(calls).toEqual([]);
  });

  it("propagates a failing app.delete unchanged", () => {
    const { app, record } = stub();
    const failure = new Error("referenced by a required relation");
    const records = createRecords({ ...app, delete: () => { throw failure; } } as JsvmApp);
    expect(() => records.delete(POSTS, record("posts", false))).toThrow(failure);
  });
});
