import { PbQueryError } from "../ast/errors.js";
import type { FieldNode } from "../ast/nodes.js";
import { jsonRowsRef, rawNode, type JsonRowsRef, type RawScanType } from "../ast/sql.js";
import type { DefInfo, FieldSpec } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { hasExactJsonForm, isField, listLength, type FieldInfoOf } from "./field.js";
import { expr, type ExprInfo, type SqlExpr, type StoredValue } from "./sql-expr.js";

/** Declared kind of a jsonRows column; the "?" forms also accept null. */
export type JsonColumnKind = "text" | "number" | "bool" | "text?" | "number?" | "bool?";
/** A column is declared by a kind, or by a table field whose stored type, nullability and select values it takes. */
export type JsonColumns = Readonly<Record<string, JsonColumnKind | { readonly node: FieldNode }>>;

type KindValue<K> = K extends "text" | "text?" ? string : K extends "number" | "number?" ? number : boolean;
type DefOf<K> = FieldInfoOf<K>["def"] extends infer D extends DefInfo ? D : never;
type BaseValue<K> = K extends JsonColumnKind ? KindValue<K> : StoredValue<DefOf<K>>;
type IsNullable<K> = K extends JsonColumnKind ? (K extends `${string}?` ? true : false) : DefOf<K>["nullable"];
type ColumnValue<K> = BaseValue<K> | (IsNullable<K> extends true ? null : never);

export type JsonRowOf<C extends JsonColumns> = { readonly [K in keyof C]: ColumnValue<C[K]> };

export const JSON_ROWS: unique symbol = Symbol("pb-query.jsonRows");

/** A FROM source over bound JSON rows: each declared column is an SQL expression of its kind, scoped to alias A. */
export type JsonRowsSource<A extends string = string, C extends JsonColumns = JsonColumns> = {
  readonly [JSON_ROWS]: JsonRowsRef & { readonly alias: A };
} & { readonly [K in keyof C]: SqlExpr<ExprInfo<BaseValue<C[K]>, IsNullable<C[K]>, A, never>> };

type ValueKind = "text" | "number" | "bool";
const SCAN: Record<ValueKind, RawScanType> = { text: "TEXT", number: "NUMERIC", bool: "BOOLEAN" };
const TYPEOF: Record<ValueKind, string> = { text: "string", number: "number", bool: "boolean" };

interface Column {
  readonly name: string;
  readonly label: string;
  readonly kind: ValueKind;
  readonly nullable: boolean;
  readonly allowed?: readonly string[];
}

function fieldColumn(name: string, spec: FieldSpec): Column {
  const kind = spec.sqlType === "NUMERIC" ? "number" : spec.sqlType === "BOOLEAN" ? "bool" : "text";
  const column = { name, label: kind, kind, nullable: !spec.notNull } as const;
  // A multi select stores the JSON text of its list, so its values are not the column's values.
  return spec.values === undefined || spec.multi ? column : { ...column, label: `one of ${spec.values.join(", ")}`, allowed: spec.values };
}

function columnOf(name: string, declared: unknown): Column {
  assertIdentifier(name, "jsonRows column");
  if (isField(declared)) return fieldColumn(name, declared.node.spec);
  const label = String(declared);
  const nullable = label.endsWith("?");
  const kind = nullable ? label.slice(0, -1) : label;
  if (kind !== "text" && kind !== "number" && kind !== "bool") throw new PbQueryError(`jsonRows() column ${name} has unknown kind ${label}`);
  return { name, label, kind, nullable };
}

function checkValue(column: Column, value: unknown, row: number): void {
  if (value === null && column.nullable) return;
  const typed = typeof value === TYPEOF[column.kind];
  if (typeof value === "number" && typed && !hasExactJsonForm(value)) {
    throw new PbQueryError(`jsonRows() row ${row} column ${column.name} (${value}) has no exact JSON form; use insertInto().values() or a bound value`);
  }
  if (typed && (column.allowed === undefined || column.allowed.includes(value as string))) return;
  const got = value === null ? "null" : typed ? JSON.stringify(value) : typeof value;
  throw new PbQueryError(`jsonRows() row ${row} column ${column.name} must be ${column.label}, got ${got}`);
}

/**
 * Rows as one bound JSON parameter, read through json_each and json_extract: bulk inserts and per-key updates run as one
 * statement with one binding. Values must match the declared column kinds or fields. Each declared value is read once and
 * the checked value is what gets serialized, so toJSON() or a getter cannot replace it; other properties are dropped.
 */
export function jsonRows<const A extends string, const C extends JsonColumns>(alias: A, rows: readonly JsonRowOf<C>[], columns: C): JsonRowsSource<A, C> {
  assertIdentifier(alias, "alias");
  const declared = Object.entries(columns).map(([name, column]) => columnOf(name, column));
  if (declared.length === 0) throw new PbQueryError("jsonRows() needs at least one column");
  // Without a prototype, "__proto__" is an ordinary column and no inherited toJSON() applies.
  // The list is built here, not by rows.map(): an Array subclass would return its own kind, with its own toJSON().
  const checked: Record<string, unknown>[] = [];
  const count = listLength(rows);
  for (let r = 0; r < count; r++) checked.push(Object.create(null) as Record<string, unknown>);
  for (const column of declared) {
    const { name } = column;
    const unrestricted = column.allowed === undefined && column.kind !== "number" ? TYPEOF[column.kind] : undefined;
    for (let r = 0; r < checked.length; r++) {
      const value = (rows[r] as Readonly<Record<string, unknown>>)[name];
      if (typeof value !== unrestricted) checkValue(column, value, r);
      (checked[r] as Record<string, unknown>)[name] = value;
    }
  }
  const source: Record<string | symbol, unknown> = { [JSON_ROWS]: jsonRowsRef(alias, JSON.stringify(checked)) };
  for (const { name, kind } of declared) source[name] = expr(rawNode(SCAN[kind], [`json_extract([[${alias}.value]], '$.${name}')`], []));
  return Object.freeze(source) as unknown as JsonRowsSource<A, C>;
}
