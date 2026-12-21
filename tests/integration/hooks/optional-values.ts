import { collection, f } from "pb-query";
import { createRecords, type JsvmApp, type JsvmUpdateOf, type JsvmWritableRecord } from "pb-query/jsvm";

interface NativeRecord extends JsvmWritableRecord {
  readonly id: string;
  ignoreUnchangedFields(state: boolean): NativeRecord;
  customData(): unknown;
}
interface App extends JsvmApp {
  findRecordById(collection: string, id: string): NativeRecord;
}
type Side = "native" | "pbq";
type Data = { readonly [field: string]: unknown };

declare const Record: new (collection: unknown) => NativeRecord;
declare const DynamicModel: new (shape: { stored: string }) => { stored: string };
declare const arrayOf: <T>(model: T) => ArrayLike<T>;

const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  state: f.select(["draft", "review", "live"], { required: true }),
  slug: f.text({ autogeneratePattern: "[a-z0-9]{12}" }),
  body: f.editor(),
  contact: f.email(),
  link: f.url(),
  score: f.number(),
  active: f.bool(),
  starts: f.date(),
  category: f.select(["news", "guide", "event"]),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  owner: f.relation("accounts"),
  labels: f.relation("labels", { multi: true }),
  meta: f.json<{ n: number }>(),
  place: f.geoPoint(),
});
type Update = JsvmUpdateOf<typeof ITEMS>;

const VALUES = {
  slug: "a-slug",
  body: "<p>text</p>",
  contact: "a@example.test",
  link: "https://example.com/a",
  score: 7,
  active: true,
  starts: "2026-01-02 03:04:05.000Z",
  category: "news",
  marks: ["a", "c"],
  meta: { n: 1 },
  place: { lon: 12.5, lat: 41.9 },
} satisfies Update;
/** The native empty value of every optional kind. */
const EMPTY = {
  slug: "",
  body: "",
  contact: "",
  link: "",
  score: 0,
  active: false,
  starts: "",
  category: "",
  marks: [],
  owner: "",
  labels: [],
  meta: null,
  place: { lon: 0, lat: 0 },
} satisfies Update;
const UNDEFINED = Object.fromEntries(Object.keys(EMPTY).map((key) => [key, undefined])) as Update;

interface Body {
  id: string;
  owner: string;
  label: string;
}
const valuesOf = ({ owner, label }: Body): Update => ({ ...VALUES, owner, labels: [label] });

/** The payload of each step. */
const STEPS: { [step: string]: (body: Body) => Update } = {
  set: valuesOf,
  omitted: () => ({ title: "omitted" }),
  undefined: () => ({ title: "undefined", ...UNDEFINED }),
  "only-undefined": () => UNDEFINED,
  clear: () => EMPTY,
  again: (body) => ({ ...valuesOf(body), category: "event" }),
  "required-empty": () => ({ state: "" }) as unknown as Update,
  unlisted: () => ({ category: "other" }) as unknown as Update,
};

const DEFINED = (data: Data): string[] => Object.keys(data).filter((key) => data[key] !== undefined);

/** What native code does with the same data: record.set() for every given value, then app.save(). */
function nativeSave(app: App, record: NativeRecord, data: Data): NativeRecord {
  for (const key of DEFINED(data)) record.set(key, data[key]);
  app.save(record);
  return record;
}

const mark = (app: App, text: string) => void app.db().newQuery(`SELECT '${text}'`).execute();

/** The columns as SQLite stores them. */
function storedIn(app: App, id: string): unknown {
  const columns = ["title", "state", ...Object.keys(EMPTY)];
  const rows = arrayOf(new DynamicModel({ stored: "" }));
  app
    .db()
    .newQuery(`SELECT json_array(${columns.map((column) => `[[${column}]]`).join(", ")}) AS stored FROM items WHERE id = {:id}`)
    .bind({ id })
    .all(rows);
  const values = JSON.parse((rows[0] as { stored: string }).stored) as unknown[];
  return Object.fromEntries(columns.map((column, i) => [column, values[i]]));
}

/** The public values without those that differ between two records. */
function exported(value: unknown): unknown {
  const all = JSON.parse(JSON.stringify(value)) as { [field: string]: unknown };
  return Object.fromEntries(["title", "state", ...Object.keys(EMPTY)].map((key) => [key, all[key]]));
}

function attempt(app: App, run: () => unknown): { returned: unknown; error: string } {
  mark(app, "ov_start");
  try {
    const returned = run();
    mark(app, "ov_done");
    return { returned, error: "" };
  } catch (error) {
    mark(app, "ov_done");
    return { returned: null, error: String((error as Error).message ?? error) };
  }
}

/** One step on a record: by ID, or with a Record that was loaded before. */
function update(app: App, step: string, loaded: boolean, side: Side, body: Body) {
  const data = (STEPS[step] as (body: Body) => Update)(body);
  const record = loaded ? app.findRecordById("items", body.id) : null;
  const { returned, error } = attempt(app, () =>
    side === "native"
      ? nativeSave(app, record ?? app.findRecordById("items", body.id), data)
      : createRecords(app).update(ITEMS, record ?? body.id, data),
  );
  return {
    error,
    returned: returned === null ? null : exported(returned),
    read: exported(app.findRecordById("items", body.id)),
    stored: storedIn(app, body.id),
  };
}

/** A new record with the optional fields left out, undefined or empty. slug is generated unless given. */
function create(app: App, how: string, side: Side) {
  const optional = { omitted: {}, undefined: UNDEFINED, empty: EMPTY }[how] as Update;
  const data = { title: `created ${how}`, state: "draft" as const, ...optional };
  const { returned, error } = attempt(app, () =>
    side === "native" ? nativeSave(app, new Record(app.findCachedCollectionByNameOrId("items")), data) : createRecords(app).create(ITEMS, data),
  );
  const { slug, ...stored } = storedIn(app, (returned as { id: string }).id) as { slug: string };
  return { error, slugLength: slug.length, stored };
}

/** A key that names no field, passed around the types. */
function unknownKey(app: App, side: Side, body: Body) {
  const record = app.findRecordById("items", body.id);
  const data = { title: "custom", nickname: "n", gone: undefined } as Update;
  const { error } = attempt(app, () => (side === "native" ? nativeSave(app, record, data) : createRecords(app).update(ITEMS, record, data, { returning: "none" })));
  return { error, custom: record.customData(), again: app.findRecordById("items", body.id).customData(), stored: storedIn(app, body.id) };
}

export function run(app: App, action: string, side: Side, body: Body): unknown {
  const [kind, step] = action.split("~") as [string, string];
  if (kind === "create") return create(app, step, side);
  if (kind === "unknown") return unknownKey(app, side, body);
  return update(app, step, kind === "loaded", side, body);
}
