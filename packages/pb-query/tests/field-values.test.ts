import { describe, expect, it } from "vitest";
import { PbQueryError, collection, f } from "../src/index.js";
import { path } from "../src/filter.js";
import { createRecords, getField, setField, type FieldModifier, type JsvmApp, type JsvmFile, type JsvmWritableRecord, type NativeRecord, type RecordConstructor } from "../src/jsvm.js";
import { createRecords as createSdkRecords, type SdkClient } from "../src/sdk.js";
import { param } from "../src/sql.js";

const USERS = collection("users", "auth", { id: f.text({ required: true }), name: f.text(), note: f.text({ hidden: true }), password: f.password({ hidden: true }) });
const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  slug: f.text({ autogeneratePattern: "[a-z0-9]{12}" }),
  body: f.editor(),
  contact: f.email(),
  link: f.url(),
  score: f.number(),
  active: f.bool(),
  starts: f.date(),
  category: f.select(["news", "guide"]),
  marks: f.select(["a", "b", "c"], { multi: true }),
  owner: f.relation<{ id: string; name: string }, "users">("users"),
  watchers: f.relation("users", { multi: true }),
  cover: f.file(),
  documents: f.file({ multi: true }),
  meta: f.json<{ n: number }>(),
  place: f.geoPoint(),
  created: f.autodate(),
});

const VALUES = {
  title: "t",
  body: "<p>b</p>",
  contact: "a@example.test",
  link: "https://example.com",
  score: 7,
  active: true,
  starts: "2026-01-02 03:04:05.000Z",
  marks: ["a", "c"] as ("a" | "c")[],
  owner: "u1",
  watchers: ["u1", "u2"],
  cover: "c.txt",
  documents: ["d.txt"],
  meta: { n: 1 },
  place: { lon: 1, lat: 2 },
};
const EMPTY = { body: "", contact: "", link: "", score: 0, active: false, starts: "", marks: [], owner: "", watchers: [], cover: "", documents: [], meta: null, place: { lon: 0, lat: 0 } };

/** A native file as the JSVM shows it: a plain object by its prototype, with every byte below reader. */
function nativeFile(name: string): JsvmFile {
  const reader = {
    get bytes(): never {
      throw new Error("the bytes were read");
    },
  };
  return { name: `stored_${name}`, originalName: name, size: 1, reader } as JsvmFile;
}

/** A native Record that lists its calls and answers getters from values. */
function stub(values: Record<string, unknown> = {}, failure?: Error) {
  const calls: unknown[][] = [];
  const getter = (name: string, read: (value: unknown) => unknown) => (key: string) => {
    calls.push([name, key]);
    return read(values[key]);
  };
  const KINDS: Record<string, string> = { score: "number", active: "bool", meta: "json", place: "geoPoint" };
  const field = (name: string) => ({ getName: () => name, type: () => KINDS[name] ?? "text", getHidden: () => name === "internal", isMultiple: () => Array.isArray(values[name]) });
  const native = { id: "id_items", name: "items", fields: Object.assign(Object.keys(values).map(field), { getByName: () => null }) };
  const record = {
    collection: () => native,
    isNew: () => false,
    get: getter("get", (value) => value),
    getString: getter("getString", (value) => (value !== null && typeof value === "object" ? JSON.stringify(value) : String(value ?? ""))),
    getFloat: getter("getFloat", Number),
    getBool: getter("getBool", Boolean),
    getStringSlice: getter("getStringSlice", (value) => value),
    set: (...args: unknown[]) => void calls.push(["set", ...args]),
  } as unknown as JsvmWritableRecord;
  const app = {
    findRecordById: () => record,
    findCachedCollectionByNameOrId: () => native,
    save: () => {
      if (failure) throw failure;
    },
  } as unknown as JsvmApp;
  const Record = function () {
    return record;
  } as unknown as RecordConstructor;
  return { calls, record, native: record as NativeRecord<typeof ITEMS>, records: createRecords(app, { helpers: { Record } }) };
}

const sdk = (bodies: unknown[], answer: () => Promise<unknown> = async () => ({})) => {
  const send = (body: unknown) => {
    bodies.push(body);
    return answer();
  };
  return createSdkRecords({ collection: () => ({ create: send, update: (_: string, body: unknown) => send(body) }) } as unknown as SdkClient);
};

describe("field values", () => {
  it("getField() reads each kind with one native getter, as plain results do [api:field.text.read] [api:field.editor.read] [api:field.email.read] [api:field.url.read] [api:field.number.read] [api:field.bool.read] [api:field.date.read] [api:field.json.read] [api:field.geo-point.read] [api:field.select-multiple.read] [api:field.relation-single.read] [api:field.relation-multiple.read] [api:field.file-single.read] [api:field.file-multiple.read] [api:field.autodate.read]", () => {
    const { calls, native, records } = stub({ ...VALUES, created: "2026-01-01 00:00:00.000Z" });
    const getters: [keyof typeof ITEMS & string, unknown, string][] = [
      ["title", "t", "getString"],
      ["body", "<p>b</p>", "getString"],
      ["contact", "a@example.test", "getString"],
      ["link", "https://example.com", "getString"],
      ["score", 7, "getFloat"],
      ["active", true, "getBool"],
      ["starts", "2026-01-02 03:04:05.000Z", "getString"],
      ["created", "2026-01-01 00:00:00.000Z", "getString"],
      ["marks", ["a", "c"], "getStringSlice"],
      ["owner", "u1", "getString"],
      ["watchers", ["u1", "u2"], "getStringSlice"],
      ["cover", "c.txt", "getString"],
      ["documents", ["d.txt"], "getStringSlice"],
      ["meta", { n: 1 }, "getString"],
      ["place", { lon: 1, lat: 2 }, "get"],
    ];
    const plain = records.update(ITEMS, native, {}) as Record<string, unknown>;
    for (const [name, value, getter] of getters) {
      calls.length = 0;
      expect(getField(native, ITEMS[name] as typeof ITEMS.title), name).toEqual(value);
      expect(calls, name).toEqual([[getter, name]]);
      expect(plain[name], name).toEqual(value);
    }
    expect(getField(stub({ meta: "" }).native, ITEMS.meta)).toBeNull();
  });

  it("writes pass every value on as given [api:field.text.set] [api:field.editor.set] [api:field.email.set] [api:field.url.set] [api:field.number.set] [api:field.bool.set] [api:field.date.set] [api:field.json.set] [api:field.geo-point.set] [api:field.select-multiple.set] [api:field.relation-single.set] [api:field.relation-multiple.set] [api:field.file-single.set] [api:field.file-multiple.set] [api:field.text.clear] [api:field.editor.clear] [api:field.email.clear] [api:field.url.clear] [api:field.number.clear] [api:field.bool.clear] [api:field.date.clear] [api:field.json.clear] [api:field.geo-point.clear] [api:field.select-multiple.clear] [api:field.relation-single.clear] [api:field.relation-multiple.clear] [api:field.file-single.clear] [api:field.file-multiple.clear] [api:field.password.set]", async () => {
    for (const data of [VALUES, EMPTY]) {
      const { calls, records } = stub();
      records.update(ITEMS, "i1", data, { returning: "none" });
      expect(Object.fromEntries(calls.map(([, key, value]) => [key, value]))).toEqual(data);
      const bodies: unknown[] = [];
      await sdk(bodies).update(ITEMS, "i1", data);
      expect(bodies).toEqual([data]);
    }
    const { calls, native, record } = stub();
    for (const name of Object.keys(EMPTY) as (keyof typeof EMPTY)[]) setField(record, ITEMS[name] as typeof ITEMS.body, VALUES[name] as string);
    expect(calls).toEqual(Object.keys(EMPTY).map((name) => ["set", name, VALUES[name as keyof typeof VALUES]]));
    calls.length = 0;
    setField(native, ITEMS.meta, null);
    setField(record, USERS.password, "secret-value");
    expect(calls).toEqual([["set", "meta", null], ["set", "password", "secret-value"]]);
  });

  it("an empty required value goes to native, and its refusal comes back [api:field.text.refused-empty] [api:field.editor.refused-empty] [api:field.email.refused-empty] [api:field.url.refused-empty] [api:field.number.refused-empty] [api:field.bool.refused-empty] [api:field.date.refused-empty] [api:field.json.refused-empty] [api:field.geo-point.refused-empty] [api:field.select-multiple.refused-empty] [api:field.relation-single.refused-empty] [api:field.relation-multiple.refused-empty] [api:field.file-single.refused-empty] [api:field.file-multiple.refused-empty]", async () => {
    const refusal = new Error("cannot be blank");
    const { calls, records } = stub({}, refusal);
    for (const [name, value] of Object.entries(EMPTY)) {
      calls.length = 0;
      expect(() => records.update(ITEMS, "i1", { [name]: value })).toThrow(refusal);
      expect(calls).toEqual([["set", name, value]]);
      await expect(sdk([], () => Promise.reject(refusal)).update(ITEMS, "i1", { [name]: value })).rejects.toBe(refusal);
    }
  });

  it("native files reach record.set() as the same objects, and their bytes are never read", () => {
    const { calls, native, records } = stub();
    const [one, two] = [nativeFile("one.txt"), nativeFile("two.txt")];
    records.create(ITEMS, { title: "t", cover: one, documents: [one, "kept.txt", two], "documents+": two }, { returning: "none" });
    setField(native, ITEMS.documents, [two], "prepend");
    expect(calls.map(([, key]) => key)).toEqual(["title", "cover", "documents", "documents+", "+documents"]);
    expect(calls[1]?.[2]).toBe(one);
    expect((calls[2]?.[2] as unknown[])[2]).toBe(two);
    expect(calls[3]?.[2]).toBe(two);
  });

  it("refuses param() slots in files, modifiers and accessors before any set", () => {
    const { calls, native, records } = stub();
    const slot = param.text("p") as never;
    for (const data of [{ cover: slot }, { documents: [nativeFile("a.txt"), slot] }, { "documents+": slot }, { "score+": slot }, { title: slot }]) {
      expect(() => records.update(ITEMS, "i1", data)).toThrow("param() slot p");
    }
    expect(() => setField(native, ITEMS.title, slot)).toThrow(PbQueryError);
    expect(() => setField(native, ITEMS.documents, slot, "append")).toThrow(PbQueryError);
    expect(calls).toEqual([]);
  });
});

describe("modifiers", () => {
  it("are set after their field, shorter keys first and keys of one length in the order given [api:field.modifiers-combined] [api:field.select.append] [api:field.select.prepend] [api:field.select.remove] [api:field.relation.append] [api:field.relation.prepend] [api:field.relation.remove] [api:field.file.append] [api:field.file.prepend] [api:field.file.remove] [api:field.number.add] [api:field.number.subtract] [api:field.text.autogenerate]", () => {
    const { calls, records } = stub();
    const keysOf = (data: object) => {
      calls.length = 0;
      records.update(ITEMS, "i1", data, { returning: "none" });
      return calls.map(([, key]) => key);
    };
    expect(keysOf({ "marks+": "c", marks: ["b"] })).toEqual(["marks", "marks+"]);
    expect(keysOf({ marks: ["b"], "+marks": "a", "marks+": "c", "marks-": "b" })).toEqual(["marks", "+marks", "marks+", "marks-"]);
    expect(keysOf({ "marks-": "b", "marks+": "c", "+marks": "a", marks: ["b"] })).toEqual(["marks", "marks-", "marks+", "+marks"]);
    expect(keysOf({ "score-": 1, "score+": 2, score: 5, "slug:autogenerate": "pre-", slug: "x" })).toEqual(["slug", "score", "score-", "score+", "slug:autogenerate"]);
    expect(keysOf({ "watchers+": "u1", "+watchers": ["u2"], "watchers-": "u3", "documents-": "a.txt", "+documents": "b.txt", "documents+": "c.txt" })).toHaveLength(6);
    expect(keysOf({ "marks+": undefined, marks: undefined })).toEqual([]);
  });

  it("go through the SDK adapter unchanged [api:field.modifiers-combined] [api:field.select.append] [api:field.select.prepend] [api:field.select.remove] [api:field.relation.append] [api:field.relation.prepend] [api:field.relation.remove] [api:field.file.append] [api:field.file.prepend] [api:field.file.remove] [api:field.number.add] [api:field.number.subtract] [api:field.text.autogenerate]", async () => {
    const bodies: unknown[] = [];
    const data = { "marks+": "c", marks: ["b"], "+watchers": "u1", "documents-": "a.txt", "score+": 2, score: 5, "slug:autogenerate": "pre-" } as const;
    await sdk(bodies).update(ITEMS, "i1", data as never);
    expect(Object.entries(bodies[0] as object)).toEqual(Object.entries(data));
  });

  it("setField() writes the native key of each [api:field.select.append] [api:field.select.prepend] [api:field.select.remove] [api:field.relation.append] [api:field.relation.prepend] [api:field.relation.remove] [api:field.file.append] [api:field.file.prepend] [api:field.file.remove] [api:field.number.add] [api:field.number.subtract] [api:field.text.autogenerate]", () => {
    const { calls, native } = stub();
    setField(native, ITEMS.marks, ["a"], "append");
    setField(native, ITEMS.watchers, "u1", "prepend");
    setField(native, ITEMS.documents, "a.txt", "remove");
    setField(native, ITEMS.score, 2, "add");
    setField(native, ITEMS.score, 1, "subtract");
    setField(native, ITEMS.slug, "pre-", "autogenerate");
    expect(calls).toEqual([
      ["set", "marks+", ["a"]],
      ["set", "+watchers", "u1"],
      ["set", "documents-", "a.txt"],
      ["set", "score+", 2],
      ["set", "score-", 1],
      ["set", "slug:autogenerate", "pre-"],
    ]);
  });

  it("getField() reads the unsaved files as an array [api:field.file.unsaved] [api:field.file.uploaded] [api:jsvm.Record.getUnsavedFiles] [api:jsvm.Record.getUploadedFiles]", () => {
    const file = nativeFile("a.txt");
    const { calls, native } = stub({ "documents:unsaved": { length: 1, 0: file } });
    const files = getField(native, ITEMS.documents, "unsaved");
    expect(Array.isArray(files)).toBe(true);
    expect(files[0]).toBe(file);
    expect(calls).toEqual([["get", "documents:unsaved"]]);
  });

  it("the accessors refuse what native would ignore or keep as custom data, before any call [api:field.autodate.set]", () => {
    const { calls, native } = stub();
    const set = setField as (record: unknown, field: unknown, value: unknown, modifier?: unknown) => void;
    const get = getField as (record: unknown, field: unknown, modifier?: unknown) => unknown;
    const wrong: [unknown, FieldModifier | "toString"][] = [[ITEMS.title, "append"], [ITEMS.score, "append"], [ITEMS.marks, "add"], [ITEMS.score, "autogenerate"], [ITEMS.marks, "toString"]];
    for (const [field, modifier] of wrong) expect(() => set(native, field, "x", modifier)).toThrow(PbQueryError);
    expect(() => set(native, ITEMS.created, "2026-01-01")).toThrow("autodate");
    expect(() => set(native, path(ITEMS.owner, USERS.name), "x")).toThrow(PbQueryError);
    expect(() => set(native, "title", "x")).toThrow(PbQueryError);
    expect(() => get(native, path(ITEMS.owner, USERS.name))).toThrow(PbQueryError);
    expect(() => get(native, USERS.password)).toThrow("password");
    expect(() => get(native, ITEMS.title, "unsaved")).toThrow(PbQueryError);
    expect(() => get(native, ITEMS.documents, "uploaded")).toThrow(PbQueryError);
    expect(calls).toEqual([]);
  });
});

describe("secrets of a native Record", () => {
  const ACCOUNTS = collection("accounts", "auth", { id: f.text({ required: true }), note: f.text({ hidden: true }), password: f.password({ hidden: true }), tokenKey: f.text({ hidden: true }) });
  const LOOSE = collection("accounts", "auth", { id: f.text({ required: true }), tokenKey: f.text() });
  const NOTES = collection("notes", "base", { id: f.text({ required: true }), owner: f.relation<{ id: string }, "accounts">("accounts"), tokenKey: f.text() });
  const SECRET = "k".repeat(50);

  /** A Record with getters for every name and an app that finds it, also below owner. */
  function secretStub(type: string) {
    const calls: unknown[][] = [];
    const record = {
      collection: () => ({ id: "c1", name: "accounts", type, fields: Object.assign([], { getByName: () => null }) }),
      getString: (name: string) => (calls.push(["getString", name]), name === "note" ? "noted" : SECRET),
      expandedOne: (): unknown => record,
    } as unknown as JsvmWritableRecord;
    const app = { findRecordsByFilter: () => [record], expandRecords: () => ({}), findRecordById: () => record, findRecordsByIds: () => [record] } as unknown as JsvmApp;
    return { calls, record, records: createRecords(app) };
  }
  const reads = ({ record, records }: ReturnType<typeof secretStub>, given: unknown) => {
    const field = given as typeof ACCOUNTS.note;
    return [
      () => getField(record, field),
      () => records.select(field).from(ACCOUNTS).fetchFirst()?.note,
      () => records.from(NOTES).expand(NOTES.owner, { select: [field] }).fetchFirst()?.expand?.owner?.note,
      () => records.select(field).findById(ACCOUNTS, "a").note,
      () => records.select(field).findByIds(ACCOUNTS, ["a"])[0]?.note,
    ];
  };

  it("are refused by name before their getter, and other hidden fields are read", () => {
    for (const [field, name] of [[ACCOUNTS.password, "password"], [ACCOUNTS.tokenKey, "tokenKey"], [LOOSE.tokenKey, "tokenKey"]] as const) {
      const stubbed = secretStub("auth");
      for (const read of reads(stubbed, field)) {
        let error: unknown;
        try {
          read();
        } catch (thrown) {
          error = thrown;
        }
        expect(error).toBeInstanceOf(PbQueryError);
        expect((error as Error).message).toContain(name);
        expect((error as Error).message).not.toContain(SECRET);
      }
      expect(stubbed.calls.filter(([, called]) => called === name)).toEqual([]);
    }
    for (const read of reads(secretStub("auth"), ACCOUNTS.note)) expect(read()).toBe("noted");
  });

  it("are none where a base collection has a field named tokenKey", () => {
    const { calls, record, records } = secretStub("base");
    expect(getField(record, NOTES.tokenKey)).toBe(SECRET);
    expect(records.select(NOTES.tokenKey).findById(NOTES, "a")).toEqual({ tokenKey: SECRET });
    expect(calls).toEqual([["getString", "tokenKey"], ["getString", "tokenKey"]]);
  });
});

describe("native Records", () => {
  const MEMBERS = [
    "pk", "lastSavedPK", "markAsNew", "markAsNotNew", "original", "fresh", "clone", "tableName", "hookTags", "baseFilesPath", "getInt", "getInt64",
    "getDateTime", "getGeoPoint", "unmarshalJSONField", "findFileFieldByFile", "setIfFieldExists", "load", "replaceModifiers", "unmarshalJSON",
    "expand", "setExpand", "mergeExpand", "fieldsData", "customData", "publicExport", "marshalJSON", "email", "setEmail", "emailVisibility",
    "setEmailVisibility", "verified", "setVerified", "setPassword", "validatePassword", "isSuperuser", "getUnsavedFiles", "getUploadedFiles",
  ];

  it("come back as the same object with every member untouched and uncalled [api:jsvm.Record.id] [api:jsvm.Record.pk] [api:jsvm.Record.lastSavedPK] [api:jsvm.Record.isNew] [api:jsvm.Record.markAsNew] [api:jsvm.Record.markAsNotNew] [api:jsvm.Record.original] [api:jsvm.Record.fresh] [api:jsvm.Record.clone] [api:jsvm.Record.ignoreUnchangedFields] [api:jsvm.Record.collection] [api:jsvm.Record.tableName] [api:jsvm.Record.hookTags] [api:jsvm.Record.baseFilesPath] [api:jsvm.Record.get] [api:jsvm.Record.getBool] [api:jsvm.Record.getString] [api:jsvm.Record.getInt] [api:jsvm.Record.getInt64] [api:jsvm.Record.getFloat] [api:jsvm.Record.getDateTime] [api:jsvm.Record.getGeoPoint] [api:jsvm.Record.getStringSlice] [api:jsvm.Record.unmarshalJSONField] [api:jsvm.Record.findFileFieldByFile] [api:jsvm.Record.set] [api:jsvm.Record.setIfFieldExists] [api:jsvm.Record.load] [api:jsvm.Record.replaceModifiers] [api:jsvm.Record.unmarshalJSON] [api:jsvm.Record.expand] [api:jsvm.Record.setExpand] [api:jsvm.Record.mergeExpand] [api:jsvm.Record.expandedOne] [api:jsvm.Record.expandedAll] [api:jsvm.Record.fieldsData] [api:jsvm.Record.customData] [api:jsvm.Record.publicExport] [api:jsvm.Record.marshalJSON] [api:jsvm.Record.email] [api:jsvm.Record.setEmail] [api:jsvm.Record.emailVisibility] [api:jsvm.Record.setEmailVisibility] [api:jsvm.Record.verified] [api:jsvm.Record.setVerified] [api:jsvm.Record.setPassword] [api:jsvm.Record.validatePassword] [api:jsvm.Record.isSuperuser]", () => {
    const { record, records } = stub({ title: "t" });
    const calls: string[] = [];
    for (const name of MEMBERS) Object.assign(record, { [name]: () => calls.push(name) });
    const before = { ...record };
    const returned = [records.update(ITEMS, record, { title: "x" }, { returning: "native" }), records.create(ITEMS, { title: "x" }, { returning: "native" })];
    for (const native of returned) expect(native).toBe(record);
    for (const name of Object.keys(before)) expect(record[name as keyof typeof record], name).toBe(before[name as keyof typeof before]);
    expect(Object.keys(record)).toEqual(Object.keys(before));
    expect(calls).toEqual([]);
  });

  it("of a native constructor are taken by the accessors, and create() builds its own with it [api:jsvm.Record.new]", () => {
    const { calls, record, records } = stub({ title: "t" });
    setField(record, ITEMS.title, "x");
    expect(getField(record, ITEMS.title)).toBe("t");
    expect(calls).toEqual([["set", "title", "x"], ["getString", "title"]]);
    expect(records.create(ITEMS, { title: "y" }, { returning: "native" })).toBe(record);
  });
});

describe("response shapes", () => {
  it("plain results have the collection's ID and name, the selected expands and no hidden field [api:record.shape.collection-id] [api:record.shape.collection-name] [api:record.shape.expand] [api:record.shape.hidden] [api:record.shape.email-visibility]", () => {
    const owner = stub({ name: "ann", internal: "secret" }).record;
    const item = { ...stub({ title: "t", internal: "secret" }).record, expandedOne: () => owner };
    const app = { findRecordsByFilter: () => [item], expandRecords: () => ({}) } as unknown as JsvmApp;
    const records = createRecords(app);
    expect(records.from(ITEMS).expand(ITEMS.owner).fetchFirst()).toEqual({
      collectionId: "id_items",
      collectionName: "items",
      title: "t",
      expand: { owner: { collectionId: "id_items", collectionName: "items", name: "ann" } },
    });
    expect(records.select(ITEMS.title).from(ITEMS).expand(ITEMS.owner, { select: [USERS.name] }).fetchFirst()).toEqual({ title: "t", expand: { owner: { name: "ann" } } });
  });
});
