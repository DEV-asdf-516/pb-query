import { collection, dynamicCollection, f, type CollectionKind } from "pb-query";
import { createRecords, getField, type JsvmApp, type JsvmFieldsList, type JsvmWritableRecord } from "pb-query/jsvm";

type Data = { readonly [field: string]: unknown };
interface Live {
  readonly type: CollectionKind;
  readonly fields: JsvmFieldsList;
}
interface App extends JsvmApp {
  findCachedCollectionByNameOrId(name: string): Live;
}

declare const Record: new (collection: unknown) => JsvmWritableRecord & { readonly id: string };
declare const $filesystem: { fileFromBytes(data: string, name: string): unknown };

/** In the order their relations need. */
const COLLECTIONS = ["groups", "accounts", "guarded_accounts", "labels", "items", "strict_items", "remarks", "profiles", "vault", "item_stats"] as const;
const TEXTS = ["123", "1e3", "true", "null", "", "hello", '{"a":1}', "[1]", '"quoted"', " 1 "];
const idOf = (name: string) => `dyn${name.replace(/_/g, "")}`.slice(0, 15).padEnd(15, "0");
const file = (name: string) => $filesystem.fileFromBytes(`bytes of ${name}`, `${name}.txt`);

function add(app: App, name: string, data: Data): void {
  const record = new Record(app.findCachedCollectionByNameOrId(name));
  for (const key of Object.keys(data)) record.set(key, data[key]);
  app.save(record);
}

/** One record of every collection, with a value in every field. */
function fill(app: App): void {
  for (const name of [...COLLECTIONS].reverse()) if (name !== "item_stats") app.db().newQuery(`DELETE FROM ${name}`).execute();
  const own = (name: string) => ({ id: idOf(name) });
  const login = { password: "pb-query-test", verified: true, emailVisibility: true };
  add(app, "groups", { ...own("groups"), name: "123", region: "true" });
  add(app, "accounts", { ...own("accounts"), ...login, email: "dynamic@example.test", name: "null", level: 3, blocked: false, group: idOf("groups"), private_note: "hidden text" });
  add(app, "guarded_accounts", { ...own("guarded_accounts"), ...login, email: "guarded@example.test", level: 1 });
  add(app, "labels", { ...own("labels"), title: "[1]", weight: 2.5 });
  add(app, "items", {
    ...own("items"), title: "123", slug: "456", body: "<p>1</p>", contact: "a@example.test", link: "https://example.com/1", score: 7.5, rank: 3, active: true,
    starts: "2026-01-02 03:04:05.000Z", category: "guide", state: "live", marks: ["a", "c"], owner: idOf("accounts"), group: idOf("groups"), watchers: [idOf("accounts")],
    labels: [idOf("labels")], cover: file("cover"), documents: [file("first"), file("second")], contract: file("contract"), meta: { n: 1, deep: ["x", null] },
    place: { lon: 1.5, lat: 2.5 }, internal: "hidden text", parent: "",
  });
  add(app, "strict_items", {
    ...own("strict_items"), text: "false", editor: "0", email: "b@example.test", url: "https://example.com", number: 1, bool: true, date: "2026-01-02 03:04:05.000Z",
    select_one: "a", select_many: ["b", "c"], relation_one: idOf("labels"), relation_many: [idOf("labels")], file_one: file("one"), file_many: [file("many")],
    json: "text in JSON", geo_point: { lon: 3, lat: 4 }, password: "pb-query-test",
  });
  add(app, "remarks", { ...own("remarks"), item: idOf("items"), author: idOf("accounts"), message: "hello" });
  add(app, "profiles", { ...own("profiles"), account: idOf("accounts"), motto: '{"a":1}' });
  add(app, "vault", { ...own("vault"), secret: "true", owner: idOf("accounts") });
}

const without = (data: Data, names: readonly string[]): Data => Object.fromEntries(Object.keys(data).filter((key) => !names.includes(key)).map((key) => [key, data[key]]));

/** The record of every collection, read whole and by the names of its visible fields, each way a hook can name fields. */
export function values(app: App) {
  fill(app);
  const records = createRecords(app);
  return Object.fromEntries(
    COLLECTIONS.map((name) => {
      const { type, fields } = app.findCachedCollectionByNameOrId(name);
      const visible = Array.from(fields).filter((field) => !field.getHidden() && field.type() !== "password");
      const passwords = Array.from(fields, (field) => (field.type() === "password" ? field.getName() : ""));
      const ANY = dynamicCollection(name as string, type, visible.map((field) => field.getName()));
      const named = visible.map((field) => ANY[field.getName()] as NonNullable<(typeof ANY)[string]>);
      const id = name === "item_stats" ? idOf("items") : idOf(name);
      const native = app.findRecordById(name, id);
      return [
        name,
        {
          kinds: visible.map((field) => field.type()),
          whole: without(records.from(ANY).fetchFirst() as Data, ["collectionId", "collectionName", ...passwords]),
          selected: {
            query: records.select(...named).from(ANY).fetchFirst(),
            findById: records.select(...named).findById(ANY, id),
            findByIds: records.select(...named).findByIds(ANY, [id])[0],
            getField: Object.fromEntries(named.map((field) => [field.node.name, getField(native, field)])),
          },
        },
      ];
    }),
  );
}

const ACCOUNTS = dynamicCollection("accounts", "auth", ["name", "level", "verified", "private_note", "password", "tokenKey", "gone"]);
const LABELS = dynamicCollection("labels", "base", ["title", "weight"]);
const GROUPS = dynamicCollection("groups", "base", ["name", "region"]);
const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  owner: f.relation<{ id: string; name: string }, "accounts">("accounts"),
  labels: f.relation<{ id: string; title: string }, "labels">("labels", { multi: true }),
});

/** Dynamic fields of expanded records, one and several, next to the whole expanded records. */
export function expanded(app: App) {
  fill(app);
  const query = createRecords(app).select(ITEMS.title).from(ITEMS);
  return {
    selected: query.expand(ITEMS.owner, { select: [ACCOUNTS.id, ACCOUNTS.name, ACCOUNTS.level, ACCOUNTS.verified] }).expand(ITEMS.labels, { select: [LABELS.title, LABELS.weight] }).fetchFirst(),
    whole: query.expand(ITEMS.owner).expand(ITEMS.labels).fetchFirst(),
  };
}

/** Texts that look like JSON, selected and through getField(). */
export function texts(app: App) {
  fill(app);
  const records = createRecords(app);
  return TEXTS.map((text) => {
    const record = app.findRecordById("groups", idOf("groups"));
    record.set("region", text);
    app.save(record);
    return { text, selected: records.select(GROUPS.region).from(GROUPS).fetchFirst()?.region, getField: getField(record, GROUPS.region) };
  });
}

/** A hidden, a password and a missing field, each way; the messages must hold no value. */
export function refusals(app: App) {
  fill(app);
  const records = createRecords(app);
  const id = idOf("accounts");
  const record = app.findRecordById("accounts", id);
  const key = record.getString("tokenKey");
  const messageOf = (read: () => unknown): string => {
    try {
      read();
      return "read";
    } catch (error) {
      const message = `${(error as Error).name}: ${(error as Error).message}`;
      return message.includes(key) || message.includes("hidden text") ? "the message holds the value" : message;
    }
  };
  return Object.fromEntries(
    (["private_note", "password", "tokenKey", "gone"] as const).map((name) => {
      const field = ACCOUNTS[name];
      return [
        name,
        [
          messageOf(() => getField(record, field)),
          messageOf(() => records.select(field).from(ACCOUNTS).fetchFirst()),
          messageOf(() => records.select(ITEMS.id).from(ITEMS).expand(ITEMS.owner, { select: [field] }).fetchFirst()),
          // The database knows no column of a missing field, so only the others reach the read.
          ...(name === "gone" ? [] : [messageOf(() => records.select(field).findById(ACCOUNTS, id)), messageOf(() => records.select(field).findByIds(ACCOUNTS, [id]))]),
        ],
      ];
    }),
  );
}
