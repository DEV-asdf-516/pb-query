import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as pbq from "../src/index.js";
import { META, PbQueryError, alias, collection, collectionIdOf, f, inSchema, table } from "../src/index.js";
import { checkSchemaModule, generateSchemaModule } from "../src/codegen.js";
import { compileFilter } from "../src/filter.js";

type Json = Record<string, unknown>;
type SchemaCollection = Json & { id: string; name: string; type: string; system: boolean; fields: Json[] };
type IdCollection = Parameters<typeof collectionIdOf>[0];
type Generated = Record<string, IdCollection & pbq.AnyRecordCollection>;

const fixture = JSON.parse(readFileSync(new URL("./fixtures/pb_schema.json", import.meta.url), "utf8")) as SchemaCollection[];

function generate(schema: unknown, rename?: Record<string, string>): string {
  const result = generateSchemaModule(schema, rename === undefined ? {} : { rename });
  if (!result.ok) throw new Error(result.diagnostics.map((d) => `${d.path}: ${d.message}`).join("; "));
  return result.code;
}

/** Runs a generated module against the sources. */
function evaluate(code: string): Generated {
  const js = ts.transpile(code, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS });
  const exports: Generated = {};
  new Function("require", "exports", js)((name: string) => {
    if (name !== "pb-query") throw new Error(`a generated module imports ${name}`);
    return pbq;
  }, exports);
  return exports;
}

const exportOf = (module: Generated, name: string) => Object.values(module).find((c) => c[META].name === name) as Generated[string];

/** Generates a module with one field of the native settings and expects each of them on the evaluated definition. */
function expectKept(type: string, settings: Json): void {
  const value = { name: "value", type, id: "field_id_marker", help: "help_marker", ...settings };
  const code = generate([
    { id: "pbc_owner", name: "owner", type: "base", fields: [value] },
    { id: "pbc_target", name: "target", type: "base", fields: [] },
  ]);
  expect(code).not.toContain("marker");
  const spec = exportOf(evaluate(code), "owner")[META].fields.value?.spec;
  const { collectionId, ...own } = settings;
  expect(spec).toMatchObject({ kind: type, ...own });
  if (collectionId !== undefined) expect(spec?.relation).toEqual({ target: "target", cardinality: "multiple", collectionId });
}

describe("collection IDs", () => {
  it("equal the schema file for every collection and kind [api:schema.collection.id] [api:schema.collection.name] [api:schema.collection.system] [api:schema.collection.fields] [api:schema.collection.type-base] [api:schema.collection.type-auth] [api:schema.collection.type-view]", () => {
    const module = evaluate(generate(fixture));
    expect(new Set(fixture.map(({ type }) => type))).toEqual(new Set(["base", "auth", "view"]));
    for (const { id, name, type, system, fields } of fixture) {
      const declared = exportOf(module, name);
      expect(collectionIdOf(declared)).toBe(id);
      expect(declared[META]).toMatchObject({ name, kind: type, system });
      expect(Object.keys(declared[META].fields)).toEqual(fields.map((field) => field.name));
    }
  });

  it("follow a schema of another environment, which makes the old module stale", () => {
    const other = JSON.parse(JSON.stringify(fixture).replaceAll("pbc_", "pbx_")) as SchemaCollection[];
    const code = generate(other);
    expect(generate(other)).toBe(code);
    expect(collectionIdOf(exportOf(evaluate(code), "posts"))).toBe(other.find(({ name }) => name === "posts")?.id);
    expect(checkSchemaModule(other, code).ok).toBe(true);
    expect(checkSchemaModule(other, generate(fixture)).ok).toBe(false);
  });

  it("survive --rename, alias() and inSchema(), which change no stored name", () => {
    const module = evaluate(generate(fixture, { posts: "ARTICLES" }));
    const articles = module.ARTICLES as Generated[string];
    const id = fixture.find(({ name }) => name === "posts")?.id;
    expect(articles[META].name).toBe("posts");
    expect(collectionIdOf(articles)).toBe(id);
    const POSTS = collection("posts", "base", { id: f.text() }, { id: "pbc_posts", system: true });
    expect(alias(POSTS, "p")[META]).toMatchObject({ name: "posts", alias: "p", id: "pbc_posts", system: true });
    expect(collectionIdOf(alias(POSTS, "p"))).toBe("pbc_posts");
    expect(collectionIdOf(inSchema("main", POSTS))).toBe("pbc_posts");
  });

  it("build an _externalAuths condition", () => {
    const USERS = collection("users", "auth", { id: f.text() }, { id: "_pb_users_auth_" });
    const EXTERNAL_AUTHS = collection("_externalAuths", "base", { collectionRef: f.text() });
    expect(compileFilter(EXTERNAL_AUTHS.collectionRef.eq(collectionIdOf(USERS)))).toEqual({ expression: "collectionRef = {:p0}", params: { p0: "_pb_users_auth_" } });
  });

  it("are refused for declarations without one, naming the live lookup", () => {
    for (const declared of [collection("posts", "base", {}), collection("posts", "base", {}, { system: true }), alias(collection("posts", "base", {}), "p"), table("posts", {})]) {
      const idLess = declared as unknown as IdCollection;
      expect(() => collectionIdOf(idLess)).toThrow(PbQueryError);
      expect(() => collectionIdOf(idLess)).toThrow(/posts is declared without a collection ID.*createCollections\(app\)\.get\(\)/);
    }
  });
});

describe("field settings in generated modules", () => {
  it("keeps every text setting [api:schema.text.name] [api:schema.text.system] [api:schema.text.hidden] [api:schema.text.presentable] [api:schema.text.min] [api:schema.text.max] [api:schema.text.pattern] [api:schema.text.autogeneratePattern] [api:schema.text.required] [api:schema.text.primaryKey]", () => {
    expectKept("text", { required: true, hidden: true, system: true, presentable: true, primaryKey: true, min: 3, max: 40, pattern: "^[a-z]+$", autogeneratePattern: "[a-z]{8}" });
  });

  it("keeps every editor setting [api:schema.editor.name] [api:schema.editor.system] [api:schema.editor.hidden] [api:schema.editor.presentable] [api:schema.editor.maxSize] [api:schema.editor.convertURLs] [api:schema.editor.required]", () => {
    expectKept("editor", { required: true, hidden: true, system: true, presentable: true, maxSize: 5000, convertURLs: true });
  });

  it("keeps every email setting [api:schema.email.name] [api:schema.email.system] [api:schema.email.hidden] [api:schema.email.presentable] [api:schema.email.exceptDomains] [api:schema.email.onlyDomains] [api:schema.email.required]", () => {
    expectKept("email", { required: true, hidden: true, system: true, presentable: true, exceptDomains: ["blocked.test"] });
    expectKept("email", { onlyDomains: ["example.com", "example.org"] });
  });

  it("keeps every url setting [api:schema.url.name] [api:schema.url.system] [api:schema.url.hidden] [api:schema.url.presentable] [api:schema.url.exceptDomains] [api:schema.url.onlyDomains] [api:schema.url.required]", () => {
    expectKept("url", { required: true, hidden: true, system: true, presentable: true, exceptDomains: ["blocked.test"] });
    expectKept("url", { onlyDomains: ["example.com", "example.org"] });
  });

  it("keeps every number setting [api:schema.number.name] [api:schema.number.system] [api:schema.number.hidden] [api:schema.number.presentable] [api:schema.number.min] [api:schema.number.max] [api:schema.number.onlyInt] [api:schema.number.required]", () => {
    expectKept("number", { required: true, hidden: true, system: true, presentable: true, min: 0, max: 9.5, onlyInt: true });
  });

  it("keeps every bool setting [api:schema.bool.name] [api:schema.bool.system] [api:schema.bool.hidden] [api:schema.bool.presentable] [api:schema.bool.required]", () => {
    expectKept("bool", { required: true, hidden: true, system: true, presentable: true });
  });

  it("keeps every date setting [api:schema.date.name] [api:schema.date.system] [api:schema.date.hidden] [api:schema.date.presentable] [api:schema.date.min] [api:schema.date.max] [api:schema.date.required]", () => {
    expectKept("date", { required: true, hidden: true, system: true, presentable: true, min: "2024-01-01 00:00:00.000Z", max: "2030-01-01 00:00:00.000Z" });
  });

  it("keeps every autodate setting [api:schema.autodate.name] [api:schema.autodate.system] [api:schema.autodate.hidden] [api:schema.autodate.presentable] [api:schema.autodate.onCreate] [api:schema.autodate.onUpdate]", () => {
    expectKept("autodate", { hidden: true, system: true, presentable: true, onCreate: true, onUpdate: true });
  });

  it("keeps every select setting [api:schema.select.name] [api:schema.select.system] [api:schema.select.hidden] [api:schema.select.presentable] [api:schema.select.values] [api:schema.select.maxSelect] [api:schema.select.required]", () => {
    expectKept("select", { required: true, hidden: true, system: true, presentable: true, values: ["a", "b", "c"], maxSelect: 2 });
  });

  it("keeps every relation setting [api:schema.relation.name] [api:schema.relation.system] [api:schema.relation.hidden] [api:schema.relation.presentable] [api:schema.relation.collectionId] [api:schema.relation.cascadeDelete] [api:schema.relation.minSelect] [api:schema.relation.maxSelect] [api:schema.relation.required]", () => {
    expectKept("relation", { required: true, hidden: true, system: true, presentable: true, collectionId: "pbc_target", cascadeDelete: true, minSelect: 1, maxSelect: 3 });
  });

  it("keeps every file setting [api:schema.file.name] [api:schema.file.system] [api:schema.file.hidden] [api:schema.file.presentable] [api:schema.file.maxSize] [api:schema.file.maxSelect] [api:schema.file.mimeTypes] [api:schema.file.thumbs] [api:schema.file.protected] [api:schema.file.required]", () => {
    expectKept("file", { required: true, hidden: true, system: true, presentable: true, maxSelect: 2, maxSize: 2048, mimeTypes: ["image/png"], thumbs: ["100x100", "0x50"], protected: true });
  });

  it("keeps every json setting [api:schema.json.name] [api:schema.json.system] [api:schema.json.hidden] [api:schema.json.presentable] [api:schema.json.maxSize] [api:schema.json.required]", () => {
    expectKept("json", { required: true, hidden: true, system: true, presentable: true, maxSize: 4096 });
  });

  it("keeps every geoPoint setting [api:schema.geoPoint.name] [api:schema.geoPoint.system] [api:schema.geoPoint.hidden] [api:schema.geoPoint.presentable] [api:schema.geoPoint.required]", () => {
    expectKept("geoPoint", { required: true, hidden: true, system: true, presentable: true });
  });

  it("keeps every password setting [api:schema.password.name] [api:schema.password.system] [api:schema.password.hidden] [api:schema.password.presentable] [api:schema.password.pattern] [api:schema.password.min] [api:schema.password.max] [api:schema.password.cost] [api:schema.password.required]", () => {
    expectKept("password", { required: true, hidden: true, system: true, presentable: true, pattern: "^.+$", min: 8, max: 60, cost: 12 });
  });

  it("marks a single-column UNIQUE index of a relation [api:schema.collection.unique-index]", () => {
    const field = { name: "account", type: "relation", collectionId: "pbc_a", maxSelect: 1 };
    const code = generate([{ id: "pbc_a", name: "a", type: "base", fields: [field], indexes: ["CREATE UNIQUE INDEX idx ON a (account)"] }]);
    expect(exportOf(evaluate(code), "a")[META].fields.account?.spec.relation).toEqual({ target: "a", cardinality: "single", unique: true, collectionId: "pbc_a" });
  });

  /** Every allow-listed setting of every kind at PocketBase's zero value. */
  const COMMON_ZERO = { system: false, presentable: false };
  const ZERO: Record<string, Json> = {
    text: { ...COMMON_ZERO, primaryKey: false, min: 0, max: 0, pattern: "", autogeneratePattern: "" },
    editor: { ...COMMON_ZERO, maxSize: 0, convertURLs: false },
    email: { ...COMMON_ZERO, exceptDomains: [], onlyDomains: [] },
    url: { ...COMMON_ZERO, exceptDomains: [], onlyDomains: [] },
    number: { ...COMMON_ZERO, min: 0, max: 0, onlyInt: false },
    bool: COMMON_ZERO,
    date: { ...COMMON_ZERO, min: "", max: "" },
    autodate: { ...COMMON_ZERO, onCreate: false, onUpdate: false },
    select: { ...COMMON_ZERO, maxSelect: 0 },
    relation: { ...COMMON_ZERO, collectionId: "pbc_a", cascadeDelete: false, minSelect: 0, maxSelect: 0 },
    file: { ...COMMON_ZERO, maxSelect: 0, maxSize: 0, mimeTypes: [], thumbs: [], protected: false },
    json: { ...COMMON_ZERO, maxSize: 0 },
    geoPoint: COMMON_ZERO,
    password: { ...COMMON_ZERO, min: 0, max: 0, pattern: "", cost: 0 },
  };
  const zeroFields = (settings: (kind: string) => Json) =>
    Object.keys(ZERO).map((kind) => ({ name: `a_${kind}`, type: kind, ...(kind === "select" ? { values: ["x"] } : {}), ...settings(kind) }));
  /** What a field needs to be one at all. */
  const least = (kind: string): Json => Object.fromEntries(Object.entries(ZERO[kind] as Json).filter(([key]) => key === "maxSelect" || key === "collectionId"));
  const moduleOf = (fields: Json[]) => generate([{ id: "pbc_a", name: "a", type: "base", fields }]);

  it("keeps settings at PocketBase's zero value as the file has them, without changing a type", () => {
    const code = moduleOf(zeroFields((kind) => ZERO[kind] as Json));
    const { fields } = exportOf(evaluate(code), "a")[META];
    for (const [kind, settings] of Object.entries(ZERO)) {
      const spec = fields[`a_${kind}`]?.spec;
      const { collectionId, ...own } = settings;
      expect(spec).toMatchObject({ kind, required: false, hidden: false, autogenerate: false, multi: false, ...own });
      expect(spec?.relation?.collectionId).toBe(collectionId);
    }
    const typesOf = (module: string) => module.slice(0, module.indexOf("> = pbq.collection("));
    expect(typesOf(code)).toContain("readonly ");
    expect(typesOf(code)).toBe(typesOf(moduleOf(zeroFields(least))));
    const earlier = generate([{ id: "pbc_a", name: "a", type: "base", fields: zeroFields(least) }]);
    expect(checkSchemaModule([{ id: "pbc_a", name: "a", type: "base", fields: zeroFields((kind) => ZERO[kind] as Json) }], earlier).ok).toBe(false);
  });

  it("leaves out null, which PocketBase writes for a limit that is not set", () => {
    const code = moduleOf([
      { name: "n", type: "number", min: null, max: null },
      { name: "d", type: "date", min: null, max: null },
    ]);
    expect(code).toContain('"n": pbq.f.number(),');
    expect(code).toContain('"d": pbq.f.date(),');
  });

  it.each([
    ["a text length", { type: "text", min: "1" }],
    ["a domain list", { type: "url", onlyDomains: [1] }],
    ["a protected flag", { type: "file", maxSelect: 1, protected: "yes" }],
    ["a date limit", { type: "date", max: 5 }],
  ])("reports %s of another type", (_name, field) => {
    const result = generateSchemaModule([{ id: "pbc_a", name: "a", type: "base", fields: [{ name: "x", ...field }] }]);
    expect(result).toEqual({ ok: false, diagnostics: [{ path: "a.x", message: `unsupported option shape for ${field.type} field` }] });
  });
});

describe("manual field settings", () => {
  it("are kept as frozen copies and stay absent when not given", () => {
    const thumbs = ["100x100"];
    const { spec } = f.file({ thumbs, protected: true });
    thumbs.push("0x50");
    expect(spec).toMatchObject({ thumbs: ["100x100"], protected: true });
    expect(Object.isFrozen(spec.thumbs)).toBe(true);
    expect("maxSize" in spec).toBe(false);
  });

  it("derive autogenerate from a non-empty pattern", () => {
    expect(f.text({ autogeneratePattern: "[a-z]{5}" }).spec.autogenerate).toBe(true);
    expect(f.text({ autogeneratePattern: "" }).spec.autogenerate).toBe(false);
  });
});
