import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateSchemaModule } from "../../../packages/pb-query/src/codegen.js";
import * as pbq from "../../../packages/pb-query/src/index.js";
import { META, collectionIdOf } from "../../../packages/pb-query/src/index.js";
import { bundleHooks } from "../support/bundle.js";
import { exportCollections } from "../support/collections-export.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));

type NativeField = Record<string, unknown> & { name: string; type: string };
type NativeCollection = { id: string; name: string; type: string; system: boolean; fields: NativeField[]; indexes: string[] };
type Declared = Parameters<typeof collectionIdOf>[0];

const COMMON = { help: "help text", system: true, hidden: true, presentable: true, required: true };
/** A field of every kind whose settings all differ from PocketBase's zero value, where the kind allows it. */
const SETTINGS_FIELDS = [
  { ...COMMON, name: "text", type: "text", min: 3, max: 40, pattern: "^[a-z]+$", autogeneratePattern: "[a-z]{8}" },
  { ...COMMON, name: "editor", type: "editor", maxSize: 5000, convertURLs: true },
  { ...COMMON, name: "email", type: "email", exceptDomains: ["blocked.test"] },
  { ...COMMON, name: "email_only", type: "email", onlyDomains: ["example.com"] },
  { ...COMMON, name: "url", type: "url", exceptDomains: ["blocked.test"] },
  { ...COMMON, name: "url_only", type: "url", onlyDomains: ["example.com"] },
  { ...COMMON, name: "number", type: "number", min: -5, max: 10, onlyInt: true },
  { ...COMMON, name: "number_zero", type: "number", min: 0 },
  { ...COMMON, name: "bool", type: "bool" },
  { ...COMMON, name: "date", type: "date", min: "2024-01-01 00:00:00.000Z", max: "2030-01-01 00:00:00.000Z" },
  { name: "autodate", type: "autodate", system: true, hidden: true, presentable: true, onCreate: true, onUpdate: true },
  { ...COMMON, name: "select", type: "select", values: ["a", "b", "c"], maxSelect: 2 },
  {
    ...COMMON,
    name: "file",
    type: "file",
    maxSelect: 2,
    maxSize: 2048,
    mimeTypes: ["image/png"],
    thumbs: ["100x100", "0x50"],
    protected: true,
  },
  { ...COMMON, name: "json", type: "json", maxSize: 4096 },
  { ...COMMON, name: "geo_point", type: "geoPoint" },
  { ...COMMON, name: "password", type: "password", pattern: "^.+$", min: 8, max: 60, cost: 12 },
];

const isZero = (value: unknown) => !value || (Array.isArray(value) && value.length === 0);

describe("generated collection metadata against the live schema of PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let superuser: PocketBase;
  let live: NativeCollection[];
  let declared: Map<string, Declared>;

  const declaredAs = (name: string) => declared.get(name) as Declared;
  const liveAs = (name: string) => live.find((c) => c.name === name) as NativeCollection;

  const route = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/collection-metadata/${path}`, init);
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json()) as T;
  };

  const post = <T>(path: string, body: unknown) =>
    route<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  /** A route's result and the statements it logged up to its cm_done marker. */
  const logged = async <T>(path: string): Promise<{ result: T; statements: string[] }> => {
    const start = server.output().length;
    const result = await route<T>(path);
    await vi.waitFor(() => expect(server.output().slice(start)).toMatch(/cm_done.*\n/), { timeout: 10_000 });
    const lines = server.output().slice(start).split("\n");
    const statements = lines.map((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1] ?? "").filter((sql) => sql !== "");
    return { result, statements: statements.slice(0, statements.findIndex((sql) => sql.includes("cm_done"))) };
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-collection-metadata-hooks-"));
    await bundleHooks(join(hooksSource, "collection-metadata.ts"), "esbuild", join(bundleDir, "collection-metadata.js"));
    await copyFile(join(hooksSource, "collection-metadata-routes.pb.js"), join(bundleDir, "collection-metadata-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir, dev: true });
    superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const labels = await superuser.collections.getOne("labels");
    const relation = { ...COMMON, name: "relation", type: "relation", collectionId: labels.id, cascadeDelete: true, minSelect: 1, maxSelect: 3 };
    await superuser.collections.create({ name: "all_settings", type: "base", fields: [...SETTINGS_FIELDS, relation] });

    const exported = await exportCollections(server.url, server.superuserToken);
    live = exported as unknown as NativeCollection[];
    const generated = generateSchemaModule(exported);
    if (!generated.ok) throw new Error(JSON.stringify(generated.diagnostics));
    const module: Record<string, Declared> = {};
    const js = ts.transpile(generated.code, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS });
    new Function("require", "exports", js)(() => pbq, module);
    declared = new Map(Object.values(module).map((c) => [c[META].name, c]));
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  /** Compares every setting of every live field of the kind; each one has to differ from its zero value on at least one of them. */
  function expectKept(kind: string): void {
    const set = new Set<string>();
    const seen = new Set<string>();
    for (const collection of live) {
      for (const native of collection.fields.filter((field) => field.type === kind)) {
        const spec = declaredAs(collection.name)[META].fields[native.name]?.spec;
        expect(spec?.kind).toBe(kind);
        const kept = { ...spec, collectionId: spec?.relation?.collectionId } as Record<string, unknown>;
        for (const [key, value] of Object.entries(native)) {
          if (key === "name" || key === "type" || key === "id" || key === "help") continue;
          seen.add(key);
          // null is a limit that is not set, which the definition leaves out.
          expect(kept[key], `${collection.name}.${native.name} ${key}`).toEqual(value ?? undefined);
          if (!isZero(value)) set.add(key);
        }
      }
    }
    expect(seen.size).toBeGreaterThan(0);
    expect([...seen].filter((key) => !set.has(key))).toEqual([]);
  }

  it("keeps ID, name, kind, system flag and field list of every live collection [api:schema.collection.id] [api:schema.collection.name] [api:schema.collection.system] [api:schema.collection.fields] [api:schema.collection.type-base] [api:schema.collection.type-auth] [api:schema.collection.type-view]", () => {
    expect(new Set(live.map((c) => c.type))).toEqual(new Set(["base", "auth", "view"]));
    expect(new Set(live.map((c) => c.system))).toEqual(new Set([true, false]));
    expect(declared.size).toBe(live.length);
    for (const native of live) {
      const collection = declaredAs(native.name);
      expect(collectionIdOf(collection)).toBe(native.id);
      expect(collection[META]).toMatchObject({ name: native.name, kind: native.type, system: native.system });
      expect(Object.keys(collection[META].fields)).toEqual(native.fields.map((field) => field.name));
    }
  });

  it("marks the relation under a live UNIQUE index [api:schema.collection.unique-index]", () => {
    expect(liveAs("profiles").indexes).toHaveLength(1);
    expect(declaredAs("profiles")[META].fields.account?.spec.relation).toMatchObject({ target: "accounts", unique: true });
  });

  it("keeps every text setting of the live schema [api:schema.text.name] [api:schema.text.system] [api:schema.text.hidden] [api:schema.text.presentable] [api:schema.text.min] [api:schema.text.max] [api:schema.text.pattern] [api:schema.text.autogeneratePattern] [api:schema.text.required] [api:schema.text.primaryKey]", () => {
    expectKept("text");
  });

  it("keeps every editor setting of the live schema [api:schema.editor.name] [api:schema.editor.system] [api:schema.editor.hidden] [api:schema.editor.presentable] [api:schema.editor.maxSize] [api:schema.editor.convertURLs] [api:schema.editor.required]", () => {
    expectKept("editor");
  });

  it("keeps every email setting of the live schema [api:schema.email.name] [api:schema.email.system] [api:schema.email.hidden] [api:schema.email.presentable] [api:schema.email.exceptDomains] [api:schema.email.onlyDomains] [api:schema.email.required]", () => {
    expectKept("email");
  });

  it("keeps every url setting of the live schema [api:schema.url.name] [api:schema.url.system] [api:schema.url.hidden] [api:schema.url.presentable] [api:schema.url.exceptDomains] [api:schema.url.onlyDomains] [api:schema.url.required]", () => {
    expectKept("url");
  });

  it("keeps every number setting of the live schema [api:schema.number.name] [api:schema.number.system] [api:schema.number.hidden] [api:schema.number.presentable] [api:schema.number.min] [api:schema.number.max] [api:schema.number.onlyInt] [api:schema.number.required]", () => {
    expectKept("number");
  });

  it("keeps every bool setting of the live schema [api:schema.bool.name] [api:schema.bool.system] [api:schema.bool.hidden] [api:schema.bool.presentable] [api:schema.bool.required]", () => {
    expectKept("bool");
  });

  it("keeps every date setting of the live schema [api:schema.date.name] [api:schema.date.system] [api:schema.date.hidden] [api:schema.date.presentable] [api:schema.date.min] [api:schema.date.max] [api:schema.date.required]", () => {
    expectKept("date");
  });

  it("keeps every autodate setting of the live schema [api:schema.autodate.name] [api:schema.autodate.system] [api:schema.autodate.hidden] [api:schema.autodate.presentable] [api:schema.autodate.onCreate] [api:schema.autodate.onUpdate]", () => {
    expectKept("autodate");
  });

  it("keeps every select setting of the live schema [api:schema.select.name] [api:schema.select.system] [api:schema.select.hidden] [api:schema.select.presentable] [api:schema.select.values] [api:schema.select.maxSelect] [api:schema.select.required]", () => {
    expectKept("select");
  });

  it("keeps every relation setting of the live schema [api:schema.relation.name] [api:schema.relation.system] [api:schema.relation.hidden] [api:schema.relation.presentable] [api:schema.relation.collectionId] [api:schema.relation.cascadeDelete] [api:schema.relation.minSelect] [api:schema.relation.maxSelect] [api:schema.relation.required]", () => {
    expectKept("relation");
  });

  it("keeps every file setting of the live schema [api:schema.file.name] [api:schema.file.system] [api:schema.file.hidden] [api:schema.file.presentable] [api:schema.file.maxSize] [api:schema.file.maxSelect] [api:schema.file.mimeTypes] [api:schema.file.thumbs] [api:schema.file.protected] [api:schema.file.required]", () => {
    expectKept("file");
  });

  it("keeps every json setting of the live schema [api:schema.json.name] [api:schema.json.system] [api:schema.json.hidden] [api:schema.json.presentable] [api:schema.json.maxSize] [api:schema.json.required]", () => {
    expectKept("json");
  });

  it("keeps every geoPoint setting of the live schema [api:schema.geoPoint.name] [api:schema.geoPoint.system] [api:schema.geoPoint.hidden] [api:schema.geoPoint.presentable] [api:schema.geoPoint.required]", () => {
    expectKept("geoPoint");
  });

  it("keeps every password setting of the live schema [api:schema.password.name] [api:schema.password.system] [api:schema.password.hidden] [api:schema.password.presentable] [api:schema.password.pattern] [api:schema.password.min] [api:schema.password.max] [api:schema.password.cost] [api:schema.password.required]", () => {
    expectKept("password");
  });

  it("reads the live metadata, rules and field settings of every collection without SQL [api:jsvm.Collection.listRule] [api:jsvm.Collection.viewRule] [api:jsvm.Collection.createRule] [api:jsvm.Collection.updateRule] [api:jsvm.Collection.deleteRule] [api:jsvm.Collection.name] [api:jsvm.Collection.type] [api:jsvm.Collection.fields] [api:jsvm.Collection.system] [api:jsvm.Collection.authRule] [api:jsvm.Collection.manageRule] [api:jsvm.Collection.mfa] [api:jsvm.Collection.id] [api:schema.autodate.id] [api:schema.bool.id] [api:schema.bool.help] [api:schema.date.id] [api:schema.date.help] [api:schema.editor.id] [api:schema.editor.help] [api:schema.email.id] [api:schema.email.help] [api:schema.file.id] [api:schema.file.help] [api:schema.geoPoint.id] [api:schema.geoPoint.help] [api:schema.json.id] [api:schema.json.help] [api:schema.number.id] [api:schema.number.help] [api:schema.password.id] [api:schema.password.help] [api:schema.relation.id] [api:schema.relation.help] [api:schema.select.id] [api:schema.select.help] [api:schema.text.id] [api:schema.text.help] [api:schema.url.id] [api:schema.url.help]", async () => {
    const helped = new Set<string>();
    const values = new Set<string>();
    for (const native of live) {
      const { result, statements } = await logged<{ metadata: Record<string, unknown>; rules: Record<string, string | null>; native: unknown; types: unknown }>(
        `live/${native.name}/${native.type}`,
      );
      const { fields, ...metadata } = result.metadata as { fields: unknown };
      expect(metadata).toEqual({ id: native.id, name: native.name, kind: native.type, system: native.system });
      expect(fields).toEqual(native.fields.map(({ type, ...settings }) => ({ ...settings, kind: type })));
      for (const field of native.fields) if (field.help !== undefined && field.help !== "") helped.add(field.type);

      const exported = native as unknown as Record<string, unknown> & { mfa?: { rule: string } };
      const names = ["listRule", "viewRule", ...(native.type === "view" ? [] : ["createRule", "updateRule", "deleteRule"])];
      const expected = Object.fromEntries(names.map((rule) => [rule, exported[rule]]));
      if (native.type === "auth") Object.assign(expected, { authRule: exported.authRule, manageRule: exported.manageRule, mfaRule: exported.mfa?.rule });
      expect(result.rules).toEqual(expected);
      expect(result.native).toEqual(expected);
      expect(result.types).toEqual(Object.fromEntries(Object.entries(result.rules).map(([name, rule]) => [name, rule === null ? "null" : "string"])));
      for (const rule of Object.values(result.rules)) values.add(rule === null ? "null" : rule === "" ? "empty" : "expression");

      expect(statements.slice(statements.findIndex((sql) => sql.includes("cm_start")) + 1)).toEqual([]);
    }
    expect(values).toEqual(new Set(["null", "empty", "expression"]));
    const kinds = new Set(live.flatMap(({ fields }) => fields.map(({ type }) => type)));
    kinds.delete("autodate");
    expect(helped).toEqual(kinds);
  });

  it("follows a rule change made through the API", async () => {
    const read = async () => (await route<{ rules: { listRule: string | null } }>("live/groups/base")).rules.listRule;
    for (const listRule of ["id != ''", null, ""]) {
      await superuser.collections.update("groups", { listRule });
      expect(await read()).toBe(listRule);
    }
  });

  it("reads a rule saved in a transaction through txApp and the old one after a rollback", async () => {
    const same = (rule: string | null) => ({ pbq: rule, native: rule });
    const changed = same("title != ''");
    expect(await post("change-rule", { name: "labels", rule: "title != ''", outcome: "rollback" })).toEqual({
      before: same(""),
      inside: { tx: changed, outer: changed },
      after: same(""),
      error: "rolled back",
    });
    expect(await post("change-rule", { name: "labels", rule: "title != ''", outcome: "commit" })).toEqual({
      before: same(""),
      inside: { tx: changed, outer: changed },
      after: changed,
      error: "",
    });
  });

  it("passes the native error of a missing collection on", async () => {
    const errors = await route<{ get: string; rules: string; native: string }>("missing");
    expect(errors.native).toContain("no rows in result set");
    expect(errors).toEqual({ get: errors.native, rules: errors.native, native: errors.native });
  });

  it("leaves the native collection members of the app as they are, with the same statements [api:jsvm.App.collectionQuery] [api:jsvm.App.findAllCollections] [api:jsvm.App.findCollectionByNameOrId] [api:jsvm.App.findCachedCollectionByNameOrId] [api:jsvm.App.findCollectionReferences] [api:jsvm.App.findCachedCollectionReferences] [api:jsvm.Collection.tableName] [api:jsvm.Collection.baseFilesPath] [api:jsvm.Collection.isBase] [api:jsvm.Collection.isAuth] [api:jsvm.Collection.isView] [api:jsvm.Collection.created] [api:jsvm.Collection.updated]", async () => {
    type Model = { id: string; created: string; updated: string; tableName: string; baseFilesPath: string; kinds: boolean[] };
    type Members = { queried: string[]; all: string[]; views: string[]; found: Model; cached: Model; references: string[] };
    const direct = await logged<Members>("members/without");
    const adapted = await logged<Members>("members/with");
    expect(adapted.result).toEqual(direct.result);
    expect(adapted.statements.length).toBeGreaterThan(0);
    expect(adapted.statements).toEqual(direct.statements);

    const names = live.map(({ name }) => name).sort();
    const { queried, all, views, found, cached } = adapted.result;
    expect([...queried].sort()).toEqual(names);
    expect([...all].sort()).toEqual(names);
    expect(views).toEqual(["item_stats"]);
    for (const [name, model, kinds] of [["accounts", found, [false, true, false]], ["item_stats", cached, [false, false, true]]] as const) {
      const { id, created, updated } = await superuser.collections.getOne(name);
      expect(model).toEqual({ id, created, updated, tableName: "_collections", baseFilesPath: id, kinds });
    }
  });

  it("names one collection to native by name, static ID and model [api:jsvm.collection-argument.name] [api:jsvm.collection-argument.id] [api:jsvm.collection-argument.model]", async () => {
    expect(await route(`collection-argument/${collectionIdOf(declaredAs("_superusers"))}`)).toEqual({ adapter: 1, name: 1, id: 1, model: 1 });
  });

  it("builds the native file URL from the static ID", async () => {
    const bytes = new TextEncoder().encode("cover bytes");
    const item = await superuser.collection("items").create<{ id: string; collectionId: string; cover: string }>({
      title: "with cover",
      state: "live",
      cover: new File([bytes], "cover.txt"),
    });
    const native = superuser.files.getURL(item, item.cover);
    const url = superuser.files.getURL({ id: item.id, collectionId: collectionIdOf(declaredAs("items")) }, item.cover);
    expect(url).toBe(native);
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  it("finds the external auths of a collection by its static ID like the native lookup", async () => {
    const credentials = { password: "pb-query-test", passwordConfirm: "pb-query-test" };
    const links = [];
    for (const collection of ["accounts", "guarded_accounts"]) {
      const { id } = await superuser.collection(collection).create({ email: "linked@example.com", ...credentials });
      links.push({ collection, record: id });
    }
    await post("setup", { links });
    const found = await route<{ pbq: string[]; native: string[] }>(`external-auths/${collectionIdOf(declaredAs("accounts"))}`);
    expect(found.native).toEqual(["accounts-google"]);
    expect(found.pbq).toEqual(found.native);
  });

  it("refuses a declaration without an ID inside PocketBase", async () => {
    expect(await route("without-id")).toEqual({ error: "PbQueryError" });
  });
});
