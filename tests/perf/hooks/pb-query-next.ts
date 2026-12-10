// pb-query fixtures that need the APIs added after 0.1.0 (jsonRows, derived tables, crossJoin, the bounded keyset,
// createRecordSql, dbxExp and update() of a loaded Record). Only variants whose source has these APIs bundle this entry;
// 0.1.0 and the earlier snapshots bundle pb-query.ts alone and report these fixtures as unsupported.
import { createRecordSql, createRecords, dbxExp, type JsvmDbx, type JsvmRecordSqlApp, type JsvmWritableRecord } from "pb-query/jsvm";
import { count, fn, jsonRows, keyset, scalar, select } from "pb-query/sql";
import { EVENTS, ITEMS, OWNERS, app, db, fixtures as base } from "./pb-query.js";
import { BULK_ROWS, EVENT_TIME, bulkEventId, bulkRow, itemId, itemIds, keysetCursor, ownerId, ownerNumber, resets, writtenBulkRows, type Ctx, type Fixtures } from "./shared.js";

interface LoadingApp {
  findRecordById(collection: string, id: string): JsvmWritableRecord;
}

const recordApp = (ctx: Ctx) => ctx.app as JsvmRecordSqlApp;
const dbxOf = (ctx: Ctx) => ctx.dbx as JsvmDbx;

const fixtures: Fixtures = {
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
  fixtures["views-100-json"] = {
    run: (ctx, i) => {
      const ids = itemIds(ctx.scale, 100, i);
      const dbx = db(ctx);
      const items = dbx.select(ITEMS.id, ITEMS.views).from(ITEMS).where(ITEMS.id.inJson(ids)).orderBy(ITEMS.id.asc());
      const counts = dbx
        .select(EVENTS.item, count().as("n"))
        .from(EVENTS)
        .where(EVENTS.item.inJson(ids).and(EVENTS.kind.eq("view")))
        .groupBy(EVENTS.item)
        .orderBy(EVENTS.item.asc());
      return { items: items.fetch(), counts: counts.fetch() };
    },
  };
}

declare const Record: new (collection: unknown) => JsvmWritableRecord;
declare const arrayOf: (model: JsvmWritableRecord) => ArrayLike<JsvmWritableRecord>;

export { fixtures };
