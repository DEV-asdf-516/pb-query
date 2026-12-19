import { PbQueryError } from "../ast/errors.js";
import type { FieldNode } from "../ast/nodes.js";
import { tableFunctionRef, type TableFunctionName, type TableFunctionRef } from "../ast/sql.js";
import type { FieldSpec } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { bindField, type Field } from "./field.js";
import { operandNode, type ArgsTables, type TextArg } from "./sql-expr.js";
import type { JsonArg, JsonType } from "./sql-functions.js";
import type { DerivedDef } from "./sql.js";

export const TABLE_FUNCTION: unique symbol = Symbol("pb-query.tableFunction");
declare const FN_TYPES: unique symbol;

/**
 * A table-valued function as a FROM/JOIN source, name(args) [[A]]: R are the columns SQLite's * returns, which star()
 * covers; H the hidden columns, selectable by name only; F the tables its arguments read, which must be sources to its left.
 */
export type TableFunctionSource<A extends string = string, R = unknown, H = unknown, F extends string = string> = {
  readonly [TABLE_FUNCTION]: { readonly ref: TableFunctionRef & { readonly alias: A }; readonly columns: readonly FieldNode[] };
  readonly [FN_TYPES]?: { readonly row: R; readonly tables: F };
} & { readonly [K in keyof (R & H) & string]: Field<A, K, DerivedDef<(R & H)[K]>> };

export type AnyTableFunction = { readonly [TABLE_FUNCTION]: { readonly ref: TableFunctionRef; readonly columns: readonly FieldNode[] } };

/** The columns a table function gives star(), by its alias. */
export type TableFunctionCols<T> = T extends {
  readonly [TABLE_FUNCTION]: { readonly ref: { readonly alias: infer A extends string } };
  readonly [FN_TYPES]?: { readonly row: infer R };
}
  ? { [K in A]: R }
  : never;
/** The tables the arguments of a table function read; none for other sources. */
export type TableFunctionTables<T> = T extends { readonly [FN_TYPES]?: { readonly tables: infer F extends string } } ? F : never;

/** A table function call before as(alias). */
export interface TableFunctionCall<R, H = unknown, F extends string = never> {
  as<const A extends string>(alias: A): TableFunctionSource<A, R, H, F>;
}

/** The json_each/json_tree columns SELECT * returns. */
export interface JsonTreeRow {
  key: string | null;
  value: string | null;
  type: JsonType;
  atom: string | null;
  id: number;
  parent: number | null;
  fullkey: string;
  path: string;
}

/** The hidden json_each/json_tree columns: the JSON argument and the root path. */
export interface JsonTreeHidden {
  json: string;
  root: string;
}

type Kind = "text" | "text?" | "number" | "number?";
type Columns = Readonly<Record<string, Kind>>;
type KindValue<K> = (K extends "text" | "text?" ? string : number) | (K extends `${string}?` ? null : never);
type RowOf<C> = { -readonly [K in keyof C]: KindValue<C[K]> };

const SPECS: Record<"text" | "number", Pick<FieldSpec, "kind" | "valueType" | "sqlType">> = {
  text: { kind: "text", valueType: "string", sqlType: "TEXT" },
  number: { kind: "number", valueType: "number", sqlType: "NUMERIC" },
};

function fieldSpec(kind: Kind): FieldSpec {
  const nullable = kind.endsWith("?");
  const base = SPECS[(nullable ? kind.slice(0, -1) : kind) as "text" | "number"];
  return Object.freeze({ ...base, required: false, notNull: !nullable, multi: false, hidden: false, autogenerate: false });
}

function call(name: TableFunctionName, args: readonly unknown[], columns: Columns, hidden: Columns): object {
  const nodes = args.map(operandNode);
  return Object.freeze({
    as: (alias: string) => {
      assertIdentifier(alias, "alias");
      const source: Record<string | symbol, unknown> = {};
      const visible: FieldNode[] = [];
      for (const [column, kind] of Object.entries(columns)) {
        const field = bindField(alias, alias, column, fieldSpec(kind)) as { readonly node: FieldNode };
        source[column] = field;
        visible.push(field.node);
      }
      for (const [column, kind] of Object.entries(hidden)) source[column] = bindField(alias, alias, column, fieldSpec(kind));
      source[TABLE_FUNCTION] = Object.freeze({ ref: tableFunctionRef(name, alias, nodes), columns: Object.freeze(visible) });
      return Object.freeze(source);
    },
  });
}

const JSON_COLUMNS = {
  key: "text?",
  value: "text?",
  type: "text",
  atom: "text?",
  id: "number",
  parent: "number?",
  fullkey: "text",
  path: "text",
} as const;
const JSON_HIDDEN = { json: "text", root: "text" } as const;

function jsonFunction(name: "json_each" | "json_tree", json: unknown, path: unknown): object {
  return call(name, path === undefined ? [json] : [json, path], JSON_COLUMNS, JSON_HIDDEN);
}

/** json_each(json, path?): one row per direct child of the JSON value (or of the element at path). */
export function jsonEach<J extends JsonArg, P extends TextArg = never>(json: J, path?: P): TableFunctionCall<JsonTreeRow, JsonTreeHidden, ArgsTables<[J, P]>> {
  return jsonFunction("json_each", json, path) as never;
}

/** json_tree(json, path?): one row per element of the JSON value (or of the element at path), recursively. */
export function jsonTree<J extends JsonArg, P extends TextArg = never>(json: J, path?: P): TableFunctionCall<JsonTreeRow, JsonTreeHidden, ArgsTables<[J, P]>> {
  return jsonFunction("json_tree", json, path) as never;
}

const setting = <N extends string>(name: N) => ({ args: "none", columns: { [name]: "number" } }) as { args: "none"; columns: { [C in N]: "number" } };
const textSetting = <N extends string>(name: N) => ({ args: "none", columns: { [name]: "text" } }) as { args: "none"; columns: { [C in N]: "text" } };

/**
 * The table-valued pragmas of the PocketBase 0.40.6 runtime, read-only: a setting pragma takes no argument, since an
 * argument would assign it; pragma_optimize is left out, since reading it runs ANALYZE.
 */
const PRAGMAS = {
  analysis_limit: setting("analysis_limit"),
  application_id: setting("application_id"),
  auto_vacuum: setting("auto_vacuum"),
  automatic_index: setting("automatic_index"),
  busy_timeout: setting("timeout"),
  cache_size: setting("cache_size"),
  cache_spill: setting("cache_spill"),
  cell_size_check: setting("cell_size_check"),
  checkpoint_fullfsync: setting("checkpoint_fullfsync"),
  collation_list: { args: "none", columns: { seq: "number", name: "text" } },
  compile_options: textSetting("compile_options"),
  count_changes: setting("count_changes"),
  data_version: setting("data_version"),
  database_list: { args: "none", columns: { seq: "number", name: "text", file: "text" } },
  default_cache_size: setting("cache_size"),
  defer_foreign_keys: setting("defer_foreign_keys"),
  empty_result_callbacks: setting("empty_result_callbacks"),
  encoding: textSetting("encoding"),
  foreign_key_check: { args: "optional", columns: { table: "text", rowid: "number?", parent: "text", fkid: "number" } },
  foreign_key_list: {
    args: "one",
    columns: { id: "number", seq: "number", table: "text", from: "text", to: "text?", on_update: "text", on_delete: "text", match: "text" },
  },
  foreign_keys: setting("foreign_keys"),
  freelist_count: setting("freelist_count"),
  full_column_names: setting("full_column_names"),
  fullfsync: setting("fullfsync"),
  function_list: { args: "none", columns: { name: "text", builtin: "number", type: "text", enc: "text", narg: "number", flags: "number" } },
  hard_heap_limit: setting("hard_heap_limit"),
  index_info: { args: "one", columns: { seqno: "number", cid: "number", name: "text?" } },
  index_list: { args: "one", columns: { seq: "number", name: "text", unique: "number", origin: "text", partial: "number" } },
  index_xinfo: { args: "one", columns: { seqno: "number", cid: "number", name: "text?", desc: "number", coll: "text?", key: "number" } },
  integrity_check: textSetting("integrity_check"),
  journal_mode: textSetting("journal_mode"),
  journal_size_limit: setting("journal_size_limit"),
  legacy_alter_table: setting("legacy_alter_table"),
  locking_mode: textSetting("locking_mode"),
  max_page_count: setting("max_page_count"),
  module_list: textSetting("name"),
  page_count: setting("page_count"),
  page_size: setting("page_size"),
  pragma_list: textSetting("name"),
  query_only: setting("query_only"),
  quick_check: textSetting("quick_check"),
  read_uncommitted: setting("read_uncommitted"),
  recursive_triggers: setting("recursive_triggers"),
  reverse_unordered_selects: setting("reverse_unordered_selects"),
  schema_version: setting("schema_version"),
  secure_delete: setting("secure_delete"),
  short_column_names: setting("short_column_names"),
  soft_heap_limit: setting("soft_heap_limit"),
  synchronous: setting("synchronous"),
  table_info: { args: "one", columns: { cid: "number", name: "text", type: "text", notnull: "number", dflt_value: "text?", pk: "number" } },
  table_list: { args: "optional", columns: { schema: "text", name: "text", type: "text", ncol: "number", wr: "number", strict: "number" } },
  table_xinfo: {
    args: "one",
    columns: { cid: "number", name: "text", type: "text", notnull: "number", dflt_value: "text?", pk: "number", hidden: "number" },
  },
  temp_store: setting("temp_store"),
  threads: setting("threads"),
  trusted_schema: setting("trusted_schema"),
  user_version: setting("user_version"),
} as const satisfies Record<string, { readonly args: "none" | "one" | "optional"; readonly columns: Columns }>;

type Pragmas = typeof PRAGMAS;
type CamelCase<S extends string> = S extends `${infer H}_${infer R}` ? `${H}${Capitalize<CamelCase<R>>}` : S;
type PragmaFunction<P extends Pragmas[keyof Pragmas]> = P["args"] extends "one"
  ? <T extends TextArg>(name: T) => TableFunctionCall<RowOf<P["columns"]>, unknown, ArgsTables<[T]>>
  : P["args"] extends "optional"
    ? <T extends TextArg = never>(name?: T) => TableFunctionCall<RowOf<P["columns"]>, unknown, ArgsTables<[T]>>
    : () => TableFunctionCall<RowOf<P["columns"]>>;

/** pragmaTable.<camelCase pragma>(...args): the table-valued pragma functions, each a source after as(alias). */
export type PragmaTables = { readonly [K in keyof Pragmas as CamelCase<K>]: PragmaFunction<Pragmas[K]> };

const camelCase = (name: string) => name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** The table-valued pragma functions: pragmaTable.tableInfo("posts").as("c") is pragma_table_info({:p0}) [[c]]. */
export const pragmaTable: PragmaTables = Object.freeze(
  Object.fromEntries(
    Object.entries(PRAGMAS).map(([pragma, { args, columns }]) => {
      const name = `pragma_${pragma}` as const;
      const fn = (...values: unknown[]) => {
        const given = values.length === 1 && values[0] === undefined && args === "optional" ? [] : values;
        const fits = args === "none" ? given.length === 0 : args === "one" ? given.length === 1 : given.length <= 1;
        if (!fits) throw new PbQueryError(`pragmaTable.${camelCase(pragma)}() takes ${args === "none" ? "no argument" : args === "one" ? "one argument" : "at most one argument"}`);
        return call(name, given, columns, {});
      };
      return [camelCase(pragma), fn];
    }),
  ),
) as PragmaTables;
