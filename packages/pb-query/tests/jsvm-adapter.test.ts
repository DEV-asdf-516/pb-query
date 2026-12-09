import { describe, expect, it } from "vitest";
import { NoRowsError, PbQueryError, TooManyRowsError } from "../src/index.js";
import { createRecords, type JsvmApp, type JsvmField, type JsvmRecord, type JsvmWritableRecord } from "../src/jsvm.js";
import { MEMBERS, POSTS } from "./record-fixture.js";

type Values = Record<string, unknown>;

function field(name: string, type: string, options: { multi?: boolean; hidden?: boolean } = {}): JsvmField {
  return { getName: () => name, type: () => type, getHidden: () => options.hidden === true, isMultiple: () => options.multi === true };
}

function nativeRecord(collection: string, fields: JsvmField[], values: Values, expanded: Record<string, JsvmRecord | JsvmRecord[]> = {}): JsvmRecord {
  const list = Object.assign([...fields], { getByName: (name: string) => fields.find((f) => f.getName() === name) });
  return {
    collection: () => ({ id: `id_${collection}`, name: collection, fields: list }),
    get: (name) => values[name],
    getString: (name) => String(values[name] ?? ""),
    getFloat: (name) => Number(values[name] ?? 0),
    getBool: (name) => values[name] === true,
    getStringSlice: (name) => (values[name] as string[] | undefined) ?? [],
    expandedOne: (name) => {
      const value = expanded[name];
      return Array.isArray(value) ? value[0] : value;
    },
    expandedAll: (name) => {
      const value = expanded[name];
      return value === undefined ? [] : Array.isArray(value) ? value : [value];
    },
  };
}

const memberFields = [field("id", "text"), field("nickname", "text"), field("tokenKey", "text", { hidden: true })];
const postFields = [
  field("id", "text"),
  field("title", "text"),
  field("score", "number"),
  field("published", "bool"),
  field("tags", "select", { multi: true }),
  field("author", "relation"),
  field("editors", "relation", { multi: true }),
  field("meta", "json"),
];
const ann = nativeRecord("members", memberFields, { id: "m1", nickname: "ann", tokenKey: "secret" });
const bob = nativeRecord("members", memberFields, { id: "m2", nickname: "bob", tokenKey: "secret" });

const unused = () => {
  throw new Error("not used by Record queries");
};
const unusedWrites = { findRecordById: unused, findCollectionByNameOrId: unused, save: unused, delete: unused, db: unused };

function stubApp(records: JsvmRecord[]) {
  const calls: unknown[][] = [];
  const app: JsvmApp = {
    findRecordsByFilter: (...args) => {
      calls.push(["findRecordsByFilter", ...args]);
      return args[3] === 0 ? records : records.slice(0, args[3]);
    },
    expandRecords: (...args) => {
      calls.push(["expandRecords", ...args]);
      return {};
    },
    ...unusedWrites,
  };
  return { app, calls };
}

const post = (id: string, values: Values, expanded?: Record<string, JsvmRecord | JsvmRecord[]>) =>
  nativeRecord("posts", postFields, { id, title: `t${id}`, score: 1.5, published: true, tags: ["news"], author: "m1", editors: ["m1", "m2"], meta: '{"views":3}', ...values }, expanded);

describe("createRecords (JSVM)", () => {
  it("fetchPage makes one findRecordsByFilter and one expandRecords call and reports -1 totals", () => {
    const records = [post("a", {}, { author: ann, editors: [ann, bob] }), post("b", {}, { editors: [] })];
    const { app, calls } = stubApp(records);
    const page = createRecords(app)
      .select(POSTS.id, POSTS.score, POSTS.published, POSTS.tags, POSTS.meta)
      .from(POSTS)
      .where(POSTS.title.contains("t"))
      .expand(POSTS.author)
      .expand(POSTS.editors, { select: [MEMBERS.nickname] })
      .orderBy(POSTS.id.desc())
      .fetchPage(2, 2);
    expect(calls).toEqual([
      ["findRecordsByFilter", "posts", "title ~ {:p0}", "-id", 2, 2, { p0: "%t%" }],
      ["expandRecords", records, ["author", "editors"], null],
    ]);
    expect(page).toEqual({
      page: 2,
      perPage: 2,
      totalItems: -1,
      totalPages: -1,
      items: [
        {
          id: "a",
          score: 1.5,
          published: true,
          tags: ["news"],
          meta: { views: 3 },
          expand: {
            author: { collectionId: "id_members", collectionName: "members", id: "m1", nickname: "ann" },
            editors: [{ nickname: "ann" }, { nickname: "bob" }],
          },
        },
        { id: "b", score: 1.5, published: true, tags: ["news"], meta: { views: 3 }, expand: {} },
      ],
    });
  });

  it("builds full records from the native schema without hidden fields and skips expand when not requested", () => {
    const { app, calls } = stubApp([post("a", { meta: "" })]);
    expect(createRecords(app).from(POSTS).fetchAll()).toEqual([
      {
        collectionId: "id_posts",
        collectionName: "posts",
        id: "a",
        title: "ta",
        score: 1.5,
        published: true,
        tags: ["news"],
        author: "m1",
        editors: ["m1", "m2"],
        meta: null,
      },
    ]);
    expect(calls).toEqual([["findRecordsByFilter", "posts", "", "", 0, 0, {}]]);
  });

  it("fetchFirst and fetchOne use limits 1 and 2", () => {
    const one = stubApp([post("a", {}), post("b", {})]);
    expect(createRecords(one.app).select(POSTS.id).from(POSTS).fetchFirst()).toEqual({ id: "a" });
    expect(createRecords(stubApp([]).app).from(POSTS).fetchFirst()).toBeNull();
    expect(() => createRecords(one.app).select(POSTS.id).from(POSTS).fetchOne()).toThrow(TooManyRowsError);
    expect(() => createRecords(stubApp([]).app).from(POSTS).fetchOne()).toThrow(NoRowsError);
    expect(createRecords(stubApp([post("a", {})]).app).select(POSTS.id).from(POSTS).fetchOne()).toEqual({ id: "a" });
    expect(one.calls.map((c) => c[4])).toEqual([1, 2]);
  });

  it("propagates native errors unchanged", () => {
    const failure = new Error("sql: no such column");
    const app: JsvmApp = {
      findRecordsByFilter: () => {
        throw failure;
      },
      expandRecords: () => ({}),
      ...unusedWrites,
    };
    expect(() => createRecords(app).from(POSTS).fetchAll()).toThrow(failure);
  });

  describe("writes", () => {
    const writableStub = (existing: Values) => {
      const calls: unknown[][] = [];
      const writable = (values: Values): JsvmWritableRecord => ({
        ...nativeRecord("posts", postFields, values),
        set: (name, value) => {
          calls.push(["set", name, value]);
          values[name] = value;
        },
      });
      const app: JsvmApp = {
        ...unusedWrites,
        findRecordsByFilter: unused,
        expandRecords: unused,
        findCollectionByNameOrId: (name) => {
          calls.push(["findCollectionByNameOrId", name]);
          return { name };
        },
        findRecordById: (name, id) => {
          calls.push(["findRecordById", name, id]);
          return writable({ ...existing, id });
        },
        save: (record) => {
          calls.push(["save", record.getString("id")]);
        },
        delete: (record) => {
          calls.push(["delete", record.getString("id")]);
        },
      };
      const NativeRecord = function (this: JsvmWritableRecord, collection: unknown) {
        calls.push(["new Record", collection]);
        Object.assign(this, writable({ id: "new", title: "", score: 0, published: false, tags: [], author: "", editors: [], meta: "" }));
      };
      return { app, calls, NativeRecord };
    };

    it("creates through new Record and app.save and returns the plain record", () => {
      const { app, calls, NativeRecord } = writableStub({});
      (globalThis as Record<string, unknown>).Record = NativeRecord;
      try {
        const created = createRecords(app).create(POSTS, { title: "hello", tags: ["news"] });
        expect(created).toMatchObject({ collectionName: "posts", id: "new", title: "hello", tags: ["news"] });
        expect(calls).toEqual([
          ["findCollectionByNameOrId", "posts"],
          ["new Record", { name: "posts" }],
          ["set", "title", "hello"],
          ["set", "tags", ["news"]],
          ["save", "new"],
        ]);
      } finally {
        delete (globalThis as Record<string, unknown>).Record;
      }
      expect(() => createRecords(app).create(POSTS, { title: "x" })).toThrow(PbQueryError);
    });

    it("updates and deletes records loaded with findRecordById", () => {
      const { app, calls } = writableStub({ title: "old", score: 1, published: false, tags: [], editors: [], meta: "" });
      expect(createRecords(app).update(POSTS, "p1", { score: 3 })).toMatchObject({ id: "p1", title: "old", score: 3 });
      createRecords(app).delete(POSTS, "p2");
      expect(calls).toEqual([
        ["findRecordById", "posts", "p1"],
        ["set", "score", 3],
        ["save", "p1"],
        ["findRecordById", "posts", "p2"],
        ["delete", "p2"],
      ]);
    });

    it("propagates validation errors from app.save unchanged", () => {
      const failure = new Error("validation_required");
      const { app } = writableStub({});
      const failing: JsvmApp = {
        ...app,
        save: () => {
          throw failure;
        },
      };
      expect(() => createRecords(failing).update(POSTS, "p1", { title: "" })).toThrow(failure);
    });
  });
});
