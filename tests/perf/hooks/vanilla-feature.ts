// Entry of both vanilla bundles: every hand-written fixture of vanilla.ts plus the feature_006 ids. Each new id is the same work
// as an existing vanilla fixture (the Context and porting paths change how pb-query is called, not the statements), so they
// reuse those fixtures; the transaction paths run them with the callback's txApp. VANILLA_PLAIN is set by the harness.
import { createVanilla } from "./vanilla.js";
import type { Ctx, Fixture, Fixtures } from "./shared.js";

declare const VANILLA_PLAIN: boolean;

interface TransactionApp {
  runInTransaction(fn: (txApp: unknown) => void): void;
}

const base = createVanilla(VANILLA_PLAIN);
const op = (id: string) => base[id] as Fixture;

/** The two repository reads of the Context comparison: an owner Record by id and an item row by id. */
const repositoryReads = (ctx: Ctx, i: number) => [op("record-find-1").run(ctx, i, undefined), op("pk-vary").run(ctx, i, undefined)];

const inTransaction: Fixture = {
  ...op("record-update"),
  run: (ctx, i) => {
    let result: unknown;
    (ctx.app as TransactionApp).runInTransaction((txApp) => {
      const tx = { ...ctx, app: txApp };
      result = [...repositoryReads(tx, i), op("record-update").run(tx, i, undefined)];
    });
    return result;
  },
};

export const fixtures: Fixtures = {
  ...base,
  "context-single-adapter": op("record-find-1"),
  "context-single-context": op("record-find-1"),
  "context-repos-per-call": { run: repositoryReads },
  "context-repos-reused": { run: repositoryReads },
  "context-tx-per-call": inTransaction,
  "context-tx-reused": inTransaction,
  "port-detail-before": op("detail"),
  "port-detail": op("detail"),
  "port-rename-tx-before": op("record-tx"),
  "port-rename-tx": op("record-tx"),
  "record-sql-1-global": op("record-sql-1"),
};
