import { PbQueryError, asc, collection, desc, f, randomSort, rowidSort } from "pb-query";
import { each, jsonPath, lat, length, lower, macro, path, via } from "pb-query/filter";
import { createRecords, type JsvmApp } from "pb-query/jsvm";

export const LABELS = collection("labels", "base", { id: f.text(), title: f.text(), weight: f.number() });
export const ACCOUNTS = collection("accounts", "auth", { id: f.text(), name: f.text(), group: f.relation<{ id: string; name: string }, "groups">("groups") });
export const ITEMS = collection("items", "base", {
  id: f.text(),
  title: f.text(),
  slug: f.text(),
  body: f.editor(),
  score: f.number(),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  meta: f.json<{ n?: number; html?: string; o?: { a: number; b: number }; rows?: { name: string; v?: number }[] }>(),
  place: f.geoPoint(),
  internal: f.text({ hidden: true }),
  owner: f.relation<{ id: string; name: string }, "accounts">("accounts"),
  labels: f.relation<{ id: string; title: string }, "labels">("labels", { multi: true }),
  parent: f.relation<{ id: string; slug: string }, "items">("items"),
});
export const REMARKS = collection("remarks", "base", {
  id: f.text(),
  message: f.text(),
  item: f.relation<{ id: string; slug: string }, "items">("items"),
  author: f.relation<{ id: string; name: string }, "accounts">("accounts"),
});
const PROFILES = collection("profiles", "base", { id: f.text(), motto: f.text(), account: f.relation<{ id: string }, "accounts", { readonly unique: true }>("accounts", { unique: true }) });
export const ITEM_STATS = collection("item_stats", "view", { id: f.text(), title: f.text() });

/** The native sort option next to the typed sorts; both runtimes run them. */
export const SORTS: Record<string, { native: string; sorts: readonly unknown[] }> = {
  "asc": { native: "title", sorts: [ITEMS.title.asc()] },
  "desc": { native: "-title", sorts: [ITEMS.title.desc()] },
  "multiple": { native: "-score,title", sorts: [ITEMS.score.desc(), ITEMS.title.asc()] },
  "path": { native: "owner.name,-slug", sorts: [path(ITEMS.owner, ACCOUNTS.name).asc(), ITEMS.slug.desc()] },
  "json": { native: "-meta.n,slug", sorts: [desc(jsonPath(ITEMS.meta, "n")), ITEMS.slug.asc()] },
  "json-index": { native: "meta.rows.0.name,slug", sorts: [asc(jsonPath(ITEMS.meta, "rows", 0, "name")), ITEMS.slug.asc()] },
  "geo": { native: "place.lat", sorts: [asc(lat(ITEMS.place))] },
  "lower": { native: "title:lower,slug", sorts: [asc(lower(ITEMS.title)), ITEMS.slug.asc()] },
  "length": { native: "-labels:length,slug", sorts: [desc(length(ITEMS.labels)), ITEMS.slug.asc()] },
  "each": { native: "marks:each,slug", sorts: [asc(each(ITEMS.marks)), ITEMS.slug.asc()] },
  "rowid": { native: "@rowid", sorts: [rowidSort.asc()] },
  "rowid-desc": { native: "-@rowid", sorts: [rowidSort.desc()] },
};

const parents = path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, ITEMS.parent))))));
/** The native expand option next to the typed relations; both runtimes run them. */
export const EXPANDS: Record<string, { native: string; relations: readonly unknown[] }> = {
  "single": { native: "owner", relations: [ITEMS.owner] },
  "many-valued": { native: "labels", relations: [ITEMS.labels] },
  "multiple": { native: "owner,labels,parent", relations: [ITEMS.owner, ITEMS.labels, ITEMS.parent] },
  "nested": { native: "owner.group", relations: [path(ITEMS.owner, ACCOUNTS.group)] },
  "nested-merged": { native: "parent.owner,parent.labels", relations: [path(ITEMS.parent, ITEMS.owner), path(ITEMS.parent, ITEMS.labels)] },
  "back": { native: "remarks_via_item", relations: [via(REMARKS.item)] },
  "back-nested": { native: "remarks_via_item.author.group", relations: [path(via(REMARKS.item), path(REMARKS.author, ACCOUNTS.group))] },
  "back-field": { native: "remarks_via_item.author", relations: [via(REMARKS.item, REMARKS.author)] },
  "nested-back": { native: "owner.remarks_via_author", relations: [path(ITEMS.owner, via(REMARKS.author))] },
  "nested-back-unique": { native: "owner.profiles_via_account", relations: [path(ITEMS.owner, via(PROFILES.account))] },
  "back-relation-back": { native: "items_via_parent.owner.remarks_via_author.item", relations: [path(via(ITEMS.parent), path(ITEMS.owner, path(via(REMARKS.author), REMARKS.item)))] },
  "legacy": { native: "remarks(item)", relations: [via(REMARKS.item)] },
  "depth-6": { native: "parent.parent.parent.parent.parent.parent", relations: [path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, ITEMS.parent)))))] },
  "depth-7": { native: "parent.parent.parent.parent.parent.parent.parent", relations: [parents] },
};

export const PAGES = [
  { limit: 3 },
  { offset: 4 },
  { limit: 2, offset: 3 },
  { limit: 5, offset: 7 },
  { limit: 2, offset: 100 },
] as const;

/** A record as its name and what it expands; an empty expand counts as none. */
export interface Tree {
  name: unknown;
  expand?: Record<string, Tree | Tree[]>;
}
export function tree(record: Record<string, unknown>): Tree {
  const name = record.slug ?? record.message ?? record.motto ?? record.name ?? record.title;
  const entries = Object.entries((record.expand ?? {}) as Record<string, Record<string, unknown> | Record<string, unknown>[]>);
  if (entries.length === 0) return { name };
  // The old spelling names its key collection(field).
  const keyOf = (key: string) => key.replace(/^(\w+)\((\w+)\)$/, "$1_via_$2");
  return { name, expand: Object.fromEntries(entries.map(([key, value]) => [keyOf(key), Array.isArray(value) ? value.map(tree) : tree(value)])) };
}

type Outcome<T> = { rows: T } | { error: string };
export interface Sides<T> {
  native: Outcome<T>;
  pbq: Outcome<T>;
  nativeCalls: string[];
  pbqCalls: string[];
}
export interface Results {
  sorts: Record<string, Sides<string[]>>;
  random: Sides<string[]>;
  expands: Record<string, Sides<Tree[]>>;
  pages: Sides<string[]>[];
  refused: Record<string, { native: string; pbq: string }>;
}

function outcome<T>(read: () => T): Outcome<T> {
  try {
    return { rows: read() };
  } catch (error) {
    return { error: String(error) };
  }
}

/** Both sides on the same app; calls holds the app methods each of them used. */
function sides<T>(app: JsvmApp, native: (app: JsvmApp) => T, pbq: (app: JsvmApp) => T): Sides<T> {
  const counted = (calls: string[]): JsvmApp =>
    ({
      findRecordsByFilter: (...args: Parameters<JsvmApp["findRecordsByFilter"]>) => {
        calls.push("findRecordsByFilter");
        return app.findRecordsByFilter(...args);
      },
      expandRecords: (...args: Parameters<JsvmApp["expandRecords"]>) => {
        calls.push("expandRecords");
        return app.expandRecords(...args);
      },
    }) as unknown as JsvmApp;
  const nativeCalls: string[] = [];
  const pbqCalls: string[] = [];
  return { native: outcome(() => native(counted(nativeCalls))), pbq: outcome(() => pbq(counted(pbqCalls))), nativeCalls, pbqCalls };
}

const slugs = (records: ArrayLike<{ getString(name: string): string }>): string[] => Array.from(records, (record) => record.getString("slug"));
const refusal = (build: () => unknown): string => {
  try {
    build();
    return "accepted";
  } catch (error) {
    return error instanceof PbQueryError ? "PbQueryError" : String(error);
  }
};

export function run(app: JsvmApp): Results {
  const sorted = (native: string, sorts: readonly unknown[]) =>
    sides(
      app,
      (own) => slugs(own.findRecordsByFilter("items", "", native, 0, 0, {})),
      (own) => createRecords(own).select(ITEMS.slug).from(ITEMS).orderBy(...(sorts as [])).fetchAll().map(({ slug }) => slug),
    );
  const results: Results = { sorts: {}, random: sorted("@random", [randomSort]), expands: {}, pages: [], refused: {} };
  for (const [name, { native, sorts }] of Object.entries(SORTS)) results.sorts[name] = sorted(native, sorts);
  for (const [name, { native, relations }] of Object.entries(EXPANDS)) {
    results.expands[name] = sides(
      app,
      (own) => {
        const records = own.findRecordsByFilter("items", "", "slug", 0, 0, {});
        own.expandRecords(records, native.split(","), null);
        return (JSON.parse(JSON.stringify(records)) as Record<string, unknown>[]).map(tree);
      },
      (own) => {
        let query = createRecords(own).from(ITEMS).orderBy(ITEMS.slug.asc());
        for (const relation of relations) query = query.expand(relation as never) as typeof query;
        return (query.fetchAll() as unknown as Record<string, unknown>[]).map(tree);
      },
    );
  }
  for (const page of PAGES) {
    const { limit = 0, offset = 0 }: { limit?: number; offset?: number } = page;
    results.pages.push(
      sides(
        app,
        (own) => slugs(own.findRecordsByFilter("items", "", "slug", limit, offset, {})),
        (own) => createRecords(own).select(ITEMS.slug).from(ITEMS).orderBy(ITEMS.slug.asc()).fetchAll(page).map(({ slug }) => slug),
      ),
    );
  }
  const refused = (collectionName: string, native: string, build: () => unknown) => ({
    native: refusal(() => app.findRecordsByFilter(collectionName, "", native, 0, 0, {})),
    pbq: refusal(build),
  });
  results.refused["macro"] = refused("items", "@now", () => asc(macro.now as never));
  results.refused["other-field"] = refused("items", "missing", () => asc((ITEMS as unknown as { missing: never }).missing));
  results.refused["limit"] = { native: String(app.findRecordsByFilter("items", "", "", -1, 0, {}).length), pbq: refusal(() => createRecords(app).from(ITEMS).fetchAll({ limit: -1 })) };
  results.refused["view-rowid"] = refused("item_stats", "@rowid", () => createRecords(app).from(ITEM_STATS).orderBy(rowidSort.asc() as never).fetchAll());
  return results;
}
