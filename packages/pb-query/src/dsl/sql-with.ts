import { PbQueryError } from "../ast/errors.js";
import {
  compoundMember,
  compoundSortNode,
  cteNode,
  cteRef,
  querySlots,
  sqlCompoundNode,
  withClause,
  type CteNode,
  type Slot,
  type SqlCompoundNode,
  type SqlQueryNode,
  type SqlSelectNode,
  type TableRef,
  type WithClause,
} from "../ast/sql.js";
import { assertIdentifier } from "../schema/identifiers.js";
import {
  DERIVED,
  derivedSource,
  scanOf,
  type CompoundOrderTerm,
  type DerivedTable,
  type DistinctAliases,
  type SqlSelectStart,
  type StartWith,
} from "./sql.js";

export const CTE: unique symbol = Symbol("pb-query.cte");

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/**
 * A query a CTE is declared over: a select, compound or VALUES query with row R and positional column types C, which
 * references no table of an enclosing query.
 */
export interface CteQuery<R, C> {
  readonly node: SqlQueryNode;
  readonly row?: R;
  readonly columns?: { readonly types: C };
  readonly outer?: { readonly tables: never };
}

/** The anchor of a recursive CTE: a select whose column types by position (C) the recursive member must fit. */
export interface CteAnchor<R, C> {
  readonly node: SqlSelectNode;
  readonly row?: R;
  readonly columns?: { readonly types: C };
  readonly outer?: { readonly tables: never };
}

/** The recursive member: a select over the CTE itself whose column types by position fit the anchor's. */
export interface CteMember<C> {
  readonly node: SqlSelectNode;
  readonly columns?: { readonly types: C };
  readonly outer?: { readonly tables: never };
}

export interface CteOptions<K extends readonly string[] = readonly string[]> {
  /** name(columns): the CTE's column names by position instead of the query's output keys. */
  readonly columns?: K;
  /** true: AS MATERIALIZED; false: AS NOT MATERIALIZED; absent: SQLite decides. */
  readonly materialized?: boolean;
}

/** R: the anchor's row, whose output keys the recursive query's ORDER BY names. */
export interface RecursiveCteOptions<K extends readonly string[] = readonly string[], R = Record<string, unknown>> extends CteOptions<K> {
  /** true: anchor UNION member, which drops repeated rows and so stops at a cycle; absent or false: UNION ALL. */
  readonly distinct?: boolean;
  /** ORDER BY of the recursive query, after the last member: the order rows leave SQLite's queue, by the anchor's output keys. */
  readonly orderBy?: readonly CompoundOrderTerm<R>[];
  /** LIMIT/OFFSET of the recursive query: non-negative safe integers, rendered literally. */
  readonly limit?: number;
  readonly offset?: number;
}

type HasDuplicate<K extends readonly unknown[], Seen = never> = K extends readonly [infer H, ...infer R]
  ? [H] extends [Seen]
    ? true
    : HasDuplicate<R, Seen | H>
  : false;

/** Rejects a column list of another length than the query's columns, a repeated name, or one for a query without positional types. */
export type CteColumnsCheck<K extends readonly string[], C> = [K] extends [never]
  ? unknown
  : C extends readonly unknown[]
    ? [K["length"], C["length"]] extends [C["length"], K["length"]]
      ? HasDuplicate<K> extends true
        ? never
        : unknown
      : never
    : never;

/** The row of a CTE: the query's row, or with a column list each name taking the column type at its position. */
export type CteRow<R, C, K extends readonly string[]> = [K] extends [never]
  ? R
  : Simplify<{ [I in keyof K & `${number}` as K[I] & string]: I extends keyof C ? C[I] : never }>;

/** cte()/recursiveCte(): a table-like source named N with row R, which withCtes(...) declares for a statement. */
export type CteTable<N extends string = string, R = unknown> = DerivedTable<N, R, never> & { readonly [CTE]: CteNode };

/** The recursive member's reference to the CTE it belongs to. */
export type CteSelf<N extends string = string, R = unknown> = DerivedTable<N, R, never>;

export type AnyCteTable = { readonly [CTE]: CteNode; readonly [DERIVED]: TableRef };

/** The CTE's output keys and slots: the query's, renamed by position by a column list. */
function cteSlots(name: string, slots: readonly (readonly [string, Slot])[], columns: readonly string[] | undefined): (readonly [string, Slot])[] {
  if (columns === undefined) return [...slots];
  if (!Array.isArray(columns) || columns.length !== slots.length) {
    throw new PbQueryError(`CTE ${name} lists ${Array.isArray(columns) ? columns.length : "no"} columns; its query has ${slots.length}`);
  }
  columns.forEach((column, i) => {
    assertIdentifier(column, "CTE column");
    if (columns.indexOf(column) !== i) throw new PbQueryError(`CTE ${name} lists the column ${column} twice`);
  });
  return slots.map(([, slot], i) => [columns[i] as string, slot] as const);
}

function table(definition: CteNode, slots: readonly (readonly [string, Slot])[]): AnyCteTable {
  return derivedSource(cteRef(definition.name), cteSlots(definition.name, slots, definition.columns), { [CTE]: definition }) as unknown as AnyCteTable;
}

/** Whether a query references the CTE named name anywhere, subqueries included. */
function references(query: SqlQueryNode, name: string): boolean {
  const seen = new Set<object>();
  const visit = (value: unknown): boolean => {
    if (typeof value !== "object" || value === null || seen.has(value)) return false;
    seen.add(value);
    if ((value as Partial<{ cte: true; name: string }>).cte === true && (value as TableRef).name === name) return true;
    return Object.values(value).some(visit);
  };
  return visit(query);
}

/** cte(name, query, options?): name [(columns)] AS [[NOT] MATERIALIZED] (query), a source for the statements of withCtes(...). */
export function cte<const N extends string, R, C, const K extends readonly string[] = never>(
  name: N,
  query: CteQuery<R, C>,
  options?: CteOptions<K> & CteColumnsCheck<K, C>,
): CteTable<N, CteRow<R, C, K>> {
  assertIdentifier(name, "CTE name");
  const definition = cteNode(name, query.node, { columns: options?.columns, materialized: options?.materialized });
  return table(definition, querySlots(query.node)) as never;
}

/** A LIMIT/OFFSET count of the recursive query, checked as limit() and offset() check theirs. */
function count(value: number, what: "limit" | "offset"): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new PbQueryError(`${what} must be a non-negative integer, got ${value}`);
  return value;
}

/** The recursive query's ORDER BY over the anchor's output keys, checked as a compound's orderBy() checks its terms. */
function recursiveOrder(name: string, keys: readonly string[], terms: readonly CompoundOrderTerm<Record<string, unknown>>[]) {
  return terms.map((term) => {
    const { key, direction = "asc", nulls } = typeof term === "string" ? { key: term } : term;
    if (!keys.includes(key)) throw new PbQueryError(`orderBy key ${key} is not an output column of the recursive CTE ${name} (${keys.join(", ")})`);
    if (direction !== "asc" && direction !== "desc") throw new PbQueryError(`orderBy direction must be "asc" or "desc", got ${String(direction)}`);
    if (nulls !== undefined && nulls !== "first" && nulls !== "last") throw new PbQueryError(`orderBy nulls must be "first" or "last", got ${String(nulls)}`);
    return compoundSortNode(key, direction, nulls);
  });
}

/**
 * recursiveCte(name, anchor, (self) => member | [member, ...], options?): name AS (anchor UNION ALL member UNION ALL ...
 * [ORDER BY ...] [LIMIT n [OFFSET m]]), or UNION throughout with distinct. self is the CTE as the members read it, with the
 * anchor's columns; every member must reference it and match the anchor's column count and scan kinds.
 */
export function recursiveCte<const N extends string, R, C, const K extends readonly string[] = never>(
  name: N,
  anchor: CteAnchor<R, C>,
  member: (self: CteSelf<N, CteRow<R, C, K>>) => CteMember<NoInfer<C>> | readonly [CteMember<NoInfer<C>>, ...CteMember<NoInfer<C>>[]],
  options?: RecursiveCteOptions<K, NoInfer<R>> & CteColumnsCheck<K, C>,
): CteTable<N, CteRow<R, C, K>> {
  assertIdentifier(name, "CTE name");
  const columns = options?.columns;
  const anchorSlots = querySlots(anchor.node);
  const self = derivedSource(cteRef(name), cteSlots(name, anchorSlots, columns));
  const result = member(self as never);
  const members: readonly CteMember<C>[] = Array.isArray(result) ? result : [result as CteMember<C>];
  if (members.length === 0) throw new PbQueryError(`recursiveCte ${name} needs at least one recursive member`);
  const rest = members.map(({ node: recursive }, n) => {
    const label = `The recursive member${members.length > 1 ? ` ${n + 1}` : ""} of CTE ${name}`;
    if (!references(recursive, name)) throw new PbQueryError(`${label} does not reference ${name}`);
    const memberSlots = querySlots(recursive);
    if (memberSlots.length !== anchorSlots.length) {
      throw new PbQueryError(`${label} has ${memberSlots.length} columns; its anchor has ${anchorSlots.length}`);
    }
    memberSlots.forEach(([key, slot], i) => {
      const [anchorKey, anchorSlot] = anchorSlots[i] as readonly [string, Slot];
      if (scanOf(slot) !== scanOf(anchorSlot)) {
        throw new PbQueryError(`${label} reads ${key} as ${scanOf(slot)}, but the anchor column ${anchorKey} at its position scans as ${scanOf(anchorSlot)}`);
      }
    });
    return compoundMember(options?.distinct !== true, recursive);
  });
  const body: { -readonly [P in keyof SqlCompoundNode]: SqlCompoundNode[P] } = { ...sqlCompoundNode(anchor.node, rest) };
  if (options?.orderBy !== undefined) {
    const keys = anchorSlots.map(([key]) => key);
    body.orderBy = Object.freeze(recursiveOrder(name, keys, options.orderBy as readonly CompoundOrderTerm<Record<string, unknown>>[]));
  }
  if (options?.limit !== undefined) body.limit = count(options.limit, "limit");
  if (options?.offset !== undefined) body.offset = count(options.offset, "offset");
  const definition = cteNode(name, Object.freeze(body), { columns, materialized: options?.materialized, recursive: true });
  return table(definition, querySlots(body)) as never;
}

/**
 * withCtes(...ctes): the select, selectDistinct and values starters of a statement that starts with WITH [RECURSIVE] and
 * the given CTEs, in order; a CTE reads only those before it (and a recursive one itself). startWith is injected by the
 * compiler like the plain starters.
 */
export function createWithCtes(startWith: StartWith) {
  return function withCtes<const T extends readonly [AnyCteTable, ...AnyCteTable[]]>(...ctes: T & DistinctAliases<T>): SqlSelectStart {
    return startWith(cteClause(ctes));
  };
}

/** The WITH clause of withCtes(...ctes), checked: at least one cte() or recursiveCte() declaration, no name twice. Write starters reuse it. */
export function cteClause(ctes: readonly unknown[]): WithClause {
  if (ctes.length === 0) throw new PbQueryError("withCtes() needs at least one cte() or recursiveCte()");
  const definitions = ctes.map((source: unknown) => {
    const definition = typeof source === "object" && source !== null ? (source as Partial<AnyCteTable>)[CTE] : undefined;
    if (definition === undefined) throw new PbQueryError("withCtes() takes cte() and recursiveCte() declarations");
    return definition;
  });
  const names = definitions.map((definition) => definition.name);
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  if (repeated !== undefined) throw new PbQueryError(`withCtes() declares the CTE ${repeated} twice`);
  return withClause(definitions);
}
