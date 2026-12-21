import { describe, expectTypeOf, it } from "vitest";
import { collection, collectionIdOf, f, nameOf, table, type AnyRecordCollection, type CollectionKind, type FieldKind } from "../src/index.js";
import {
  createCollections,
  createContext,
  createDbx,
  createRecords,
  type JsvmApp,
  type LiveAuthRules,
  type LiveField,
  type LiveRules,
  type LiveViewRules,
} from "../src/jsvm.js";

/** The members of the native app and Collection that pb-query leaves to the caller, with their native signatures. */
interface NativeCollection {
  readonly id: string;
  readonly created: { string(): string };
  readonly updated: { string(): string };
  tableName(): string;
  baseFilesPath(): string;
  isBase(): boolean;
  isAuth(): boolean;
  isView(): boolean;
}
interface NativeApp extends JsvmApp {
  collectionQuery(): { all(rows: unknown): void };
  findAllCollections(...collectionTypes: string[]): (NativeCollection | undefined)[];
  findCollectionByNameOrId(nameOrId: string): NativeCollection;
  findCachedCollectionByNameOrId(nameOrId: string): NativeCollection;
  findCollectionReferences(collection: NativeCollection, ...excludeIds: string[]): Record<string, unknown>;
  findCachedCollectionReferences(collection: NativeCollection, ...excludeIds: string[]): Record<string, unknown>;
  countRecords(collection: string | NativeCollection): number;
}

const POSTS = collection("posts", "base", { id: f.text({ required: true }) }, { id: "pbc_posts" });
const USERS = collection("users", "auth", { id: f.text({ required: true }) });
const STATS = collection("stats", "view", { id: f.text({ required: true }) });

// Type-only: the checks are never executed.
describe("createCollections types", () => {
  it("type the metadata and the rules by collection kind [api:jsvm.Collection.listRule] [api:jsvm.Collection.viewRule] [api:jsvm.Collection.createRule] [api:jsvm.Collection.updateRule] [api:jsvm.Collection.deleteRule] [api:jsvm.Collection.name] [api:jsvm.Collection.type] [api:jsvm.Collection.fields] [api:jsvm.Collection.system] [api:jsvm.Collection.authRule] [api:jsvm.Collection.manageRule] [api:jsvm.Collection.mfa] [api:jsvm.Collection.id]", () => {
    const check = (app: JsvmApp, any: AnyRecordCollection) => {
      const collections = createCollections(app);
      const live = collections.get(POSTS);
      expectTypeOf(live.id).toEqualTypeOf<string>();
      expectTypeOf(live.name).toEqualTypeOf<string>();
      expectTypeOf(live.kind).toEqualTypeOf<CollectionKind>();
      expectTypeOf(live.system).toEqualTypeOf<boolean>();
      expectTypeOf(live.fields).toEqualTypeOf<readonly LiveField[]>();
      expectTypeOf(collections.rules(POSTS)).toEqualTypeOf<LiveRules>();
      expectTypeOf(collections.rules(STATS)).toEqualTypeOf<LiveViewRules>();
      expectTypeOf(collections.rules(USERS)).toEqualTypeOf<LiveAuthRules>();
      expectTypeOf(collections.rules(any)).toEqualTypeOf<LiveRules | LiveAuthRules | LiveViewRules>();
      expectTypeOf(collections.rules(USERS).mfaRule).toEqualTypeOf<string | null>();
      // @ts-expect-error: a base collection has no auth rule
      void collections.rules(POSTS).authRule;
      // @ts-expect-error: a view collection has no create rule
      void collections.rules(STATS).createRule;
      // @ts-expect-error: a view collection has no manage rule
      void collections.rules(STATS).manageRule;
      // @ts-expect-error: a collection of unknown kind may have no MFA rule
      void collections.rules(any).mfaRule;
      // @ts-expect-error: a rule can be null
      void collections.rules(POSTS).viewRule.length;
      // @ts-expect-error: an SQL table is no collection
      collections.get(table("posts", { id: f.text() }));
      // @ts-expect-error: a collection object, not its name
      collections.rules("posts");
    };
    void check;
  });

  it("take an app with the cached lookup, a txApp included", () => {
    const check = (app: JsvmApp, lookup: Pick<JsvmApp, "findCachedCollectionByNameOrId">, dbOnly: Pick<JsvmApp, "db">) => {
      createCollections(lookup);
      app.runInTransaction((txApp) => void createCollections(txApp).rules(POSTS));
      // @ts-expect-error: the app lacks the cached lookup
      createCollections(dbOnly);
    };
    void check;
  });

  it("type the ID and help text of live fields [api:schema.autodate.id] [api:schema.bool.id] [api:schema.bool.help] [api:schema.date.id] [api:schema.date.help] [api:schema.editor.id] [api:schema.editor.help] [api:schema.email.id] [api:schema.email.help] [api:schema.file.id] [api:schema.file.help] [api:schema.geoPoint.id] [api:schema.geoPoint.help] [api:schema.json.id] [api:schema.json.help] [api:schema.number.id] [api:schema.number.help] [api:schema.password.id] [api:schema.password.help] [api:schema.relation.id] [api:schema.relation.help] [api:schema.select.id] [api:schema.select.help] [api:schema.text.id] [api:schema.text.help] [api:schema.url.id] [api:schema.url.help]", () => {
    expectTypeOf<LiveField["id"]>().toEqualTypeOf<string>();
    expectTypeOf<LiveField["help"]>().toEqualTypeOf<{ help?: string }["help"]>();
    expectTypeOf<LiveField["kind"]>().toEqualTypeOf<FieldKind>();
    // @ts-expect-error: a declared field carries no help text
    void POSTS.id.node.spec.help;
  });
});

describe("native collection members", () => {
  it("keep their types on an app that pb-query adapters take [api:jsvm.App.collectionQuery] [api:jsvm.App.findAllCollections] [api:jsvm.App.findCollectionByNameOrId] [api:jsvm.App.findCachedCollectionByNameOrId] [api:jsvm.App.findCollectionReferences] [api:jsvm.App.findCachedCollectionReferences] [api:jsvm.Collection.tableName] [api:jsvm.Collection.baseFilesPath] [api:jsvm.Collection.isBase] [api:jsvm.Collection.isAuth] [api:jsvm.Collection.isView] [api:jsvm.Collection.created] [api:jsvm.Collection.updated]", () => {
    const check = (app: NativeApp) => {
      createCollections(app);
      createContext(app);
      createDbx(app);
      createRecords(app);
      expectTypeOf(app).toEqualTypeOf<NativeApp>();
      expectTypeOf(app.findAllCollections("auth")).toEqualTypeOf<(NativeCollection | undefined)[]>();
      const native = app.findCollectionByNameOrId(nameOf(POSTS));
      expectTypeOf(native).toEqualTypeOf<NativeCollection>();
      expectTypeOf(app.findCachedCollectionByNameOrId(nameOf(POSTS))).toEqualTypeOf<NativeCollection>();
      app.findCollectionReferences(native, collectionIdOf(POSTS));
      app.findCachedCollectionReferences(native);
      app.collectionQuery().all([]);
      expectTypeOf([native.tableName(), native.baseFilesPath(), native.created.string(), native.updated.string()]).toEqualTypeOf<string[]>();
      expectTypeOf([native.isBase(), native.isAuth(), native.isView()]).toEqualTypeOf<boolean[]>();
    };
    void check;
  });

  it("take a name, an ID or a model [api:jsvm.collection-argument.name] [api:jsvm.collection-argument.id] [api:jsvm.collection-argument.model]", () => {
    const check = (app: NativeApp) => {
      app.countRecords(nameOf(POSTS));
      app.countRecords(collectionIdOf(POSTS));
      app.countRecords(app.findCachedCollectionByNameOrId(nameOf(POSTS)));
      // @ts-expect-error: a declaration is no native model
      app.countRecords(POSTS);
    };
    void check;
  });
});
