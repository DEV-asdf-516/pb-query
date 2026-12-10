import { PbQueryError } from "../ast/errors.js";
import { patchNode, type Scalar } from "../ast/nodes.js";
import { insertValuesNode, outputKey, setValue, sqlWriteNode, writeTableRef, type InsertValuesNode, type SetValue, type WriteNode } from "../ast/sql.js";
import type { DefInfo } from "../schema/fields.js";
import { META, type AnyTable } from "../schema/tables.js";
import { and, type Condition, type SqlCondition } from "./conditions.js";
import { listLength, scalarOf, type FieldInfoOf } from "./field.js";
import type { AliasOf } from "./record.js";
import { operandNode, type AnyExpr, type SetOperandOk, type StoredValue } from "./sql-expr.js";
import type { CompiledSql, SelectOf } from "./sql.js";

/** Column values in SQL storage form (multi and JSON columns take their JSON text), keyed by field name. */
export type WriteRow<T> = {
  [K in Exclude<keyof T, typeof META> & string]?: StoredValue<FieldInfoOf<T[K]>["def"]>;
};

type Columns<T> = Exclude<keyof T, typeof META> & string;

/** update().set() values: per column a stored value or an SQL expression (field, fn.*, add/neg/caseWhen, scalar(), sql`...`). */
export type SetRow<T> = {
  [K in Columns<T>]?: StoredValue<FieldInfoOf<T[K]>["def"]> | AnyExpr;
};

/** Rejects unknown columns and expressions of the wrong type, nullability or table scope (DES-006). */
export type SetCheck<T, V> = {
  [K in keyof V]: K extends Columns<T> ? V[K] & SetOperandOk<V[K], FieldInfoOf<T[K]>["def"], AliasOf<T>> : never;
};

export interface SqlWrite {
  /** Runs the write guards and renders the statement without executing it. */
  compile(): CompiledSql;
  execute(): void;
}

export interface SqlInsert extends SqlWrite {
  allowProtectedTable(): SqlInsert;
}

type InsertValue<D extends DefInfo> = StoredValue<D> | (D["nullable"] extends true ? null : never);

/** Rows an INSERT ... SELECT may produce for T: output keys are fields of T with their stored value types. */
export type InsertSelectRow<T> = { [K in Columns<T>]?: InsertValue<FieldInfoOf<T[K]>["def"]> };

type KnownKeys<T, R> = [Exclude<keyof R, Columns<T>>] extends [never] ? unknown : never;

export interface SqlInsertStep<T> {
  /** INSERT INTO T (output keys) SELECT ...: one statement; output keys must be fields of T. */
  select<R extends InsertSelectRow<T>>(query: SelectOf<R, never> & KnownKeys<T, R>): SqlInsert;
  values(rows: WriteRow<T> | readonly WriteRow<T>[]): SqlInsert;
}

export interface SqlUpdate<T> extends SqlWrite {
  set<const V extends SetRow<T>>(values: V & SetCheck<T, V>): SqlUpdate<T>;
  where(condition: SqlCondition<AliasOf<T>>): SqlUpdate<T>;
  /** Opts in to updating every row when there is no condition. */
  allRows(): SqlUpdate<T>;
  /** Opts in to writing auth collections and PocketBase system tables. */
  allowProtectedTable(): SqlUpdate<T>;
}

export interface SqlUpdateStep<T> {
  set<const V extends SetRow<T>>(values: V & SetCheck<T, V>): SqlUpdate<T>;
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

type InputRow = Readonly<Record<string, unknown>>;

function assertColumn(table: AnyTable, column: string): void {
  if (!Object.prototype.hasOwnProperty.call(table[META].fields, column)) throw new PbQueryError(`${column} is not a field of ${table[META].name}`);
}

/** set() keeps plain values bound; only expression objects become SQL. */
function setValues(table: AnyTable, values: InputRow): SetValue[] {
  const columns = Object.keys(values);
  for (const column of columns) assertColumn(table, column);
  return columns.map((column) => setValue(column, operandNode(values[column])));
}

/** One pass over the rows into a flat cell list; unknown columns and bad values of any row are reported before shape errors. */
function insertValues(table: AnyTable, rows: readonly InputRow[]): InsertValuesNode {
  const count = listLength(rows);
  if (count === 0) throw new PbQueryError("insertInto().values() needs at least one row");
  const columns = Object.keys(rows[0] as InputRow);
  for (let c = 0; c < columns.length; c++) assertColumn(table, columns[c] as string);
  const cells: Scalar[] = [];
  let emptyRow = false;
  let sameColumns = true;
  for (let r = 0; r < count; r++) {
    const row = rows[r] as InputRow;
    const keys = r === 0 ? columns : Object.keys(row);
    if (keys.length === 0) emptyRow = true;
    if (keys.length !== columns.length) sameColumns = false;
    for (let c = 0; c < keys.length; c++) {
      if (keys[c] === columns[c]) continue;
      assertColumn(table, keys[c] as string);
      sameColumns = false;
    }
    for (let c = 0; c < keys.length; c++) {
      const value = row[keys[c] as string];
      cells.push(typeof value === "string" ? value : scalarOf(value));
    }
  }
  if (emptyRow) throw new PbQueryError("insertInto().values() rows need at least one column");
  if (!sameColumns) throw new PbQueryError("insertInto().values() rows must have the same columns in the same order");
  return insertValuesNode(columns, cells);
}

/** Builds the immutable SQL write builders; the adapter injects compile (with the guards) and execution. */
export function createWriteStart(compile: (node: WriteNode) => CompiledSql, execute: (compiled: CompiledSql) => void): SqlWriteStart {
  const base = (table: AnyTable, kind: WriteNode["kind"]): WriteNode => {
    const meta = table[META];
    return sqlWriteNode(kind, writeTableRef(meta.name, meta.alias, meta.kind));
  };

  const builder = (table: AnyTable, node: WriteNode): object => {
    const next = (patch: Partial<WriteNode>) => builder(table, patchNode(node, patch));
    return Object.freeze({
      set: (values: Readonly<Record<string, unknown>>) => {
        const assignments = setValues(table, values);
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
          return builder(table, patchNode(base(table, "insert"), { values: insertValues(table, list) }));
        },
        select: (query: SelectOf<unknown>) => {
          for (const item of query.node.items) assertColumn(table, outputKey(item));
          return builder(table, patchNode(base(table, "insert"), { select: query.node }));
        },
      }),
    update: (table: AnyTable) =>
      Object.freeze({
        set: (values: Readonly<Record<string, unknown>>) => (builder(table, base(table, "update")) as { set(v: Readonly<Record<string, unknown>>): unknown }).set(values),
      }),
    deleteFrom: (table: AnyTable) => builder(table, base(table, "delete")),
  }) as unknown as SqlWriteStart;
}
