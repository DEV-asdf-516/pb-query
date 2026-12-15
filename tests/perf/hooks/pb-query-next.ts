// pb-query fixtures that need the APIs added after 0.1.0 (jsonRows, derived tables, crossJoin, the bounded keyset,
// createRecordSql, dbxExp and update() of a loaded Record). Only variants whose source has these APIs bundle this entry;
// 0.1.0 and the earlier snapshots bundle pb-query.ts alone and report these fixtures as unsupported.
import { and, collection, f, table } from "pb-query";
import * as sqlAst from "pb-query/ast/sql";
import { createRecordSql, createRecords, dbxExp, type JsvmDbx, type JsvmRecordSqlApp, type JsvmWritableRecord } from "pb-query/jsvm";
import { count, exists, fn, jsonRows, keyset, scalar, select, sql } from "pb-query/sql";
import { EVENTS, ITEMS, OWNERS, app, db, fixtures as base, viewsChains, viewsStages, type ViewsChains } from "./pb-query.js";
import { recordModeFixtures } from "./record-modes.js";
import {
  BULK_ROWS,
  EVENT_TIME,
  bulkEventId,
  bulkRow,
  itemId,
  itemIds,
  keysetCursor,
  ownerId,
  ownerNumber,
  resets,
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
  SX_PAGE,
  writtenBulkRows,
  type Ctx,
  type Fixtures,
} from "./shared.js";

interface LoadingApp {
  findRecordById(collection: string, id: string): JsvmWritableRecord;
}

const recordApp = (ctx: Ctx) => ctx.app as JsvmRecordSqlApp;
const dbxOf = (ctx: Ctx) => ctx.dbx as JsvmDbx;

/** The native app.recordQuery() builder with the join the sx-search-fts-records fixture uses. */
interface JoiningRecordQuery {
  innerJoin(table: string, on: unknown): JoiningRecordQuery;
  andWhere(expression: unknown): JoiningRecordQuery;
  orderBy(...columns: string[]): JoiningRecordQuery;
  limit(count: number): JoiningRecordQuery;
  all(records: unknown): void;
}

const joiningRecordQuery = (ctx: Ctx, collection: string) => (ctx.app as { recordQuery(name: string): JoiningRecordQuery }).recordQuery(collection);

/** Native Records of a recordQuery in a JS array, as the dbx-exp fixture returns them. */
function nativeRecords(query: JoiningRecordQuery): JsvmWritableRecord[] {
  const native = arrayOf(new Record(undefined));
  query.all(native);
  const records: JsvmWritableRecord[] = [];
  for (let r = 0; r < native.length; r++) records.push(native[r] as JsvmWritableRecord);
  return records;
}

// The sx-* collections of 1800000100_perf_sqlite_syntax.js, shared with pb-query-sqlite.ts.
const HANDLES = collection("pf_handles", "base", { id: f.text({ required: true }), handle: f.text({ required: true }) });
const ENTRIES = collection("pf_entries", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  kind: f.select(["a", "b", "c"]),
  released: f.date(),
  owner: f.relation("pf_handles"),
  published: f.bool(),
});
const PARTS = collection("pf_parts", "base", { id: f.text({ required: true }), entry: f.relation("pf_entries"), lanes: f.number(), level: f.number() });
const ENTRIES_FTS = table("pf_entries_fts", { title: f.text(), entryId: f.text() });
const LATEST = [ENTRIES.released.desc(), ENTRIES.id.desc()] as const;

/** The song-search conditions after the title and kind: published, the (released, id) keyset and an EXISTS over parts with level gte/lte. */
const searchRest = (ctx: Ctx, i: number) => {
  const { lanes, low, high } = sxLevels(i);
  const part = select(PARTS.id)
    .from(PARTS)
    .where(and(PARTS.entry.eq(ENTRIES.id), PARTS.lanes.eq(lanes), PARTS.level.gte(low), PARTS.level.lte(high)));
  return [ENTRIES.published.eq(true), keyset(LATEST, sxCursor(ctx.scale, i)), exists(part)] as const;
};

/** The 0.4.0 FTS Record search, three hand-written dbx.exp fragments in one chain; the comparison ids share this run as their fixed denominator. */
const manualFtsRecords = {
  run: (ctx: Ctx, i: number) =>
    nativeRecords(
      joiningRecordQuery(ctx, "pf_entries")
        .innerJoin("pf_entries_fts", dbxOf(ctx).exp("[[pf_entries_fts.entryId]] = [[pf_entries.id]]"))
        .andWhere(dbxOf(ctx).exp("[[pf_entries_fts.pf_entries_fts]] MATCH {:q}", { q: sxFtsQuery(i) }))
        .andWhere(dbxOf(ctx).exp("(+[[pf_entries.kind]]) = {:kind}", { kind: sxKind(i) }))
        .orderBy("[[pf_entries.id]] ASC")
        .limit(10),
    ),
};

/**
 * The FTS Record comparison ids. This entry runs the 0.4.0 manual path under each non-stage id and the manual expressions
 * stage, so 0.4.0 is the fixed denominator of the same id and trial; pb-query-sqlite.ts leaves all of them out.
 */
const FTS_RECORDS_IDS = [
  "fts-records-2",
  "fts-records-prepared",
  "fts-records-prepared-2",
  "fts-records-prepare-each",
  "fts-records~build",
  "fts-records~compile",
  "fts-records~exp",
  "fts-records-prepared-2~prepare",
  "fts-records-prepared-2~bind",
];

const fixtures: Fixtures = {
  ...recordModeFixtures,
  ...base,
  "record-save": {
    prepare: (ctx, from, to) => {
      const loaded: JsvmWritableRecord[] = [];
      for (let i = from; i < to; i++) loaded.push((ctx.app as LoadingApp).findRecordById("pf_owners", ownerId(ownerNumber(ctx.scale, i))));
      return { from, loaded };
    },
    run: (ctx, i, state) => {
      const { from, loaded } = state as { from: number; loaded: JsvmWritableRecord[] };
      return createRecords(app(ctx)).update(OWNERS, loaded[i - from] as JsvmWritableRecord, { name: `renamed ${i}` });
    },
    reset: resets.renamedOwners,
  },
  "json-rows-insert": {
    run: (ctx, i) => {
      const rows = [];
      for (let r = 0; r < BULK_ROWS; r++) {
        const n = i * BULK_ROWS + r;
        rows.push({ id: bulkEventId(n), item: itemId(1 + (n % 100)), amount: r, data: JSON.stringify({ n, tags: ["a", "b"] }), t: EVENT_TIME });
      }
      const src = jsonRows("src", rows, { id: "text", item: "text", amount: "number", data: "text", t: "text" });
      db(ctx)
        .insertInto(EVENTS)
        .select(select(src.id.as("id"), src.item.as("item"), src.amount.as("amount"), src.data.as("data"), src.t.as("created"), src.t.as("updated")).from(src))
        .execute();
    },
    reset: resets.bulkEvents,
  },
  "json-rows-insert-7": {
    run: (ctx, i) => {
      const rows = [];
      for (let r = 0; r < BULK_ROWS; r++) rows.push(bulkRow(i, r));
      const src = jsonRows("src", rows, { id: "text", item: "text", kind: "text", amount: "number", data: "text", created: "text", updated: "text" });
      const query = select(
        src.id.as("id"),
        src.item.as("item"),
        src.kind.as("kind"),
        src.amount.as("amount"),
        src.data.as("data"),
        src.created.as("created"),
        src.updated.as("updated"),
      ).from(src);
      // "text" instead of EVENTS.kind (hence the cast) keeps the fixture runnable on snapshots without field columns.
      db(ctx)
        .insertInto(EVENTS)
        .select(query as never)
        .execute();
    },
    reset: resets.bulkEvents,
    verify: writtenBulkRows,
  },
  "json-rows-update": {
    run: (ctx, i) => {
      const ids = itemIds(ctx.scale, BULK_ROWS, i);
      const src = jsonRows(
        "src",
        ids.map((id, k) => ({ id, note: `k${i}-${k}` })),
        { id: "text", note: "text" },
      );
      db(ctx)
        .update(ITEMS)
        .set({ note: fn.coalesce(scalar(select(src.note.as("note")).from(src).where(src.id.eq(ITEMS.id))), ITEMS.note) })
        .where(ITEMS.id.in(ids))
        .execute();
    },
    reset: resets.bulkItemNotes,
  },
  "keyset-bounded": {
    run: (ctx, i) => {
      const order = [ITEMS.score.desc(), ITEMS.id.asc()] as const;
      return db(ctx).select(ITEMS.id, ITEMS.score).from(ITEMS).where(keyset(order, keysetCursor(ctx.scale, i))).orderBy(...order).limit(20).fetch();
    },
  },
  "derived-count": {
    run: (ctx, i) => {
      const perItem = select(EVENTS.item, count().as("c")).from(EVENTS).where(EVENTS.item.in(itemIds(ctx.scale, 20, i))).groupBy(EVENTS.item).as("per_item");
      return db(ctx).select(count().as("items")).from(perItem).where(perItem.c.gte(5)).fetchFirst();
    },
  },
  "cross-join": {
    run: (ctx, i) =>
      db(ctx)
        .select(ITEMS.id, OWNERS.name)
        .from(ITEMS)
        .crossJoin(OWNERS)
        .on(OWNERS.id.eq(ITEMS.owner))
        .where(ITEMS.id.in(itemIds(ctx.scale, 20, i)))
        .orderBy(ITEMS.id.asc())
        .fetch(),
  },
  "record-sql-read": {
    run: (ctx, i) => createRecordSql(recordApp(ctx), dbxOf(ctx)).from(ITEMS).where(ITEMS.id.in(itemIds(ctx.scale, 10, i))).orderBy(ITEMS.id.asc()).fetch(),
  },
  "dbx-exp": {
    run: (ctx, i) => {
      const records: JsvmWritableRecord[] = [];
      const native = arrayOf(new Record(undefined));
      recordApp(ctx)
        .recordQuery("pf_items")
        .andWhere(dbxExp(dbxOf(ctx), ITEMS, ITEMS.score.gte(i % 90).and(ITEMS.active.eq(true)), "a"))
        .orderBy("score DESC", "id ASC")
        .limit(10)
        .all(native);
      for (let r = 0; r < native.length; r++) records.push(native[r] as JsvmWritableRecord);
      return records;
    },
  },
  // Pre-feature versions of the sx-* fixtures: the SQLite syntax through sql`` and dbx.exp strings, as consumers wrote it before.
  "sx-handle-eq": {
    run: (ctx, i) => {
      const { handle, exclude } = sxHandleEq(ctx.scale, i);
      return db(ctx)
        .select(count().as("n"))
        .from(HANDLES)
        .where(sql`${HANDLES.handle} COLLATE NOCASE = ${handle}`.and(HANDLES.id.ne(exclude)))
        .fetchFirst();
    },
  },
  "sx-handle-in": {
    run: (ctx, i) => {
      const handles = sxHandles(ctx.scale, i);
      const at = (k: number) => handles[k] as string;
      return db(ctx)
        .select(HANDLES.id, HANDLES.handle)
        .from(HANDLES)
        .where(sql`${HANDLES.handle} COLLATE NOCASE IN (${at(0)}, ${at(1)}, ${at(2)}, ${at(3)}, ${at(4)}, ${at(5)}, ${at(6)}, ${at(7)})`)
        .orderBy(HANDLES.id.asc())
        .fetch();
    },
  },
  "sx-handle-range": {
    run: (ctx, i) => {
      const { low, high, pattern } = sxHandleRange(i);
      return db(ctx)
        .select(HANDLES.id, HANDLES.handle)
        .from(HANDLES)
        .where(sql`${HANDLES.handle} COLLATE NOCASE BETWEEN ${low} AND ${high} AND ${HANDLES.handle} GLOB ${pattern}`)
        .orderBy(sql`${HANDLES.handle} COLLATE NOCASE`.asc())
        .limit(20)
        .fetch();
    },
  },
  "sx-search-fts": {
    run: (ctx, i) =>
      db(ctx)
        .select(ENTRIES.id, ENTRIES.title)
        .from(ENTRIES)
        .innerJoin(ENTRIES_FTS)
        .on(ENTRIES_FTS.entryId.eq(ENTRIES.id))
        .where(sql`${ENTRIES_FTS} MATCH ${sxFtsQuery(i)}`)
        .orderBy(ENTRIES.id.asc())
        .limit(10)
        .fetch(),
  },
  "sx-search-fts-records": manualFtsRecords,
  "fts-records-2": manualFtsRecords,
  "fts-records-prepared": manualFtsRecords,
  "fts-records-prepared-2": manualFtsRecords,
  "fts-records-prepare-each": manualFtsRecords,
  "fts-records~exp": {
    run: (ctx, i) => [
      dbxOf(ctx).exp("[[pf_entries_fts.entryId]] = [[pf_entries.id]]"),
      dbxOf(ctx).exp("[[pf_entries_fts.pf_entries_fts]] MATCH {:q}", { q: sxFtsQuery(i) }),
      dbxOf(ctx).exp("(+[[pf_entries.kind]]) = {:kind}", { kind: sxKind(i) }),
    ],
  },
  "sx-search-kind": {
    run: (ctx, i) =>
      db(ctx)
        .select(ENTRIES.id)
        .from(ENTRIES)
        .where(ENTRIES.kind.eq(sxKind(i)))
        .orderBy(...LATEST)
        .limit(20)
        .fetch(),
  },
  "sx-search-kind-title": {
    run: (ctx, i) => {
      const { low, high } = sxTitleRange(i);
      return db(ctx)
        .select(ENTRIES.id)
        .from(ENTRIES)
        .where(sql`${ENTRIES.title} COLLATE NOCASE BETWEEN ${low} AND ${high} AND +${ENTRIES.kind} = ${sxKind(i)}`)
        .orderBy(...LATEST)
        .limit(20)
        .fetch();
    },
  },
  "sx-search-prefix": {
    run: (ctx, i) =>
      db(ctx)
        .select(ENTRIES.id)
        .from(ENTRIES)
        .where(and(ENTRIES.title.startsWith(sxPrefix(i)), sql`+${ENTRIES.kind} = ${sxKind(i)}`, ...searchRest(ctx, i)))
        .orderBy(...LATEST)
        .limit(SX_PAGE)
        .fetch(),
  },
  "sx-search-contains": {
    run: (ctx, i) =>
      db(ctx)
        .select(ENTRIES.id)
        .from(ENTRIES)
        .innerJoin(ENTRIES_FTS)
        .on(ENTRIES_FTS.entryId.eq(ENTRIES.id))
        .where(and(sql`+${ENTRIES.kind} = ${sxKind(i)}`, ...searchRest(ctx, i), sql`${ENTRIES_FTS} MATCH ${sxContainsQuery(i)}`))
        .orderBy(...LATEST)
        .limit(SX_PAGE)
        .fetch(),
  },
  "sx-search-level": {
    run: (ctx, i) => {
      const { lanes, low, high } = sxLevels(i);
      const part = select(PARTS.id)
        .from(PARTS)
        .where(and(PARTS.entry.eq(ENTRIES.id), PARTS.lanes.eq(lanes), sql`${PARTS.level} BETWEEN ${low} AND ${high}`));
      return db(ctx)
        .select(ENTRIES.id)
        .from(ENTRIES)
        .where(ENTRIES.kind.eq(sxKind(i)).and(exists(part)))
        .orderBy(...LATEST)
        .limit(20)
        .fetch();
    },
  },
};

// inJson() is newer than the other APIs of this file, so earlier snapshots report this fixture as unsupported.
if ("inJson" in ITEMS.id) {
  const jsonChains: ViewsChains = (ctx, ids) => {
    const dbx = db(ctx);
    return {
      items: dbx.select(ITEMS.id, ITEMS.views).from(ITEMS).where(ITEMS.id.inJson(ids)).orderBy(ITEMS.id.asc()),
      counts: dbx
        .select(EVENTS.item, count().as("n"))
        .from(EVENTS)
        .where(EVENTS.item.inJson(ids).and(EVENTS.kind.eq("view")))
        .groupBy(EVENTS.item)
        .orderBy(EVENTS.item.asc()),
    };
  };
  fixtures["views-100-json"] = {
    run: (ctx, i) => {
      const chains = jsonChains(ctx, itemIds(ctx.scale, 100, i));
      return { items: chains.items.fetch(), counts: chains.counts.fetch() };
    },
  };
  Object.assign(fixtures, viewsStages("views-100-json", 100, jsonChains), slotsCell("views-100-json", 100, jsonChains));
}
for (const size of [2, 20, 100]) Object.assign(fixtures, slotsCell(`views-${size}`, size, viewsChains));

/**
 * Scan preparation of both prebuilt nodes as the adapter does it per query: the helper lookup, the variant's own slot
 * analysis and the scan shape with its scannable-or-positional key decision. A source without that analysis has no cell.
 * The key test repeats the one in the adapter, which exports nothing for measurement.
 */
const SCANNABLE_KEY = /^[a-z][0-9_]*(?:[A-Z]?[a-z][A-Za-z0-9_]*)?$/;
const isScannable = (key: string) => key !== "oAuth2" && SCANNABLE_KEY.test(key);

function resolveHelpers() {
  if (
    typeof DynamicModel === "undefined" ||
    typeof arrayOf === "undefined" ||
    typeof nullString === "undefined" ||
    typeof nullInt === "undefined" ||
    typeof nullFloat === "undefined" ||
    typeof nullBool === "undefined"
  ) {
    throw new Error("createDbx needs the PocketBase JSVM globals DynamicModel, arrayOf, nullString, nullInt, nullFloat and nullBool");
  }
  return { nullString, nullInt, nullFloat, nullBool };
}

function slotsCell(fixture: string, size: number, build: ViewsChains): Fixtures {
  if (!("querySlots" in sqlAst)) return {};
  const { querySlots } = sqlAst;
  return {
    [`${fixture}~slots`]: {
      prepare: (ctx) => {
        const chains = build(ctx, itemIds(ctx.scale, size, 0));
        return [chains.items.query.node, chains.counts.query.node];
      },
      run: (_ctx, _i, nodes) => {
        const slotValue = (helpers: ReturnType<typeof resolveHelpers>, { type, nullable }: { type: string; nullable: boolean }) => {
          switch (type) {
            case "NUMERIC":
              return nullable ? helpers.nullFloat() : -0;
            case "INTEGER":
              return nullable ? helpers.nullInt() : 0;
            case "BOOLEAN":
              return nullable ? helpers.nullBool() : false;
            default:
              return nullable ? helpers.nullString() : "";
          }
        };
        return (nodes as Parameters<typeof querySlots>[0][]).map((node) => {
          const helpers = resolveHelpers();
          const slots = querySlots(node);
          const shape: Record<string, unknown> = {};
          for (const [key, slot] of slots) {
            if (isScannable(key)) {
              shape[key] = slotValue(helpers, slot);
              continue;
            }
            const positional: Record<string, unknown> = {};
            slots.forEach(([, s], i) => (positional[`c${i}`] = slotValue(helpers, s)));
            return { shape: positional, keys: slots.map(([k]) => k) };
          }
          return { shape };
        });
      },
    },
  };
}

declare const DynamicModel: unknown;
declare const Record: new (collection: unknown) => JsvmWritableRecord;
declare const arrayOf: (model: JsvmWritableRecord) => ArrayLike<JsvmWritableRecord>;
declare const nullString: () => unknown;
declare const nullFloat: () => unknown;
declare const nullInt: () => unknown;
declare const nullBool: () => unknown;

export { searchRest, ENTRIES, ENTRIES_FTS, FTS_RECORDS_IDS, HANDLES, LATEST, PARTS, fixtures, joiningRecordQuery, nativeRecords };
