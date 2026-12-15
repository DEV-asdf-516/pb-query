// pb-query fixtures over the native SQLite syntax builders (collate, glob, match, unaryPlus, between and the joined-scope
// dbxExp). Only sources that export collate bundle this entry; it keeps every next fixture and replaces the pre-feature
// sql``/dbx.exp versions of the sx-* fixtures with the native DSL.
import { and } from "pb-query";
import { dbxExp, type JsvmDbx } from "pb-query/jsvm";
import { collate, count, exists, glob, match, select, unaryPlus } from "pb-query/sql";
import { ENTRIES, ENTRIES_FTS, FTS_RECORDS_IDS, HANDLES, LATEST, PARTS, fixtures as next, joiningRecordQuery, nativeRecords, searchRest } from "./pb-query-next.js";
import { db } from "./pb-query.js";
import { SX_PAGE, sxContainsQuery, sxFtsQuery, sxHandleEq, sxHandleRange, sxHandles, sxKind, sxLevels, sxPrefix, sxTitleRange, type Fixtures } from "./shared.js";

const dbxOf = (ctx: { dbx: unknown }) => ctx.dbx as JsvmDbx;

// The FTS Record comparison ids belong to 0.4.0 (manual path) and to the prepared entry; this source reports them unsupported.
const fixtures: Fixtures = {
  ...Object.fromEntries(Object.entries(next).filter(([id]) => !FTS_RECORDS_IDS.includes(id))),
  "sx-handle-eq": {
    run: (ctx, i) => {
      const { handle, exclude } = sxHandleEq(ctx.scale, i);
      return db(ctx)
        .select(count().as("n"))
        .from(HANDLES)
        .where(collate(HANDLES.handle, "NOCASE").eq(handle).and(HANDLES.id.ne(exclude)))
        .fetchFirst();
    },
  },
  "sx-handle-in": {
    run: (ctx, i) =>
      db(ctx)
        .select(HANDLES.id, HANDLES.handle)
        .from(HANDLES)
        .where(collate(HANDLES.handle, "NOCASE").in(sxHandles(ctx.scale, i)))
        .orderBy(HANDLES.id.asc())
        .fetch(),
  },
  "sx-handle-range": {
    run: (ctx, i) => {
      const { low, high, pattern } = sxHandleRange(i);
      return db(ctx)
        .select(HANDLES.id, HANDLES.handle)
        .from(HANDLES)
        .where(collate(HANDLES.handle, "NOCASE").between(low, high).and(glob(HANDLES.handle, pattern)))
        .orderBy(collate(HANDLES.handle, "NOCASE").asc())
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
        .where(match(ENTRIES_FTS, sxFtsQuery(i)))
        .orderBy(ENTRIES.id.asc())
        .limit(10)
        .fetch(),
  },
  "sx-search-fts-records": {
    run: (ctx, i) =>
      nativeRecords(
        joiningRecordQuery(ctx, "pf_entries")
          .innerJoin("pf_entries_fts", dbxExp(dbxOf(ctx), [ENTRIES, ENTRIES_FTS], ENTRIES_FTS.entryId.eq(ENTRIES.id), "j"))
          .andWhere(dbxExp(dbxOf(ctx), [ENTRIES, ENTRIES_FTS], match(ENTRIES_FTS, sxFtsQuery(i)), "m"))
          .andWhere(dbxExp(dbxOf(ctx), ENTRIES, unaryPlus(ENTRIES.kind).eq(sxKind(i)), "k"))
          .orderBy("[[pf_entries.id]] ASC")
          .limit(10),
      ),
  },
  "sx-search-kind-title": {
    run: (ctx, i) => {
      const { low, high } = sxTitleRange(i);
      return db(ctx)
        .select(ENTRIES.id)
        .from(ENTRIES)
        .where(collate(ENTRIES.title, "NOCASE").between(low, high).and(unaryPlus(ENTRIES.kind).eq(sxKind(i))))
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
        .where(and(ENTRIES.title.startsWith(sxPrefix(i)), unaryPlus(ENTRIES.kind).eq(sxKind(i)), ...searchRest(ctx, i)))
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
        .where(and(unaryPlus(ENTRIES.kind).eq(sxKind(i)), ...searchRest(ctx, i), match(ENTRIES_FTS, sxContainsQuery(i))))
        .orderBy(...LATEST)
        .limit(SX_PAGE)
        .fetch(),
  },
  "sx-search-level": {
    run: (ctx, i) => {
      const { lanes, low, high } = sxLevels(i);
      const part = select(PARTS.id)
        .from(PARTS)
        .where(and(PARTS.entry.eq(ENTRIES.id), PARTS.lanes.eq(lanes), PARTS.level.between(low, high)));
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

export { fixtures };
