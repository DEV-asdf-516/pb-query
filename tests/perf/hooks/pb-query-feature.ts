// pb-query fixtures of the feature_006 comparisons: per-request Context cost, the synthetic consumer-porting paths and the
// createRecordSql signature. Only sources whose pb-query/jsvm exports prepareDbxExp and createContext bundle this entry; it
// keeps every prepared fixture. Each new id runs the statements of an existing fixture (pk-vary, record-find-1, record-update,
// detail, record-tx, record-sql-1), so hooks/vanilla-feature.ts reuses the vanilla versions of those for the equivalence check.
import { createContext, createRecordSql, type JsvmApp, type JsvmContext, type JsvmRecordSqlApp } from "pb-query/jsvm";
import { ITEMS, OWNERS, app } from "./pb-query.js";
import { fixtures as prepared } from "./pb-query-prepared.js";
import { itemId, itemNumber, ownerId, ownerNumber, type Ctx, type Fixture, type Fixtures } from "./shared.js";

/** True when the source's createRecordSql takes (app, options?) and reads $dbx itself (API-01); set by the harness from the source text. */
declare const RECORD_SQL_OPTIONAL_DBX: boolean;

const op = (id: string) => prepared[id] as Fixture;
const ownerOf = (ctx: Ctx, i: number) => ownerId(ownerNumber(ctx.scale, i));
const itemOf = (ctx: Ctx, i: number) => itemId(itemNumber(ctx.scale, i));

/** Two repository reads, each creating its adapter from ctx.app: the record-find-1 and pk-vary fixtures themselves. */
const readsPerCall = (ctx: Ctx, i: number) => [op("record-find-1").run(ctx, i, undefined), op("pk-vary").run(ctx, i, undefined)];

/** The same two reads through one Context of the request. */
const readsReused = (context: JsvmContext, ctx: Ctx, i: number) => [
  context.records.from(OWNERS).where(OWNERS.id.eq(ownerOf(ctx, i))).fetchFirst(),
  context.db.select(ITEMS.id, ITEMS.code, ITEMS.title, ITEMS.score).from(ITEMS).where(ITEMS.id.eq(itemOf(ctx, i))).fetchFirst(),
];

const rename = (context: JsvmContext, ctx: Ctx, i: number) => context.records.update(OWNERS, ownerOf(ctx, i), { name: `renamed ${i}` });

/** Runs body in runInTransaction with the callback's txApp and returns its value. */
function inTransaction<T>(ctx: Ctx, body: (txApp: JsvmApp) => T): T {
  let result: T | undefined;
  app(ctx).runInTransaction((txApp) => {
    result = body(txApp);
  });
  return result as T;
}

const fixtures: Fixtures = {
  ...prepared,
  "context-single-adapter": op("record-find-1"),
  "context-single-context": { run: (ctx, i) => createContext(app(ctx)).records.from(OWNERS).where(OWNERS.id.eq(ownerOf(ctx, i))).fetchFirst() },
  "context-repos-per-call": { run: readsPerCall },
  "context-repos-reused": { run: (ctx, i) => readsReused(createContext(app(ctx)), ctx, i) },
  "context-tx-per-call": {
    ...op("record-update"),
    run: (ctx, i) =>
      inTransaction(ctx, (txApp) => {
        const tx = { ...ctx, app: txApp };
        return [...readsPerCall(tx, i), op("record-update").run(tx, i, undefined)];
      }),
  },
  "context-tx-reused": {
    ...op("record-update"),
    run: (ctx, i) =>
      inTransaction(ctx, (txApp) => {
        const context = createContext(txApp);
        return [...readsReused(context, ctx, i), rename(context, ctx, i)];
      }),
  },
  // Synthetic porting: "before" is the pre-port call shape (an adapter created inside each call), the other the service
  // passing one Context to the repository.
  "port-detail-before": op("detail"),
  "port-detail": {
    run: (ctx, i) =>
      createContext(app(ctx))
        .db.select(ITEMS.id, ITEMS.title, ITEMS.body, ITEMS.score, ITEMS.status, ITEMS.starts, ITEMS.tags, OWNERS.name.as("ownerName"))
        .from(ITEMS)
        .innerJoin(OWNERS)
        .on(OWNERS.id.eq(ITEMS.owner))
        .where(ITEMS.id.eq(itemOf(ctx, i)))
        .fetchFirst(),
  },
  "port-rename-tx-before": op("record-tx"),
  "port-rename-tx": { ...op("record-tx"), run: (ctx, i) => inTransaction(ctx, (txApp) => rename(createContext(txApp), ctx, i)) },
  ...(RECORD_SQL_OPTIONAL_DBX
    ? {
        "record-sql-1-global": {
          run: (ctx, i) =>
            createRecordSql(ctx.app as JsvmRecordSqlApp)
              .from(OWNERS)
              .where(OWNERS.id.eq(ownerOf(ctx, i)))
              .fetchFirst(),
        },
      }
    : {}),
};

export { fixtures };
