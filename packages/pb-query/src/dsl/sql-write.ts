import { PbQueryError } from "../ast/errors.js";
import { patchNode } from "../ast/nodes.js";
import { columnValue, sqlWriteNode, writeTableRef, type ColumnValue, type SqlWriteNode } from "../ast/sql.js";
import { META, type AnyTable } from "../schema/tables.js";
import { and, type Condition, type SqlCondition } from "./conditions.js";
import { valueNode, type FieldInfoOf } from "./field.js";
import type { AliasOf } from "./record.js";
import type { StoredValue } from "./sql-expr.js";
import type { CompiledSql } from "./sql.js";

/** Column values in SQL storage form (multi and JSON columns take their JSON text), keyed by field name. */
export type WriteRow<T> = {
  [K in Exclude<keyof T, typeof META> & string]?: StoredValue<FieldInfoOf<T[K]>["def"]>;
};

export interface SqlWrite {
  /** Runs the write guards and renders the statement without executing it. */
  compile(): CompiledSql;
  execute(): void;
}

export interface SqlInsert extends SqlWrite {
  allowProtectedTable(): SqlInsert;
}

export interface SqlInsertStep<T> {
  values(rows: WriteRow<T> | readonly WriteRow<T>[]): SqlInsert;
}

export interface SqlUpdate<T> extends SqlWrite {
  set(values: WriteRow<T>): SqlUpdate<T>;
  where(condition: SqlCondition<AliasOf<T>>): SqlUpdate<T>;
  /** Opts in to updating every row when there is no condition. */
  allRows(): SqlUpdate<T>;
  /** Opts in to writing auth collections and PocketBase system tables. */
  allowProtectedTable(): SqlUpdate<T>;
}

export interface SqlUpdateStep<T> {
  set(values: WriteRow<T>): SqlUpdate<T>;
}

export interface SqlDelete<T extends AnyTable = AnyTable> extends SqlWrite {
  where(condition: SqlCondition<AliasOf<T>>): SqlDelete<T>;
  allRows(): SqlDelete<T>;
  allowProtectedTable(): SqlDelete<T>;
}

export interface SqlWriteStart {
  insertInto<T extends AnyTable>(table: T): SqlInsertStep<T>;
  update<T extends AnyTable>(table: T): SqlUpdateStep<T>;
  deleteFrom<T extends AnyTable>(table: T): SqlDelete<T>;
}

function columnValues(table: AnyTable, values: Readonly<Record<string, unknown>>): ColumnValue[] {
  const fields = table[META].fields;
  return Object.entries(values).map(([column, value]) => {
    if (!Object.prototype.hasOwnProperty.call(fields, column)) {
      throw new PbQueryError(`${column} is not a field of ${table[META].name}`);
    }
    return columnValue(column, valueNode(value));
  });
}

function insertRows(table: AnyTable, rows: readonly Readonly<Record<string, unknown>>[]): (readonly ColumnValue[])[] {
  if (rows.length === 0) throw new PbQueryError("insertInto().values() needs at least one row");
  const converted = rows.map((row) => Object.freeze(columnValues(table, row)));
  if (converted.some((row) => row.length === 0)) throw new PbQueryError("insertInto().values() rows need at least one column");
  const columns = (converted[0] as readonly ColumnValue[]).map(([column]) => column).join(",");
  if (converted.some((row) => row.map(([column]) => column).join(",") !== columns)) {
    throw new PbQueryError("insertInto().values() rows must have the same columns in the same order");
  }
  return converted;
}

/** Builds the immutable SQL write builders; the adapter injects compile (with the guards) and execution. */
export function createWriteStart(compile: (node: SqlWriteNode) => CompiledSql, execute: (compiled: CompiledSql) => void): SqlWriteStart {
  const base = (table: AnyTable, kind: SqlWriteNode["kind"]): SqlWriteNode => {
    const meta = table[META];
    return sqlWriteNode(kind, writeTableRef(meta.name, meta.alias, meta.kind));
  };

  const builder = (table: AnyTable, node: SqlWriteNode): object => {
    const next = (patch: Partial<SqlWriteNode>) => builder(table, patchNode(node, patch));
    return Object.freeze({
      set: (values: Readonly<Record<string, unknown>>) => {
        const assignments = columnValues(table, values);
        if (assignments.length === 0) throw new PbQueryError("update().set() needs at least one column");
        return next({ set: Object.freeze([...node.set, ...assignments]) });
      },
      where: (condition: Condition) => next({ where: and({ node: node.where } as Condition, condition).node }),
      allRows: () => next({ allRows: true }),
      allowProtectedTable: () => next({ allowProtectedTable: true }),
      compile: () => compile(node),
      execute: () => execute(compile(node)),
    });
  };

  return Object.freeze({
    insertInto: (table: AnyTable) =>
      Object.freeze({
        values: (rows: Readonly<Record<string, unknown>> | readonly Readonly<Record<string, unknown>>[]) => {
          const list = Array.isArray(rows) ? rows : [rows as Readonly<Record<string, unknown>>];
          return builder(table, patchNode(base(table, "insert"), { rows: Object.freeze(insertRows(table, list)) }));
        },
      }),
    update: (table: AnyTable) =>
      Object.freeze({ set: (values: Readonly<Record<string, unknown>>) => (builder(table, base(table, "update")) as SqlUpdate<AnyTable>).set(values) }),
    deleteFrom: (table: AnyTable) => builder(table, base(table, "delete")),
  }) as unknown as SqlWriteStart;
}
