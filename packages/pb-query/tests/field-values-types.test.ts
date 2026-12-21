import { describe, expectTypeOf, it } from "vitest";
import { alias, collection, f, type GeoPoint } from "../src/index.js";
import {
  createRecordSql,
  createRecords as createJsvmRecords,
  createUnsafeRecords,
  getField,
  setField,
  type JsvmApp,
  type JsvmCreateOf,
  type JsvmField,
  type JsvmFile,
  type JsvmUpdateOf,
  type JsvmWritableRecord,
  type NativeDateTime,
  type NativeRecord,
} from "../src/jsvm.js";
import { createRecords, type ReadOf, type SdkClient, type SdkCreateOf, type SdkUpdateOf } from "../src/sdk.js";

declare const app: JsvmApp;
declare const pb: SdkClient;

const USERS = collection("users", "auth", {
  id: f.text({ required: true }),
  email: f.email({ required: true }),
  emailVisibility: f.bool(),
  verified: f.bool(),
  tokenKey: f.text({ required: true, hidden: true, autogeneratePattern: "[a-zA-Z0-9]{50}" }),
  password: f.password({ required: true, hidden: true }),
  name: f.text(),
  note: f.text({ hidden: true }),
});
interface UserRecord {
  id: string;
  name: string;
}
const ITEMS = collection("items", "base", {
  id: f.text({ required: true, autogeneratePattern: "[a-z0-9]{15}" }),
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
  owner: f.relation<UserRecord, "users">("users"),
  watchers: f.relation<UserRecord, "users">("users", { multi: true }),
  cover: f.file(),
  documents: f.file({ multi: true }),
  meta: f.json<{ n: number }>(),
  place: f.geoPoint(),
  internal: f.text({ hidden: true }),
  created: f.autodate(),
});
const REMARKS = collection("remarks", "base", { id: f.text({ required: true }), item: f.relation("items"), message: f.text() });
const STRICT = collection("strict", "base", {
  text: f.text({ required: true }),
  editor: f.editor({ required: true }),
  email: f.email({ required: true }),
  url: f.url({ required: true }),
  number: f.number({ required: true }),
  bool: f.bool({ required: true }),
  date: f.date({ required: true }),
  many: f.select(["a", "b"], { multi: true, required: true }),
  relation_one: f.relation("items", { required: true }),
  relation_many: f.relation("items", { multi: true, required: true }),
  file_one: f.file({ required: true }),
  file_many: f.file({ multi: true, required: true }),
  json: f.json<{ n: number }, { readonly required: true }>({ required: true }),
  geo_point: f.geoPoint({ required: true }),
});
type Update = JsvmUpdateOf<typeof ITEMS>;
type Item = NativeRecord<typeof ITEMS>;

describe("field value types", () => {
  it("read values by kind, also through getField() [api:field.text.read] [api:field.editor.read] [api:field.email.read] [api:field.url.read] [api:field.number.read] [api:field.bool.read] [api:field.date.read] [api:field.json.read] [api:field.geo-point.read] [api:field.select-multiple.read] [api:field.relation-single.read] [api:field.relation-multiple.read] [api:field.file-single.read] [api:field.file-multiple.read] [api:field.autodate.read]", () => {
    type Read = ReadOf<typeof ITEMS>;
    expectTypeOf<Pick<Read, "title" | "body" | "contact" | "link" | "starts" | "created" | "owner" | "cover">>().toEqualTypeOf<
      Record<"title" | "body" | "contact" | "link" | "starts" | "created" | "owner" | "cover", string>
    >();
    expectTypeOf<Pick<Read, "score" | "active" | "marks" | "watchers" | "documents" | "meta" | "place">>().toEqualTypeOf<{
      score: number;
      active: boolean;
      marks: ("a" | "b" | "c")[];
      watchers: string[];
      documents: string[];
      meta: { n: number } | null;
      place: GeoPoint;
    }>();
    const check = (item: Item) => {
      expectTypeOf(getField(item, ITEMS.title)).toEqualTypeOf<string>();
      expectTypeOf(getField(item, ITEMS.score)).toEqualTypeOf<number>();
      expectTypeOf(getField(item, ITEMS.active)).toEqualTypeOf<boolean>();
      expectTypeOf(getField(item, ITEMS.starts)).toEqualTypeOf<string>();
      expectTypeOf(getField(item, ITEMS.created)).toEqualTypeOf<string>();
      expectTypeOf(getField(item, ITEMS.category)).toEqualTypeOf<"news" | "guide" | "">();
      expectTypeOf(getField(item, ITEMS.marks)).toEqualTypeOf<("a" | "b" | "c")[]>();
      expectTypeOf(getField(item, ITEMS.documents)).toEqualTypeOf<string[]>();
      expectTypeOf(getField(item, ITEMS.meta)).toEqualTypeOf<{ n: number } | null>();
      expectTypeOf(getField(item, ITEMS.place)).toEqualTypeOf<GeoPoint>();
      expectTypeOf(getField(item, ITEMS.internal)).toEqualTypeOf<string>();
    };
    void check;
  });

  it("take and clear values by kind [api:field.text.set] [api:field.editor.set] [api:field.email.set] [api:field.url.set] [api:field.number.set] [api:field.bool.set] [api:field.date.set] [api:field.json.set] [api:field.geo-point.set] [api:field.select-multiple.set] [api:field.relation-single.set] [api:field.relation-multiple.set] [api:field.file-single.set] [api:field.file-multiple.set] [api:field.text.clear] [api:field.editor.clear] [api:field.email.clear] [api:field.url.clear] [api:field.number.clear] [api:field.bool.clear] [api:field.date.clear] [api:field.json.clear] [api:field.geo-point.clear] [api:field.select-multiple.clear] [api:field.relation-single.clear] [api:field.relation-multiple.clear] [api:field.file-single.clear] [api:field.file-multiple.clear] [api:field.password.set]", () => {
    expectTypeOf<Pick<SdkUpdateOf<typeof ITEMS>, "cover" | "documents">>().toEqualTypeOf<{ cover?: string | Blob; documents?: (string | Blob)[] }>();
    const check = (item: Item, file: JsvmFile) => {
      const records = createJsvmRecords(app);
      const plain = { title: "t", body: "", contact: "", link: "", score: 0, active: false, starts: "", marks: [], owner: "", watchers: [], meta: null, place: { lon: 0, lat: 0 } } satisfies Update;
      records.update(ITEMS, item, { ...plain, cover: "", documents: [] });
      void createRecords(pb).update(ITEMS, "i1", { ...plain, cover: "", documents: [] });
      records.update(ITEMS, item, { body: "b", contact: "a@example.test", link: "https://example.com", score: 1, active: true, starts: "2026-01-01", marks: ["a"], owner: "u", watchers: ["u"], meta: { n: 1 }, cover: file, documents: [file, "a.txt"] });
      records.update(USERS, "u1", { password: "secret-value" });
      setField(item, ITEMS.cover, file);
      setField(item, ITEMS.starts, getField(item, ITEMS.created));
      setField(item, ITEMS.meta, null);
      // @ts-expect-error: a number
      records.update(ITEMS, item, { score: "1" });
      // @ts-expect-error: null is no empty text
      records.update(ITEMS, item, { body: null });
      // @ts-expect-error: a multiple relation is cleared with []
      records.update(ITEMS, item, { watchers: "" });
      // @ts-expect-error: the declared JSON type
      setField(item, ITEMS.meta, { n: "1" });
      // @ts-expect-error: not a listed value
      setField(item, ITEMS.category, "other");
      // @ts-expect-error: bytes are no native file
      setField(item, ITEMS.cover, new Uint8Array());
    };
    void check;
  });

  it("need every required field on create [api:field.text.refused-empty] [api:field.editor.refused-empty] [api:field.email.refused-empty] [api:field.url.refused-empty] [api:field.number.refused-empty] [api:field.bool.refused-empty] [api:field.date.refused-empty] [api:field.json.refused-empty] [api:field.geo-point.refused-empty] [api:field.select-multiple.refused-empty] [api:field.relation-single.refused-empty] [api:field.relation-multiple.refused-empty] [api:field.file-single.refused-empty] [api:field.file-multiple.refused-empty]", () => {
    type Required<T> = keyof { [K in keyof T as undefined extends T[K] ? never : K]: true };
    type Field = "text" | "editor" | "email" | "url" | "number" | "bool" | "date" | "many" | "relation_one" | "relation_many" | "file_one" | "file_many" | "json" | "geo_point";
    expectTypeOf<Required<SdkCreateOf<typeof STRICT>>>().toEqualTypeOf<Field>();
    expectTypeOf<Required<JsvmCreateOf<typeof STRICT>>>().toEqualTypeOf<Field>();
    // @ts-expect-error: required fields are missing
    const check = () => createJsvmRecords(app).create(STRICT, { text: "t" });
    void check;
  });
});

describe("modifier types", () => {
  it("exist for the kinds native has them for, with its operands [api:field.select.append] [api:field.select.prepend] [api:field.select.remove] [api:field.relation.append] [api:field.relation.prepend] [api:field.relation.remove] [api:field.file.append] [api:field.file.prepend] [api:field.file.remove] [api:field.number.add] [api:field.number.subtract] [api:field.text.autogenerate] [api:field.modifiers-combined]", () => {
    type Modifier = Exclude<keyof Update, keyof typeof ITEMS>;
    type Listed = "category" | "marks" | "owner" | "watchers" | "cover" | "documents";
    expectTypeOf<Modifier>().toEqualTypeOf<`${Listed | "score"}+` | `+${Listed}` | `${Listed | "score"}-` | "slug:autogenerate">();
    expectTypeOf<keyof SdkUpdateOf<typeof ITEMS>>().toEqualTypeOf<keyof Update>();
    expectTypeOf<Exclude<keyof JsvmCreateOf<typeof ITEMS>, keyof typeof ITEMS>>().toEqualTypeOf<Modifier>();

    const check = (file: JsvmFile, blob: Blob) => {
      const records = createJsvmRecords(app);
      records.update(ITEMS, "i1", { marks: ["b"], "marks+": "c", "+marks": ["a"], "marks-": ["b"], "category+": "news", "category-": "guide" });
      records.update(ITEMS, "i1", { "owner-": "u1", "+watchers": "u1", "watchers+": ["u2"], score: 5, "score+": 2, "score-": 1, "slug:autogenerate": "pre-" });
      records.update(ITEMS, "i1", { "cover+": file, "+documents": [file], "documents+": file, "documents-": "a.txt" });
      records.create(ITEMS, { title: "t", "slug:autogenerate": "", "marks+": "a" });
      void createRecords(pb).update(ITEMS, "i1", { "documents+": [blob], "+documents": blob, "documents-": ["a.txt"], "cover-": "b.txt" });
      // @ts-expect-error: not a listed value
      records.update(ITEMS, "i1", { "marks+": "z" });
      // @ts-expect-error: a single field takes one value
      records.update(ITEMS, "i1", { "category+": ["news"] });
      // @ts-expect-error: a number
      records.update(ITEMS, "i1", { "score+": "1" });
      // @ts-expect-error: numbers have no prepend
      records.update(ITEMS, "i1", { "+score": 1 });
      // @ts-expect-error: text has no append
      records.update(ITEMS, "i1", { "title+": "x" });
      // @ts-expect-error: title has no pattern
      records.update(ITEMS, "i1", { "title:autogenerate": "x" });
      // @ts-expect-error: files are removed by name
      records.update(ITEMS, "i1", { "documents-": file });
      // @ts-expect-error: a Blob is no native file
      records.update(ITEMS, "i1", { "documents+": blob });
      // @ts-expect-error: autodates have no modifier
      void createRecords(pb).update(ITEMS, "i1", { "created+": 1 });
    };
    void check;
  });

  it("setField() and set() take them too [api:field.select.append] [api:field.select.prepend] [api:field.select.remove] [api:field.relation.append] [api:field.relation.prepend] [api:field.relation.remove] [api:field.file.append] [api:field.file.prepend] [api:field.file.remove] [api:field.number.add] [api:field.number.subtract] [api:field.text.autogenerate]", () => {
    const check = (item: Item, file: JsvmFile) => {
      setField(item, ITEMS.marks, ["a"], "append");
      setField(item, ITEMS.watchers, "u1", "prepend");
      setField(item, ITEMS.documents, "a.txt", "remove");
      setField(item, ITEMS.documents, [file], "append");
      setField(item, ITEMS.score, 1, "add");
      setField(item, ITEMS.score, 1, "subtract");
      setField(item, ITEMS.slug, "pre-", "autogenerate");
      item.set("marks+", "a");
      item.set("+documents", file);
      item.set("slug:autogenerate", "");
      // @ts-expect-error: a listed value
      item.set("marks+", "z");
      // @ts-expect-error: text has no append
      item.set("title+", "x");
      // @ts-expect-error: numbers are added
      setField(item, ITEMS.score, 1, "append");
      // @ts-expect-error: a listed value
      setField(item, ITEMS.marks, "z", "append");
      // @ts-expect-error: title has no pattern
      setField(item, ITEMS.title, "x", "autogenerate");
    };
    void check;
  });

  it("unsaved files are native files [api:field.file.unsaved] [api:field.file.uploaded] [api:jsvm.Record.getUnsavedFiles] [api:jsvm.Record.getUploadedFiles]", () => {
    const check = (item: Item) => {
      expectTypeOf(item.get("documents:unsaved")).toEqualTypeOf<ArrayLike<JsvmFile>>();
      expectTypeOf(item.get("cover:uploaded")).toEqualTypeOf<ArrayLike<JsvmFile>>();
      expectTypeOf(item.getUnsavedFiles("cover")).toEqualTypeOf<JsvmFile[]>();
      expectTypeOf(item.getUploadedFiles("cover")).toEqualTypeOf<JsvmFile[]>();
      expectTypeOf(getField(item, ITEMS.documents, "unsaved")).toEqualTypeOf<JsvmFile[]>();
      // @ts-expect-error: no file field
      getField(item, ITEMS.title, "unsaved");
      // @ts-expect-error: no file field
      item.getUnsavedFiles("title");
    };
    void check;
  });

  it("autodate fields cannot be set [api:field.autodate.set]", () => {
    const check = (item: Item) => {
      // @ts-expect-error: PocketBase sets it
      item.set("created", "2026-01-01");
      // @ts-expect-error: PocketBase sets it
      setField(item, ITEMS.created, "2026-01-01");
      // @ts-expect-error: PocketBase sets it
      createJsvmRecords(app).update(ITEMS, "i1", { created: "2026-01-01" });
    };
    void check;
  });
});

describe("secrets of auth collections", () => {
  it("are refused wherever a caller names fields, and other hidden fields are not", () => {
    const check = (user: NativeRecord<typeof USERS>, names: (typeof ITEMS.title)[]) => {
      const records = createJsvmRecords(app);
      expectTypeOf(getField(user, USERS.note)).toEqualTypeOf<string>();
      expectTypeOf(records.select(USERS.id, USERS.note).from(USERS).fetchOne()).toEqualTypeOf<{ id: string; note?: string }>();
      expectTypeOf(records.select(USERS.note).findById(USERS, "u1").note).toEqualTypeOf<string | undefined>();
      records.from(ITEMS).expand(ITEMS.owner, { select: [USERS.id, USERS.note] });
      records.select(...names).from(ITEMS).fetchAll();
      // @ts-expect-error: the token key
      getField(user, USERS.tokenKey);
      // @ts-expect-error: the password
      records.select(USERS.id, USERS.password);
      // @ts-expect-error: the token key
      records.select(USERS.id, USERS.tokenKey);
      // @ts-expect-error: the password
      records.from(ITEMS).expand(ITEMS.owner, { select: [USERS.password] });
      // @ts-expect-error: the token key
      records.from(ITEMS).expand(ITEMS.owner, { select: [USERS.id, USERS.tokenKey] });
      // @ts-expect-error: the token key
      records.select(USERS.tokenKey).findById(USERS, "u1");
      // @ts-expect-error: the password
      records.select(USERS.password).findByIds(USERS, ["u1"]);
      // SDK selections stay as they are.
      void createRecords(pb).select(USERS.id, USERS.tokenKey).from(USERS);
    };
    void check;
  });
});

describe("native Record members", () => {
  it("have the types of PocketBase's Record [api:jsvm.Record.id] [api:jsvm.Record.pk] [api:jsvm.Record.lastSavedPK] [api:jsvm.Record.isNew] [api:jsvm.Record.markAsNew] [api:jsvm.Record.markAsNotNew] [api:jsvm.Record.original] [api:jsvm.Record.fresh] [api:jsvm.Record.clone] [api:jsvm.Record.ignoreUnchangedFields] [api:jsvm.Record.collection] [api:jsvm.Record.tableName] [api:jsvm.Record.hookTags] [api:jsvm.Record.baseFilesPath] [api:jsvm.Record.get] [api:jsvm.Record.getBool] [api:jsvm.Record.getString] [api:jsvm.Record.getInt] [api:jsvm.Record.getInt64] [api:jsvm.Record.getFloat] [api:jsvm.Record.getDateTime] [api:jsvm.Record.getGeoPoint] [api:jsvm.Record.getStringSlice] [api:jsvm.Record.unmarshalJSONField] [api:jsvm.Record.findFileFieldByFile]", () => {
    const check = (item: Item, name: string) => {
      expectTypeOf(item.id).toEqualTypeOf<string>();
      expectTypeOf([item.pk(), item.lastSavedPK()]).toEqualTypeOf<unknown[]>();
      expectTypeOf(item.isNew()).toEqualTypeOf<boolean>();
      expectTypeOf([item.markAsNew(), item.markAsNotNew()]).toEqualTypeOf<void[]>();
      expectTypeOf(item.original()).toEqualTypeOf<Item>();
      expectTypeOf(item.fresh()).toEqualTypeOf<Item>();
      expectTypeOf(item.clone()).toEqualTypeOf<Item>();
      expectTypeOf(item.ignoreUnchangedFields(true)).toEqualTypeOf<Item>();
      expectTypeOf(item.collection().name).toEqualTypeOf<string>();
      expectTypeOf([item.tableName(), item.baseFilesPath()]).toEqualTypeOf<string[]>();
      expectTypeOf(item.hookTags()).toEqualTypeOf<string[]>();

      expectTypeOf(item.get("starts")).toEqualTypeOf<NativeDateTime>();
      expectTypeOf(item.getDateTime("created").unix()).toEqualTypeOf<number>();
      expectTypeOf(item.getGeoPoint("place")).toEqualTypeOf<GeoPoint>();
      expectTypeOf([item.getInt("score"), item.getInt64("score"), item.getFloat("score")]).toEqualTypeOf<number[]>();
      expectTypeOf(item.getBool("active")).toEqualTypeOf<boolean>();
      expectTypeOf(item.getString(name)).toEqualTypeOf<string>();
      expectTypeOf(item.getStringSlice("marks")).toEqualTypeOf<string[]>();
      expectTypeOf(item.unmarshalJSONField("meta", {})).toEqualTypeOf<void>();
      expectTypeOf(item.findFileFieldByFile("a.txt")).toEqualTypeOf<JsvmField | null>();
      // @ts-expect-error: title is no date
      item.getDateTime("title");
      // @ts-expect-error: title is no number
      item.getInt("title");
      // @ts-expect-error: score is no JSON
      item.unmarshalJSONField("score", {});
      // @ts-expect-error: score is no point
      item.getGeoPoint("score");
    };
    void check;
  });

  it("take typed data and give typed values [api:jsvm.Record.set] [api:jsvm.Record.setIfFieldExists] [api:jsvm.Record.load] [api:jsvm.Record.replaceModifiers] [api:jsvm.Record.unmarshalJSON] [api:jsvm.Record.expand] [api:jsvm.Record.setExpand] [api:jsvm.Record.mergeExpand] [api:jsvm.Record.expandedOne] [api:jsvm.Record.expandedAll] [api:jsvm.Record.fieldsData] [api:jsvm.Record.customData] [api:jsvm.Record.publicExport] [api:jsvm.Record.marshalJSON]", () => {
    const check = (item: Item, user: NativeRecord<typeof USERS>) => {
      item.load({ title: "t", score: 1, marks: ["a"] });
      expectTypeOf(item.setIfFieldExists("title", "t")).toEqualTypeOf<JsvmField | null>();
      expectTypeOf(item.replaceModifiers({ "score+": 1 }).score).toEqualTypeOf<unknown>();
      item.unmarshalJSON('{"title":"t"}');
      // @ts-expect-error: native load() has no fixed order for modifiers
      item.load({ "score+": 1 });
      // @ts-expect-error: no such field
      item.load({ tilte: "t" });
      // @ts-expect-error: a number
      item.setIfFieldExists("score", "1");
      // @ts-expect-error: no such field
      item.replaceModifiers({ tilte: "t" });

      item.setExpand({ owner: user });
      item.mergeExpand({ owner: user });
      expectTypeOf(item.expand().owner).toEqualTypeOf<unknown>();
      const owner = item.expandedOne("owner");
      if (owner !== null) expectTypeOf(getField(owner, USERS.name)).toEqualTypeOf<string>();
      expectTypeOf(item.expandedAll("watchers").map(({ id }) => id)).toEqualTypeOf<string[]>();
      const remark = item.expandedAll("remarks_via_item")[0];
      if (remark !== undefined) expectTypeOf(getField(remark, REMARKS.message)).toEqualTypeOf<string>();
      // @ts-expect-error: title is no relation
      item.expandedOne("title");
      // @ts-expect-error: the owner is a user
      if (owner !== null) getField(owner, ITEMS.title);
      // @ts-expect-error: the record is a remark
      if (remark !== undefined) getField(remark, ITEMS.title);

      expectTypeOf(createUnsafeRecords(app).fieldsData(ITEMS, item).internal).toEqualTypeOf<string>();
      // @ts-expect-error: it gives hidden values, so only createUnsafeRecords() has it
      item.fieldsData();
      expectTypeOf(item.customData().nickname).toEqualTypeOf<unknown>();
      const response = item.publicExport();
      expectTypeOf([response.collectionId, response.collectionName, response.title]).toEqualTypeOf<string[]>();
      expectTypeOf(response).toHaveProperty("internal").toEqualTypeOf<string | undefined>();
      expectTypeOf(user.publicExport()).toHaveProperty("email").toEqualTypeOf<string | undefined>();
      expectTypeOf(item.marshalJSON()).toEqualTypeOf<string | ArrayLike<number>>();
      // @ts-expect-error: it gives the token key, so only createUnsafeRecords() has it
      user.fieldsData();
      // @ts-expect-error: the password is never exported
      void user.publicExport().password;
    };
    void check;
  });

  it("have auth members in auth collections only [api:jsvm.Record.email] [api:jsvm.Record.setEmail] [api:jsvm.Record.emailVisibility] [api:jsvm.Record.setEmailVisibility] [api:jsvm.Record.verified] [api:jsvm.Record.setVerified] [api:jsvm.Record.setPassword] [api:jsvm.Record.validatePassword] [api:jsvm.Record.isSuperuser]", () => {
    const check = (user: NativeRecord<typeof USERS>, item: Item) => {
      user.setEmail("a@example.test");
      user.setEmailVisibility(true);
      user.setVerified(true);
      user.setPassword("secret-value");
      expectTypeOf(user.email()).toEqualTypeOf<string>();
      expectTypeOf([user.emailVisibility(), user.verified(), user.isSuperuser(), user.validatePassword("x")]).toEqualTypeOf<boolean[]>();
      // @ts-expect-error: no auth collection
      item.setPassword("x");
      // @ts-expect-error: no auth collection
      item.setEmailVisibility(true);
      // @ts-expect-error: no auth collection
      item.isSuperuser();
    };
    void check;
  });

  it("the bypassing ones are missing", () => {
    type Bypass = "setRaw" | "getRaw" | "hide" | "unhide" | "ignoreEmailVisibility" | "withCustomData" | "dbExport" | "postScan" | "tokenKey" | "setTokenKey" | "refreshTokenKey" | "setRandomPassword" | "newAuthToken" | "newFileToken";
    expectTypeOf<Extract<keyof NativeRecord<typeof USERS>, Bypass>>().toEqualTypeOf<never>();
    const check = (user: NativeRecord<typeof USERS>) => {
      // @ts-expect-error: the hash is a secret
      user.get("password:hash");
      // @ts-expect-error: a password is not read
      getField(user, USERS.password);
      // @ts-expect-error: the token key is a secret
      getField(user, USERS.tokenKey);
    };
    void check;
  });

  it("fit an application's own Record interface", () => {
    interface Own {
      readonly id: string;
      get(name: string): unknown;
      getInt(name: string): number;
      getString(name: string): string;
      set(name: string, value: unknown): void;
      load(data: Record<string, unknown>): void;
      publicExport(): Record<string, unknown>;
    }
    const check = (item: Item): Own => item;
    void check;
  });
});

describe("accessor types", () => {
  it("take the fields of the Record's collection and a Record of a native constructor [api:jsvm.Record.new]", () => {
    const check = (item: Item, own: JsvmWritableRecord, app: JsvmApp) => {
      const NOTES = alias(ITEMS, "n");
      getField(createRecordSql(app).from(NOTES).fetchOne(), NOTES.title);
      setField(own, ITEMS.title, "t");
      expectTypeOf(getField(own, ITEMS.score)).toEqualTypeOf<number>();
      // @ts-expect-error: a field of another collection
      getField(item, USERS.name);
      // @ts-expect-error: a field of another collection
      setField(item, REMARKS.message, "m");
      // @ts-expect-error: a plain record
      getField(createJsvmRecords(app).from(ITEMS).fetchOne(), ITEMS.title);
      // @ts-expect-error: a partial record
      setField(createJsvmRecords(app).select(ITEMS.title).from(ITEMS).fetchOne(), ITEMS.title, "t");
    };
    void check;
  });
});

describe("response types", () => {
  it("have the collection's ID and name unless fields are selected [api:record.shape.collection-id] [api:record.shape.collection-name]", () => {
    const check = async () => {
      const item = await createRecords(pb).from(ITEMS).fetchOne();
      expectTypeOf([item.collectionId, item.collectionName]).toEqualTypeOf<string[]>();
      expectTypeOf(createJsvmRecords(app).update(ITEMS, "i1", {}).collectionName).toEqualTypeOf<string>();
      expectTypeOf(await createRecords(pb).select(ITEMS.title).from(ITEMS).fetchOne()).toEqualTypeOf<{ title: string }>();
      // @ts-expect-error: they are no fields to write
      createJsvmRecords(app).update(ITEMS, "i1", { collectionId: "x" });
    };
    void check;
  });

  it("have expand as an optional member, with ID and name below it [api:record.shape.expand]", () => {
    const check = async () => {
      const item = createJsvmRecords(app).select(ITEMS.id).from(ITEMS).expand(ITEMS.owner).expand(ITEMS.watchers, { select: [USERS.name] }).fetchOne();
      expectTypeOf(item).toEqualTypeOf<{ id: string; expand?: { owner?: { id: string; name: string; collectionId: string; collectionName: string }; watchers?: { name: string }[] } }>();
    };
    void check;
  });

  it("have hidden fields and email as optional members [api:record.shape.hidden] [api:record.shape.email-visibility]", () => {
    expectTypeOf<ReadOf<typeof ITEMS>>().toHaveProperty("internal").toEqualTypeOf<string | undefined>();
    expectTypeOf<ReadOf<typeof USERS>>().toEqualTypeOf<{
      collectionId: string;
      collectionName: string;
      id: string;
      email?: string;
      tokenKey?: string;
      emailVisibility: boolean;
      verified: boolean;
      name: string;
      note?: string;
    }>();
  });
});
