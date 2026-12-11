// pb-query side of every fixture, written against the 0.1.0 API so the same source bundles for every pb-query variant.
// A fixture that needs a newer API belongs in a separate entry used only by variants that have it; the others report it unsupported.
import { collection, f } from "pb-query";
import { createDbx, createRecords, type Dbx, type JsvmApp } from "pb-query/jsvm";
import { count, keyset, max, sql, sum } from "pb-query/sql";
import {
  BULK_ROWS,
  EVENT_TIME,
  FIXED_ITEM,
  bulkEventId,
  bulkRow,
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
  resets,
  tokenNumber,
  tokenValue,
  txEventId,
  writtenBulkRows,
  type Ctx,
  type Fixture,
  type Fixtures,
} from "./shared.js";

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;

interface TransactionalApp {
  runInTransaction(fn: (txApp: JsvmApp) => void): void;
}

const OWNERS = collection("pf_owners", "base", {
  id: f.text({ required: true }),
  name: f.text({ required: true }),
  tier: f.number(),
  created: f.autodate(),
  updated: f.autodate(),
});
const ITEMS = collection("pf_items", "base", {
  id: f.text({ required: true }),
  code: f.text({ required: true }),
  title: f.text({ required: true }),
  body: f.editor(),
  score: f.number(),
  rank: f.number(),
  active: f.bool(),
  status: f.select(["draft", "live", "archived"]),
  tags: f.select(["a", "b", "c"], { multi: true }),
  owner: f.relation("pf_owners"),
  payload: f.json(),
  link: f.url(),
  contact: f.email(),
  starts: f.date(),
  note: f.text(),
  views: f.number(),
  weight: f.number(),
  flag: f.bool(),
  category: f.text(),
  created: f.autodate(),
  updated: f.autodate(),
});
const EVENTS = collection("pf_events", "base", {
  id: f.text({ required: true }),
  item: f.relation("pf_items"),
  kind: f.select(["view", "like", "share"]),
  amount: f.number(),
  data: f.json(),
  created: f.autodate(),
  updated: f.autodate(),
});
const TOKENS = collection("pf_tokens", "base", {
  id: f.text({ required: true }),
  token: f.text({ required: true }),
  owner: f.relation("pf_owners"),
  used: f.bool(),
  claimed_by: f.text(),
  expires: f.date(),
  created: f.autodate(),
  updated: f.autodate(),
});

const app = (ctx: Ctx) => ctx.app as JsvmApp;

/** Set by the harness for each variant: sources up to 0.2.1 declare createDbx(app, dbx), and 0.1.0 cannot run a select without dbx. */
declare const CREATE_DBX_TAKES_DBX: boolean;
type CreateDbxWithDbx = (app: JsvmApp, dbx: unknown) => Dbx;
const openDbx: CreateDbxWithDbx = (app, dbx) => (CREATE_DBX_TAKES_DBX ? (createDbx as unknown as CreateDbxWithDbx)(app, dbx) : createDbx(app));
const db = (ctx: Ctx) => openDbx(app(ctx), ctx.dbx);

const WIDE = [
  ITEMS.id,
  ITEMS.code,
  ITEMS.title,
  ITEMS.body,
  ITEMS.score,
  ITEMS.rank,
  ITEMS.active,
  ITEMS.status,
  ITEMS.tags,
  ITEMS.owner,
  ITEMS.link,
  ITEMS.contact,
  ITEMS.starts,
  ITEMS.note,
  ITEMS.views,
  ITEMS.weight,
  ITEMS.flag,
  ITEMS.category,
  ITEMS.created,
] as const;

const pkChain = (ctx: Ctx, id: string) => db(ctx).select(ITEMS.id, ITEMS.code, ITEMS.title, ITEMS.score).from(ITEMS).where(ITEMS.id.eq(id));

const inFixture = (size: number): Fixture => ({
  run: (ctx, i) => db(ctx).select(ITEMS.id, ITEMS.title, ITEMS.score).from(ITEMS).where(ITEMS.id.in(itemIds(ctx.scale, size, i))).orderBy(ITEMS.id.asc()).fetch(),
});

const narrowRows = (ctx: Ctx, size: number, i: number) =>
  db(ctx).select(ITEMS.id, ITEMS.title).from(ITEMS).where(ITEMS.id.gte(itemId(itemNumber(ctx.scale, i) % 500 + 1))).orderBy(ITEMS.id.asc()).limit(size);
const wideRows = (ctx: Ctx, size: number, i: number) =>
  db(ctx)
    .select(...WIDE)
    .from(ITEMS)
    .where(ITEMS.id.gte(itemId(itemNumber(ctx.scale, i) % 500 + 1)))
    .orderBy(ITEMS.id.asc())
    .limit(size);

const viewsChains = (ctx: Ctx, ids: string[]) => {
  const dbx = db(ctx);
  return {
    items: dbx.select(ITEMS.id, ITEMS.views).from(ITEMS).where(ITEMS.id.in(ids)).orderBy(ITEMS.id.asc()),
    counts: dbx
      .select(EVENTS.item, count().as("n"))
      .from(EVENTS)
      .where(EVENTS.item.in(ids).and(EVENTS.kind.eq("view")))
      .groupBy(EVENTS.item)
      .orderBy(EVENTS.item.asc()),
  };
};
const views = (size: number): Fixture => ({
  run: (ctx, i) => {
    const chains = viewsChains(ctx, itemIds(ctx.scale, size, i));
    return { items: chains.items.fetch(), counts: chains.counts.fetch() };
  },
});

type ViewsChains = (ctx: Ctx, ids: string[]) => ReturnType<typeof viewsChains>;

/** The stage cells of one views fixture that need no package internal; the slots cell is in pb-query-next.ts. */
const viewsStages = (fixture: string, size: number, build: ViewsChains): Fixtures => ({
  [`${fixture}~chain`]: { run: (ctx, i) => build(ctx, itemIds(ctx.scale, size, i)) },
  [`${fixture}~compile`]: {
    run: (ctx, i) => {
      const chains = build(ctx, itemIds(ctx.scale, size, i));
      return [chains.items.query.compile(), chains.counts.query.compile()];
    },
  },
  [`${fixture}~exec`]: {
    prepare: (ctx) => {
      const chains = build(ctx, itemIds(ctx.scale, size, 0));
      // The scan shapes are prepared too: building them is scan preparation, which the slots cell measures.
      return [
        { ...chains.items.query.compile(), shape: { id: "", views: -0 } },
        { ...chains.counts.query.compile(), shape: { item: "", n: 0 } },
      ];
    },
    run: (ctx, _i, compiled) =>
      (compiled as { sql: string; params: Record<string, unknown>; shape: Record<string, unknown> }[]).map(({ sql, params, shape }) => {
        const rows = arrayOf(new DynamicModel(shape));
        app(ctx).db().newQuery(sql).bind(params).all(rows);
        return rows;
      }),
  },
  [`${fixture}~prebuilt`]: {
    prepare: (ctx) => build(ctx, itemIds(ctx.scale, size, 0)),
    run: (_ctx, _i, chains) => {
      const prebuilt = chains as ReturnType<typeof viewsChains>;
      return { items: prebuilt.items.fetch(), counts: prebuilt.counts.fetch() };
    },
  },
});

const insertChain = (ctx: Ctx, i: number) =>
  db(ctx)
    .insertInto(EVENTS)
    .values({ id: insertedEventId(i), item: itemId(1 + (i % 100)), kind: "view", amount: i % 7, data: `{"n":${i}}`, created: EVENT_TIME, updated: EVENT_TIME });

const bulkChain = (ctx: Ctx, i: number) => {
  const rows = [];
  for (let r = 0; r < BULK_ROWS; r++) rows.push(bulkRow(i, r));
  return db(ctx).insertInto(EVENTS).values(rows);
};

const SHAPE_DECLARATION = () =>
  collection("pf_shape", "base", {
    id: f.text({ required: true }),
    f01: f.text({ required: true }),
    f02: f.text(),
    f03: f.number(),
    f04: f.number(),
    f05: f.bool(),
    f06: f.bool(),
    f07: f.select(["a", "b", "c"]),
    f08: f.select(["a", "b", "c"], { multi: true }),
    f09: f.relation("pf_owners"),
    f10: f.relation("pf_items", { multi: true }),
    f11: f.json(),
    f12: f.url(),
    f13: f.email(),
    f14: f.date(),
    f15: f.editor(),
    f16: f.text(),
    f17: f.number(),
    f18: f.text(),
    created: f.autodate(),
    updated: f.autodate(),
  });

const fixtures: Fixtures = {
  noop,
  pk: { run: (ctx) => pkChain(ctx, FIXED_ITEM).fetchFirst() },
  "pk-vary": { run: (ctx, i) => pkChain(ctx, itemId(itemNumber(ctx.scale, i))).fetchFirst() },
  "shape-vary": {
    run: (ctx, i) => {
      const id = itemId(itemNumber(ctx.scale, i));
      switch (i % 4) {
        case 0:
          return db(ctx).select(ITEMS.id, ITEMS.title).from(ITEMS).where(ITEMS.id.eq(id)).fetchFirst();
        case 1:
          return db(ctx).select(ITEMS.id, ITEMS.score).from(ITEMS).where(ITEMS.id.eq(id)).fetchFirst();
        case 2:
          return db(ctx)
            .select(ITEMS.id, ITEMS.title, ITEMS.score)
            .from(ITEMS)
            .where(ITEMS.code.eq(`C${("0000000" + itemNumber(ctx.scale, i)).slice(-7)}`))
            .fetchFirst();
        default:
          return db(ctx).select(ITEMS.id, ITEMS.views).from(ITEMS).where(ITEMS.id.eq(id).and(ITEMS.active.eq(true))).fetchFirst();
      }
    },
  },
  "in-1": inFixture(1),
  "in-2": inFixture(2),
  "in-20": inFixture(20),
  "in-100": inFixture(100),
  "rows-1-narrow": { run: (ctx, i) => narrowRows(ctx, 1, i).fetch() },
  "rows-10-narrow": { run: (ctx, i) => narrowRows(ctx, 10, i).fetch() },
  "rows-100-narrow": { run: (ctx, i) => narrowRows(ctx, 100, i).fetch() },
  "rows-1-wide": { run: (ctx, i) => wideRows(ctx, 1, i).fetch() },
  "rows-10-wide": { run: (ctx, i) => wideRows(ctx, 10, i).fetch() },
  "rows-100-wide": { run: (ctx, i) => wideRows(ctx, 100, i).fetch() },
  nullable: {
    run: (ctx, i) => db(ctx).select(ITEMS.id, ITEMS.payload).from(ITEMS).where(ITEMS.id.in(mixedItemIds(i))).orderBy(ITEMS.id.asc()).fetch(),
  },
  "left-join": {
    run: (ctx, i) =>
      db(ctx)
        .select(ITEMS.id, ITEMS.title, OWNERS.name)
        .from(ITEMS)
        .leftJoin(OWNERS)
        .on(OWNERS.id.eq(ITEMS.owner))
        .where(ITEMS.id.in(mixedItemIds(i)))
        .orderBy(ITEMS.id.asc())
        .fetch(),
  },
  aggregate: {
    run: (ctx, i) =>
      db(ctx)
        .select(EVENTS.kind, count().as("n"), sum(EVENTS.amount).as("total"), max(EVENTS.amount).as("top"))
        .from(EVENTS)
        .where(EVENTS.item.eq(itemId(itemNumber(ctx.scale, i))))
        .groupBy(EVENTS.kind)
        .orderBy(EVENTS.kind.asc())
        .fetch(),
  },
  "raw-condition": {
    run: (ctx, i) =>
      db(ctx)
        .select(ITEMS.id, ITEMS.title)
        .from(ITEMS)
        .where(sql`${ITEMS.title} GLOB ${rawPattern(i)}`)
        .orderBy(ITEMS.id.asc())
        .limit(20)
        .fetch(),
  },
  keyset: {
    run: (ctx, i) => {
      const order = [ITEMS.score.desc(), ITEMS.id.asc()] as const;
      return db(ctx).select(ITEMS.id, ITEMS.score).from(ITEMS).where(keyset(order, keysetCursor(ctx.scale, i))).orderBy(...order).limit(20).fetch();
    },
  },
  "partial-index": {
    run: (ctx) => db(ctx).select(ITEMS.id, ITEMS.score).from(ITEMS).where(sql`${ITEMS.payload} IS NOT NULL`).orderBy(ITEMS.score.desc()).limit(10).fetch(),
  },
  insert: { run: (ctx, i) => insertChain(ctx, i).execute(), reset: resets.insertedEvents },
  update: {
    run: (ctx, i) => db(ctx).update(ITEMS).set({ note: `u${i}` }).where(ITEMS.id.eq(itemId(itemNumber(ctx.scale, i)))).execute(),
    reset: resets.itemNotes,
  },
  delete: {
    prepare: resets.prepareDeletes,
    run: (ctx, i) => db(ctx).deleteFrom(EVENTS).where(EVENTS.id.eq(deletedEventId(i))).execute(),
    reset: resets.deletedEvents,
  },
  "bulk-insert-json": {
    run: (ctx, i) => {
      const rows = [];
      for (let r = 0; r < BULK_ROWS; r++) {
        const n = i * BULK_ROWS + r;
        rows.push({ id: bulkEventId(n), item: itemId(1 + (n % 100)), kind: "like" as const, amount: r, data: JSON.stringify({ n, tags: ["a", "b"] }), created: EVENT_TIME, updated: EVENT_TIME });
      }
      db(ctx).insertInto(EVENTS).values(rows).execute();
    },
    reset: resets.bulkEvents,
  },
  "bulk-insert-bind": { run: (ctx, i) => bulkChain(ctx, i).execute(), reset: resets.bulkEvents, verify: writtenBulkRows },
  transaction: {
    run: (ctx, i) =>
      (app(ctx) as unknown as TransactionalApp).runInTransaction((txApp) => {
        const tx = openDbx(txApp, ctx.dbx);
        tx.insertInto(EVENTS)
          .values({ id: txEventId(i), item: itemId(itemNumber(ctx.scale, i)), kind: "share", amount: 1, data: '{"tx":1}', created: EVENT_TIME, updated: EVENT_TIME })
          .execute();
        tx.update(ITEMS).set({ note: "tx" }).where(ITEMS.id.eq(itemId(itemNumber(ctx.scale, i)))).execute();
      }),
    reset: (ctx, from, to) => {
      resets.txEvents(ctx, from, to);
      resets.itemNotes(ctx, from, to);
    },
  },
  "record-create": {
    run: (ctx, i) => createRecords(app(ctx)).create(OWNERS, { id: createdOwnerId(i), name: `created ${i}`, tier: i % 5 }),
    reset: resets.createdOwners,
  },
  "record-update": {
    run: (ctx, i) => createRecords(app(ctx)).update(OWNERS, ownerId(ownerNumber(ctx.scale, i)), { name: `renamed ${i}` }),
    reset: resets.renamedOwners,
  },
  detail: {
    run: (ctx, i) =>
      db(ctx)
        .select(ITEMS.id, ITEMS.title, ITEMS.body, ITEMS.score, ITEMS.status, ITEMS.starts, ITEMS.tags, OWNERS.name.as("ownerName"))
        .from(ITEMS)
        .innerJoin(OWNERS)
        .on(OWNERS.id.eq(ITEMS.owner))
        .where(ITEMS.id.eq(itemId(itemNumber(ctx.scale, i))))
        .fetchFirst(),
  },
  "views-2": views(2),
  "views-20": views(20),
  "views-100": views(100),
  verify: {
    run: (ctx, i) => {
      const dbx = db(ctx);
      const token = dbx
        .select(TOKENS.id, TOKENS.owner, TOKENS.used, TOKENS.expires)
        .from(TOKENS)
        .where(TOKENS.token.eq(tokenValue(tokenNumber(ctx.scale, i))).and(TOKENS.used.eq(false)))
        .fetchFirst();
      if (token === null) return null;
      const owner = dbx.select(OWNERS.id, OWNERS.name, OWNERS.tier).from(OWNERS).where(OWNERS.id.eq(token.owner)).fetchFirst();
      return { token, owner };
    },
  },
  "asset-patch": {
    run: (ctx, i) => {
      const dbx = db(ctx);
      const id = itemId(itemNumber(ctx.scale, i));
      const before = dbx.select(ITEMS.id, ITEMS.title, ITEMS.score, ITEMS.views).from(ITEMS).where(ITEMS.id.eq(id)).fetchFirst();
      dbx.update(ITEMS).set({ title: `patched ${i}`, weight: i }).where(ITEMS.id.eq(id)).execute();
      return before;
    },
    reset: resets.patchedItems,
  },
  claim: {
    run: (ctx, i) => {
      const dbx = db(ctx);
      const token = tokenValue(tokenNumber(ctx.scale, i));
      dbx.update(TOKENS).set({ used: true, claimed_by: `c${i}` }).where(TOKENS.token.eq(token).and(TOKENS.used.eq(false))).execute();
      return dbx.select(TOKENS.id, TOKENS.used, TOKENS.claimed_by).from(TOKENS).where(TOKENS.token.eq(token)).fetchFirst();
    },
    reset: resets.claimedTokens,
  },
  "schema-declare": { run: () => SHAPE_DECLARATION() },

  // Stage cells: each stops after one stage of a representative fixture and adds no query.
  "adapter-dbx": { run: (ctx) => db(ctx) },
  "adapter-records": { run: (ctx) => createRecords(app(ctx)) },
  "pk~chain": { run: (ctx) => pkChain(ctx, FIXED_ITEM) },
  "pk~compile": { run: (ctx) => pkChain(ctx, FIXED_ITEM).query.compile() },
  "pk~prebuilt": { prepare: (ctx) => pkChain(ctx, FIXED_ITEM), run: (_ctx, _i, chain) => (chain as ReturnType<typeof pkChain>).fetchFirst() },
  "rows-100-wide~chain": { run: (ctx, i) => wideRows(ctx, 100, i) },
  "rows-100-wide~compile": { run: (ctx, i) => wideRows(ctx, 100, i).query.compile() },
  "rows-100-wide~prebuilt": { prepare: (ctx) => wideRows(ctx, 100, 0), run: (_ctx, _i, chain) => (chain as ReturnType<typeof wideRows>).fetch() },
  ...viewsStages("views-2", 2, viewsChains),
  ...viewsStages("views-20", 20, viewsChains),
  ...viewsStages("views-100", 100, viewsChains),
  "views-2~ids": { run: (ctx, i) => itemIds(ctx.scale, 2, i) },
  "views-20~ids": { run: (ctx, i) => itemIds(ctx.scale, 20, i) },
  "views-100~ids": { run: (ctx, i) => itemIds(ctx.scale, 100, i) },
  "views-100~in": {
    run: (ctx, i) => {
      const ids = itemIds(ctx.scale, 100, i);
      return [ITEMS.id.in(ids), EVENTS.item.in(ids)];
    },
  },
  "bulk-insert-bind~rows": {
    run: (_ctx, i) => {
      const rows = [];
      for (let r = 0; r < BULK_ROWS; r++) rows.push(bulkRow(i, r));
      return rows;
    },
  },
  "bulk-insert-bind~chain": { run: (ctx, i) => bulkChain(ctx, i) },
  "bulk-insert-bind~compile": { run: (ctx, i) => bulkChain(ctx, i).compile() },
  "insert~chain": { run: (ctx, i) => insertChain(ctx, i) },
  "insert~compile": { run: (ctx, i) => insertChain(ctx, i).compile() },
  "insert~prebuilt": {
    prepare: (ctx, from, to) => {
      const chains = [];
      for (let i = from; i < to; i++) chains.push(insertChain(ctx, i));
      return { from, chains };
    },
    run: (_ctx, i, state) => {
      const prebuilt = state as { from: number; chains: ReturnType<typeof insertChain>[] };
      prebuilt.chains[i - prebuilt.from]?.execute();
    },
    reset: resets.insertedEvents,
  },
};

export { EVENTS, ITEMS, OWNERS, app, db, fixtures, viewsChains, viewsStages, type ViewsChains };
