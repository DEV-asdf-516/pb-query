/** Data layout and write resets shared by the vanilla and pb-query hook bundles (each bundle gets its own copy). */

export interface Scale {
  items: number;
  owners: number;
  eventsPerItem: number;
  tokens: number;
}

export interface RawDb {
  newQuery(sql: string): { bind(params: Record<string, unknown>): { execute(): unknown; all(rows: unknown): void }; execute(): unknown };
}

export interface Ctx {
  // The JSVM app and $dbx; each bundle narrows them to the interfaces it uses.
  app: unknown;
  dbx: unknown;
  scale: Scale;
}

export interface Fixture {
  /** Runs before a batch of operations [from, to); its cost is not timed. */
  prepare?(ctx: Ctx, from: number, to: number): unknown;
  run(ctx: Ctx, i: number, state: unknown): unknown;
  /** Restores the seeded state after each operation (called with [i, i + 1)); it runs outside the timed interval. */
  reset?(ctx: Ctx, from: number, to: number): void;
  /** Reads back what operation i wrote, in the deterministic check only; compared between variants as part of the result. */
  verify?(ctx: Ctx, i: number): unknown;
}

export type Fixtures = Record<string, Fixture>;


const pad = (n: number) => ("00000000000000" + n).slice(-14);

export const itemId = (n: number) => `i${pad(n)}`;
export const ownerId = (n: number) => `o${pad(n)}`;
export const tokenValue = (n: number) => `tok${pad(n)}`;
export const insertedEventId = (i: number) => `n${pad(i)}`;
export const bulkEventId = (i: number) => `b${pad(i)}`;
export const deletedEventId = (i: number) => `d${pad(i)}`;
export const txEventId = (i: number) => `x${pad(i)}`;
export const createdOwnerId = (i: number) => `r${pad(i)}`;

export const FIXED_ITEM = itemId(42);
export const BULK_ROWS = 20;
export const EVENT_TIME = "2026-01-01 00:00:00.000Z";

/** Item number for operation i; 7919 is prime so consecutive operations spread over the table. */
export const itemNumber = (scale: Scale, i: number) => 1 + ((i * 7919) % scale.items);
export const ownerNumber = (scale: Scale, i: number) => 1 + ((i * 131) % scale.owners);
export const tokenNumber = (scale: Scale, i: number) => 1 + ((i * 7919) % scale.tokens);

/** count distinct item ids for operation i (101 is coprime with every scale's item count). */
export function itemIds(scale: Scale, count: number, i: number): string[] {
  const ids: string[] = [];
  for (let j = 0; j < count; j++) ids.push(itemId(1 + ((i * 7919 + j * 101) % scale.items)));
  return ids;
}

/** Row r of bulk operation i: the same seven columns and values for every bulk control fixture. */
export function bulkRow(i: number, r: number) {
  const n = i * BULK_ROWS + r;
  return { id: bulkEventId(n), item: itemId(1 + (n % 100)), kind: "like" as const, amount: r, data: JSON.stringify({ n, tags: ["a", "b"] }), created: EVENT_TIME, updated: EVENT_TIME };
}

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;

/** The rows bulk operation i wrote, as one JSON text per row (created/updated included). */
export function writtenBulkRows(ctx: Ctx, i: number): string[] {
  const rows = arrayOf(new DynamicModel({ line: "" }));
  (ctx.app as { db(): RawDb })
    .db()
    .newQuery("SELECT json_array(id, item, kind, amount, typeof(amount), data, created, updated) AS line FROM pf_events WHERE id >= {:low} AND id < {:high} ORDER BY id")
    .bind({ low: bulkEventId(i * BULK_ROWS), high: bulkEventId((i + 1) * BULK_ROWS) })
    .all(rows);
  const lines: string[] = [];
  for (let r = 0; r < rows.length; r++) lines.push(String((rows[r] as { line: string }).line));
  return lines;
}

/** Ten ids that include items with a payload (every tenth item) and items without an owner (every 25th). */
export function mixedItemIds(i: number): string[] {
  const base = (i % 50) * 10;
  const ids: string[] = [];
  for (let j = 1; j <= 10; j++) ids.push(itemId(base + j * 5));
  return ids;
}

export const keysetCursor = (scale: Scale, i: number) => ({ score: (i * 13) % 100, id: itemId(itemNumber(scale, i)) });

export const rawPattern = (i: number) => `Item ${1 + (i % 9)}*`;

function exec(ctx: Ctx, sql: string, params: Record<string, unknown> = {}): void {
  (ctx.app as { db(): RawDb }).db().newQuery(sql).bind(params).execute();
}

/**
 * Write resets used by both bundles, so equal state is restored whichever variant wrote. Each reset is called with the
 * operations [from, to) just run and touches only the rows those operations wrote, so its cost does not grow with the table.
 */
const rangeDelete = (ctx: Ctx, table: string, low: string, high: string) =>
  exec(ctx, `DELETE FROM ${table} WHERE id >= {:low} AND id < {:high}`, { low, high });

export const resets = {
  insertedEvents: (ctx: Ctx, from: number, to: number) => rangeDelete(ctx, "pf_events", insertedEventId(from), insertedEventId(to)),
  bulkEvents: (ctx: Ctx, from: number, to: number) => rangeDelete(ctx, "pf_events", bulkEventId(from * BULK_ROWS), bulkEventId(to * BULK_ROWS)),
  // Only the rows of operations [from, to): prepareDeletes inserted the rest of the batch for later operations to delete.
  deletedEvents: (ctx: Ctx, from: number, to: number) => rangeDelete(ctx, "pf_events", deletedEventId(from), deletedEventId(to)),
  txEvents: (ctx: Ctx, from: number, to: number) => rangeDelete(ctx, "pf_events", txEventId(from), txEventId(to)),
  /** The single item operation i writes (update, transaction). */
  itemNotes: (ctx: Ctx, from: number, to: number) => {
    for (let i = from; i < to; i++) exec(ctx, "UPDATE pf_items SET note = '' WHERE id = {:id}", { id: itemId(itemNumber(ctx.scale, i)) });
  },
  /** The BULK_ROWS items operation i writes (json-rows-update). */
  bulkItemNotes: (ctx: Ctx, from: number, to: number) => {
    for (let i = from; i < to; i++) {
      exec(ctx, "UPDATE pf_items SET note = '' WHERE id IN (SELECT value FROM json_each({:ids}))", { ids: JSON.stringify(itemIds(ctx.scale, BULK_ROWS, i)) });
    }
  },
  patchedItems: (ctx: Ctx, from: number, to: number) => {
    for (let i = from; i < to; i++) {
      exec(
        ctx,
        "UPDATE pf_items SET title = printf('Item %d', CAST(substr(id, 2) AS INTEGER)), weight = CAST(substr(id, 2) AS INTEGER) * 0.5 WHERE id = {:id}",
        { id: itemId(itemNumber(ctx.scale, i)) },
      );
    }
  },
  claimedTokens: (ctx: Ctx, from: number, to: number) => {
    for (let i = from; i < to; i++) exec(ctx, "UPDATE pf_tokens SET used = FALSE, claimed_by = '' WHERE token = {:token}", { token: tokenValue(tokenNumber(ctx.scale, i)) });
  },
  createdOwners: (ctx: Ctx, from: number, to: number) => rangeDelete(ctx, "pf_owners", createdOwnerId(from), createdOwnerId(to)),
  renamedOwners: (ctx: Ctx, from: number, to: number) => {
    for (let i = from; i < to; i++) {
      exec(ctx, "UPDATE pf_owners SET name = printf('Owner %d', CAST(substr(id, 2) AS INTEGER)) WHERE id = {:id}", { id: ownerId(ownerNumber(ctx.scale, i)) });
    }
  },
  prepareDeletes: (ctx: Ctx, from: number, to: number) => {
    for (let i = from; i < to; i++) {
      exec(ctx, "INSERT INTO pf_events (id, item, kind, amount, data, created, updated) VALUES ({:id}, {:item}, 'like', 1, NULL, {:t}, {:t})", {
        id: deletedEventId(i),
        item: itemId(1 + (i % 100)),
        t: EVENT_TIME,
      });
    }
  },
};

/** The timer/loop floor every module carries so instrumentation cost is measured with the same protocol. */
export const noop: Fixture = { run: () => null };
