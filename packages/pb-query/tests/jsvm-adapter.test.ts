import { describe, expect, it } from "vitest";
import { NoRowsError, PbQueryError, TooManyRowsError } from "../src/index.js";
import { path } from "../src/filter.js";
import { createRecords, type JsvmField, type JsvmRecord, type JsvmRecordsApp, type JsvmWritableRecord, type JsvmWriteOptions, type RecordConstructor } from "../src/jsvm.js";
import { COMMENTS, MEMBERS, POSTS, TEAMS } from "./record-fixture.js";

type Values = Record<string, unknown>;

function field(name: string, type: string, options: { multi?: boolean; hidden?: boolean } = {}): JsvmField {
  return { getName: () => name, type: () => type, getHidden: () => options.hidden === true, isMultiple: () => options.multi === true };
}

const nativeCollections = new WeakMap<JsvmField[], ReturnType<JsvmRecord["collection"]>>();

/** Records loaded with one schema share one native collection, as in PocketBase; another field array is another schema. */
function nativeCollection(name: string, fields: JsvmField[], list: ReturnType<JsvmRecord["collection"]>["fields"]): ReturnType<JsvmRecord["collection"]> {
  const known = nativeCollections.get(fields) ?? { id: `id_${name}`, name, fields: list };
  nativeCollections.set(fields, known);
  return known;
}

function nativeRecord(collection: string, fields: JsvmField[], values: Values, expanded: Record<string, JsvmRecord | JsvmRecord[]> = {}): JsvmRecord {
  const list = Object.assign([...fields], { getByName: (name: string) => fields.find((f) => f.getName() === name) });
  const native = nativeCollection(collection, fields, list);
  return {
    collection: () => native,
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
const unusedWrites = { findRecordById: unused, findCachedCollectionByNameOrId: unused, save: unused, delete: unused };

function stubApp(records: JsvmRecord[]) {
  const calls: unknown[][] = [];
  const app: JsvmRecordsApp = {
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

  it("reads the field metadata of each collection once per query, for main and expanded records", () => {
    const reads: Record<string, number> = { posts: 0, members: 0 };
    const counting = (collection: "posts" | "members", fields: JsvmField[]): JsvmField[] =>
      fields.map((f) => ({
        ...f,
        type: () => {
          reads[collection] = (reads[collection] as number) + 1;
          return f.type();
        },
      }));
    const members = counting("members", memberFields);
    const posts = counting("posts", postFields);
    const row = (id: string, author: string) =>
      nativeRecord("posts", posts, { id, title: id, tags: [], editors: [], meta: "" }, { author: nativeRecord("members", members, { id: author, nickname: author }) });
    const query = createRecords(stubApp([row("a", "m1"), row("b", "m2"), row("c", "m3")]).app).from(POSTS).expand(POSTS.author);
    const items = query.fetchAll();
    expect(items.map((item) => [item.id, item.expand?.author?.nickname])).toEqual([
      ["a", "m1"],
      ["b", "m2"],
      ["c", "m3"],
    ]);
    const visible = { posts: postFields.length, members: 2 };
    expect(reads).toEqual(visible);
    query.fetchAll();
    expect(reads).toEqual({ posts: 2 * visible.posts, members: 2 * visible.members });
  });

  it("asks the live collection once per query and expand step whether a relation is a list", () => {
    const asked: string[] = [];
    /** Lists collection(), fields, getByName() and isMultiple() of every lookup. */
    const watched = (collection: string, fields: JsvmField[], values: Values, expanded: Record<string, JsvmRecord | JsvmRecord[]>): JsvmRecord => {
      const record = nativeRecord(collection, fields, values, expanded);
      const native = record.collection();
      const getByName = (name: string) => {
        asked.push(`${collection}.getByName(${name})`);
        const found = native.fields.getByName(name);
        return found && { ...found, isMultiple: () => (asked.push(`${collection}.isMultiple(${name})`), found.isMultiple?.() === true) };
      };
      const live = { id: native.id, name: native.name, get fields() { return asked.push(`${collection}.fields`), { length: 0, getByName }; } };
      return { ...record, collection: () => (asked.push(`${collection}.collection()`), live) };
    };
    const lookup = (collection: string, name: string) => [`${collection}.collection()`, `${collection}.fields`, `${collection}.getByName(${name})`, `${collection}.isMultiple(${name})`];
    const team = nativeRecord("teams", [field("id", "text"), field("title", "text")], { id: "t1", title: "red" });
    const member = (id: string) => watched("members", [...memberFields, field("team", "relation")], { id, nickname: id }, { team });
    // The live author is a list, although the module declares a single relation.
    const livePost = postFields.map((f) => (f.getName() === "author" ? field("author", "relation", { multi: true }) : f));
    const row = (id: string) =>
      watched("comments", [field("id", "text"), field("post", "relation")], { id }, { post: watched("posts", livePost, { id: `p${id}`, title: id }, { author: [member("ann"), member("bob")] }) });
    const query = createRecords(stubApp([row("a"), row("b"), row("c")]).app)
      .select(COMMENTS.id)
      .from(COMMENTS)
      .expand(COMMENTS.post, { select: [POSTS.title] })
      .expand(path(COMMENTS.post, path(POSTS.author, MEMBERS.team)), { select: [TEAMS.title] });
    const once = [...lookup("comments", "post"), ...lookup("posts", "author"), ...lookup("members", "team")];
    const items = query.fetchAll();
    const authors = [{ expand: { team: { title: "red" } } }, { expand: { team: { title: "red" } } }];
    expect(items).toEqual(["a", "b", "c"].map((id) => ({ id, expand: { post: { title: id, expand: { author: authors } } } })));
    expect(asked).toEqual(once);
    query.fetchAll();
    expect(asked).toEqual([...once, ...once]);
  });

  it("applies the hidden flags of each record's own schema when one collection id comes in two versions", () => {
    const hiddenTitle = postFields.map((f) => (f.getName() === "title" ? field("title", "text", { hidden: true }) : f));
    const row = (id: string, fields: JsvmField[]) => nativeRecord("posts", fields, { id, title: `title ${id}`, tags: [], editors: [], meta: "" });
    const titles = (...versions: JsvmField[][]) =>
      createRecords(stubApp(versions.map((fields, i) => row(String(i), fields))).app).from(POSTS).fetchAll().map((item) => item.title);
    expect(titles(postFields, hiddenTitle, postFields)).toEqual(["title 0", undefined, "title 2"]);
    expect(titles(hiddenTitle, postFields, hiddenTitle)).toEqual([undefined, "title 1", undefined]);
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
    const app: JsvmRecordsApp = {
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
      const app: JsvmRecordsApp = {
        ...unusedWrites,
        findRecordsByFilter: unused,
        expandRecords: unused,
        findCachedCollectionByNameOrId: (name) => {
          calls.push(["findCachedCollectionByNameOrId", name]);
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
      } as unknown as RecordConstructor;
      return { app, calls, NativeRecord };
    };

    it("creates through the injected Record and app.save with the cached collection and returns the plain record", () => {
      const { app, calls, NativeRecord } = writableStub({});
      const created = createRecords(app, { helpers: { Record: NativeRecord } }).create(POSTS, { title: "hello", tags: ["news"] });
      expect(created).toMatchObject({ collectionName: "posts", id: "new", title: "hello", tags: ["news"] });
      expect(calls).toEqual([
        ["findCachedCollectionByNameOrId", "posts"],
        ["new Record", { name: "posts" }],
        ["set", "title", "hello"],
        ["set", "tags", ["news"]],
        ["save", "new"],
      ]);
      expect(() => createRecords(app).create(POSTS, { title: "x" })).toThrow(PbQueryError);
    });

    it("has every operation as a member that works without its adapter and stays the same function", () => {
      const { app, calls, NativeRecord } = writableStub({});
      const records = createRecords(app, { helpers: { Record: NativeRecord } });
      const { create, build, save } = records;
      create(POSTS, { title: "a" }, { returning: "none" });
      expect((build(POSTS, { title: "b" }) as unknown as JsvmWritableRecord).getString("title")).toBe("b");
      expect(calls.map(([name]) => name)).toEqual(["findCachedCollectionByNameOrId", "new Record", "set", "save", "findCachedCollectionByNameOrId", "new Record", "set"]);
      expect(records.build).toBe(build);
      expect(records.save).toBe(save);
      expect(Object.isFrozen(records)).toBe(true);
    });

    it("falls back to the JSVM global Record when none is injected", () => {
      const { app, calls, NativeRecord } = writableStub({});
      (globalThis as Record<string, unknown>).Record = NativeRecord;
      try {
        createRecords(app).create(POSTS, { title: "global" });
      } finally {
        delete (globalThis as Record<string, unknown>).Record;
      }
      expect(calls).toContainEqual(["new Record", { name: "posts" }]);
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

    it("saves an already loaded Record of the collection without findRecordById and rejects another collection before any write", () => {
      const { app, calls } = writableStub({});
      const loaded: JsvmWritableRecord = {
        ...nativeRecord("posts", postFields, { id: "p9", title: "old", score: 1, tags: [], editors: [], meta: "" }),
        set: (name, value) => calls.push(["set", name, value]),
      };
      expect(createRecords(app).update(POSTS, loaded, { title: "new" })).toMatchObject({ collectionName: "posts", id: "p9" });
      expect(calls).toEqual([
        ["set", "title", "new"],
        ["save", "p9"],
      ]);
      calls.length = 0;
      const member: JsvmWritableRecord = { ...ann, set: (name, value) => calls.push(["set", name, value]) };
      expect(() => createRecords(app).update(POSTS, member, { title: "x" })).toThrow(PbQueryError);
      expect(calls).toEqual([]);
    });

    it("deletes an already loaded Record of the collection without findRecordById and refuses another collection", () => {
      const { app, calls } = writableStub({});
      const loaded: JsvmWritableRecord = { ...nativeRecord("posts", postFields, { id: "p9" }), set: unused };
      expect(createRecords(app).delete(POSTS, loaded)).toBeUndefined();
      expect(calls).toEqual([["delete", "p9"]]);
      calls.length = 0;
      expect(() => createRecords(app).delete(POSTS, { ...ann, set: unused })).toThrow(PbQueryError);
      expect(calls).toEqual([]);
    });

    describe("returning", () => {
      /** A writable app whose Records count every read; `conversion` counts only what the plain conversion uses. */
      const countingStub = () => {
        const calls: string[] = [];
        const conversion = { fields: 0, meta: 0, get: 0 };
        const natives: JsvmWritableRecord[] = [];
        const counted = <T extends object>(target: T, names: readonly string[], key: "meta" | "get"): T =>
          new Proxy(target, {
            get(object, name, receiver) {
              if (names.includes(String(name))) conversion[key]++;
              return Reflect.get(object, name, receiver) as unknown;
            },
          });
        const fields = postFields.map((f) => counted(f, ["getName", "type", "getHidden", "isMultiple"], "meta"));
        const writable = (id: string): JsvmWritableRecord => {
          const values: Values = { id, title: "old", score: 1, published: false, tags: ["news"], author: "", editors: [], meta: '{"views":1}' };
          const base = nativeRecord("posts", fields, values);
          const record: JsvmWritableRecord = {
            ...base,
            collection: () => {
              const collection = base.collection();
              return {
                id: collection.id,
                name: collection.name,
                get fields() {
                  conversion.fields++;
                  return collection.fields;
                },
              };
            },
            set: (name, value) => {
              calls.push(`set ${name}`);
              values[name] = value;
            },
          };
          const native = counted(record, ["get", "getString", "getFloat", "getBool", "getStringSlice"], "get");
          natives.push(native);
          return native;
        };
        const app: JsvmRecordsApp = {
          findRecordsByFilter: unused,
          expandRecords: unused,
          delete: unused,
          findCachedCollectionByNameOrId: (name) => {
            calls.push(`collection ${name}`);
            return { name };
          },
          findRecordById: (name, id) => {
            calls.push(`find ${name} ${id}`);
            return writable(id);
          },
          save: () => {
            calls.push("save");
          },
        };
        const Record = function () {
          calls.push("new Record");
          return writable("new");
        } as unknown as RecordConstructor;
        return { app, calls, conversion, natives, writable, records: createRecords(app, { helpers: { Record } }) };
      };
      type Stub = ReturnType<typeof countingStub>;

      const operations: [string, (stub: Stub, options: JsvmWriteOptions | undefined) => unknown, string[]][] = [
        ["create", ({ records }, options) => records.create(POSTS, { title: "x" }, options), ["collection posts", "new Record", "set title", "save"]],
        ["update by id", ({ records }, options) => records.update(POSTS, "p1", { title: "x" }, options), ["find posts p1", "set title", "save"]],
        ["update of a loaded Record", ({ records, writable }, options) => records.update(POSTS, writable("p1"), { title: "x" }, options), ["set title", "save"]],
      ];

      describe.each(operations)("%s", (_, run, expected) => {
        it.each([undefined, {}, { returning: undefined }, { returning: "plain" }] as const)("converts to the same plain record with options %j", (options) => {
          const stub = countingStub();
          expect(run(stub, options)).toMatchObject({ collectionId: "id_posts", collectionName: "posts", title: "x", tags: ["news"], meta: { views: 1 } });
          expect(stub.calls).toEqual(expected);
          expect(stub.conversion.fields).toBe(1);
        });

        it("returns the saved native Record itself without any conversion call", () => {
          const stub = countingStub();
          const returned = run(stub, { returning: "native" });
          expect(stub.natives).toHaveLength(1);
          expect(returned).toBe(stub.natives[0]);
          expect(stub.calls).toEqual(expected);
          expect(stub.conversion).toEqual({ fields: 0, meta: 0, get: 0 });
        });

        it("returns undefined without any conversion call for none", () => {
          const stub = countingStub();
          expect(run(stub, { returning: "none" })).toBeUndefined();
          expect(stub.calls).toEqual(expected);
          expect(stub.conversion).toEqual({ fields: 0, meta: 0, get: 0 });
        });

        it.each(["plain", "native", "none"] as const)("propagates a failing save unchanged and converts nothing for %s", (returning) => {
          const stub = countingStub();
          const failure = new Error("validation_required");
          stub.app.save = () => {
            throw failure;
          };
          expect(() => run(stub, { returning })).toThrow(failure);
          expect(stub.conversion).toEqual({ fields: 0, meta: 0, get: 0 });
        });

        it.each([{ returning: "record" }, { returning: null }, { returning: "toString" }, { returning: 1 }, { returnin: "none" }, { returning: "none", extra: 1 }, [], ["none"], null, "none", true])("rejects options %j before any native call", (options) => {
          const stub = countingStub();
          expect(() => run(stub, options as never)).toThrow(PbQueryError);
          expect(stub.calls).toEqual([]);
        });
      });

      it.each(["plain", "native", "none"] as const)("rejects a loaded Record of another collection before set and save for %s", (returning) => {
        const { records, calls } = countingStub();
        const member: JsvmWritableRecord = { ...ann, set: () => calls.push("set") };
        expect(() => records.update(POSTS, member, { title: "x" }, { returning })).toThrow(PbQueryError);
        expect(calls).toEqual([]);
      });
    });

    it("propagates validation errors from app.save unchanged", () => {
      const failure = new Error("validation_required");
      const { app } = writableStub({});
      const failing: JsvmRecordsApp = {
        ...app,
        save: () => {
          throw failure;
        },
      };
      expect(() => createRecords(failing).update(POSTS, "p1", { title: "" })).toThrow(failure);
    });
  });
});
