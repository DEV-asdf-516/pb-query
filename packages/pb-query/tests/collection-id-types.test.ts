import { describe, expectTypeOf, it } from "vitest";
import { META, alias, collection, collectionIdOf, f, table, type AnyRecordCollection, type DefInfo, type FieldDef, type GeoPoint, type RecordCollection } from "../src/index.js";

type InfoOf<F> = F extends FieldDef<infer D> ? D : never;
/** The type-level facts of a field definition; there is no such value at run time. */
const infoOf = <F>(field: F) => (void field, undefined) as unknown as InfoOf<F>;

const FIELDS = { id: f.text({ required: true }), title: f.text() };
const POSTS = collection("posts", "base", FIELDS, { id: "pbc_posts" });

describe("collection ID types", () => {
  it("give a string for a collection, its alias and a generated annotation [api:schema.collection.id] [api:schema.collection.system]", () => {
    expectTypeOf(collectionIdOf(POSTS)).toEqualTypeOf<string>();
    expectTypeOf(collectionIdOf(alias(POSTS, "p"))).toEqualTypeOf<string>();
    const ANNOTATED: RecordCollection<"posts", "base", typeof FIELDS, string> = POSTS;
    expectTypeOf(collectionIdOf(ANNOTATED)).toEqualTypeOf<string>();
    expectTypeOf(POSTS[META].system).toEqualTypeOf<boolean>();
    // @ts-expect-error: the system flag is a boolean
    collection("posts", "base", FIELDS, { id: "pbc_posts", system: "yes" });
    // @ts-expect-error: an ID is a string
    collection("posts", "base", FIELDS, { id: 1 });
  });

  it("refuse declarations that carry no ID", () => {
    const check = (any: AnyRecordCollection) => {
      const MANUAL = collection("posts", "base", FIELDS);
      // @ts-expect-error: no ID
      collectionIdOf(MANUAL);
      // @ts-expect-error: alias() adds no ID
      collectionIdOf(alias(MANUAL, "p"));
      // @ts-expect-error: only a system flag
      collectionIdOf(collection("posts", "base", FIELDS, { system: true }));
      // @ts-expect-error: an SQL table is no collection
      collectionIdOf(table("posts", FIELDS));
      // @ts-expect-error: the collection may lack an ID
      collectionIdOf(any);
      const GENERATED_0_6: RecordCollection<"posts", "base", typeof FIELDS> = collection("posts", "base", FIELDS);
      // @ts-expect-error: the annotation of a 0.6.0 module declares no ID
      collectionIdOf(GENERATED_0_6);
    };
    void check;
  });

  it("keep name, kind and fields literal next to the ID [api:schema.collection.name] [api:schema.collection.fields] [api:schema.collection.type-base] [api:schema.collection.type-auth] [api:schema.collection.type-view]", () => {
    expectTypeOf(POSTS[META].name).toEqualTypeOf<"posts">();
    expectTypeOf(POSTS[META].kind).toEqualTypeOf<"base">();
    expectTypeOf(POSTS[META].fields).toEqualTypeOf<typeof FIELDS>();
    expectTypeOf(collection("users", "auth", FIELDS, { id: "u" })[META].kind).toEqualTypeOf<"auth">();
    expectTypeOf(collection("stats", "view", FIELDS, { id: "s" })[META].kind).toEqualTypeOf<"view">();
    // @ts-expect-error: no such collection kind
    collection("posts", "table", FIELDS);
    const ANY: AnyRecordCollection = POSTS;
    void ANY;
  });
});

describe("field setting types", () => {
  it("accept the text settings [api:schema.text.name] [api:schema.text.system] [api:schema.text.hidden] [api:schema.text.presentable] [api:schema.text.min] [api:schema.text.max] [api:schema.text.pattern] [api:schema.text.autogeneratePattern] [api:schema.text.required] [api:schema.text.primaryKey]", () => {
    const field = f.text({ required: true, hidden: true, system: true, presentable: true, primaryKey: true, min: 3, max: 40, pattern: "^[a-z]+$", autogeneratePattern: "[a-z]{8}" });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"text">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<string>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<true>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.text({ min: "3" });
  });

  it("accept the editor settings [api:schema.editor.name] [api:schema.editor.system] [api:schema.editor.hidden] [api:schema.editor.presentable] [api:schema.editor.maxSize] [api:schema.editor.convertURLs] [api:schema.editor.required]", () => {
    const field = f.editor({ required: true, hidden: true, system: true, presentable: true, maxSize: 5000, convertURLs: true });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"editor">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<string>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<true>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.editor({ maxSize: "5000" });
  });

  it("accept the email settings [api:schema.email.name] [api:schema.email.system] [api:schema.email.hidden] [api:schema.email.presentable] [api:schema.email.exceptDomains] [api:schema.email.onlyDomains] [api:schema.email.required]", () => {
    const field = f.email({ required: true, hidden: true, system: true, presentable: true, exceptDomains: ["blocked.test"] });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"email">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<string>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<true>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.email({ onlyDomains: [1] });
  });

  it("accept the url settings [api:schema.url.name] [api:schema.url.system] [api:schema.url.hidden] [api:schema.url.presentable] [api:schema.url.exceptDomains] [api:schema.url.onlyDomains] [api:schema.url.required]", () => {
    const field = f.url({ required: true, hidden: true, system: true, presentable: true, exceptDomains: ["blocked.test"] });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"url">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<string>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<true>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.url({ exceptDomains: "a.test" });
  });

  it("accept the number settings [api:schema.number.name] [api:schema.number.system] [api:schema.number.hidden] [api:schema.number.presentable] [api:schema.number.min] [api:schema.number.max] [api:schema.number.onlyInt] [api:schema.number.required]", () => {
    const field = f.number({ required: true, hidden: true, system: true, presentable: true, min: 0, max: 9.5, onlyInt: true });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"number">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<number>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<true>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.number({ onlyInt: 1 });
  });

  it("accept the bool settings [api:schema.bool.name] [api:schema.bool.system] [api:schema.bool.hidden] [api:schema.bool.presentable] [api:schema.bool.required]", () => {
    const field = f.bool({ required: true, hidden: true, system: true, presentable: true });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"bool">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<boolean>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<true>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.bool({ presentable: 1 });
  });

  it("accept the date settings [api:schema.date.name] [api:schema.date.system] [api:schema.date.hidden] [api:schema.date.presentable] [api:schema.date.min] [api:schema.date.max] [api:schema.date.required]", () => {
    const field = f.date({ required: true, hidden: true, system: true, presentable: true, min: "2024-01-01 00:00:00.000Z", max: "2030-01-01 00:00:00.000Z" });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"date">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<string>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<true>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.date({ min: 5 });
  });

  it("accept the autodate settings [api:schema.autodate.name] [api:schema.autodate.system] [api:schema.autodate.hidden] [api:schema.autodate.presentable] [api:schema.autodate.onCreate] [api:schema.autodate.onUpdate]", () => {
    const field = f.autodate({ hidden: true, system: true, presentable: true, onCreate: true, onUpdate: true });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"autodate">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<string>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<false>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.autodate({ onCreate: "yes" });
  });

  it("accept the json settings [api:schema.json.name] [api:schema.json.system] [api:schema.json.hidden] [api:schema.json.presentable] [api:schema.json.maxSize] [api:schema.json.required]", () => {
    const field = f.json({ required: true, hidden: true, system: true, presentable: true, maxSize: 4096 });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"json">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<unknown>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<true>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.json({ maxSize: "1" });
  });

  it("accept the geoPoint settings [api:schema.geoPoint.name] [api:schema.geoPoint.system] [api:schema.geoPoint.hidden] [api:schema.geoPoint.presentable] [api:schema.geoPoint.required]", () => {
    const field = f.geoPoint({ required: true, hidden: true, system: true, presentable: true });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"geoPoint">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<GeoPoint>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<true>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.geoPoint({ system: "yes" });
  });

  it("accept the password settings [api:schema.password.name] [api:schema.password.system] [api:schema.password.hidden] [api:schema.password.presentable] [api:schema.password.pattern] [api:schema.password.min] [api:schema.password.max] [api:schema.password.cost] [api:schema.password.required]", () => {
    const field = f.password({ required: true, hidden: true, system: true, presentable: true, pattern: "^.+$", min: 8, max: 60, cost: 12 });
    expectTypeOf(infoOf(field)).toHaveProperty("kind").toEqualTypeOf<"password">();
    expectTypeOf(infoOf(field)).toHaveProperty("value").toEqualTypeOf<never>();
    expectTypeOf(infoOf(field)).toHaveProperty("required").toEqualTypeOf<true>();
    expectTypeOf(infoOf(field)).toHaveProperty("hidden").toEqualTypeOf<true>();
    // @ts-expect-error: the setting has another type
    f.password({ cost: "12" });
  });

  it("carry an autogenerate pattern as the autogenerate flag", () => {
    const patterned = f.text({ autogeneratePattern: "[a-z]{5}" });
    const plain = f.text({ autogeneratePattern: "" });
    expectTypeOf(infoOf(patterned)).toHaveProperty("autogenerate").toEqualTypeOf<true>();
    expectTypeOf(infoOf(plain)).toHaveProperty("autogenerate").toEqualTypeOf<false>();
  });

  it("accept the select settings [api:schema.select.name] [api:schema.select.system] [api:schema.select.hidden] [api:schema.select.presentable] [api:schema.select.values] [api:schema.select.maxSelect] [api:schema.select.required]", () => {
    const many = f.select(["a", "b", "c"], { multi: true, maxSelect: 2, required: true, hidden: true, system: true, presentable: true });
    expectTypeOf(infoOf(many)).toHaveProperty("value").toEqualTypeOf<"a" | "b" | "c">();
    expectTypeOf(infoOf(many)).toHaveProperty("multi").toEqualTypeOf<true>();
    const one = f.select(["a"], { maxSelect: 1 });
    expectTypeOf(infoOf(one)).toHaveProperty("multi").toEqualTypeOf<false>();
    // @ts-expect-error: more than one value needs multi
    f.select(["a", "b"], { maxSelect: 2 });
  });

  it("accept the relation settings [api:schema.relation.name] [api:schema.relation.system] [api:schema.relation.hidden] [api:schema.relation.presentable] [api:schema.relation.collectionId] [api:schema.relation.cascadeDelete] [api:schema.relation.minSelect] [api:schema.relation.maxSelect] [api:schema.relation.required] [api:schema.collection.unique-index]", () => {
    const many = f.relation("labels", { multi: true, collectionId: "pbc_labels", cascadeDelete: true, minSelect: 1, maxSelect: 3, required: true, hidden: true, system: true, presentable: true });
    expectTypeOf(infoOf(many)).toHaveProperty("target").toEqualTypeOf<"labels">();
    expectTypeOf(infoOf(many)).toHaveProperty("multi").toEqualTypeOf<true>();
    const one = f.relation("labels", { maxSelect: 1, unique: true });
    expectTypeOf(infoOf(one)).toHaveProperty("multi").toEqualTypeOf<false>();
    expectTypeOf(infoOf(one)).toHaveProperty("unique").toEqualTypeOf<true>();
    // @ts-expect-error: more than one record needs multi
    f.relation("labels", { maxSelect: 3 });
    // @ts-expect-error: cascadeDelete is a boolean
    f.relation("labels", { cascadeDelete: 1 });
  });

  it("carry thumbs and protected of file fields [api:schema.file.name] [api:schema.file.system] [api:schema.file.hidden] [api:schema.file.presentable] [api:schema.file.maxSize] [api:schema.file.maxSelect] [api:schema.file.mimeTypes] [api:schema.file.thumbs] [api:schema.file.protected] [api:schema.file.required]", () => {
    const file = f.file({ multi: true, maxSelect: 2, maxSize: 2048, mimeTypes: ["image/png"], thumbs: ["100x100", "0x50"], protected: true, required: true, hidden: true, system: true, presentable: true });
    expectTypeOf(infoOf(file)).toHaveProperty("thumbs").toEqualTypeOf<"100x100" | "0x50">();
    expectTypeOf(infoOf(file)).toHaveProperty("protected").toEqualTypeOf<true>();
    const plain = f.file();
    expectTypeOf(infoOf(plain)).toHaveProperty("thumbs").toEqualTypeOf<never>();
    expectTypeOf(infoOf(plain)).toHaveProperty("protected").toEqualTypeOf<false>();
    expectTypeOf<DefInfo<"file", string, false, false, false, false, never, never, false>["thumbs"]>().toEqualTypeOf<string>();
    // @ts-expect-error: more than one file needs multi
    f.file({ maxSelect: 2 });
    // @ts-expect-error: thumbs is a list
    f.file({ thumbs: "100x100" });
  });
});
