// pb-query side of the Record write modes and the Record API reads. Bundled only through pb-query-next.ts.
import { compileRecordQuery } from "pb-query/compiler/record";
import { createRecordSql, createRecords, type JsvmDbx, type JsvmRecordSqlApp, type JsvmWritableRecord, type JsvmWriteOptions } from "pb-query/jsvm";
import { ITEMS, OWNERS, app } from "./pb-query.js";
import {
  createdItemId,
  createdOwnerId,
  itemId,
  itemNumber,
  ownerId,
  ownerNumber,
  recordResets,
  wideItem,
  widePatch,
  writtenRecord,
  type Ctx,
  type Fixture,
  type Fixtures,
} from "./shared.js";

type Records = ReturnType<typeof createRecords>;
type Mode = NonNullable<JsvmWriteOptions["returning"]>;

interface LoadingApp {
  findRecordById(collection: string, id: string): JsvmWritableRecord;
}

/** A source without the returning option ignores the argument and would run the plain path, so its native and none cells are left out. */
function supportsReturning(): boolean {
  try {
    createRecords({} as never).update(OWNERS, "x", {}, { returning: "unsupported" as never });
  } catch (error) {
    return String((error as Error).message).includes("returning");
  }
  return false;
}

const schemas = {
  narrow: {
    collection: "pf_owners",
    suffix: "",
    create: (records: Records, i: number, options: JsvmWriteOptions) => records.create(OWNERS, { id: createdOwnerId(i), name: `created ${i}`, tier: i % 5 }, options),
    update: (records: Records, target: string | JsvmWritableRecord, i: number, options: JsvmWriteOptions) => records.update(OWNERS, target, { name: `renamed ${i}` }, options),
    existingId: (ctx: Ctx, i: number) => ownerId(ownerNumber(ctx.scale, i)),
    createdId: createdOwnerId,
  },
  wide: {
    collection: "pf_items",
    suffix: "-wide",
    create: (records: Records, i: number, options: JsvmWriteOptions) => records.create(ITEMS, wideItem(i), options),
    update: (records: Records, target: string | JsvmWritableRecord, i: number, options: JsvmWriteOptions) => records.update(ITEMS, target, widePatch(i), options),
    existingId: (ctx: Ctx, i: number) => itemId(itemNumber(ctx.scale, i)),
    createdId: createdItemId,
  },
};

const fixtures: Fixtures = {};
const modes: Mode[] = supportsReturning() ? ["plain", "native", "none"] : ["plain"];
for (const schema of [schemas.narrow, schemas.wide]) {
  const { collection, existingId, createdId } = schema;
  const resets = recordResets[schema.suffix === "" ? "narrow" : "wide"];
  const loadedAt = (ctx: Ctx, i: number) => (app(ctx) as unknown as LoadingApp).findRecordById(collection, existingId(ctx, i));
  const existing = { reset: resets.updated, verify: (ctx: Ctx, i: number) => writtenRecord(ctx, collection, existingId(ctx, i)) };
  for (const returning of modes) {
    const options = { returning };
    const name = (operation: string) => `record-${operation}${schema.suffix}${returning === "plain" ? "" : `-${returning}`}`;
    const operations: Record<string, Fixture> = {
      create: {
        run: (ctx, i) => schema.create(createRecords(app(ctx)), i, options),
        reset: resets.created,
        verify: (ctx, i) => writtenRecord(ctx, collection, createdId(i)),
      },
      update: { run: (ctx, i) => schema.update(createRecords(app(ctx)), existingId(ctx, i), i, options), ...existing },
      save: {
        prepare: (ctx, from, to) => {
          const loaded: JsvmWritableRecord[] = [];
          for (let i = from; i < to; i++) loaded.push(loadedAt(ctx, i));
          return { from, loaded };
        },
        run: (ctx, i, state) => {
          const { from, loaded } = state as { from: number; loaded: JsvmWritableRecord[] };
          return schema.update(createRecords(app(ctx)), loaded[i - from] as JsvmWritableRecord, i, options);
        },
        ...existing,
      },
      tx: {
        run: (ctx, i) => {
          let saved: unknown;
          app(ctx).runInTransaction((txApp) => {
            saved = schema.update(createRecords(txApp), existingId(ctx, i), i, options);
          });
          return saved;
        },
        ...existing,
      },
    };
    for (const [operation, fixture] of Object.entries(operations)) fixtures[name(operation)] = fixture;
  }
}

const ownerChain = (ctx: Ctx, i: number) => createRecords(app(ctx)).from(OWNERS).where(OWNERS.id.eq(ownerId(ownerNumber(ctx.scale, i))));
const itemChain = (ctx: Ctx, i: number) => createRecords(app(ctx)).from(ITEMS).where(ITEMS.id.eq(itemId(itemNumber(ctx.scale, i))));
const ownersChain = (ctx: Ctx) => createRecords(app(ctx)).from(OWNERS).orderBy(OWNERS.id.asc());
const itemsChain = (ctx: Ctx, i: number) =>
  createRecords(app(ctx))
    .from(ITEMS)
    .where(ITEMS.id.gte(itemId((itemNumber(ctx.scale, i) % 500) + 1)))
    .orderBy(ITEMS.id.asc());
const nativeChain = (ctx: Ctx, i: number) =>
  createRecordSql(ctx.app as JsvmRecordSqlApp, ctx.dbx as JsvmDbx)
    .from(OWNERS)
    .where(OWNERS.id.eq(ownerId(ownerNumber(ctx.scale, i))));

Object.assign(fixtures, {
  "record-find-1": { run: (ctx, i) => ownerChain(ctx, i).fetchFirst() },
  "record-find-1-wide": { run: (ctx, i) => itemChain(ctx, i).fetchFirst() },
  "record-find-100": { run: (ctx) => ownersChain(ctx).fetchPage(1, 100).items },
  "record-find-100-wide": { run: (ctx, i) => itemsChain(ctx, i).fetchPage(1, 100).items },
  "record-find-100-select": {
    run: (ctx, i) =>
      createRecords(app(ctx))
        .select(ITEMS.id, ITEMS.title, ITEMS.score)
        .from(ITEMS)
        .where(ITEMS.id.gte(itemId((itemNumber(ctx.scale, i) % 500) + 1)))
        .orderBy(ITEMS.id.asc())
        .fetchPage(1, 100).items,
  },
  "record-sql-1": { run: (ctx, i) => nativeChain(ctx, i).fetchFirst() },
  "record-find-1~chain": { run: (ctx, i) => ownerChain(ctx, i) },
  "record-find-1~compile": { run: (ctx, i) => compileRecordQuery(ownerChain(ctx, i).query as never) },
  "record-find-1~prebuilt": { prepare: (ctx) => ownerChain(ctx, 0), run: (_ctx, _i, chain) => (chain as ReturnType<typeof ownerChain>).fetchFirst() },
  "record-find-100-wide~chain": { run: (ctx, i) => itemsChain(ctx, i) },
  "record-find-100-wide~compile": { run: (ctx, i) => compileRecordQuery(itemsChain(ctx, i).query as never) },
  "record-find-100-wide~prebuilt": { prepare: (ctx) => itemsChain(ctx, 0), run: (_ctx, _i, chain) => (chain as ReturnType<typeof itemsChain>).fetchPage(1, 100).items },
  "record-sql-1~chain": { run: (ctx, i) => nativeChain(ctx, i) },
  "record-sql-1~prebuilt": { prepare: (ctx) => nativeChain(ctx, 0), run: (_ctx, _i, chain) => (chain as ReturnType<typeof nativeChain>).fetchFirst() },
} satisfies Fixtures);

export { fixtures as recordModeFixtures };
