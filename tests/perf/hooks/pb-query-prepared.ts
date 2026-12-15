// pb-query fixtures of the prepared FTS Record search (prepareDbxExp and param). Only sources whose pb-query/jsvm exports
// prepareDbxExp bundle this entry; it keeps every sqlite fixture and adds the FTS Record comparison ids, which
// pb-query-sqlite.ts leaves out and pb-query-next.ts runs as the 0.4.0 manual path.
import { and } from "pb-query";
import { dbxExp, prepareDbxExp, type JsvmDbx } from "pb-query/jsvm";
import { match, param, unaryPlus } from "pb-query/sql";
import { ENTRIES, ENTRIES_FTS, fixtures as next, joiningRecordQuery, nativeRecords } from "./pb-query-next.js";
import { fixtures as sqlite } from "./pb-query-sqlite.js";
import { sxFtsQuery, sxKind, type Fixtures } from "./shared.js";

const dbxOf = (ctx: { dbx: unknown }) => ctx.dbx as JsvmDbx;
const SCOPE = [ENTRIES, ENTRIES_FTS] as const;
/** A dbx whose exp() returns its arguments, so a stage cell compiles without creating a native expression. */
const STUB_DBX: JsvmDbx = { exp: (sql, params) => [sql, params] };

const prepareJoin = () => prepareDbxExp(SCOPE, ENTRIES_FTS.entryId.eq(ENTRIES.id), "j");
const prepareSearch = () => prepareDbxExp(SCOPE, and(match(ENTRIES_FTS, param.text("query")), unaryPlus(ENTRIES.kind).eq(param.oneOf("kind", ["a", "b", "c"]))), "m");

// Module level: prepared once per JSVM runtime, as a consumer keeps them; the warm cells only bind. Loading this bundle
// prepares all four plans, so a cold sample's module load (requireMs) holds the cost of the four, not of two.
const JOIN = prepareJoin();
const MATCH = prepareDbxExp(SCOPE, match(ENTRIES_FTS, param.text("query")), "m");
const KIND = prepareDbxExp(ENTRIES, unaryPlus(ENTRIES.kind).eq(param.oneOf("kind", ["a", "b", "c"])), "k");
const SEARCH = prepareSearch();

// The full searches build their query in one chain with the fragments made in place, as sx-search-fts-records does.
const fixtures: Fixtures = {
  ...sqlite,
  "fts-records-2": {
    run: (ctx, i) =>
      nativeRecords(
        joiningRecordQuery(ctx, "pf_entries")
          .innerJoin("pf_entries_fts", dbxExp(dbxOf(ctx), [ENTRIES, ENTRIES_FTS], ENTRIES_FTS.entryId.eq(ENTRIES.id), "j"))
          .andWhere(dbxExp(dbxOf(ctx), [ENTRIES, ENTRIES_FTS], and(match(ENTRIES_FTS, sxFtsQuery(i)), unaryPlus(ENTRIES.kind).eq(sxKind(i))), "m"))
          .orderBy("[[pf_entries.id]] ASC")
          .limit(10),
      ),
  },
  "fts-records-prepared": {
    run: (ctx, i) =>
      nativeRecords(
        joiningRecordQuery(ctx, "pf_entries")
          .innerJoin("pf_entries_fts", JOIN.bind(dbxOf(ctx), {}))
          .andWhere(MATCH.bind(dbxOf(ctx), { query: sxFtsQuery(i) }))
          .andWhere(KIND.bind(dbxOf(ctx), { kind: sxKind(i) }))
          .orderBy("[[pf_entries.id]] ASC")
          .limit(10),
      ),
  },
  "fts-records-prepared-2": {
    run: (ctx, i) =>
      nativeRecords(
        joiningRecordQuery(ctx, "pf_entries")
          .innerJoin("pf_entries_fts", JOIN.bind(dbxOf(ctx), {}))
          .andWhere(SEARCH.bind(dbxOf(ctx), { query: sxFtsQuery(i), kind: sxKind(i) }))
          .orderBy("[[pf_entries.id]] ASC")
          .limit(10),
      ),
  },
  "fts-records-prepare-each": {
    run: (ctx, i) =>
      nativeRecords(
        joiningRecordQuery(ctx, "pf_entries")
          .innerJoin("pf_entries_fts", prepareJoin().bind(dbxOf(ctx), {}))
          .andWhere(prepareSearch().bind(dbxOf(ctx), { query: sxFtsQuery(i), kind: sxKind(i) }))
          .orderBy("[[pf_entries.id]] ASC")
          .limit(10),
      ),
  },
  "fts-records~build": { run: (_ctx, i) => [ENTRIES_FTS.entryId.eq(ENTRIES.id), match(ENTRIES_FTS, sxFtsQuery(i)), unaryPlus(ENTRIES.kind).eq(sxKind(i))] },
  "fts-records~compile": {
    run: (_ctx, i) => [
      dbxExp(STUB_DBX, [ENTRIES, ENTRIES_FTS], ENTRIES_FTS.entryId.eq(ENTRIES.id), "j"),
      dbxExp(STUB_DBX, [ENTRIES, ENTRIES_FTS], match(ENTRIES_FTS, sxFtsQuery(i)), "m"),
      dbxExp(STUB_DBX, ENTRIES, unaryPlus(ENTRIES.kind).eq(sxKind(i)), "k"),
    ],
  },
  "fts-records~exp": next["fts-records~exp"] as Fixtures[string],
  "fts-records-prepared-2~prepare": { run: () => [prepareJoin(), prepareSearch()] },
  "fts-records-prepared-2~bind": { run: (ctx, i) => [JOIN.bind(dbxOf(ctx), {}), SEARCH.bind(dbxOf(ctx), { query: sxFtsQuery(i), kind: sxKind(i) })] },
};

export { fixtures };
