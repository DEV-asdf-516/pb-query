/** Fixture catalogue in run order. The JSVM bundles implement them; a bundle without a fixture reports it unsupported. */
export interface FixtureInfo {
  id: string;
  kind: "read" | "write" | "record" | "consumer" | "stage" | "floor";
  description: string;
  /** "next": needs an API added after 0.1.0, so 0.1.0 reports it unsupported. */
  since?: "next";
  /** Results contain nullable scans, so a pb-query build without the D1 fix returns native values and is marked differing. */
  nullable?: boolean;
  /** A synthetic consumer-porting fixture: no bwr_portal or dazbee source was readable, so real porting cost stays unverified. */
  synthetic?: true;
}

export type RecordOperation = "create" | "update" | "save" | "tx";
export const RECORD_OPERATIONS: readonly RecordOperation[] = ["create", "update", "save", "tx"];

const RECORD_WRITE = { create: "create", update: "update by id", save: "save of a loaded Record", tx: "update by id in runInTransaction" };

/** Record writes by result. The narrow plain create, update and save are older fixtures listed on their own. */
function recordWrites(operation: RecordOperation, schema: "" | "-wide", results: ("plain" | "native" | "none")[]): FixtureInfo[] {
  return results.map((result) => ({
    id: `record-${operation}${schema}${result === "plain" ? "" : `-${result}`}`,
    kind: "record",
    since: "next",
    description: `Record API ${RECORD_WRITE[operation]}, ${schema === "" ? "narrow" : "wide (JSON and multi-value)"} schema, returning ${result}`,
  }));
}

export const FIXTURES: readonly FixtureInfo[] = [
  { id: "noop", kind: "floor", description: "Empty operation: timer and loop floor of the in-VM protocol" },
  { id: "pk", kind: "read", description: "Primary-key lookup, fixed parameter, 4 columns, fetchFirst" },
  { id: "pk-vary", kind: "read", description: "Primary-key lookup with a different id every operation" },
  { id: "shape-vary", kind: "read", description: "Four alternating query shapes (projection and condition change every operation)" },
  { id: "in-1", kind: "read", description: "id IN with 1 id" },
  { id: "in-2", kind: "read", description: "id IN with 2 ids" },
  { id: "in-20", kind: "read", description: "id IN with 20 ids" },
  { id: "in-100", kind: "read", description: "id IN with 100 ids" },
  { id: "rows-1-narrow", kind: "read", description: "1 row, 2 columns (primary-key range)" },
  { id: "rows-10-narrow", kind: "read", description: "10 rows, 2 columns" },
  { id: "rows-100-narrow", kind: "read", description: "100 rows, 2 columns" },
  { id: "rows-1-wide", kind: "read", description: "1 row, 19 columns" },
  { id: "rows-10-wide", kind: "read", description: "10 rows, 19 columns" },
  { id: "rows-100-wide", kind: "read", description: "100 rows, 19 columns" },
  { id: "nullable", kind: "read", nullable: true, description: "Nullable json column, 10 rows with and without values" },
  { id: "left-join", kind: "read", nullable: true, description: "LEFT JOIN with matched and unmatched rows" },
  { id: "aggregate", kind: "read", nullable: true, description: "GROUP BY with count, sum and max" },
  { id: "raw-condition", kind: "read", description: "Raw sql`` GLOB condition, 20 rows" },
  { id: "keyset", kind: "read", description: "Keyset page over (score DESC, id ASC), 20 rows" },
  { id: "keyset-bounded", kind: "read", since: "next", description: "keyset() page with the outer bound on the first sort (DES-013), 20 rows" },
  { id: "derived-count", kind: "read", since: "next", description: "COUNT over a derived table (grouped events of 20 items) with an outer condition" },
  { id: "cross-join", kind: "read", since: "next", description: "crossJoin ... on() of items and owners for 20 ids" },
  { id: "partial-index", kind: "read", description: "Read served by a partial index; raw sql`` payload IS NOT NULL condition without parameters" },
  { id: "insert", kind: "write", description: "Single-row SQL INSERT" },
  { id: "update", kind: "write", description: "Single-row SQL UPDATE by id" },
  { id: "delete", kind: "write", description: "Single-row SQL DELETE by id" },
  { id: "bulk-insert-json", kind: "write", description: "One INSERT of 20 rows carrying JSON values" },
  { id: "bulk-insert-bind", kind: "write", description: "Equal-work control: INSERT of 20 rows x 7 columns, the same SQL shape and 140 bindings on both sides" },
  { id: "json-rows-insert-7", kind: "write", since: "next", description: "Equal-work control: the same 20 rows x 7 columns through jsonRows (one binding)" },
  { id: "json-rows-insert", kind: "write", since: "next", description: "INSERT ... SELECT of 20 rows from jsonRows (one binding)" },
  { id: "json-rows-update", kind: "write", since: "next", description: "Per-key UPDATE of 20 items from jsonRows (COALESCE scalar subquery)" },
  { id: "transaction", kind: "write", description: "runInTransaction with one INSERT and one UPDATE" },
  { id: "record-create", kind: "record", description: "Record API create (validation and hooks run)" },
  ...recordWrites("create", "", ["native", "none"]),
  ...recordWrites("create", "-wide", ["plain", "native", "none"]),
  { id: "record-update", kind: "record", description: "Record API update by id (find then save)" },
  ...recordWrites("update", "", ["native", "none"]),
  ...recordWrites("update", "-wide", ["plain", "native", "none"]),
  { id: "record-save", kind: "record", since: "next", description: "Record API save of an already loaded model" },
  ...recordWrites("save", "", ["native", "none"]),
  ...recordWrites("save", "-wide", ["plain", "native", "none"]),
  ...recordWrites("tx", "", ["plain", "native", "none"]),
  ...recordWrites("tx", "-wide", ["plain", "native", "none"]),
  { id: "record-find-1", kind: "record", since: "next", description: "createRecords read of one narrow record by id, plain" },
  { id: "record-find-1-wide", kind: "record", since: "next", description: "createRecords read of one wide record by id, plain" },
  { id: "record-find-100", kind: "record", since: "next", description: "createRecords read of 100 narrow records, plain" },
  { id: "record-find-100-wide", kind: "record", since: "next", description: "createRecords read of 100 wide records, plain" },
  { id: "record-find-100-select", kind: "record", since: "next", description: "createRecords read of 100 wide records with 3 selected fields" },
  { id: "record-sql-1", kind: "record", since: "next", description: "createRecordSql: one native Record by id" },
  { id: "record-sql-read", kind: "record", since: "next", description: "createRecordSql: 10 native Records by id, ordered" },
  { id: "dbx-exp", kind: "record", since: "next", description: "Native recordQuery with a dbxExp condition, 10 native Records" },
  { id: "sx-handle-eq", kind: "read", since: "next", description: "COUNT of a NOCASE-collated handle equality with an id exclusion (UNIQUE NOCASE index)" },
  { id: "sx-handle-in", kind: "read", since: "next", description: "NOCASE-collated IN of 8 handles" },
  { id: "sx-handle-range", kind: "read", since: "next", description: "NOCASE-collated BETWEEN with a GLOB of a fixed digit count, collated ORDER BY, 20 rows" },
  { id: "sx-search-fts", kind: "read", since: "next", description: "Join of an FTS5 trigram table on its entry id with a table MATCH, 10 rows" },
  { id: "sx-search-fts-records", kind: "record", since: "next", description: "Native recordQuery joined with the FTS5 table through a joined-scope dbxExp, with unary plus on the kind, 10 native Records" },
  { id: "sx-search-kind", kind: "read", since: "next", description: "Kind equality without a title, newest 20 by the (kind, released DESC, id DESC) index" },
  { id: "sx-search-kind-title", kind: "read", since: "next", description: "Unary plus on the kind with a NOCASE title prefix range, newest 20" },
  { id: "sx-search-prefix", kind: "read", since: "next", description: "Song search by title prefix: published, LIKE prefix, unary plus on the kind, (released, id) keyset, EXISTS over parts with level gte/lte, 21 rows" },
  { id: "sx-search-contains", kind: "read", since: "next", description: "Song search by title contains: FTS5 join with MATCH, published, unary plus on the kind, (released, id) keyset, EXISTS over parts with level gte/lte, 21 rows" },
  { id: "sx-search-level", kind: "read", since: "next", description: "Kind equality with an EXISTS over parts whose level is BETWEEN two bounds, newest 20" },
  { id: "fts-records-2", kind: "record", since: "next", description: "sx-search-fts-records with the MATCH and kind conditions in one combined dbxExp WHERE (2 expressions)" },
  { id: "fts-records-prepared", kind: "record", since: "next", description: "sx-search-fts-records through three module-level prepareDbxExp plans, bound per call" },
  { id: "fts-records-prepared-2", kind: "record", since: "next", description: "sx-search-fts-records through two module-level plans (join and combined search), bound per call" },
  { id: "fts-records-prepare-each", kind: "record", since: "next", description: "fts-records-prepared-2 with both plans prepared inside every operation" },
  { id: "detail", kind: "consumer", description: "Detail read: one item joined with its owner" },
  { id: "views-2", kind: "consumer", description: "Views: item rows and grouped view counts for 2 ids (2 queries)" },
  { id: "views-20", kind: "consumer", description: "Views: item rows and grouped view counts for 20 ids (2 queries)" },
  { id: "views-100", kind: "consumer", description: "Views: item rows and grouped view counts for 100 ids (2 queries)" },
  { id: "views-100-json", kind: "consumer", since: "next", description: "views-100 with inJson(): each id list is one JSON binding (2 queries)" },
  { id: "verify", kind: "consumer", description: "Verify: unused token lookup then owner lookup (2 queries)" },
  { id: "asset-patch", kind: "consumer", description: "PATCH: read the row then UPDATE it (2 statements)" },
  { id: "claim", kind: "consumer", description: "Claim: conditional UPDATE then read back (2 statements)" },
  { id: "schema-declare", kind: "stage", description: "Declare one 20-field collection (PERF5 target; pb-query only)" },
  { id: "adapter-dbx", kind: "stage", description: "createDbx only" },
  { id: "adapter-records", kind: "stage", description: "createRecords only" },
  { id: "pk~chain", kind: "stage", description: "pk: createDbx and DSL chain, no compile" },
  { id: "pk~compile", kind: "stage", description: "pk: chain and compile" },
  { id: "pk~prebuilt", kind: "stage", description: "pk: fetchFirst on a chain built outside the timed batch" },
  { id: "rows-100-wide~chain", kind: "stage", description: "rows-100-wide: createDbx and DSL chain" },
  { id: "rows-100-wide~compile", kind: "stage", description: "rows-100-wide: chain and compile" },
  { id: "rows-100-wide~prebuilt", kind: "stage", description: "rows-100-wide: fetch on a prebuilt chain" },
  { id: "views-2~ids", kind: "stage", description: "views-2: building the 2 ids only (input, not pb-query)" },
  { id: "views-2~chain", kind: "stage", description: "views-2: ids, createDbx and both chains" },
  { id: "views-2~compile", kind: "stage", description: "views-2: both chains and compiles" },
  { id: "views-2~slots", kind: "stage", since: "next", description: "views-2: helper lookup, projection slots and scan shapes of both prebuilt nodes" },
  { id: "views-2~exec", kind: "stage", description: "views-2: both statements from compiled SQL into native rows, no conversion" },
  { id: "views-2~prebuilt", kind: "stage", description: "views-2: both fetches on prebuilt chains" },
  { id: "views-20~ids", kind: "stage", description: "views-20: building the 20 ids only (input, not pb-query)" },
  { id: "views-20~chain", kind: "stage", description: "views-20: ids, createDbx and both chains" },
  { id: "views-20~compile", kind: "stage", description: "views-20: both chains and compiles" },
  { id: "views-20~slots", kind: "stage", since: "next", description: "views-20: helper lookup, projection slots and scan shapes of both prebuilt nodes" },
  { id: "views-20~exec", kind: "stage", description: "views-20: both statements from compiled SQL into native rows, no conversion" },
  { id: "views-20~prebuilt", kind: "stage", description: "views-20: both fetches on prebuilt chains" },
  { id: "views-100~chain", kind: "stage", description: "views-100: createDbx and both chains" },
  { id: "views-100~compile", kind: "stage", description: "views-100: both chains and compiles" },
  { id: "views-100~prebuilt", kind: "stage", description: "views-100: both fetches on prebuilt chains" },
  { id: "views-100~ids", kind: "stage", description: "views-100: building the 100 ids only (input, not pb-query)" },
  { id: "views-100~in", kind: "stage", description: "views-100: ids and the two 100-value IN conditions" },
  { id: "views-100~slots", kind: "stage", since: "next", description: "views-100: helper lookup, projection slots and scan shapes of both prebuilt nodes" },
  { id: "views-100~exec", kind: "stage", description: "views-100: both statements from compiled SQL into native rows, no conversion" },
  { id: "views-100-json~chain", kind: "stage", since: "next", description: "views-100-json: ids, createDbx and both chains" },
  { id: "views-100-json~compile", kind: "stage", since: "next", description: "views-100-json: both chains and compiles" },
  { id: "views-100-json~slots", kind: "stage", since: "next", description: "views-100-json: helper lookup, projection slots and scan shapes of both prebuilt nodes" },
  { id: "views-100-json~exec", kind: "stage", since: "next", description: "views-100-json: both statements from compiled SQL into native rows, no conversion" },
  { id: "views-100-json~prebuilt", kind: "stage", since: "next", description: "views-100-json: both fetches on prebuilt chains" },
  { id: "bulk-insert-bind~rows", kind: "stage", description: "bulk-insert-bind: building the 20 input rows only (input, not pb-query)" },
  { id: "bulk-insert-bind~chain", kind: "stage", description: "bulk-insert-bind: rows, createDbx and values()" },
  { id: "bulk-insert-bind~compile", kind: "stage", description: "bulk-insert-bind: values() and compile" },
  { id: "insert~chain", kind: "stage", description: "insert: createDbx and insert builder" },
  { id: "insert~compile", kind: "stage", description: "insert: builder and compile" },
  { id: "insert~prebuilt", kind: "stage", description: "insert: execute a prebuilt insert" },
  { id: "record-find-1~chain", kind: "stage", since: "next", description: "record-find-1: createRecords and DSL chain" },
  { id: "record-find-1~compile", kind: "stage", since: "next", description: "record-find-1: chain and filter compile" },
  { id: "record-find-1~prebuilt", kind: "stage", since: "next", description: "record-find-1: fetchFirst on a prebuilt chain" },
  { id: "record-find-100-wide~chain", kind: "stage", since: "next", description: "record-find-100-wide: createRecords and DSL chain" },
  { id: "record-find-100-wide~compile", kind: "stage", since: "next", description: "record-find-100-wide: chain and filter compile" },
  { id: "record-find-100-wide~prebuilt", kind: "stage", since: "next", description: "record-find-100-wide: fetchPage on a prebuilt chain" },
  { id: "record-sql-1~chain", kind: "stage", since: "next", description: "record-sql-1: createRecordSql and DSL chain" },
  { id: "record-sql-1~prebuilt", kind: "stage", since: "next", description: "record-sql-1: fetchFirst on a prebuilt chain" },
  { id: "fts-records~build", kind: "stage", since: "next", description: "sx-search-fts-records: building the three DSL conditions only" },
  { id: "fts-records~compile", kind: "stage", since: "next", description: "sx-search-fts-records: the three conditions and dbxExp compiles into a stub dbx (no native exp)" },
  { id: "fts-records~exp", kind: "stage", since: "next", description: "sx-search-fts-records: the three native dbx.exp fragments from hand-written SQL, no query" },
  { id: "fts-records-prepared-2~prepare", kind: "stage", since: "next", description: "fts-records-prepared-2: preparing the join and search plans, no bind" },
  { id: "fts-records-prepared-2~bind", kind: "stage", since: "next", description: "fts-records-prepared-2: binding both module-level plans into native dbx.exp values, no query" },
  // feature_006 comparisons (COMPARISONS below); bundled only from sources that export createContext and prepareDbxExp.
  { id: "context-single-adapter", kind: "record", since: "next", description: "Request with one adapter: record-find-1, createRecords created in the call" },
  { id: "context-single-context", kind: "record", since: "next", description: "record-find-1 through createContext(app).records" },
  { id: "context-repos-per-call", kind: "consumer", since: "next", description: "Two repository calls (record-find-1 and pk-vary), each creating its adapter from the app" },
  { id: "context-repos-reused", kind: "consumer", since: "next", description: "context-repos-per-call with one createContext(app) of the request passed to both calls" },
  { id: "context-tx-per-call", kind: "consumer", since: "next", description: "runInTransaction: the two reads and record-update, each call creating its adapter from txApp" },
  { id: "context-tx-reused", kind: "consumer", since: "next", description: "context-tx-per-call with one createContext(txApp) passed to every call" },
  { id: "port-detail-before", kind: "consumer", since: "next", synthetic: true, description: "Synthetic porting, before: the detail read with its adapter created inside the call (the detail fixture)" },
  { id: "port-detail", kind: "consumer", since: "next", synthetic: true, description: "Synthetic porting, after: the same detail read through the Context the service passes" },
  { id: "port-rename-tx-before", kind: "consumer", since: "next", synthetic: true, description: "Synthetic porting, before: an owner rename in runInTransaction through createRecords(txApp) (the record-tx fixture)" },
  { id: "port-rename-tx", kind: "consumer", since: "next", synthetic: true, description: "Synthetic porting, after: the same rename through createContext(txApp).records" },
  { id: "record-sql-1-global", kind: "record", since: "next", description: "record-sql-1 through createRecordSql(app), which reads $dbx itself (API-01); unsupported before that signature" },
  // JSVM data API (hooks/pb-query-data-api.ts and hooks/vanilla-data-api.ts). SDK calls have no fixture: src/sdk-cost.ts measures them in Node.
  { id: "data-find-id", kind: "read", since: "next", description: "findById: one native Record" },
  { id: "data-find-id-filter", kind: "read", since: "next", description: "findById with an SQL condition and a callback that adds a condition and a sort" },
  { id: "data-find-ids-20", kind: "read", since: "next", description: "findByIds with 20 ids" },
  { id: "data-find-ids-filter", kind: "read", since: "next", description: "findByIds with 20 ids, an SQL condition and a callback with two sorts and a limit" },
  { id: "data-find-all", kind: "read", since: "next", description: "findAll with two SQL conditions" },
  { id: "data-find-by-data", kind: "read", since: "next", description: "findFirstByData on a unique text field" },
  { id: "data-find-first-filter", kind: "read", since: "next", description: "findFirstByFilter with two comparisons" },
  { id: "data-find-filter", kind: "read", since: "next", description: "findByFilter with two sorts, limit 20 and offset 20" },
  { id: "data-find-partial", kind: "read", since: "next", description: "select().findById: 3 columns of one record, plain" },
  { id: "data-find-partial-20", kind: "read", since: "next", description: "select().findByIds: 3 columns of 20 records, plain" },
  { id: "data-count", kind: "read", since: "next", description: "count with an SQL condition" },
  { id: "data-find-view-file", kind: "read", since: "next", description: "findByViewFile: the record behind a file of a view" },
  { id: "data-find-email", kind: "read", since: "next", description: "findByEmail on _superusers" },
  { id: "data-find-token", kind: "read", since: "next", description: "findByToken on _superusers with an auth token" },
  { id: "data-expand-1", kind: "read", since: "next", description: "findById, then expand of a relation and a back-relation" },
  { id: "data-expand-20", kind: "read", since: "next", description: "findByIds with 20 ids, then one expand of a relation and a back-relation for all of them" },
  { id: "data-query-expand", kind: "read", since: "next", description: "Record query of 20 records with 2 selected fields and 2 of an expanded relation, plain" },
  { id: "data-dynamic-select", kind: "read", since: "next", description: "Record query of 20 records with 2 selected fields of a dynamicCollection(), plain" },
  { id: "data-collection-get", kind: "read", since: "next", description: "findById and createCollections().get() of a 21-field collection; the lookup itself runs no SQL" },
  { id: "data-collection-rules", kind: "read", since: "next", description: "findById, the live rules of its collection and canAccess with the live view rule" },
  { id: "data-access-rule", kind: "read", since: "next", description: "findById and canAccess with a rule condition over a relation" },
  { id: "data-filter-grammar", kind: "read", since: "next", description: "findByFilter with every join, negation, an any-of sign, a wildcard and a relation path, 20 rows" },
  { id: "data-filter-operands", kind: "read", since: "next", description: "findByFilter with modifiers, a JSON path, strftime(), a macro and an @collection reference" },
  { id: "data-fields", kind: "read", since: "next", description: "findById, 2 setField and 7 getField calls, nothing saved" },
  { id: "data-build-save", kind: "write", since: "next", description: "build and save of a wide record" },
  { id: "data-load-save", kind: "write", since: "next", description: "load, validate and save of a loaded wide Record" },
  { id: "data-modifiers", kind: "write", since: "next", description: "update by id with the modifiers score+ and tags+" },
  { id: "data-delete-id", kind: "write", since: "next", description: "delete by id (find then delete)" },
  { id: "data-delete-record", kind: "write", since: "next", description: "delete of a loaded Record" },
  { id: "data-unsafe-save", kind: "write", since: "next", description: "saveNoValidate of a loaded wide Record without its required title" },
  { id: "data-unsafe-read", kind: "read", since: "next", description: "findById, then hide, fieldsData and getRaw of createUnsafeRecords" },
  { id: "data-truncate", kind: "write", since: "next", description: "truncate of a collection with one record" },
  { id: "data-auth-linked-record", kind: "read", since: "next", description: "createAuthRecords: the four lists of one auth record" },
  { id: "data-auth-linked-collection", kind: "read", since: "next", description: "createAuthRecords: the four lists of an auth collection" },
  { id: "data-auth-linked-one", kind: "read", since: "next", description: "createAuthRecords: the five lookups of one model" },
  { id: "data-auth-linked-delete", kind: "write", since: "next", description: "createAuthRecords: the four deletes of one auth record and both deletes of expired models" },
  { id: "data-filter-grammar~compile", kind: "stage", since: "next", description: "data-filter-grammar: createRecords, chain and filter compile" },
  { id: "data-filter-operands~compile", kind: "stage", since: "next", description: "data-filter-operands: createRecords, chain and filter compile" },
  { id: "data-access-rule~compile", kind: "stage", since: "next", description: "data-access-rule: condition and compileRule" },
];

/** A feature_006 comparison: the run name, variants and fixtures its README command uses, and what each timed cell is set against. */
export interface ComparisonInfo {
  id: string;
  title: string;
  run: string;
  variants: readonly string[];
  fixtures: readonly string[];
  /** The reference of a cell of the same scale: another fixture of the same variant, or the same fixture in another variant. */
  against: { fixtures: Readonly<Record<string, string>> } | { variant: string };
}

const VANILLA = ["vanilla-native", "vanilla-plain"] as const;
const RECORD_PACKAGE_FIXTURES = [
  ...["1", "1-wide", "100", "100-wide"].map((read) => `record-find-${read}`),
  ...RECORD_OPERATIONS.flatMap((operation) => ["", "-native", "-none", "-wide", "-wide-native", "-wide-none"].map((suffix) => `record-${operation}${suffix}`)),
];

/** The REQ-016 comparisons and the createRecordSql signature comparison; measured only by the README commands, never by npm test. */
export const COMPARISONS: readonly ComparisonInfo[] = [
  {
    id: "context-cost",
    title: "Per-request Context cost: adapters created per call against one Context per request (txApp in both transaction paths)",
    run: "f006-context",
    variants: ["worktree", ...VANILLA],
    fixtures: ["adapter-dbx", "adapter-records", "context-single-adapter", "context-single-context", "context-repos-per-call", "context-repos-reused", "context-tx-per-call", "context-tx-reused"],
    against: { fixtures: { "context-single-context": "context-single-adapter", "context-repos-reused": "context-repos-per-call", "context-tx-reused": "context-tx-per-call" } },
  },
  {
    id: "package-change",
    title: "Package change cost: 42683cc against the candidate and the native path, single and 100-row reads and writes per returning mode",
    run: "f006-package",
    variants: ["42683cc", "worktree", ...VANILLA],
    fixtures: RECORD_PACKAGE_FIXTURES,
    against: { variant: "42683cc" },
  },
  {
    id: "consumer-porting",
    title: "Consumer porting on synthetic fixtures: the call shape before porting (an adapter per call) against the Context path after it",
    run: "f006-porting",
    variants: ["worktree", ...VANILLA],
    fixtures: ["port-detail-before", "port-detail", "port-rename-tx-before", "port-rename-tx"],
    against: { fixtures: { "port-detail": "port-detail-before", "port-rename-tx": "port-rename-tx-before" } },
  },
  {
    id: "fts-path",
    title: "FTS Record path: dbxExp per call, a reused prepared plan and a plan prepared per call, with the prepare and bind stages",
    run: "f006-fts",
    variants: ["42683cc", "worktree", ...VANILLA],
    fixtures: ["sx-search-fts-records", "fts-records-2", "fts-records-prepared-2", "fts-records-prepare-each", "fts-records-prepared-2~prepare", "fts-records-prepared-2~bind"],
    against: { fixtures: { "fts-records-prepared-2": "fts-records-2", "fts-records-prepare-each": "fts-records-2" } },
  },
  {
    id: "record-sql-signature",
    title: "createRecordSql signature: an explicit $dbx against the $dbx the adapter reads itself",
    run: "f006-record-sql",
    variants: ["42683cc", "worktree", ...VANILLA],
    fixtures: ["record-sql-1", "record-sql-1-global"],
    against: { fixtures: { "record-sql-1-global": "record-sql-1" } },
  },
];

/** Representative fixtures that have ~chain, ~compile and ~prebuilt stage cells. */
export const STAGED = ["pk", "rows-100-wide", "views-100", "insert"] as const;

/** Select fixtures split into builder, compile, scan preparation, execution and conversion, with the cell that builds their ids. */
export const SELECT_STAGED = [
  { id: "views-2", ids: "views-2~ids", size: 2 },
  { id: "views-20", ids: "views-20~ids", size: 20 },
  { id: "views-100", ids: "views-100~ids", size: 100 },
  { id: "views-100-json", ids: "views-100~ids", size: 100 },
] as const;

export const FIXTURE_IDS = FIXTURES.map((fixture) => fixture.id);
