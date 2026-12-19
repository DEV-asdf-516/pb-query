import { PbQueryError } from "../ast/errors.js";
import { tableRef, type Slot } from "../ast/sql.js";
import type { ModuleArgNode } from "../ast/sql-schema.js";
import type { FieldSpec } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { META, type AnyTable, type TableMeta } from "../schema/tables.js";
import { bindField } from "./field.js";
import type { AliasOf } from "./record.js";
import { aggregate, call, type AggregateExpr, type AggregateOptions, type AnyExpr, type ArgsTables, type Derived, type ExprInfo, type ExprOf, type NumberArg, type SqlExpr, type TextArg } from "./sql-expr.js";
import { moduleColumn, moduleOption, moduleSpec, type ModuleSpec } from "./sql-schema.js";
import type { NotNull } from "./sql-functions.js";
import { derivedSource, type DerivedTable } from "./sql.js";

/** An FTS5 table declared with table(): the auxiliary functions read its hidden column named after the table. */
type FtsTable = { readonly [META]: TableMeta<string, string, "table"> };

/** A polygon: geopoly JSON text or its binary form. */
export type PolygonArg = string | Uint8Array | AnyExpr;
/** An R*Tree node: the data BLOB of an <rtree>_node shadow table row. */
export type NodeArg = Uint8Array | AnyExpr;

type FtsExpr<T extends FtsTable, V, N extends boolean, A extends readonly unknown[] = []> = SqlExpr<ExprInfo<V, N, AliasOf<T> | ArgsTables<A>, never>>;

const HIDDEN_SPEC: FieldSpec = Object.freeze({ kind: "text", valueType: "string", sqlType: "TEXT", required: false, notNull: true, multi: false, hidden: true, autogenerate: false });

/** The FTS5 hidden column named after the stored table, qualified by the query alias: [[alias.name]]. */
function hiddenColumn(table: FtsTable, where: string): object {
  if (typeof table !== "object" || table === null || !(META in table)) throw new PbQueryError(`${where} takes the table() declaration of an FTS5 table`);
  const meta = table[META];
  if (meta.kind !== "table") throw new PbQueryError(`${where} takes a table() declaration, not the ${meta.kind} collection ${meta.name}`);
  return bindField(meta.name, meta.alias, meta.name, HIDDEN_SPEC);
}

function columnIndex(column: number, where: string, min: number): number {
  if (!Number.isSafeInteger(column) || column < min) throw new PbQueryError(`${where} takes a column index of at least ${min}, got ${String(column)}`);
  return column;
}

/** bm25(table, ...weights): the FTS5 rank of the current match, lower is better; one weight per column. */
export function bm25<T extends FtsTable>(table: T, ...weights: number[]): FtsExpr<T, number, false> {
  for (const weight of weights) if (typeof weight !== "number" || !Number.isFinite(weight)) throw new PbQueryError("bm25() takes finite numeric weights");
  return call("bm25", [hiddenColumn(table, "bm25()"), ...weights]) as never;
}

/** highlight(table, column, open, close): the column text of the current match with every phrase hit wrapped. */
export function highlight<T extends FtsTable, O extends TextArg, C extends TextArg>(table: T, column: number, open: O, close: C): FtsExpr<T, string, true, [O, C]> {
  return call("highlight", [hiddenColumn(table, "highlight()"), columnIndex(column, "highlight()", 0), open, close]) as never;
}

/** snippet(table, column, open, close, ellipsis, tokens): a fragment of up to tokens tokens around the hits; column -1 picks one. */
export function snippet<T extends FtsTable, O extends TextArg, C extends TextArg, E extends TextArg>(
  table: T,
  column: number,
  open: O,
  close: C,
  ellipsis: E,
  tokens: number,
): FtsExpr<T, string, true, [O, C, E]> {
  if (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > 64) throw new PbQueryError(`snippet() takes 1 to 64 tokens, got ${String(tokens)}`);
  return call("snippet", [hiddenColumn(table, "snippet()"), columnIndex(column, "snippet()", -1), open, close, ellipsis, tokens]) as never;
}

type Poly<A extends readonly unknown[], V> = SqlExpr<Derived<V, A, true>>;

/** The SQL functions of FTS5, R*Tree and Geopoly, merged into fn of pb-query/sql under their camelCase names. */
export const moduleFunctions = Object.freeze({
  /** fts5(pointer): the fts5_api pointer, read as NULL from SQL. */
  fts5: <X extends AnyExpr>(value: X) => call("fts5", [value]) as SqlExpr<ExprInfo<string, true, ArgsTables<[X]>, never>>,
  fts5SourceId: () => call("fts5_source_id", []) as SqlExpr<NotNull<string, []>>,
  /** fts5_locale(locale, text): text tagged with a locale for an FTS5 table created with locale: true, as a BLOB. */
  fts5Locale: <L extends TextArg, X extends TextArg>(locale: L, text: X) => call("fts5_locale", [locale, text]) as Poly<[L, X], Uint8Array>,
  fts5Insttoken: <X extends TextArg>(text: X) => call("fts5_insttoken", [text]) as SqlExpr<Derived<string, [X]>>,
  /** fts5_get_locale(table, column): the locale of the column value of the current row, NULL without one. */
  fts5GetLocale: <T extends FtsTable>(table: T, column: number) =>
    call("fts5_get_locale", [hiddenColumn(table, "fn.fts5GetLocale()"), columnIndex(column, "fn.fts5GetLocale()", 0)]) as FtsExpr<T, string, true>,
  geopolyArea: <P extends PolygonArg>(polygon: P) => call("geopoly_area", [polygon]) as Poly<[P], number>,
  geopolyBbox: <P extends PolygonArg>(polygon: P) => call("geopoly_bbox", [polygon]) as Poly<[P], Uint8Array>,
  geopolyBlob: <P extends PolygonArg>(polygon: P) => call("geopoly_blob", [polygon]) as Poly<[P], Uint8Array>,
  geopolyCcw: <P extends PolygonArg>(polygon: P) => call("geopoly_ccw", [polygon]) as Poly<[P], Uint8Array>,
  /** 0 outside, 1 on the boundary, 2 inside. */
  geopolyContainsPoint: <P extends PolygonArg, X extends NumberArg, Y extends NumberArg>(polygon: P, x: X, y: Y) =>
    call("geopoly_contains_point", [polygon, x, y]) as Poly<[P, X, Y], number>,
  geopolyDebug: <P extends PolygonArg>(polygon: P) => call("geopoly_debug", [polygon]) as Poly<[P], string>,
  geopolyJson: <P extends PolygonArg>(polygon: P) => call("geopoly_json", [polygon]) as Poly<[P], string>,
  /** 0 disjoint, 1 overlapping, 2 first within second, 3 second within first. */
  geopolyOverlap: <P extends PolygonArg, Q extends PolygonArg>(first: P, second: Q) => call("geopoly_overlap", [first, second]) as Poly<[P, Q], number>,
  geopolyRegular: <X extends NumberArg, Y extends NumberArg, R extends NumberArg, N extends NumberArg>(x: X, y: Y, radius: R, sides: N) =>
    call("geopoly_regular", [x, y, radius, sides]) as Poly<[X, Y, R, N], Uint8Array>,
  /** geopoly_svg(polygon, ...attributes): an SVG path element, each attribute text added to it. */
  geopolySvg: <P extends PolygonArg, A extends readonly TextArg[]>(polygon: P, ...attributes: A) => call("geopoly_svg", [polygon, ...attributes]) as Poly<[P, ...A], string>,
  /** 0 not within, 1 within, 2 within and equal. */
  geopolyWithin: <P extends PolygonArg, Q extends PolygonArg>(first: P, second: Q) => call("geopoly_within", [first, second]) as Poly<[P, Q], number>,
  geopolyXform: <P extends PolygonArg>(polygon: P, a: number, b: number, c: number, d: number, e: number, f: number) =>
    call("geopoly_xform", [polygon, a, b, c, d, e, f]) as Poly<[P], Uint8Array>,
  /** geopoly_group_bbox(polygon): the bounding box of the polygons of a group, as an aggregate. */
  geopolyGroupBbox: <X extends AnyExpr, S extends string = never>(polygon: X, options?: AggregateOptions<S>) =>
    aggregate("geopolyGroupBbox", polygon, options) as AggregateExpr<ExprInfo<Uint8Array, true, ExprOf<X>["tables"] | S, never>>,
  /** rtreecheck([schema,] table): 'ok', or a description of the problems of the R*Tree. */
  rtreecheck: (...names: [table: string] | [schema: string, table: string]) => {
    if (names.length < 1 || names.length > 2) throw new PbQueryError("fn.rtreecheck() takes the table name, or the schema and table names");
    for (const name of names) assertIdentifier(name, "R*Tree name");
    return call("rtreecheck", names) as SqlExpr<NotNull<string, []>>;
  },
  rtreedepth: <X extends NodeArg>(node: X) => call("rtreedepth", [node]) as Poly<[X], number>,
  /** rtreenode(dimensions, node): the entries of an R*Tree node as text. */
  rtreenode: <D extends NumberArg, X extends NodeArg>(dimensions: D, node: X) => call("rtreenode", [dimensions, node]) as Poly<[D, X], string>,
});

/** An FTS5 column, or one that is stored but not indexed. */
export type Fts5Column = string | { readonly name: string; readonly unindexed: true };

export type Fts5Tokenizer = "unicode61" | "ascii" | "porter" | "trigram";

export interface Fts5Options {
  /** prefix= '2 3': prefix indexes of these lengths. */
  readonly prefix?: readonly number[];
  /** tokenize= 'porter unicode61 remove_diacritics 2': a tokenizer of the runtime and its options. */
  readonly tokenize?: Fts5Tokenizer | `${Fts5Tokenizer} ${string}`;
  /** content= table (external content), or "" for a contentless table. */
  readonly content?: string;
  readonly contentRowid?: string;
  readonly contentlessDelete?: boolean;
  readonly contentlessUnindexed?: boolean;
  readonly columnsize?: boolean;
  readonly detail?: "full" | "column" | "none";
  readonly tokendata?: boolean;
  readonly locale?: boolean;
}

const TOKENIZERS: ReadonlySet<string> = new Set<Fts5Tokenizer>(["unicode61", "ascii", "porter", "trigram"]);
const DETAILS: ReadonlySet<string> = new Set(["full", "column", "none"]);
/** Tokenizer options: words and numbers separated by single spaces. */
const TOKENIZE = /^[a-z0-9_]+(?: [A-Za-z0-9_.-]+)*$/;

/** fts5(columns, options?): the module spec of an FTS5 table for createVirtualTable(name).using(spec). */
export function fts5(columns: readonly [Fts5Column, ...Fts5Column[]], options?: Fts5Options): ModuleSpec<"fts5"> {
  if (!Array.isArray(columns) || columns.length === 0) throw new PbQueryError("fts5() needs at least one column");
  const args: ModuleArgNode[] = columns.map((column) => (typeof column === "string" ? moduleColumn(column) : moduleColumn(column.name, column.unindexed === true ? "UNINDEXED" : undefined)));
  const o = options ?? {};
  if (o.prefix !== undefined) {
    if (!Array.isArray(o.prefix) || o.prefix.length === 0 || !o.prefix.every((n) => Number.isSafeInteger(n) && n > 0)) throw new PbQueryError("fts5() prefix takes positive integer lengths");
    args.push(moduleOption("prefix", o.prefix.join(" ")));
  }
  if (o.tokenize !== undefined) {
    if (typeof o.tokenize !== "string" || !TOKENIZE.test(o.tokenize) || !TOKENIZERS.has(o.tokenize.split(" ")[0] as string)) {
      throw new PbQueryError(`fts5() tokenize takes ${[...TOKENIZERS].join(", ")} with optional words, got ${String(o.tokenize)}`);
    }
    args.push(moduleOption("tokenize", o.tokenize));
  }
  if (o.content !== undefined) {
    if (o.content !== "") assertIdentifier(o.content, "fts5() content table");
    args.push(moduleOption("content", o.content));
  }
  if (o.contentRowid !== undefined) {
    assertIdentifier(o.contentRowid, "fts5() content_rowid column");
    args.push(moduleOption("content_rowid", o.contentRowid));
  }
  const flags = [
    ["contentless_delete", o.contentlessDelete],
    ["contentless_unindexed", o.contentlessUnindexed],
    ["columnsize", o.columnsize],
    ["tokendata", o.tokendata],
    ["locale", o.locale],
  ] as const;
  for (const [option, flag] of flags) if (flag !== undefined) args.push(moduleOption(option, flag === true ? 1 : 0));
  if (o.detail !== undefined) {
    if (!DETAILS.has(o.detail)) throw new PbQueryError(`fts5() detail takes full, column or none, got ${String(o.detail)}`);
    args.push(moduleOption("detail", o.detail));
  }
  return moduleSpec("fts5", args);
}

/** fts5vocab(table, type): the vocabulary of an FTS5 table, one row per term (row), term and column (col) or instance. */
export function fts5vocab(table: string | AnyTable, type: "row" | "col" | "instance"): ModuleSpec<"fts5vocab"> {
  const name = typeof table === "string" ? table : table?.[META]?.name;
  if (type !== "row" && type !== "col" && type !== "instance") throw new PbQueryError(`fts5vocab() type is row, col or instance, got ${String(type)}`);
  return moduleSpec("fts5vocab", [moduleColumn(name as string), moduleColumn(type)]);
}

/** An R*Tree column: a name, a name with its type, or an auxiliary column (+name [type]) after the coordinates. */
export type RtreeColumn = string | { readonly name: string; readonly type: string; readonly auxiliary?: false } | { readonly name: string; readonly type?: string; readonly auxiliary: true };

/**
 * rtree(columns, { integer? }): the id column, 1 to 5 pairs of min/max coordinates, then auxiliary columns; integer
 * coordinates use rtree_i32.
 */
export function rtree(columns: readonly [RtreeColumn, ...RtreeColumn[]], options?: { readonly integer?: boolean }): ModuleSpec<"rtree" | "rtree_i32"> {
  if (!Array.isArray(columns)) throw new PbQueryError("rtree() takes its columns as an array");
  const args = columns.map((column) => (typeof column === "string" ? moduleColumn(column) : moduleColumn(column.name, column.type, column.auxiliary === true)));
  const firstAuxiliary = args.findIndex((arg) => "column" in arg && arg.auxiliary === true);
  const coordinates = firstAuxiliary === -1 ? args.length : firstAuxiliary;
  if (args.slice(coordinates).some((arg) => !("column" in arg) || arg.auxiliary !== true)) throw new PbQueryError("rtree() takes its auxiliary columns after the coordinates");
  if (coordinates < 3 || coordinates > 11 || coordinates % 2 === 0) throw new PbQueryError(`rtree() takes an id column and 1 to 5 min/max pairs, got ${coordinates} columns`);
  return moduleSpec(options?.integer === true ? "rtree_i32" : "rtree", args);
}

/** geopoly(columns): a Geopoly table, its _shape column followed by these auxiliary columns. */
export function geopoly(columns: readonly string[] = []): ModuleSpec<"geopoly"> {
  if (!Array.isArray(columns)) throw new PbQueryError("geopoly() takes its columns as an array");
  return moduleSpec(
    "geopoly",
    columns.map((column) => moduleColumn(column)),
  );
}

type SlotsOf<R> = { readonly [K in keyof R]: Slot };
/** A source that references no table of an enclosing query. */
export type Source<A extends string, R> = DerivedTable<A, R, never>;

/** A stored table or eponymous virtual table as a source, typed and scanned from its column slots. */
function source<A extends string, R>(name: A, slots: SlotsOf<R>): Source<A, R> {
  return derivedSource(tableRef(name, name), Object.entries(slots) as [string, Slot][]) as unknown as Source<A, R>;
}

const TEXT: Slot = { type: "TEXT", nullable: false };
const NUMBER: Slot = { type: "NUMERIC", nullable: false };
const BLOB: Slot = { type: "TEXT", nullable: false, blob: true };

/** The shadow tables of an R*Tree name: <name>_node (node BLOBs), <name>_rowid and <name>_parent. */
export function rtreeShadow<const N extends string>(
  name: N,
): {
  readonly node: Source<`${N}_node`, { nodeno: number; data: Uint8Array }>;
  readonly rowid: Source<`${N}_rowid`, { rowid: number; nodeno: number }>;
  readonly parent: Source<`${N}_parent`, { nodeno: number; parentnode: number }>;
} {
  assertIdentifier(name, "R*Tree name");
  return Object.freeze({
    node: source<`${N}_node`, { nodeno: number; data: Uint8Array }>(`${name}_node`, { nodeno: NUMBER, data: BLOB }),
    rowid: source<`${N}_rowid`, { rowid: number; nodeno: number }>(`${name}_rowid`, { rowid: NUMBER, nodeno: NUMBER }),
    parent: source<`${N}_parent`, { nodeno: number; parentnode: number }>(`${name}_parent`, { nodeno: NUMBER, parentnode: NUMBER }),
  });
}

export interface DbstatRow {
  name: string;
  path: string | null;
  pageno: number;
  pagetype: string | null;
  ncell: number;
  payload: number;
  unused: number;
  mx_payload: number;
  pgoffset: number | null;
  pgsize: number;
  /** Hidden: the schema read (main by default). */
  schema: string;
  /** Hidden: true sums each table or index into one row. */
  aggregate: boolean;
}

/** The dbstat eponymous virtual table: one row per page (or, with aggregate = true, per table or index). */
export const dbstat: Source<"dbstat", DbstatRow> = source<"dbstat", DbstatRow>("dbstat", {
  name: TEXT,
  path: { type: "TEXT", nullable: true },
  pageno: NUMBER,
  pagetype: { type: "TEXT", nullable: true },
  ncell: NUMBER,
  payload: NUMBER,
  unused: NUMBER,
  mx_payload: NUMBER,
  pgoffset: { type: "NUMERIC", nullable: true },
  pgsize: NUMBER,
  schema: TEXT,
  aggregate: { type: "BOOLEAN", nullable: false },
});

/** The sqlite_dbpage eponymous virtual table, read-only here: page number, raw page BLOB and schema. */
export const sqliteDbpage: Source<"sqlite_dbpage", { pgno: number; data: Uint8Array; schema: string }> = source<"sqlite_dbpage", { pgno: number; data: Uint8Array; schema: string }>("sqlite_dbpage", {
  pgno: NUMBER,
  data: BLOB,
  schema: TEXT,
});
