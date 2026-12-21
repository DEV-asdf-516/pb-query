import { collection, f } from "pb-query";
import { createRecordSql, createRecords, createUnsafeRecords, getField, setField, type JsvmApp, type JsvmFile, type JsvmWritableRecord, type NativeRecord } from "pb-query/jsvm";

/** PocketBase's own Record, as an application types the members it calls. */
interface Native extends JsvmWritableRecord {
  readonly id: string;
  ignoreUnchangedFields(state: boolean): Native;
  replaceModifiers(data: Data): Data;
  marshalJSON(): string | ArrayLike<number>;
}
interface App extends JsvmApp {
  findRecordById(collection: string, id: string): Native;
}
type Side = "native" | "pbq";
type Data = { readonly [field: string]: unknown };

declare const Record: new (collection: unknown, data?: Data) => Native;
declare const DynamicModel: new (shape: { n: number }) => { n: number };
declare const $filesystem: { fileFromBytes(bytes: string, name: string): JsvmFile };

const ACCOUNTS = collection("accounts", "auth", {
  id: f.text({ required: true }),
  email: f.email(),
  emailVisibility: f.bool(),
  verified: f.bool(),
  password: f.password({ required: true, hidden: true }),
  name: f.text(),
  private_note: f.text({ hidden: true }),
});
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
  category: f.select(["news", "guide", "event"]),
  state: f.select(["draft", "review", "live"], { required: true }),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  owner: f.relation<{ id: string; name: string }, "accounts">("accounts"),
  labels: f.relation("labels", { multi: true }),
  cover: f.file(),
  documents: f.file({ multi: true }),
  meta: f.json<{ n: number }>(),
  place: f.geoPoint(),
  internal: f.text({ hidden: true }),
  created: f.autodate(),
});
const REMARKS = collection("remarks", "base", { id: f.text({ required: true }), item: f.relation("items"), message: f.text() });
const STRICT = collection("strict_items", "base", { id: f.text({ required: true }) });

const plainOf = (value: unknown): Data => JSON.parse(JSON.stringify(value));
const fresh = (app: App, name: string, id: string) => plainOf(app.findRecordById(name, id));
const errorOf = (run: () => unknown): string => {
  try {
    run();
    return "";
  } catch (error) {
    return String((error as Error).message ?? error);
  }
};

/** What PocketBase does with a request body: its modifiers resolved, then every value set. */
function setAll(record: Native, data: Data): Native {
  const values = record.replaceModifiers(data);
  for (const key of Object.keys(values)) record.set(key, values[key]);
  return record;
}

interface Write {
  collection: "items" | "strict_items";
  id: string;
  /** JSON text: a request body is a Go map, which has no key order. */
  data: string;
}

function update(app: App, side: Side, { collection: name, id, data: json }: Write) {
  const data = JSON.parse(json) as Data;
  let returned: unknown = null;
  const error = errorOf(() => {
    if (side === "pbq") {
      returned = createRecords(app).update(name === "items" ? ITEMS : STRICT, id, data as never);
      return;
    }
    const record = setAll(app.findRecordById(name, id), data);
    app.save(record);
    returned = record;
  });
  return { error, returned: returned === null ? null : plainOf(returned), stored: fresh(app, name, id) };
}

const original = (name: string) => name.replace(/_[a-zA-Z0-9]{10}(\.[^.]*)?$/, "$1");
const file = (name: string) => $filesystem.fileFromBytes(`bytes of ${name}`, name);

/** Creates, changes and clears file fields: the names after every save, without their random part. */
function files(app: App, side: Side) {
  const records = createRecords(app);
  const steps: [string, (names: string[], cover: string) => Data][] = [
    ["append", () => ({ "documents+": [file("three.txt")], "+documents": file("zero.txt") })],
    ["take-out", ([zero = "", one = ""]) => ({ "documents-": [zero, one] })],
    ["reorder", ([two = "", three = ""]) => ({ documents: [three, two, file("four.txt")] })],
    ["combined", ([three = ""]) => ({ documents: [three], "documents+": file("five.txt") })],
    ["cover", () => ({ cover: file("second.txt") })],
    ["cover-append", () => ({ "cover+": file("third.txt") })],
    ["cover-take-out", (_, cover) => ({ "cover-": cover })],
    ["clear", () => ({ documents: [], cover: "" })],
  ];
  const first = { title: "files", state: "draft" as const, cover: file("first.txt"), documents: [file("one.txt"), file("two.txt")] };
  const build = () => {
    const record = new Record(app.findCachedCollectionByNameOrId("items"), first);
    app.save(record);
    return record;
  };
  const { id } = side === "pbq" ? records.create(ITEMS, first) : build();
  const seen: { [step: string]: unknown } = {};
  const look = (step: string) => {
    const { cover, documents } = fresh(app, "items", id) as { cover: string; documents: string[] };
    seen[step] = { cover: original(cover), documents: documents.map(original) };
    return { cover, documents };
  };
  let now = look("create");
  const replaced = now;
  for (const [step, dataOf] of steps) {
    const data = dataOf(now.documents, now.cover);
    let returned: { cover: string; documents: string[] } | undefined;
    if (side === "pbq") returned = records.update(ITEMS, id, data as never);
    else app.save(setAll(app.findRecordById("items", id), data));
    now = look(step);
    if (returned !== undefined && (returned.cover !== now.cover || returned.documents.join() !== now.documents.join())) seen[step] = { returned, read: now };
  }
  const { id: kept } = records.create(ITEMS, { title: "kept", state: "draft", cover: file("kept.txt") });
  return { seen, replaced: { id, names: [replaced.cover, ...replaced.documents] }, kept };
}

/** Files that are set and not saved: native members next to the accessor. */
function unsaved(app: App, side: Side) {
  const record = new Record(app.findCachedCollectionByNameOrId("items")) as NativeRecord<typeof ITEMS>;
  const [one, two] = [file("one.txt"), file("two.txt")];
  const namesOf = (list: ArrayLike<JsvmFile>) => Array.from(list, ({ originalName, size }) => [originalName, size]);
  if (side === "pbq") {
    setField(record, ITEMS.cover, one);
    setField(record, ITEMS.documents, [one]);
    setField(record, ITEMS.documents, two, "append");
    const documents = namesOf(getField(record, ITEMS.documents, "unsaved"));
    return { documents, uploaded: documents, members: [documents, documents], cover: namesOf(getField(record, ITEMS.cover, "unsaved")) };
  }
  record.set("cover", one);
  record.set("documents", [one]);
  record.set("documents+", two);
  return {
    documents: namesOf(record.get("documents:unsaved")),
    uploaded: namesOf(record.get("documents:uploaded")),
    members: [namesOf(record.getUnsavedFiles("documents")), namesOf(record.getUploadedFiles("documents"))],
    cover: namesOf(record.get("cover:unsaved")),
  };
}

/** Every modifier through setField(), next to record.set() with the native key. */
function accessors(app: App, side: Side, { id, labels }: { id: string; labels: [string, string] }) {
  const record = createRecordSql(app).from(ITEMS).where(ITEMS.id.eq(id)).fetchOne();
  const seen: unknown[] = [];
  const look = () => seen.push([record.getString("category"), Array.from(record.getStringSlice("marks")), Array.from(record.getStringSlice("labels")), record.getFloat("score"), record.getString("slug").length]);
  if (side === "pbq") {
    setField(record, ITEMS.marks, ["a", "b"]);
    setField(record, ITEMS.marks, "d", "append");
    setField(record, ITEMS.marks, ["c"], "prepend");
    setField(record, ITEMS.marks, "a", "remove");
    look();
    setField(record, ITEMS.labels, labels[0], "append");
    setField(record, ITEMS.labels, labels[1], "prepend");
    setField(record, ITEMS.category, "guide", "append");
    setField(record, ITEMS.score, 10);
    setField(record, ITEMS.score, 2.5, "add");
    setField(record, ITEMS.score, 1, "subtract");
    setField(record, ITEMS.slug, "pre-", "autogenerate");
    look();
    setField(record, ITEMS.category, "guide", "remove");
    setField(record, ITEMS.labels, [...labels], "remove");
    setField(record, ITEMS.title, "accessors");
    setField(record, ITEMS.starts, getField(record, ITEMS.created));
    setField(record, ITEMS.meta, { n: 5 });
    setField(record, ITEMS.place, { lon: 3, lat: 4 });
  } else {
    record.set("marks", ["a", "b"]);
    record.set("marks+", "d");
    record.set("+marks", ["c"]);
    record.set("marks-", "a");
    look();
    record.set("labels+", labels[0]);
    record.set("+labels", labels[1]);
    record.set("category+", "guide");
    record.set("score", 10);
    record.set("score+", 2.5);
    record.set("score-", 1);
    record.set("slug:autogenerate", "pre-");
    look();
    record.set("category-", "guide");
    record.set("labels-", labels);
    record.set("title", "accessors");
    record.set("starts", record.get("created"));
    record.set("meta", { n: 5 });
    record.set("place", { lon: 3, lat: 4 });
  }
  look();
  app.save(record);
  const { title, starts, created, meta, place } = fresh(app, "items", id);
  return { seen, saved: { title, meta, place, sameTime: starts === created }, autogenerated: record.getString("slug").slice(0, 4) };
}

/** getField() of every kind, next to the native getter of the kind. */
function read(app: App, side: Side, { id }: { id: string }) {
  const record = createRecordSql(app).from(ITEMS).where(ITEMS.id.eq(id)).fetchOne();
  if (side === "pbq") {
    const { title, body, contact, link, score, active, starts, category, marks, owner, labels, cover, documents, meta, place, internal, created } = ITEMS;
    return {
      texts: [
        getField(record, title),
        getField(record, body),
        getField(record, contact),
        getField(record, link),
        getField(record, starts),
        getField(record, category),
        getField(record, owner),
        getField(record, cover),
        getField(record, internal),
        getField(record, created),
      ],
      lists: [getField(record, marks), getField(record, labels), getField(record, documents)],
      score: getField(record, score),
      active: getField(record, active),
      meta: getField(record, meta),
      place: getField(record, place),
    };
  }
  const { lon, lat } = record.getGeoPoint("place");
  return {
    texts: (["title", "body", "contact", "link", "starts", "category", "owner", "cover", "internal", "created"] as const).map((name) => record.getString(name)),
    lists: (["marks", "labels", "documents"] as const).map((name) => Array.from(record.getStringSlice(name))),
    score: record.getFloat("score"),
    active: record.getBool("active"),
    meta: JSON.parse(record.getString("meta")),
    place: { lon, lat },
  };
}

const textOf = (bytes: string | ArrayLike<number>) => (typeof bytes === "string" ? bytes : String.fromCharCode(...Array.from(bytes)));

/** Every schema-related member of a Record, found natively or returned by pb-query. */
function members(app: App, side: Side, { id, owner }: { id: string; owner: string }) {
  const native = () => app.findRecordById("items", id) as NativeRecord<typeof ITEMS>;
  const item = side === "native" ? native() : createRecords(app).update(ITEMS, id, {}, { returning: "native" });
  const decoded = new DynamicModel({ n: 0 });
  item.unmarshalJSONField("meta", decoded);
  const starts = item.getDateTime("starts");
  const getters = [
    item.id, item.pk(), item.lastSavedPK(), item.isNew(), item.tableName(), item.collection().name, Array.from(item.hookTags()), item.baseFilesPath() === `${item.collection().id}/${id}`,
    item.get("title"), item.getString("title"), item.getBool("active"), item.getInt("score"), item.getInt64("score"), item.getFloat("score"), item.getGeoPoint("place").lon,
    starts.string(), starts.isZero(), starts.unix(), starts.addDate(0, 0, 1).after(starts), starts.equal(item.get("starts")), starts.compare(starts),
    Array.from(item.getStringSlice("marks")), decoded.n, item.findFileFieldByFile(item.getString("cover"))?.getName(), item.findFileFieldByFile("none"),
  ];

  const all: Data = side === "native" ? (app.findRecordById("items", id) as Native & { fieldsData(): Data }).fieldsData() : createUnsafeRecords(app).fieldsData(ITEMS, item);
  const data = [Object.keys(all).sort(), all.internal, plainOf(item.publicExport()), JSON.parse(textOf(item.marshalJSON()))];

  item.load({ title: "loaded", marks: ["b"] });
  const set = [item.getString("title"), item.setIfFieldExists("score", 3)?.getName(), item.setIfFieldExists<string>("nickname", "n")];
  item.set<string>("nickname", "n");
  item.set<string>("created", "2001-01-01 00:00:00.000Z");
  const replaced = plainOf(item.replaceModifiers({ "score+": 2, "marks+": "c", title: "unused" }));
  const setters = [...set, plainOf(item.customData()), item.getString("created") === native().getString("created"), replaced.score, replaced.marks, item.getFloat("score")];
  item.unmarshalJSON('{"title":"from JSON"}');
  const copies = [item.getString("title"), item.original().getString("title"), item.fresh().getString("title"), plainOf(item.clone().customData()), plainOf(item.fresh().customData())];
  item.markAsNew();
  const asNew = [item.isNew(), item.lastSavedPK()];
  item.markAsNotNew();
  const state = [...asNew, item.isNew(), item.ignoreUnchangedFields(false) === item];

  app.expandRecords([item], ["owner", "remarks_via_item"], null);
  const [author, remark] = [item.expandedOne("owner"), item.expandedAll("remarks_via_item")[0]];
  const expanded: unknown[] = [
    Object.keys(item.expand()).sort(),
    author === null ? null : side === "native" ? author.getString("name") : getField(author, ACCOUNTS.name),
    remark === undefined ? null : side === "native" ? remark.getString("message") : getField(remark, REMARKS.message),
    item.expandedOne("labels"),
  ];
  const lists: unknown[][] = [item.hookTags(), item.getStringSlice("marks"), item.getUnsavedFiles("documents"), item.getUploadedFiles("documents"), item.expandedAll("remarks_via_item")];
  const arrays = lists.map((list) => [Array.isArray(list), list.map(() => 1).join()]);
  item.setExpand({});
  expanded.push(item.expandedOne("owner"));
  item.mergeExpand({ owner: author });
  expanded.push(item.expandedOne("owner")?.id === owner);
  return { getters, data, setters, copies, state, expanded, arrays };
}

function auth(app: App, side: Side, { owner }: { owner: string }) {
  const native = app.findRecordById("accounts", owner) as NativeRecord<typeof ACCOUNTS>;
  const account = side === "native" ? native : createRecords(app).update(ACCOUNTS, native, {}, { returning: "native" });
  const exports = [false, true].map((visible) => {
    account.setEmailVisibility(visible);
    return [account.emailVisibility(), "email" in plainOf(account.publicExport()), "private_note" in plainOf(account.publicExport())];
  });
  account.setEmail("members@example.test");
  account.setVerified(true);
  account.setPassword("another-password");
  return [exports, account.email(), account.verified(), account.isSuperuser(), account.validatePassword("another-password"), account.validatePassword("password123")];
}

/** A password set through record.set() and through pb-query, judged by the native member. */
function password(app: App, side: Side, { owner }: { owner: string }) {
  const next = `${side}-password`;
  if (side === "pbq") createRecords(app).update(ACCOUNTS, owner, { password: next }, { returning: "none" });
  else app.save(setAll(app.findRecordById("accounts", owner), { password: next }));
  const account = app.findRecordById("accounts", owner) as NativeRecord<typeof ACCOUNTS>;
  return [account.validatePassword(next), account.validatePassword("password123")];
}

/** A Record of the native constructor, filled and read without a save, and one that create() builds. */
function constructed(app: App, side: Side) {
  const data = { title: "new", state: "draft" as const, marks: ["a" as const], score: 2 };
  const record = new Record(app.findCachedCollectionByNameOrId("items"), side === "native" ? data : {});
  if (side === "pbq") {
    setField(record, ITEMS.title, data.title);
    setField(record, ITEMS.state, data.state);
    setField(record, ITEMS.marks, data.marks);
    setField(record, ITEMS.score, data.score);
  }
  const read = side === "pbq" ? [getField(record, ITEMS.title), getField(record, ITEMS.marks)] : [record.getString("title"), Array.from(record.getStringSlice("marks"))];
  const isNew = record.isNew?.();
  if (side === "native") app.save(record);
  const { id } = side === "native" ? record : createRecords(app).create(ITEMS, data, { returning: "native" });
  const { title, state, marks, score } = fresh(app, "items", id);
  return { isNew, read, saved: { title, state, marks, score } };
}

/** An unprojected result with a narrowed and a whole expand; native answers with the JSON of its public export. */
function shapes(app: App, side: Side, { id }: { id: string }) {
  if (side === "pbq") {
    const records = createRecords(app);
    return {
      full: records.from(ITEMS).where(ITEMS.id.eq(id)).expand(ITEMS.owner, { select: [ACCOUNTS.id, ACCOUNTS.name] }).fetchOne(),
      account: records.select(ITEMS.id).from(ITEMS).where(ITEMS.id.eq(id)).expand(ITEMS.owner).fetchOne().expand?.owner,
    };
  }
  const record = app.findRecordById("items", id);
  app.expandRecords([record], ["owner"], null);
  const exported = JSON.parse(textOf(record.marshalJSON())) as { expand: { owner: { id: string; name: string } } };
  const { owner } = exported.expand;
  return { full: { ...exported, expand: { owner: { id: owner.id, name: owner.name } } }, account: owner };
}

export function run(app: App, action: string, side: Side, body: never): unknown {
  switch (action) {
    case "update":
      return update(app, side, body);
    case "files":
      return files(app, side);
    case "unsaved":
      return unsaved(app, side);
    case "accessors":
      return accessors(app, side, body);
    case "read":
      return read(app, side, body);
    case "members":
      return members(app, side, body);
    case "auth":
      return auth(app, side, body);
    case "password":
      return password(app, side, body);
    case "constructed":
      return constructed(app, side);
    case "shapes":
      return shapes(app, side, body);
    default:
      throw new Error(`unknown action ${action}`);
  }
}
