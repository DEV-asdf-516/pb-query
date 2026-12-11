// pb-query fixtures that need the APIs added after 0.1.0 (jsonRows, derived tables, crossJoin, the bounded keyset,
// createRecordSql, dbxExp and update() of a loaded Record). Only variants whose source has these APIs bundle this entry;
// 0.1.0 and the earlier snapshots bundle pb-query.ts alone and report these fixtures as unsupported.
import * as sqlAst from "pb-query/ast/sql";
import { createRecordSql, createRecords, dbxExp, type JsvmDbx, type JsvmRecordSqlApp, type JsvmWritableRecord } from "pb-query/jsvm";
import { count, fn, jsonRows, keyset, scalar, select } from "pb-query/sql";
import { EVENTS, ITEMS, OWNERS, app, db, fixtures as base, viewsChains, viewsStages, type ViewsChains } from "./pb-query.js";
import { recordModeFixtures } from "./record-modes.js";
import { BULK_ROWS, EVENT_TIME, bulkEventId, bulkRow, itemId, itemIds, keysetCursor, ownerId, ownerNumber, resets, writtenBulkRows, type Ctx, type Fixtures } from "./shared.js";

interface LoadingApp {
  findRecordById(collection: string, id: string): JsvmWritableRecord;
}

const recordApp = (ctx: Ctx) => ctx.app as JsvmRecordSqlApp;
const dbxOf = (ctx: Ctx) => ctx.dbx as JsvmDbx;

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

export { fixtures };
