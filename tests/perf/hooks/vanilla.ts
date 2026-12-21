// Hand-written PocketBase dbx equivalents of the pb-query fixtures: same SQL meaning, parameters, statement count and scan types.
// plain=false stops after the native scan (native-only cost); plain=true adds the same plain-object conversion pb-query returns.
import {
  BULK_ROWS,
  EVENT_TIME,
  FIXED_ITEM,
  bulkEventId,
  bulkRow,
  createdItemId,
  createdOwnerId,
  deletedEventId,
  insertedEventId,
  itemId,
  itemIds,
  itemNumber,
  keysetCursor,
  mixedItemIds,
  noop,
  ownerId,
  ownerNumber,
  rawPattern,
  recordResets,
  sxFtsQuery,
  sxHandleEq,
  sxHandleRange,
  sxHandles,
  sxKind,
  sxContainsQuery,
  sxCursor,
  sxLevels,
  sxPrefix,
  sxTitleRange,
  resets,
  tokenNumber,
  tokenValue,
  txEventId,
  wideItem,
  widePatch,
  writtenBulkRows,
  writtenRecord,
  type Ctx,
  type Fixture,
  type Fixtures,
} from "./shared.js";
import { vanillaDataApi } from "./vanilla-data-api.js";

declare const DynamicModel: new (shape: Record<string, unknown>) => Model;
declare const arrayOf: <T>(model: T) => ArrayLike<T>;
declare const nullString: () => unknown;
declare const nullFloat: () => unknown;
declare const Record: new (collection: unknown) => NativeRecord;

type Model = Record<string, unknown>;

interface Query {
  from(table: string): Query;
  innerJoin(table: string, on: unknown): Query;
  leftJoin(table: string, on: unknown): Query;
  where(condition: unknown): Query;
  groupBy(...columns: string[]): Query;
  orderBy(...columns: string[]): Query;
  limit(count: number): Query;
  all(rows: unknown): void;
}

interface NativeRecord {
  collection(): { id: string; name: string };
  set(name: string, value: unknown): void;
  ignoreUnchangedFields(state: boolean): unknown;
  getString(name: string): string;
  getFloat(name: string): number;
  getBool(name: string): boolean;
  getStringSlice(name: string): ArrayLike<string>;
}

interface App {
  db(): {
    select(...columns: string[]): Query;
    newQuery(sql: string): { bind(params: Record<string, unknown>): { execute(): unknown; all(rows: unknown): void } };
  };
  recordQuery(collection: string): RecordQuery;
  runInTransaction(fn: (txApp: App) => void): void;
  findCachedCollectionByNameOrId(name: string): { id: string; name: string };
  findRecordById(collection: string, id: string): NativeRecord;
  findRecordsByFilter(collection: string, filter: string, sort: string, limit: number, offset: number, params: Record<string, unknown>): ArrayLike<NativeRecord>;
  save(record: NativeRecord): void;
}

interface RecordQuery {
  innerJoin(table: string, on: unknown): RecordQuery;
  andWhere(condition: unknown): RecordQuery;
  orderBy(...columns: string[]): RecordQuery;
  limit(count: number): RecordQuery;
  all(records: unknown): void;
}

interface Dbx {
  exp(sql: string, params?: Record<string, unknown>): unknown;
  in(column: string, ...values: unknown[]): unknown;
}

type Kind = "text" | "number" | "int" | "nullText" | "nullNumber" | "bool";

const app = (ctx: Ctx) => ctx.app as App;
const dbx = (ctx: Ctx) => ctx.dbx as Dbx;

function slot(kind: Kind): unknown {
  switch (kind) {
    case "number":
      // -0 keeps a float slot like pb-query's NUMERIC scan; 0 would scan as an integer.
      return -0;
    case "int":
      return 0;
    case "bool":
      return false;
    case "nullText":
      return nullString();
    case "nullNumber":
      return nullFloat();
    default:
      return "";
  }
}

/** One scan layout: the DynamicModel shape plus the key/kind list the conversion walks. */
function layout(columns: Record<string, Kind>) {
  const keys = Object.keys(columns);
  const kinds = keys.map((key) => columns[key] as Kind);
  return {
    rows(): ArrayLike<Model> {
      const shape: Model = {};
      for (let k = 0; k < keys.length; k++) shape[keys[k] as string] = slot(kinds[k] as Kind);
      return arrayOf(new DynamicModel(shape));
    },
    plain(rows: ArrayLike<Model>): Model[] {
      const out: Model[] = [];
      for (let r = 0; r < rows.length; r++) {
        const model = rows[r] as Model;
        const row: Model = {};
        for (let k = 0; k < keys.length; k++) {
          const key = keys[k] as string;
          const value = model[key];
          const kind = kinds[k];
          row[key] = value === null || (kind !== "nullText" && kind !== "nullNumber") ? value : kind === "nullText" ? String(value) : Number(String(value));
        }
        out.push(row);
      }
      return out;
    },
  };
}

type Layout = ReturnType<typeof layout>;

const PK = layout({ id: "text", code: "text", title: "text", score: "number" });
const ID_TITLE_SCORE = layout({ id: "text", title: "text", score: "number" });
const ID_TITLE = layout({ id: "text", title: "text" });
const ID_SCORE = layout({ id: "text", score: "number" });
const ID_VIEWS = layout({ id: "text", views: "number" });
const ID_TITLE_SCORE_VIEWS = layout({ id: "text", title: "text", score: "number", views: "number" });
const WIDE_COLUMNS = {
  id: "text",
  code: "text",
  title: "text",
  body: "text",
  score: "number",
  rank: "number",
  active: "bool",
  status: "text",
  tags: "text",
  owner: "text",
  link: "text",
  contact: "text",
  starts: "text",
  note: "text",
  views: "number",
  weight: "number",
  flag: "bool",
  category: "text",
  created: "text",
} as const;
const WIDE = layout(WIDE_COLUMNS);
const NULLABLE = layout({ id: "text", payload: "nullText" });
const LEFT = layout({ id: "text", title: "text", name: "nullText" });
const AGGREGATE = layout({ kind: "text", n: "int", total: "nullNumber", top: "nullNumber" });
const COUNTS = layout({ item: "text", n: "int" });
const DETAIL = layout({ id: "text", title: "text", body: "text", score: "number", status: "text", starts: "text", tags: "text", ownerName: "text" });
const TOKEN = layout({ id: "text", owner: "text", used: "bool", expires: "text" });
const OWNER = layout({ id: "text", name: "text", tier: "number" });
const CLAIMED = layout({ id: "text", used: "bool", claimed_by: "text" });
const ITEMS_COUNT = layout({ items: "int" });
const ID_NAME = layout({ id: "text", name: "text" });
const ID = layout({ id: "text" });
const ID_HANDLE = layout({ id: "text", handle: "text" });
const COUNT_N = layout({ n: "int" });
/** Newest entries first, the order the (kind, released DESC, id DESC) index serves. */
const SX_LATEST = "ORDER BY released DESC, id DESC LIMIT 20";
/** The song-search conditions after the title and kind, as pb-query renders keyset() and the EXISTS with level gte/lte. */
const SX_SEARCH_REST =
  "pf_entries.published = {:published} AND pf_entries.released <= {:released} AND (pf_entries.released < {:released} OR " +
  "(pf_entries.released = {:released} AND pf_entries.id < {:id})) AND EXISTS (SELECT pf_parts.id FROM pf_parts WHERE pf_parts.entry = pf_entries.id " +
  "AND pf_parts.lanes = {:lanes} AND pf_parts.level >= {:low} AND pf_parts.level <= {:high})";
const SX_SEARCH_PAGE = "ORDER BY pf_entries.released DESC, pf_entries.id DESC LIMIT 21";

/** The SQL text pb-query renders for the jsonRows, derived-table and crossJoin fixtures, written by hand with the same binding. */
const JSON_ROWS_INSERT =
  "INSERT INTO {{pf_events}} ([[id]], [[item]], [[amount]], [[data]], [[created]], [[updated]]) SELECT (json_extract([[src.value]], '$.id')) AS [[id]], " +
  "(json_extract([[src.value]], '$.item')) AS [[item]], (json_extract([[src.value]], '$.amount')) AS [[amount]], (json_extract([[src.value]], '$.data')) AS [[data]], " +
  "(json_extract([[src.value]], '$.t')) AS [[created]], (json_extract([[src.value]], '$.t')) AS [[updated]] FROM json_each({:rows}) [[src]]";
const BULK_COLUMNS = ["id", "item", "kind", "amount", "data", "created", "updated"] as const;
const JSON_ROWS_INSERT_7 =
  `INSERT INTO {{pf_events}} (${BULK_COLUMNS.map((column) => `[[${column}]]`).join(", ")}) ` +
  `SELECT ${BULK_COLUMNS.map((column) => `(json_extract([[src.value]], '$.${column}')) AS [[${column}]]`).join(", ")} FROM json_each({:rows}) [[src]]`;
const inList = (prefix: string, size: number) => Array.from({ length: size }, (_, k) => `{:${prefix}${k}}`).join(", ");
const KEYSET_BOUNDED =
  "SELECT [[pf_items.id]] AS [[id]], [[pf_items.score]] AS [[score]] FROM {{pf_items}} WHERE [[pf_items.score]] <= {:score} AND " +
  "([[pf_items.score]] < {:score} OR ([[pf_items.score]] = {:score} AND [[pf_items.id]] > {:id})) ORDER BY [[pf_items.score]] DESC, [[pf_items.id]] ASC LIMIT 20";

export function createVanilla(plain: boolean): Fixtures {
  const all = (shape: Layout, query: Query) => {
    const rows = shape.rows();
    query.all(rows);
    return plain ? shape.plain(rows) : rows;
  };
  const first = (shape: Layout, query: Query) => {
    const rows = all(shape, query.limit(1));
    return rows.length > 0 ? rows[0] : null;
  };
  const exec = (ctx: Ctx, sql: string, params: Record<string, unknown>) => app(ctx).db().newQuery(sql).bind(params).execute();
  const select = (ctx: Ctx, ...columns: string[]) => app(ctx).db().select(...columns);
  const raw = (shape: Layout, ctx: Ctx, sql: string, params: Record<string, unknown>) => {
    const rows = shape.rows();
    app(ctx).db().newQuery(sql).bind(params).all(rows);
    return plain ? shape.plain(rows) : rows;
  };
  /** Native Records in a JS array, the form createRecordSql returns (no plain conversion on either side). */
  const records = (query: RecordQuery) => {
    const native = arrayOf(new Record(undefined));
    query.all(native);
    const out: NativeRecord[] = [];
    for (let r = 0; r < native.length; r++) out.push(native[r] as NativeRecord);
    return out;
  };
  /** The FTS Record search of sx-search-fts-records and of every FTS Record comparison id. */
  const ftsRecords = {
    run: (ctx: Ctx, i: number) =>
      records(
        app(ctx)
          .recordQuery("pf_entries")
          .innerJoin("pf_entries_fts", dbx(ctx).exp("pf_entries_fts.entryId = pf_entries.id"))
          .andWhere(dbx(ctx).exp("pf_entries_fts MATCH {:q}", { q: sxFtsQuery(i) }))
          .andWhere(dbx(ctx).exp("+pf_entries.kind = {:kind}", { kind: sxKind(i) }))
          .orderBy("pf_entries.id ASC")
          .limit(10),
      ),
  };

  const pk = (ctx: Ctx, id: string) => first(PK, select(ctx, "id", "code", "title", "score").from("pf_items").where(dbx(ctx).exp("id = {:id}", { id })));
  const inFixture = (size: number): Fixture => ({
    run: (ctx, i) =>
      all(ID_TITLE_SCORE, select(ctx, "id", "title", "score").from("pf_items").where(dbx(ctx).in("id", ...itemIds(ctx.scale, size, i))).orderBy("id ASC")),
  });
  const rowsFrom = (ctx: Ctx, i: number) => dbx(ctx).exp("id >= {:id}", { id: itemId((itemNumber(ctx.scale, i) % 500) + 1) });
  const narrow = (size: number): Fixture => ({
    run: (ctx, i) => all(ID_TITLE, select(ctx, "id", "title").from("pf_items").where(rowsFrom(ctx, i)).orderBy("id ASC").limit(size)),
  });
  const wide = (size: number): Fixture => ({
    run: (ctx, i) => all(WIDE, select(ctx, ...Object.keys(WIDE_COLUMNS)).from("pf_items").where(rowsFrom(ctx, i)).orderBy("id ASC").limit(size)),
  });
  const views = (size: number): Fixture => ({
    run: (ctx, i) => {
      const ids = itemIds(ctx.scale, size, i);
      return {
        items: all(ID_VIEWS, select(ctx, "id", "views").from("pf_items").where(dbx(ctx).in("id", ...ids)).orderBy("id ASC")),
        counts: all(
          COUNTS,
          select(ctx, "item", "count(*) AS n")
            .from("pf_events")
            .where(dbx(ctx).exp(`item IN (${ids.map((_, k) => `{:p${k}}`).join(", ")}) AND kind = {:kind}`, bindList(ids, { kind: "view" })))
            .groupBy("item")
            .orderBy("item ASC"),
        ),
      };
    },
  });
  const ownerOf = (record: NativeRecord) => {
    if (!plain) return record;
    const collection = record.collection();
    return {
      collectionId: collection.id,
      collectionName: collection.name,
      id: record.getString("id"),
      name: record.getString("name"),
      tier: record.getFloat("tier"),
      created: record.getString("created"),
      updated: record.getString("updated"),
    };
  };

  const itemOf = (record: NativeRecord) => {
    if (!plain) return record;
    const collection = record.collection();
    const payload = record.getString("payload");
    const stored = record.getStringSlice("tags");
    const tags: string[] = [];
    for (let t = 0; t < stored.length; t++) tags.push(stored[t] as string);
    return {
      collectionId: collection.id,
      collectionName: collection.name,
      id: record.getString("id"),
      code: record.getString("code"),
      title: record.getString("title"),
      body: record.getString("body"),
      score: record.getFloat("score"),
      rank: record.getFloat("rank"),
      active: record.getBool("active"),
      status: record.getString("status"),
      tags,
      owner: record.getString("owner"),
      payload: payload === "" ? null : (JSON.parse(payload) as unknown),
      link: record.getString("link"),
      contact: record.getString("contact"),
      starts: record.getString("starts"),
      note: record.getString("note"),
      views: record.getFloat("views"),
      weight: record.getFloat("weight"),
      flag: record.getBool("flag"),
      category: record.getString("category"),
      created: record.getString("created"),
      updated: record.getString("updated"),
    };
  };
  const converted = (native: ArrayLike<NativeRecord>, convert: (record: NativeRecord) => unknown) => {
    if (!plain) return native;
    const out: unknown[] = [];
    for (let r = 0; r < native.length; r++) out.push(convert(native[r] as NativeRecord));
    return out;
  };

  /** Record writes per schema and result: none returns nothing, native the saved Record, plain what pb-query builds from it (the Record itself in vanilla-native). */
  const recordWrites: Fixtures = {};
  const writeSchemas = [
    { suffix: "", collection: "pf_owners", resets: recordResets.narrow, convert: ownerOf, createdId: createdOwnerId, existingId: (ctx: Ctx, i: number) => ownerId(ownerNumber(ctx.scale, i)), full: (i: number) => ({ id: createdOwnerId(i), name: `created ${i}`, tier: i % 5 }), patch: (i: number) => ({ name: `renamed ${i}` }) },
    { suffix: "-wide", collection: "pf_items", resets: recordResets.wide, convert: itemOf, createdId: createdItemId, existingId: (ctx: Ctx, i: number) => itemId(itemNumber(ctx.scale, i)), full: wideItem, patch: widePatch },
  ];
  for (const schema of writeSchemas) {
    const { collection, existingId } = schema;
    const results: Record<string, (record: NativeRecord) => unknown> = { "": schema.convert, "-native": (record) => record, "-none": () => undefined };
    for (const mode of Object.keys(results)) {
      const result = results[mode] as (record: NativeRecord) => unknown;
      const save = (target: App, record: NativeRecord, data: Record<string, unknown>) => {
        for (const key of Object.keys(data)) record.set(key, data[key]);
        target.save(record);
        return result(record);
      };
      const saveExisting = (target: App, record: NativeRecord, data: Record<string, unknown>) => save(target, record, data);
      const existing = { reset: schema.resets.updated, verify: (ctx: Ctx, i: number) => writtenRecord(ctx, collection, existingId(ctx, i)) };
      recordWrites[`record-create${schema.suffix}${mode}`] = {
        run: (ctx, i) => save(app(ctx), new Record(app(ctx).findCachedCollectionByNameOrId(collection)), schema.full(i)),
        reset: schema.resets.created,
        verify: (ctx, i) => writtenRecord(ctx, collection, schema.createdId(i)),
      };
      recordWrites[`record-update${schema.suffix}${mode}`] = { run: (ctx, i) => saveExisting(app(ctx), app(ctx).findRecordById(collection, existingId(ctx, i)), schema.patch(i)), ...existing };
      recordWrites[`record-save${schema.suffix}${mode}`] = {
        prepare: (ctx, from, to) => {
          const loaded: NativeRecord[] = [];
          for (let i = from; i < to; i++) loaded.push(app(ctx).findRecordById(collection, existingId(ctx, i)));
          return { from, loaded };
        },
        run: (ctx, i, state) => {
          const { from, loaded } = state as { from: number; loaded: NativeRecord[] };
          return saveExisting(app(ctx), loaded[i - from] as NativeRecord, schema.patch(i));
        },
        ...existing,
      };
      recordWrites[`record-tx${schema.suffix}${mode}`] = {
        run: (ctx, i) => {
          let saved: unknown;
          app(ctx).runInTransaction((txApp) => {
            saved = saveExisting(txApp, txApp.findRecordById(collection, existingId(ctx, i)), schema.patch(i));
          });
          return saved;
        },
        ...existing,
      };
    }
  }
  const find = (ctx: Ctx, collection: string, filter: string, sort: string, limit: number, params: Record<string, unknown>) =>
    app(ctx).findRecordsByFilter(collection, filter, sort, limit, 0, params);
  const firstOf = (native: ArrayLike<NativeRecord>, convert: (record: NativeRecord) => unknown) => (native.length === 0 ? null : convert(native[0] as NativeRecord));
  const itemsFrom = (ctx: Ctx, i: number) => find(ctx, "pf_items", "id >= {:id}", "id", 100, { id: itemId((itemNumber(ctx.scale, i) % 500) + 1) });

  return {
    ...recordWrites,
    ...vanillaDataApi(plain),
    "record-find-1": { run: (ctx, i) => firstOf(find(ctx, "pf_owners", "id = {:id}", "", 1, { id: ownerId(ownerNumber(ctx.scale, i)) }), ownerOf) },
    "record-find-1-wide": { run: (ctx, i) => firstOf(find(ctx, "pf_items", "id = {:id}", "", 1, { id: itemId(itemNumber(ctx.scale, i)) }), itemOf) },
    "record-find-100": { run: (ctx) => converted(find(ctx, "pf_owners", "", "id", 100, {}), ownerOf) },
    "record-find-100-wide": { run: (ctx, i) => converted(itemsFrom(ctx, i), itemOf) },
    "record-find-100-select": {
      run: (ctx, i) => converted(itemsFrom(ctx, i), (record) => ({ id: record.getString("id"), title: record.getString("title"), score: record.getFloat("score") })),
    },
    "record-sql-1": {
      run: (ctx, i) =>
        records(
          app(ctx)
            .recordQuery("pf_owners")
            .andWhere(dbx(ctx).exp("[[pf_owners.id]] = {:p0}", { p0: ownerId(ownerNumber(ctx.scale, i)) }))
            .limit(1),
        )[0] ?? null,
    },
    noop,
    pk: { run: (ctx) => pk(ctx, FIXED_ITEM) },
    "pk-vary": { run: (ctx, i) => pk(ctx, itemId(itemNumber(ctx.scale, i))) },
    "shape-vary": {
      run: (ctx, i) => {
        const id = itemId(itemNumber(ctx.scale, i));
        switch (i % 4) {
          case 0:
            return first(ID_TITLE, select(ctx, "id", "title").from("pf_items").where(dbx(ctx).exp("id = {:id}", { id })));
          case 1:
            return first(ID_SCORE, select(ctx, "id", "score").from("pf_items").where(dbx(ctx).exp("id = {:id}", { id })));
          case 2:
            return first(
              ID_TITLE_SCORE,
              select(ctx, "id", "title", "score")
                .from("pf_items")
                .where(dbx(ctx).exp("code = {:code}", { code: `C${("0000000" + itemNumber(ctx.scale, i)).slice(-7)}` })),
            );
          default:
            return first(ID_VIEWS, select(ctx, "id", "views").from("pf_items").where(dbx(ctx).exp("id = {:id} AND active = {:active}", { id, active: true })));
        }
      },
    },
    "in-1": inFixture(1),
    "in-2": inFixture(2),
    "in-20": inFixture(20),
    "in-100": inFixture(100),
    "rows-1-narrow": narrow(1),
    "rows-10-narrow": narrow(10),
    "rows-100-narrow": narrow(100),
    "rows-1-wide": wide(1),
    "rows-10-wide": wide(10),
    "rows-100-wide": wide(100),
    nullable: {
      run: (ctx, i) => all(NULLABLE, select(ctx, "id", "payload").from("pf_items").where(dbx(ctx).in("id", ...mixedItemIds(i))).orderBy("id ASC")),
    },
    "left-join": {
      run: (ctx, i) =>
        all(
          LEFT,
          select(ctx, "pf_items.id", "pf_items.title", "pf_owners.name")
            .from("pf_items")
            .leftJoin("pf_owners", dbx(ctx).exp("pf_owners.id = pf_items.owner"))
            .where(dbx(ctx).in("pf_items.id", ...mixedItemIds(i)))
            .orderBy("pf_items.id ASC"),
        ),
    },
    aggregate: {
      run: (ctx, i) =>
        all(
          AGGREGATE,
          select(ctx, "kind", "count(*) AS n", "sum(amount) AS total", "max(amount) AS top")
            .from("pf_events")
            .where(dbx(ctx).exp("item = {:item}", { item: itemId(itemNumber(ctx.scale, i)) }))
            .groupBy("kind")
            .orderBy("kind ASC"),
        ),
    },
    "raw-condition": {
      run: (ctx, i) =>
        all(ID_TITLE, select(ctx, "id", "title").from("pf_items").where(dbx(ctx).exp("title GLOB {:pattern}", { pattern: rawPattern(i) })).orderBy("id ASC").limit(20)),
    },
    keyset: {
      run: (ctx, i) => {
        const cursor = keysetCursor(ctx.scale, i);
        return all(
          ID_SCORE,
          select(ctx, "id", "score")
            .from("pf_items")
            .where(dbx(ctx).exp("score < {:score} OR (score = {:score} AND id > {:id})", cursor))
            .orderBy("score DESC", "id ASC")
            .limit(20),
        );
      },
    },
    "partial-index": {
      run: (ctx) => all(ID_SCORE, select(ctx, "id", "score").from("pf_items").where(dbx(ctx).exp("payload IS NOT NULL")).orderBy("score DESC").limit(10)),
    },
    insert: {
      run: (ctx, i) => {
        exec(ctx, "INSERT INTO pf_events (id, item, kind, amount, data, created, updated) VALUES ({:id}, {:item}, {:kind}, {:amount}, {:data}, {:t}, {:t})", {
          id: insertedEventId(i),
          item: itemId(1 + (i % 100)),
          kind: "view",
          amount: i % 7,
          data: `{"n":${i}}`,
          t: EVENT_TIME,
        });
      },
      reset: resets.insertedEvents,
    },
    update: {
      run: (ctx, i) => {
        exec(ctx, "UPDATE pf_items SET note = {:note} WHERE id = {:id}", { note: `u${i}`, id: itemId(itemNumber(ctx.scale, i)) });
      },
      reset: resets.itemNotes,
    },
    delete: {
      prepare: resets.prepareDeletes,
      run: (ctx, i) => {
        exec(ctx, "DELETE FROM pf_events WHERE id = {:id}", { id: deletedEventId(i) });
      },
      reset: resets.deletedEvents,
    },
    "bulk-insert-json": {
      run: (ctx, i) => {
        const values: string[] = [];
        const params: Record<string, unknown> = { t: EVENT_TIME };
        for (let r = 0; r < BULK_ROWS; r++) {
          const n = i * BULK_ROWS + r;
          values.push(`({:id${r}}, {:item${r}}, 'like', {:amount${r}}, {:data${r}}, {:t}, {:t})`);
          params[`id${r}`] = bulkEventId(n);
          params[`item${r}`] = itemId(1 + (n % 100));
          params[`amount${r}`] = r;
          params[`data${r}`] = JSON.stringify({ n, tags: ["a", "b"] });
        }
        exec(ctx, `INSERT INTO pf_events (id, item, kind, amount, data, created, updated) VALUES ${values.join(", ")}`, params);
      },
      reset: resets.bulkEvents,
    },
    // Same SQL text shape and the same 140 bindings as pb-query's values(); only the abstraction differs.
    "bulk-insert-bind": {
      run: (ctx, i) => {
        const tuples: string[] = [];
        const params: Record<string, unknown> = {};
        let next = 0;
        for (let r = 0; r < BULK_ROWS; r++) {
          const row = bulkRow(i, r) as Record<string, unknown>;
          const cells: string[] = [];
          for (const column of BULK_COLUMNS) {
            params[`p${next}`] = row[column];
            cells.push(`{:p${next}}`);
            next += 1;
          }
          tuples.push(`(${cells.join(", ")})`);
        }
        exec(ctx, `INSERT INTO {{pf_events}} (${BULK_COLUMNS.map((column) => `[[${column}]]`).join(", ")}) VALUES ${tuples.join(", ")}`, params);
      },
      reset: resets.bulkEvents,
      verify: writtenBulkRows,
    },
    "json-rows-insert-7": {
      run: (ctx, i) => {
        const rows = [];
        for (let r = 0; r < BULK_ROWS; r++) rows.push(bulkRow(i, r));
        exec(ctx, JSON_ROWS_INSERT_7, { rows: JSON.stringify(rows) });
      },
      reset: resets.bulkEvents,
      verify: writtenBulkRows,
    },
    transaction: {
      run: (ctx, i) =>
        app(ctx).runInTransaction((txApp) => {
          const id = itemId(itemNumber(ctx.scale, i));
          txApp
            .db()
            .newQuery("INSERT INTO pf_events (id, item, kind, amount, data, created, updated) VALUES ({:id}, {:item}, 'share', 1, {:data}, {:t}, {:t})")
            .bind({ id: txEventId(i), item: id, data: '{"tx":1}', t: EVENT_TIME })
            .execute();
          txApp.db().newQuery("UPDATE pf_items SET note = 'tx' WHERE id = {:id}").bind({ id }).execute();
        }),
      reset: (ctx, from, to) => {
        resets.txEvents(ctx, from, to);
        resets.itemNotes(ctx, from, to);
      },
    },
    "record-create": {
      run: (ctx, i) => {
        const record = new Record(app(ctx).findCachedCollectionByNameOrId("pf_owners"));
        record.set("id", createdOwnerId(i));
        record.set("name", `created ${i}`);
        record.set("tier", i % 5);
        app(ctx).save(record);
        return ownerOf(record);
      },
      reset: resets.createdOwners,
    },
    "record-update": {
      run: (ctx, i) => {
        const record = app(ctx).findRecordById("pf_owners", ownerId(ownerNumber(ctx.scale, i)));
        record.set("name", `renamed ${i}`);
        app(ctx).save(record);
        return ownerOf(record);
      },
      reset: resets.renamedOwners,
    },
    "record-save": {
      prepare: (ctx, from, to) => {
        const loaded: NativeRecord[] = [];
        for (let i = from; i < to; i++) loaded.push(app(ctx).findRecordById("pf_owners", ownerId(ownerNumber(ctx.scale, i))));
        return { from, loaded };
      },
      run: (ctx, i, state) => {
        const { from, loaded } = state as { from: number; loaded: NativeRecord[] };
        const record = loaded[i - from] as NativeRecord;
        record.set("name", `renamed ${i}`);
        app(ctx).save(record);
        return ownerOf(record);
      },
      reset: resets.renamedOwners,
    },
    detail: {
      run: (ctx, i) =>
        first(
          DETAIL,
          select(ctx, "pf_items.id", "pf_items.title", "pf_items.body", "pf_items.score", "pf_items.status", "pf_items.starts", "pf_items.tags", "pf_owners.name AS ownerName")
            .from("pf_items")
            .innerJoin("pf_owners", dbx(ctx).exp("pf_owners.id = pf_items.owner"))
            .where(dbx(ctx).exp("pf_items.id = {:id}", { id: itemId(itemNumber(ctx.scale, i)) })),
        ),
    },
    "views-2": views(2),
    "views-20": views(20),
    "views-100": views(100),
    "views-100-json": {
      run: (ctx, i) => {
        const ids = JSON.stringify(itemIds(ctx.scale, 100, i));
        return {
          items: raw(ID_VIEWS, ctx, "SELECT id, views FROM pf_items WHERE id IN (SELECT value FROM json_each({:ids})) ORDER BY id ASC", { ids }),
          counts: raw(
            COUNTS,
            ctx,
            "SELECT item, count(*) AS n FROM pf_events WHERE item IN (SELECT value FROM json_each({:ids})) AND kind = {:kind} GROUP BY item ORDER BY item ASC",
            { ids, kind: "view" },
          ),
        };
      },
    },
    verify: {
      run: (ctx, i) => {
        const token = first(
          TOKEN,
          select(ctx, "id", "owner", "used", "expires")
            .from("pf_tokens")
            .where(dbx(ctx).exp("token = {:token} AND used = {:used}", { token: tokenValue(tokenNumber(ctx.scale, i)), used: false })),
        ) as Model | null;
        if (token === null) return null;
        const owner = first(OWNER, select(ctx, "id", "name", "tier").from("pf_owners").where(dbx(ctx).exp("id = {:id}", { id: token.owner })));
        return { token, owner };
      },
    },
    "asset-patch": {
      run: (ctx, i) => {
        const id = itemId(itemNumber(ctx.scale, i));
        const before = first(ID_TITLE_SCORE_VIEWS, select(ctx, "id", "title", "score", "views").from("pf_items").where(dbx(ctx).exp("id = {:id}", { id })));
        exec(ctx, "UPDATE pf_items SET title = {:title}, weight = {:weight} WHERE id = {:id}", { title: `patched ${i}`, weight: i, id });
        return before;
      },
      reset: resets.patchedItems,
    },
    "json-rows-insert": {
      run: (ctx, i) => {
        const rows = [];
        for (let r = 0; r < BULK_ROWS; r++) {
          const n = i * BULK_ROWS + r;
          rows.push({ id: bulkEventId(n), item: itemId(1 + (n % 100)), amount: r, data: JSON.stringify({ n, tags: ["a", "b"] }), t: EVENT_TIME });
        }
        exec(ctx, JSON_ROWS_INSERT, { rows: JSON.stringify(rows) });
      },
      reset: resets.bulkEvents,
    },
    "json-rows-update": {
      run: (ctx, i) => {
        const ids = itemIds(ctx.scale, BULK_ROWS, i);
        const rows = ids.map((id, k) => ({ id, note: `k${i}-${k}` }));
        exec(
          ctx,
          "UPDATE {{pf_items}} SET [[note]] = COALESCE((SELECT (json_extract([[src.value]], '$.note')) AS [[note]] FROM json_each({:rows}) [[src]] " +
            `WHERE (json_extract([[src.value]], '$.id')) = [[pf_items.id]]), [[pf_items.note]]) WHERE [[pf_items.id]] IN (${inList("p", ids.length)})`,
          bindList(ids, { rows: JSON.stringify(rows) }),
        );
      },
      reset: resets.bulkItemNotes,
    },
    "keyset-bounded": { run: (ctx, i) => raw(ID_SCORE, ctx, KEYSET_BOUNDED, keysetCursor(ctx.scale, i)) },
    "derived-count": {
      run: (ctx, i) => {
        const ids = itemIds(ctx.scale, 20, i);
        const rows = raw(
          ITEMS_COUNT,
          ctx,
          "SELECT COUNT(*) AS [[items]] FROM (SELECT [[pf_events.item]] AS [[item]], COUNT(*) AS [[c]] FROM {{pf_events}} " +
            `WHERE [[pf_events.item]] IN (${inList("p", ids.length)}) GROUP BY [[pf_events.item]]) [[per_item]] WHERE [[per_item.c]] >= {:min} LIMIT 1`,
          bindList(ids, { min: 5 }),
        );
        return rows.length > 0 ? rows[0] : null;
      },
    },
    "cross-join": {
      run: (ctx, i) => {
        const ids = itemIds(ctx.scale, 20, i);
        return raw(
          ID_NAME,
          ctx,
          "SELECT [[pf_items.id]] AS [[id]], [[pf_owners.name]] AS [[name]] FROM {{pf_items}} CROSS JOIN {{pf_owners}} ON [[pf_owners.id]] = [[pf_items.owner]] " +
            `WHERE [[pf_items.id]] IN (${inList("p", ids.length)}) ORDER BY [[pf_items.id]] ASC`,
          bindList(ids, {}),
        );
      },
    },
    "record-sql-read": {
      run: (ctx, i) => {
        const ids = itemIds(ctx.scale, 10, i);
        return records(
          app(ctx)
            .recordQuery("pf_items")
            .andWhere(dbx(ctx).exp(`[[pf_items.id]] IN (${inList("p", ids.length)})`, bindList(ids, {})))
            .orderBy("[[pf_items.id]] ASC"),
        );
      },
    },
    "dbx-exp": {
      run: (ctx, i) =>
        records(
          app(ctx)
            .recordQuery("pf_items")
            .andWhere(dbx(ctx).exp("[[pf_items.score]] >= {:a_p0} AND [[pf_items.active]] = {:a_p1}", { a_p0: i % 90, a_p1: true }))
            .orderBy("score DESC", "id ASC")
            .limit(10),
        ),
    },
    "sx-handle-eq": {
      run: (ctx, i) => {
        const rows = raw(COUNT_N, ctx, "SELECT COUNT(*) AS n FROM pf_handles WHERE handle COLLATE NOCASE = {:handle} AND id <> {:exclude} LIMIT 1", sxHandleEq(ctx.scale, i));
        return rows.length > 0 ? rows[0] : null;
      },
    },
    "sx-handle-in": {
      run: (ctx, i) => {
        const handles = sxHandles(ctx.scale, i);
        return raw(ID_HANDLE, ctx, `SELECT id, handle FROM pf_handles WHERE handle COLLATE NOCASE IN (${inList("p", handles.length)}) ORDER BY id`, bindList(handles, {}));
      },
    },
    "sx-handle-range": {
      run: (ctx, i) =>
        raw(
          ID_HANDLE,
          ctx,
          "SELECT id, handle FROM pf_handles WHERE handle COLLATE NOCASE BETWEEN {:low} AND {:high} AND handle GLOB {:pattern} ORDER BY handle COLLATE NOCASE LIMIT 20",
          sxHandleRange(i),
        ),
    },
    "sx-search-fts": {
      run: (ctx, i) =>
        raw(
          ID_TITLE,
          ctx,
          "SELECT pf_entries.id AS id, pf_entries.title AS title FROM pf_entries INNER JOIN pf_entries_fts ON pf_entries_fts.entryId = pf_entries.id " +
            "WHERE pf_entries_fts MATCH {:q} ORDER BY pf_entries.id LIMIT 10",
          { q: sxFtsQuery(i) },
        ),
    },
    "sx-search-fts-records": ftsRecords,
    "fts-records-2": ftsRecords,
    "fts-records-prepared": ftsRecords,
    "fts-records-prepared-2": ftsRecords,
    "fts-records-prepare-each": ftsRecords,
    "sx-search-kind": {
      run: (ctx, i) => raw(ID, ctx, `SELECT id FROM pf_entries WHERE kind = {:kind} ${SX_LATEST}`, { kind: sxKind(i) }),
    },
    "sx-search-kind-title": {
      run: (ctx, i) =>
        raw(ID, ctx, `SELECT id FROM pf_entries WHERE title COLLATE NOCASE BETWEEN {:low} AND {:high} AND +kind = {:kind} ${SX_LATEST}`, {
          ...sxTitleRange(i),
          kind: sxKind(i),
        }),
    },
    "sx-search-prefix": {
      run: (ctx, i) =>
        raw(ID, ctx, `SELECT pf_entries.id AS id FROM pf_entries WHERE pf_entries.title LIKE {:prefix} ESCAPE '\\' AND +pf_entries.kind = {:kind} AND ${SX_SEARCH_REST} ${SX_SEARCH_PAGE}`, {
          prefix: `${sxPrefix(i)}%`,
          kind: sxKind(i),
          published: true,
          ...sxCursor(ctx.scale, i),
          ...sxLevels(i),
        }),
    },
    "sx-search-contains": {
      run: (ctx, i) =>
        raw(
          ID,
          ctx,
          "SELECT pf_entries.id AS id FROM pf_entries INNER JOIN pf_entries_fts ON pf_entries_fts.entryId = pf_entries.id " +
            `WHERE +pf_entries.kind = {:kind} AND ${SX_SEARCH_REST} AND pf_entries_fts MATCH {:q} ${SX_SEARCH_PAGE}`,
          { q: sxContainsQuery(i), kind: sxKind(i), published: true, ...sxCursor(ctx.scale, i), ...sxLevels(i) },
        ),
    },
    "sx-search-level": {
      run: (ctx, i) =>
        raw(
          ID,
          ctx,
          "SELECT id FROM pf_entries WHERE kind = {:kind} AND EXISTS (SELECT pf_parts.id FROM pf_parts WHERE pf_parts.entry = pf_entries.id " +
            `AND pf_parts.lanes = {:lanes} AND pf_parts.level BETWEEN {:low} AND {:high}) ${SX_LATEST}`,
          { ...sxLevels(i), kind: sxKind(i) },
        ),
    },
    claim: {
      run: (ctx, i) => {
        const token = tokenValue(tokenNumber(ctx.scale, i));
        exec(ctx, "UPDATE pf_tokens SET used = {:used}, claimed_by = {:by} WHERE token = {:token} AND used = {:unused}", {
          used: true,
          by: `c${i}`,
          token,
          unused: false,
        });
        return first(CLAIMED, select(ctx, "id", "used", "claimed_by").from("pf_tokens").where(dbx(ctx).exp("token = {:token}", { token })));
      },
      reset: resets.claimedTokens,
    },
  };
}


function bindList(values: string[], extra: Record<string, unknown>): Record<string, unknown> {
  const params: Record<string, unknown> = { ...extra };
  values.forEach((value, k) => (params[`p${k}`] = value));
  return params;
}
