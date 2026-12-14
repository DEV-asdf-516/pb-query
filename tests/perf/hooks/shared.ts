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
export const createdItemId = (i: number) => `w${pad(i)}`;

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

/** sx-* fixtures: handle n as seeded by 1800000100_perf_sqlite_syntax.js. */
export const handleId = (n: number) => `h${pad(n)}`;
export const handleName = (n: number) => `${["User", "user", "Name"][n % 3]}${n}`;

/** Collated equality: handle n written in upper case, and the id of another handle to exclude. */
export const sxHandleEq = (scale: Scale, i: number) => ({ handle: handleName(ownerNumber(scale, i)).toUpperCase(), exclude: handleId(ownerNumber(scale, i + 1)) });
/** Collated IN: 8 handles written in lower case. */
export const sxHandles = (scale: Scale, i: number) => Array.from({ length: 8 }, (_, k) => handleName(ownerNumber(scale, i + k)).toLowerCase());
/** Collated range over user<d>... and a GLOB of exactly two digits after "ser". */
export const sxHandleRange = (i: number) => ({ low: `USER${1 + (i % 9)}`, high: `USER${1 + (i % 9)}~`, pattern: "?ser[0-9][0-9]" });
/** FTS5 trigram phrase query for the titles "<word> Song <n>...". */
export const sxFtsQuery = (i: number) => `"Song ${10 + (i % 90)}"`;
export const sxKind = (i: number) => ["a", "b", "c"][i % 3] as "a" | "b" | "c";
/** NOCASE prefix range of one title word and song number. */
export const sxTitleRange = (i: number) => {
  const low = `${["ALPHA", "Beta", "gamma", "DELTA"][i % 4]} song ${1 + (i % 9)}`;
  return { low, high: `${low}~` };
};
export const sxLevels = (i: number) => ({ lanes: 4, low: 1 + (i % 10), high: 4 + (i % 10) });
/** sx-search-prefix: a title prefix of at most two characters, matched with LIKE. */
export const sxPrefix = (i: number) => ["Al", "be", "Ga", "de"][i % 4] as string;
/** sx-search-prefix/contains: the (released, id) keyset cursor of a page after the first. */
export const sxCursor = (scale: Scale, i: number) => ({ released: `2026-01-${20 + (i % 8)} 00:00:00.000Z`, id: `s${pad(itemNumber(scale, i))}` });
/** sx-search-prefix/contains: one page of 20 rows plus the row that tells whether there is a next page. */
export const SX_PAGE = 21;
/** sx-search-contains: a trigram phrase of one song-number digit, so every page has rows to compare. */
export const sxContainsQuery = (i: number) => `"Song ${1 + (i % 9)}"`;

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

/** A full pf_items record: JSON, a multi-value select, a relation and a date next to the plain fields. */
export const wideItem = (i: number) => ({
  id: createdItemId(i),
  code: `W${pad(i)}`,
  title: `created ${i}`,
  body: `Body of created ${i}`,
  score: i % 100,
  rank: i % 50,
  active: true,
  status: "live" as const,
  tags: ["a", "c"] as ("a" | "c")[],
  owner: ownerId(1 + (i % 100)),
  payload: { n: i, label: `p${i}`, parts: [1, 2, 3] },
  link: `https://example.test/${i}`,
  contact: `item${i}@example.test`,
  starts: EVENT_TIME,
  note: "n",
  views: i % 7,
  weight: 0.5,
  flag: true,
  category: "cat1",
});

export const widePatch = (i: number) => ({ title: `renamed ${i}`, tags: ["a", "c"] as ("a" | "c")[], payload: { n: i, parts: [1, 2, 3] } });

/** Resets of the Record write fixtures: the seeded values of the migration for the columns an operation changes. */
export const recordResets = {
  narrow: { created: resets.createdOwners, updated: resets.renamedOwners },
  wide: {
    created: (ctx: Ctx, from: number, to: number) => rangeDelete(ctx, "pf_items", createdItemId(from), createdItemId(to)),
    updated: (ctx: Ctx, from: number, to: number) => {
      for (let i = from; i < to; i++) {
        exec(
          ctx,
          `UPDATE pf_items SET title = printf('Item %d', CAST(substr(id, 2) AS INTEGER)),
             tags = CASE CAST(substr(id, 2) AS INTEGER) % 2 WHEN 0 THEN '["a"]' ELSE '["b","c"]' END,
             payload = CASE WHEN CAST(substr(id, 2) AS INTEGER) % 10 = 0
               THEN json_object('n', CAST(substr(id, 2) AS INTEGER), 'label', printf('p%d', CAST(substr(id, 2) AS INTEGER))) ELSE NULL END
           WHERE id = {:id}`,
          { id: itemId(itemNumber(ctx.scale, i)) },
        );
      }
    },
  },
};

const STORED = {
  pf_owners: "id, name, tier",
  pf_items: "id, code, title, body, score, rank, active, status, tags, owner, payload, link, contact, starts, note, views, weight, flag, category",
};

/** The stored row of one record without its autodate columns, as one JSON text. */
export function writtenRecord(ctx: Ctx, table: string, id: string): string {
  const rows = arrayOf(new DynamicModel({ line: "" }));
  (ctx.app as { db(): RawDb })
    .db()
    .newQuery(`SELECT json_array(${STORED[table as keyof typeof STORED]}) AS line FROM ${table} WHERE id = {:id}`)
    .bind({ id })
    .all(rows);
  return String((rows[0] as { line: string }).line);
}

/** The timer/loop floor every module carries so instrumentation cost is measured with the same protocol. */
export const noop: Fixture = { run: () => null };
