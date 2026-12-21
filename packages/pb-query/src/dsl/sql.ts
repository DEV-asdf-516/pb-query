import { PbQueryError } from "../ast/errors.js";
import { patchNode, type ConditionNode, type Scalar } from "../ast/nodes.js";
import type { FieldNode, ValueNode } from "../ast/nodes.js";
import {
  compoundMember,
  compoundSortNode,
  constrainedJoinNode,
  copySelectNode,
  derivedRef,
  exprAliasNode,
  fnNode,
  fromSources,
  hasWindow,
  indexedRef,
  itemExpr,
  joinGroupRef,
  joinNode,
  outputKey,
  querySlots,
  resultColumns,
  scanKind,
  sourceAliases,
  sqlCompoundNode,
  sqlSelectNode,
  sqlValuesNode,
  starNode,
  tableRef,
  type ExprNode,
  type JoinGroupRef,
  type JoinNode,
  type SelectItemNode,
  type Slot,
  type SqlCompoundNode,
  type SqlQueryNode,
  type SqlSelectNode,
  type SqlValuesNode,
  type TableRef,
  type TableSource,
  type WithClause,
  type WindowNode,
} from "../ast/sql.js";
import type { DefInfo, FieldSpec } from "../schema/fields.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { META, type AnyTable } from "../schema/tables.js";
import { schemaOf } from "./tables.js";
import { and, type Condition, type SqlCondition } from "./conditions.js";
import { JSON_ROWS, type JsonRowsSource } from "./json-rows.js";
import { TABLE_FUNCTION, type AnyTableFunction, type TableFunctionCols, type TableFunctionTables } from "./table-functions.js";
import { bindField, isField, type AliasedField, type Field, type FieldBase, type FieldInfo, type FieldInfoOf, type Sort } from "./field.js";
import type { AliasOf } from "./record.js";
import {
  operandNode,
  type AliasedExpr,
  type ExprArg,
  type ExprInfo,
  type ExprOf,
  type RawSql,
  type SqlExpr,
  type StarItem,
  type StoredValue,
  type WindowMarker,
  type Windowed,
} from "./sql-expr.js";
import type { WindowSpec } from "./sql-window.js";

export type SqlParams = Record<string, Scalar>;

export interface CompiledSql {
  sql: string;
  params: SqlParams;
}

export type SelectItem = { readonly node: SelectItemNode };

type Simplify<T> = { [K in keyof T]: T[K] } & {};
type UnionToIntersection<U> = (U extends unknown ? (u: U) => void : never) extends (i: infer I) => void ? I : never;

type AnyStar = StarItem<string | true>;
type InfoOf<I> = I extends AliasedField<infer X> ? X : I extends FieldBase<infer X> ? X : never;
type KeyOf<I> = I extends AliasedExpr<ExprInfo, infer A> ? A : I extends AliasedField<FieldInfo, infer A> ? A : InfoOf<I>["name"];
type TableOf<I> = I extends AnyStar
  ? I extends StarItem<infer A>
    ? Extract<A, string>
    : never
  : I extends AliasedExpr<infer E>
    ? E["tables"]
    : InfoOf<I>["table"];

type ExprValue<E extends ExprInfo, Left extends string> =
  | E["value"]
  | (E["nullable"] extends true ? null : never)
  | ([Extract<E["left"], Left>] extends [never] ? never : null);

type ItemValue<I, Left extends string> =
  I extends AliasedExpr<infer E>
    ? ExprValue<E, Left>
    :
        | StoredValue<InfoOf<I>["def"]>
        | (InfoOf<I>["def"]["nullable"] extends true ? null : [TableOf<I>] extends [Left] ? null : never);

/** The aliases a star item covers: every source in scope for star(), its source for starOf(). */
type StarAliases<I, Cols> = I extends StarItem<infer A> ? (A extends true ? keyof Cols & string : A) : never;
type StarArg<I> = I extends StarItem<infer A> ? A : never;
/** star() is in the select list: it reads each USING/NATURAL merged column once, with its merged value. */
type MergedView<S extends readonly unknown[]> = true extends StarArg<S[number]> ? true : false;

declare const HIDDEN: unique symbol;
declare const MERGED: unique symbol;
declare const MIXED: unique symbol;
/**
 * Cols after USING/NATURAL joins also carry, by `alias.column` key: the joined source's merged columns star() leaves out
 * (HIDDEN), the merged value star() reads for the left column after a RIGHT or FULL join (MERGED), and the merged columns
 * whose two sides scan differently (MIXED).
 */
type HiddenOf<Cols> = Cols extends { readonly [HIDDEN]?: infer H } ? keyof NonNullable<H> : never;
type MergedOf<Cols> = Cols extends { readonly [MERGED]?: infer M } ? NonNullable<M> : Record<never, never>;
type MixedOf<Cols> = Cols extends { readonly [MIXED]?: infer M } ? keyof NonNullable<M> : never;
type Key<A, C> = `${A & string}.${C & string}`;

/** The value star() reads for column C of alias A: its merged value, else the declared one, null when A is null-extended. */
type StarValue<Cols, Left, A, C> = A extends string
  ? Key<A, C> extends keyof MergedOf<Cols>
    ? MergedOf<Cols>[Key<A, C>]
    : A extends keyof Cols
      ? C extends keyof Cols[A]
        ? Cols[A][C] | (A extends Left ? null : never)
        : never
      : never
  : never;

type StarRowOf<A, Left extends string, Cols, View> = A extends keyof Cols
  ? View extends true
    ? { [K in keyof Cols[A] as Key<A, K> extends HiddenOf<Cols> ? never : K]: StarValue<Cols, Left, A, K> }
    : { [K in keyof Cols[A]]: Cols[A][K] | (A extends Left ? null : never) }
  : never;

/**
 * Output row: one key per select item (field name or .as() alias) and the declared columns of each star item's sources;
 * LEFT JOINed columns and nullable storage add null. Cols are the declared columns of the sources in scope, by alias.
 */
export type SqlRow<S extends readonly SelectItem[], Left extends string, Cols = unknown> = Simplify<
  {
    [I in Exclude<S[number], AnyStar> as KeyOf<I>]: ItemValue<I, Left>;
  } & UnionToIntersection<StarRowOf<StarAliases<S[number], Cols>, Left, Cols, MergedView<S>>>
>;

type HasDuplicateKey<S extends readonly unknown[], Seen = never> = S extends readonly [infer H, ...infer R]
  ? H extends AnyStar
    ? HasDuplicateKey<R, Seen>
    : [KeyOf<H>] extends [Seen]
      ? true
      : HasDuplicateKey<R, Seen | KeyOf<H>>
  : false;

type StarKeys<A, Cols, View> = A extends keyof Cols
  ? View extends true
    ? { [K in keyof Cols[A]]: Key<A, K> extends HiddenOf<Cols> ? never : K }[keyof Cols[A]]
    : keyof Cols[A]
  : never;
/** Output keys a star item shares with another select item or another star source. */
type StarClash<S extends readonly unknown[], Cols, View = MergedView<S>, Al = StarAliases<S[number], Cols>, All = Al> = Al extends keyof Cols
  ? Extract<StarKeys<Al, Cols, View>, KeyOf<Exclude<S[number], AnyStar>> | StarKeys<Exclude<All, Al>, Cols, View>>
  : never;

/** Rejects select lists whose output keys collide until one of them is aliased with .as(). */
export type UniqueKeys<S extends readonly unknown[]> = HasDuplicateKey<S> extends true ? never : unknown;

/** Tables referenced by the select items, as the initial Refs of a query. */
export type ItemTables<S extends readonly SelectItem[]> = TableOf<S[number]>;

/**
 * Refs are every table the query's columns and conditions reference. Terminal calls take an impossible argument while a
 * referenced table is missing from FROM/JOIN; a subquery's missing tables are its correlated references to the enclosing query.
 */
export type ScopeCheck<Refs extends string, Scope extends string> = [Exclude<Refs, Scope>] extends [never]
  ? []
  : [tableNotInFromOrJoin: Exclude<Refs, Scope>];

/**
 * ScopeCheck, after checks that no star item repeats an output key of the select list and that star() reads no merged
 * column whose two sides scan differently.
 */
export type SelectCheck<Refs extends string, Scope extends string, S extends readonly unknown[], Cols> = [StarClash<S, Cols>] extends [never]
  ? [MergedView<S> extends true ? MixedOf<Cols> : never] extends [never]
    ? ScopeCheck<Refs, Scope>
    : [mergedColumnScanTypesDiffer: MixedOf<Cols>]
  : [duplicateOutputKey: StarClash<S, Cols>];

/** Terminal check for compound queries, whose members' unresolved tables were already collected. */
export type NoOuterRefs<Free extends string> = [Free] extends [never] ? [] : [tableNotInFromOrJoin: Free];

export type NewAlias<T, Scope extends string> = [Extract<SourceAlias<T>, Scope>] extends [never] ? unknown : never;

export const DERIVED: unique symbol = Symbol("pb-query.derived");
export const JOIN_GROUP: unique symbol = Symbol("pb-query.joinGroup");
export const INDEXED: unique symbol = Symbol("pb-query.indexed");
/** The declared columns a joinGroup() or indexedBy() source gives star(). */
const COLUMNS: unique symbol = Symbol("pb-query.columns");
/** The FROM and JOIN sources of a select builder, whose declared columns USING and NATURAL joins merge. */
const SCOPE: unique symbol = Symbol("pb-query.scope");
const NONE: readonly never[] = Object.freeze([]);

/** A select builder as its shared methods see it. */
interface Built {
  readonly node: SqlSelectNode;
  readonly [SCOPE]?: readonly FromSource[];
}
declare const GROUP_TYPES: unique symbol;
declare const INDEXED_TABLE: unique symbol;
declare const OUTER: unique symbol;
/** Marks the fields of a derived table: they are query output keys, not stored columns. */
export declare const DERIVED_FIELD: unique symbol;

/** A BLOB column takes the text kind its runtime spec has, so its stored value stays Uint8Array instead of the JSON text. */
type DerivedKind<V> = [V] extends [string] ? "text" : [V] extends [number] ? "number" : [V] extends [boolean] ? "bool" : [V] extends [Uint8Array] ? "text" : "json";
export type DerivedDef<V> = DefInfo<DerivedKind<NonNullable<V>>, NonNullable<V>, false, null extends V ? true : false, false, false, never, never, false>;

/**
 * A subquery as a FROM/JOIN source, (SELECT ...) [[A]]: each output key of row R is a field of alias A with the
 * subquery's value type and nullability. F: tables the subquery references from the enclosing query.
 */
export type DerivedTable<A extends string = string, R = unknown, F extends string = string> = {
  readonly [DERIVED]: TableRef & { readonly alias: A; readonly [OUTER]?: (outer: F) => void };
} & { readonly [K in keyof R & string]: Field<A, K, DerivedDef<R[K]>> & { readonly [DERIVED_FIELD]?: true } };

export type AnyDerivedTable = { readonly [DERIVED]: TableRef };

/** indexedBy()/notIndexed(): a table source with an index hint. */
export interface IndexedTable<T extends AnyTable = AnyTable> {
  readonly [INDEXED]: TableRef & { readonly alias: AliasOf<T> };
  readonly [INDEXED_TABLE]?: T;
}

interface GroupTypes {
  scope: string;
  left: string;
  outer: string;
  cols: unknown;
}

/** A table source that joinGroup() accepts and joins. */
export type GroupSource = AnyTable | AnyDerivedTable | IndexedTable | AnyJoinGroup;

export interface JoinGroupStep<Scope extends string, Left extends string, Refs extends string, Cols> {
  on<X extends string = never>(condition: SqlCondition<X>): JoinGroup<Scope, Left, Refs | X, Cols>;
}

/**
 * joinGroup(): a parenthesized join usable wherever a table source is. Scope: its aliases; Left: those its own LEFT JOINs
 * null-extend; Refs: tables its derived sources and ON conditions reference; Cols: its declared columns by alias.
 */
export interface JoinGroup<Scope extends string = string, Left extends string = string, Refs extends string = string, Cols = unknown> {
  readonly [JOIN_GROUP]: JoinGroupRef;
  readonly [GROUP_TYPES]?: { scope: Scope; left: Left; outer: Exclude<Refs, Scope>; cols: Cols };
  innerJoin<T extends GroupSource>(table: JoinSource<T, Scope>): JoinGroupStep<Scope | SourceAlias<T>, Left | LeftOf<T>, Refs | OuterOf<T>, Cols & ColsOf<T>>;
  leftJoin<T extends GroupSource>(table: JoinSource<T, Scope>): JoinGroupStep<Scope | SourceAlias<T>, Left | SourceAlias<T>, Refs | OuterOf<T>, Cols & ColsOf<T>>;
  crossJoin<T extends GroupSource>(table: JoinSource<T, Scope>): JoinGroupStep<Scope | SourceAlias<T>, Left | LeftOf<T>, Refs | OuterOf<T>, Cols & ColsOf<T>>;
}

export type AnyJoinGroup = { readonly [JOIN_GROUP]: JoinGroupRef };

type GroupTypesOf<T> = T extends { readonly [GROUP_TYPES]?: infer G extends GroupTypes } ? G : never;

/** Enclosing-query tables a derived table or join group references; none for stored tables. */
export type OuterOf<T> = T extends { readonly [DERIVED]: { readonly [OUTER]?: (outer: infer F extends string) => void } }
  ? F
  : T extends AnyJoinGroup
    ? GroupTypesOf<T>["outer"]
    : never;

/** Aliases a source's own LEFT JOINs null-extend: those inside a join group. */
export type LeftOf<T> = T extends AnyJoinGroup ? GroupTypesOf<T>["left"] : never;

/** Declared columns of a table or derived table: each field's stored value, null when it is nullable. */
type FieldRow<T> = {
  -readonly [K in keyof T as [FieldInfoOf<T[K]>] extends [never] ? never : K]: StoredValue<FieldInfoOf<T[K]>["def"]> | (FieldInfoOf<T[K]>["def"]["nullable"] extends true ? null : never);
};

/** The declared columns a source gives star(), by alias; jsonRows() sources give none. */
export type ColsOf<T> = T extends AnyJoinGroup
  ? GroupTypesOf<T>["cols"]
  : T extends AnyTableFunction
    ? TableFunctionCols<T>
    : T extends IndexedTable<infer X>
      ? { [A in AliasOf<X>]: FieldRow<X> }
      : T extends JsonRowsSource
        ? unknown
        : { [A in SourceAlias<T>]: FieldRow<T> };

/**
 * SQLite has no LATERAL: a joined derived table may reference enclosing queries, not the tables it is joined to. A table
 * function's arguments read only the sources to its left.
 */
export type NoSiblingRefs<T, Scope extends string> = [Extract<OuterOf<T>, Scope> | Exclude<TableFunctionTables<T>, Scope>] extends [never] ? unknown : never;

/** A JOIN source: a table, derived table or table function that is new to the query and references only what it may. */
export type JoinSource<T, Scope extends string> = T & NewAlias<T, Scope> & NoSiblingRefs<T, Scope>;

export type GroupItem = { readonly node: ExprNode } | RawSql<unknown, string, boolean>;
type GroupTables<G> = G extends FieldBase<infer I> ? I["table"] : G extends SqlExpr<infer E> ? (E extends Windowed ? WindowMarker : E["tables"]) : never;

/** Rejects GROUP BY expressions over tables missing from FROM/JOIN. */
export type GroupInScope<G extends readonly unknown[], Scope extends string> = [Exclude<GroupTables<G[number]>, Scope>] extends [never]
  ? unknown
  : never;

/** What using() and a NATURAL join read of the join they finish: its kind, and the columns and NULL extension of both sides. */
export interface JoinSides {
  kind: JoinNode["kind"];
  left: unknown;
  leftNull: string;
  right: unknown;
  rightNull: string;
}

export type JoinSidesOf<K extends JoinNode["kind"], Cols, Left extends string, T> = { kind: K; left: Cols; leftNull: Left; right: ColsOf<T>; rightNull: LeftOf<T> };

type NamesOf<Cols> = { [A in keyof Cols & string]: keyof Cols[A] & string }[keyof Cols & string];
/** A column a USING or NATURAL join can merge: declared on both sides. */
export type UsingColumn<J extends JoinSides> = Extract<NamesOf<J["left"]>, NamesOf<J["right"]>>;

/** Aliases of Cols that declare column C, visible to star(). */
type WithColumn<Cols, C> = { [A in keyof Cols & string]: C extends keyof Cols[A] ? (Key<A, C> extends HiddenOf<Cols> ? never : A) : never }[keyof Cols & string];
type LeftValue<J extends JoinSides, C> = StarValue<J["left"], J["leftNull"], WithColumn<J["left"], C>, C>;
type RightValue<J extends JoinSides, C> = StarValue<J["right"], J["rightNull"], WithColumn<J["right"], C>, C>;
/** RIGHT: a matched row reads the left value, an unmatched right row the right one; FULL: either side may be missing. */
type MergedValue<J extends JoinSides, C> = J["kind"] extends "full" ? LeftValue<J, C> | RightValue<J, C> : NonNullable<LeftValue<J, C>> | RightValue<J, C>;
type ScanOf<V> = [V] extends [string] ? "TEXT" : [V] extends [number] ? "NUMERIC" : [V] extends [boolean] ? "BOOLEAN" : [V] extends [Uint8Array] ? "BLOB" : "TEXT";
type Mixed<J extends JoinSides, C> = [ScanOf<NonNullable<LeftValue<J, C>>>] extends [ScanOf<NonNullable<RightValue<J, C>>>] ? never : C;

/**
 * Cols after a USING or NATURAL join merging columns C: star() leaves out the joined source's copy; after a RIGHT or FULL
 * join it reads the left copy as the merged value.
 */
export type MergedCols<Cols, J extends JoinSides, C extends string> = J["kind"] extends "right" | "full"
  ? Omit<Cols, typeof MERGED> & {
      readonly [HIDDEN]?: { [K in C as Key<WithColumn<J["right"], K>, K>]: true };
      readonly [MERGED]?: Omit<MergedOf<Cols>, Key<WithColumn<J["left"], C>, C>> & { [K in C as Key<WithColumn<J["left"], K>, K>]: MergedValue<J, K> };
      readonly [MIXED]?: { [K in Mixed<J, C> as Key<WithColumn<J["left"], K>, K>]: true };
    }
  : Cols & { readonly [HIDDEN]?: { [K in C as Key<WithColumn<J["right"], K>, K>]: true } };

/** A RIGHT or FULL join null-extends the merged columns already in scope. */
export type NullMerged<Cols> = [keyof MergedOf<Cols>] extends [never]
  ? Cols
  : Omit<Cols, typeof MERGED> & { readonly [MERGED]?: { [K in keyof MergedOf<Cols>]: MergedOf<Cols>[K] | null } };

export interface SqlJoinStep<S extends readonly SelectItem[], Scope extends string, Left extends string, Refs extends string, Cols = unknown, J extends JoinSides = never> {
  on<X extends string = never>(condition: SqlCondition<X>): SqlSelect<S, Scope, Left, Refs | X, Cols>;
  /** USING (columns): each declared on both sides; star() reads a merged column once. */
  using<const C extends readonly [UsingColumn<J>, ...UsingColumn<J>[]]>(...columns: C): SqlSelect<S, Scope, Left, Refs, MergedCols<Cols, J, C[number]>>;
  /** No join constraint: every pair of rows, null-extended as the join kind says. */
  withoutOn(): SqlSelect<S, Scope, Left, Refs, Cols>;
}

/** The join methods of a select, which a select without FROM lacks. */
export type SelectJoinMethod =
  | "innerJoin"
  | "leftJoin"
  | "crossJoin"
  | "rightJoin"
  | "fullJoin"
  | "naturalJoin"
  | "naturalLeftJoin"
  | "naturalRightJoin"
  | "naturalFullJoin";

/**
 * Any select whose row type is R; the members of a compound query. F: tables it references from an enclosing query.
 * C: the value types of its columns by position, which a VALUES member is checked against.
 */
export interface SelectOf<R, F extends string = string, C = unknown> {
  readonly node: SqlSelectNode;
  readonly row?: R;
  readonly outer?: { readonly tables: F };
  readonly columns?: { readonly types: C };
}

/** A VALUES compound member: its column value types by position must fit C, the first member's. */
export interface ValuesMember<C> {
  readonly node: SqlValuesNode;
  readonly columns?: { readonly types: C };
}

/** Column value types of a select list by position; never with a star item, whose columns have no position in the type. */
export type SelectColumns<S extends readonly unknown[], Left extends string> = [Extract<S[number], AnyStar>] extends [never]
  ? { -readonly [K in keyof S]: ItemValue<S[K], Left> }
  : never;

/** A LIMIT/OFFSET count: a non-negative safe integer (rendered literally) or a number-valued expression over no table. */
export type PagingCount = number | SqlExpr<ExprInfo<number, boolean, never, string>>;

/** A compound ORDER BY term: an output key, ascending, or the key with its direction and NULL placement. */
export type CompoundOrderTerm<R> =
  | (keyof R & string)
  | { readonly key: keyof R & string; readonly direction?: "asc" | "desc"; readonly nulls?: "first" | "last" };

/** C: the first member's column value types by position, which every VALUES member is checked against. */
export interface SqlCompound<R, Free extends string = never, C = never> {
  readonly node: SqlCompoundNode;
  readonly row?: R;
  readonly outer?: { readonly tables: Free };
  readonly columns?: { readonly types: C };
  union<F extends string = never>(query: SelectOf<R, F> | ValuesMember<C>): SqlCompound<R, Free | F, C>;
  unionAll<F extends string = never>(query: SelectOf<R, F> | ValuesMember<C>): SqlCompound<R, Free | F, C>;
  intersect<F extends string = never>(query: SelectOf<R, F> | ValuesMember<C>): SqlCompound<R, Free | F, C>;
  except<F extends string = never>(query: SelectOf<R, F> | ValuesMember<C>): SqlCompound<R, Free | F, C>;
  /** ORDER BY over the whole result's output columns, after the last member. */
  orderBy(...terms: CompoundOrderTerm<R>[]): SqlCompound<R, Free, C>;
  limit(count: PagingCount): SqlCompound<R, Free, C>;
  offset(count: PagingCount): SqlCompound<R, Free, C>;
  compile(...check: NoOuterRefs<Free>): CompiledSql;
  as<const A extends string>(alias: A): DerivedTable<A, R, Free>;
}

/** A source a join accepts: a table, derived table, index-hinted table or join group. */
export type JoinableSource = AnyTable | AnyDerivedTable | IndexedTable | AnyJoinGroup | AnyTableFunction;

export interface SqlSelect<S extends readonly SelectItem[], Scope extends string, Left extends string, Refs extends string = never, Cols = unknown> {
  readonly node: SqlSelectNode;
  readonly row?: SqlRow<S, Left, Cols>;
  readonly outer?: { readonly tables: Exclude<Refs, Scope> };
  readonly columns?: { readonly types: SelectColumns<S, Left> };
  innerJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): SqlJoinStep<S, Scope | SourceAlias<T>, Left | LeftOf<T>, Refs | OuterOf<T>, Cols & ColsOf<T>, JoinSidesOf<"inner", Cols, Left, T>>;
  leftJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): SqlJoinStep<S, Scope | SourceAlias<T>, Left | SourceAlias<T>, Refs | OuterOf<T>, Cols & ColsOf<T>, JoinSidesOf<"left", Cols, Left, T>>;
  /** CROSS JOIN ... ON: SQLite keeps the written left-to-right loop order instead of reordering the join. */
  crossJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): SqlJoinStep<S, Scope | SourceAlias<T>, Left | LeftOf<T>, Refs | OuterOf<T>, Cols & ColsOf<T>, JoinSidesOf<"cross", Cols, Left, T>>;
  /** RIGHT JOIN: every source already in scope is null-extended. */
  rightJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): SqlJoinStep<S, Scope | SourceAlias<T>, Left | Scope | LeftOf<T>, Refs | OuterOf<T>, NullMerged<Cols> & ColsOf<T>, JoinSidesOf<"right", Cols, Left, T>>;
  /** FULL JOIN: the sources in scope and the joined source are null-extended. */
  fullJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): SqlJoinStep<S, Scope | SourceAlias<T>, Left | Scope | SourceAlias<T>, Refs | OuterOf<T>, NullMerged<Cols> & ColsOf<T>, JoinSidesOf<"full", Cols, Left, T>>;
  /** NATURAL JOIN: USING the declared columns both sides share. */
  naturalJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): SqlSelect<S, Scope | SourceAlias<T>, Left | LeftOf<T>, Refs | OuterOf<T>, MergedCols<Cols & ColsOf<T>, JoinSidesOf<"inner", Cols, Left, T>, UsingColumn<JoinSidesOf<"inner", Cols, Left, T>>>>;
  naturalLeftJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): SqlSelect<S, Scope | SourceAlias<T>, Left | SourceAlias<T>, Refs | OuterOf<T>, MergedCols<Cols & ColsOf<T>, JoinSidesOf<"left", Cols, Left, T>, UsingColumn<JoinSidesOf<"left", Cols, Left, T>>>>;
  naturalRightJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): SqlSelect<
    S,
    Scope | SourceAlias<T>,
    Left | Scope | LeftOf<T>,
    Refs | OuterOf<T>,
    MergedCols<NullMerged<Cols> & ColsOf<T>, JoinSidesOf<"right", Cols, Left, T>, UsingColumn<JoinSidesOf<"right", Cols, Left, T>>>
  >;
  naturalFullJoin<T extends JoinableSource>(
    table: JoinSource<T, Scope>,
  ): SqlSelect<
    S,
    Scope | SourceAlias<T>,
    Left | Scope | SourceAlias<T>,
    Refs | OuterOf<T>,
    MergedCols<NullMerged<Cols> & ColsOf<T>, JoinSidesOf<"full", Cols, Left, T>, UsingColumn<JoinSidesOf<"full", Cols, Left, T>>>
  >;
  where<X extends string = never>(condition: SqlCondition<X>): SqlSelect<S, Scope, Left, Refs | X, Cols>;
  groupBy<const G extends readonly GroupItem[]>(...items: G & GroupInScope<G, Scope>): SqlSelect<S, Scope, Left, Refs, Cols>;
  having<X extends string = never>(condition: SqlCondition<X>): SqlSelect<S, Scope, Left, Refs | X, Cols>;
  orderBy(...sorts: Sort<Scope, string, unknown>[]): SqlSelect<S, Scope, Left, Refs, Cols>;
  limit(count: PagingCount): SqlSelect<S, Scope, Left, Refs, Cols>;
  offset(count: PagingCount): SqlSelect<S, Scope, Left, Refs, Cols>;
  /** WINDOW name AS (spec): a window over() reads by name in this select. */
  window<T extends string = never>(name: string, spec: WindowSpec<T>): SqlSelect<S, Scope, Left, Refs | T, Cols>;
  union<F extends string = never>(
    query: SelectOf<SqlRow<S, Left, Cols>, F> | ValuesMember<SelectColumns<S, Left>>,
  ): SqlCompound<SqlRow<S, Left, Cols>, Exclude<Refs, Scope> | F, SelectColumns<S, Left>>;
  unionAll<F extends string = never>(
    query: SelectOf<SqlRow<S, Left, Cols>, F> | ValuesMember<SelectColumns<S, Left>>,
  ): SqlCompound<SqlRow<S, Left, Cols>, Exclude<Refs, Scope> | F, SelectColumns<S, Left>>;
  intersect<F extends string = never>(
    query: SelectOf<SqlRow<S, Left, Cols>, F> | ValuesMember<SelectColumns<S, Left>>,
  ): SqlCompound<SqlRow<S, Left, Cols>, Exclude<Refs, Scope> | F, SelectColumns<S, Left>>;
  except<F extends string = never>(
    query: SelectOf<SqlRow<S, Left, Cols>, F> | ValuesMember<SelectColumns<S, Left>>,
  ): SqlCompound<SqlRow<S, Left, Cols>, Exclude<Refs, Scope> | F, SelectColumns<S, Left>>;
  compile(...check: SelectCheck<Refs, Scope, S, Cols>): CompiledSql;
  as<const A extends string>(alias: A): DerivedTable<A, SqlRow<S, Left, Cols>, Exclude<Refs, Scope>>;
}

/** Alias of a source: a table's alias, a jsonRows() or table function alias, a derived table's alias, every alias of a join group. */
export type SourceAlias<T> = T extends JsonRowsSource<infer A>
  ? A
  : T extends { readonly [TABLE_FUNCTION]: { readonly ref: { readonly alias: infer A extends string } } }
    ? A
    : T extends { readonly [DERIVED]: { readonly alias: infer A extends string } }
      ? A
      : T extends AnyJoinGroup
        ? GroupTypesOf<T>["scope"]
        : T extends IndexedTable<infer X>
          ? AliasOf<X>
          : AliasOf<T>;

/** A FROM source. */
export type FromSource = JoinableSource | JsonRowsSource;

/** Rejects a FROM list that repeats an alias or whose table function reads a source not to its left. */
export type DistinctAliases<T extends readonly unknown[], Seen extends string = never> = T extends readonly [infer H, ...infer R]
  ? [Extract<SourceAlias<H>, Seen> | Exclude<TableFunctionTables<H>, Seen>] extends [never]
    ? DistinctAliases<R, Seen | SourceAlias<H>>
    : never
  : unknown;

/**
 * select(...) before from(): a select without FROM that can already run, plus from() with one or more sources, rendered
 * FROM a, b, ... Joins need from().
 */
export interface SqlSelectStep<S extends readonly SelectItem[]> extends Omit<SqlSelect<S, never, never, ItemTables<S>>, SelectJoinMethod> {
  from<const T extends readonly [FromSource, ...FromSource[]]>(
    ...sources: T & DistinctAliases<T>
  ): SqlSelect<S, SourceAlias<T[number]>, LeftOf<T[number]>, ItemTables<S> | OuterOf<T[number]>, UnionToIntersection<ColsOf<T[number]>>>;
}

/** A row of values(): one cell per column, a plain value (bound) or an expression. */
export type ValuesRow = readonly [ExprArg, ...ExprArg[]];

type ValuesColumns<R extends readonly ValuesRow[]> = Extract<keyof R[0], `${number}`>;
type CellOf<Row, K> = K extends keyof Row ? Row[K] : never;
/** A plain cell is bound, so its literal type widens to the value kind; an expression keeps its value type. */
type CellValue<C> = C extends { readonly node: unknown }
  ? NonNullable<ExprOf<C>["value"]>
  : C extends string
    ? string
    : C extends number
      ? number
      : C extends boolean
        ? boolean
        : C extends Date
          ? string
          : C;
type ColumnValue<R extends readonly ValuesRow[], K> =
  | CellValue<CellOf<R[number], K>>
  | (true extends ExprOf<CellOf<R[number], K>>["nullable"] ? null : never);

/** The row of values(...rows): column1..N, each the union of its cells' values, nullable when any cell is. */
export type ValuesRowOf<R extends readonly ValuesRow[]> = Simplify<{
  [K in ValuesColumns<R> as K extends `${infer N extends number}` ? `column${PlusOne<N>}` : never]: ColumnValue<R, K>;
}>;
type PlusOne<N extends number> = [unknown, ...Tuple<N>]["length"] & number;
type Tuple<N extends number, T extends unknown[] = []> = T["length"] extends N ? T : Tuple<N, [...T, unknown]>;

/** The column value types of values(...rows) by position. */
export type ValuesColumnTypes<R extends readonly ValuesRow[]> = RowColumnTypes<R[0], R>;
type RowColumnTypes<Row extends readonly unknown[], R extends readonly ValuesRow[]> = { -readonly [K in keyof Row]: ColumnValue<R, K> };

/** Rejects rows of different lengths. */
export type SameArity<R extends readonly unknown[][] | readonly (readonly unknown[])[]> = R[number]["length"] extends R[0]["length"] ? unknown : never;

/**
 * values(...rows): VALUES (...), (...), usable as a query, through as() as a derived table, and as a compound member,
 * whose columns C are matched by position.
 */
export interface SqlValues<R, C = unknown> {
  readonly node: SqlValuesNode;
  readonly row?: R;
  readonly columns?: { readonly types: C };
  compile(): CompiledSql;
  as<const A extends string>(alias: A): DerivedTable<A, R, never>;
}

export interface SqlSelectStart {
  select<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): SqlSelectStep<S>;
  selectDistinct<const S extends readonly SelectItem[]>(...items: S & UniqueKeys<S>): SqlSelectStep<S>;
  values<const R extends readonly [ValuesRow, ...ValuesRow[]]>(...rows: R & SameArity<R>): SqlValues<ValuesRowOf<R>, ValuesColumnTypes<R>>;
}

export type AnySqlSelect = SqlSelect<readonly SelectItem[], string, string, string>;
export type AnySqlCompound = SqlCompound<unknown, string>;

function refOf(table: FromSource): TableSource {
  if (JSON_ROWS in table) return table[JSON_ROWS];
  if (TABLE_FUNCTION in table) return table[TABLE_FUNCTION].ref;
  if (DERIVED in table) return table[DERIVED];
  if (JOIN_GROUP in table) return table[JOIN_GROUP];
  if (INDEXED in table) return table[INDEXED];
  const meta = table[META];
  return tableRef(meta.name, meta.alias, schemaOf(table));
}

/** The declared columns a source gives star(); a jsonRows() source has none, so star() cannot cover it. */
function columnsOf(source: FromSource): readonly FieldNode[] {
  if (JSON_ROWS in source) throw new PbQueryError("star() cannot cover a jsonRows() source: select its columns instead");
  if (TABLE_FUNCTION in source) return source[TABLE_FUNCTION].columns;
  if (COLUMNS in source) return (source as { readonly [COLUMNS]: readonly FieldNode[] })[COLUMNS];
  return Object.values(source)
    .filter(isField)
    .map((field) => field.node);
}

/** star() items take the columns of the sources added to the query; then no output key may repeat. */
function withSources(items: readonly SelectItemNode[], sources: readonly FromSource[]): readonly SelectItemNode[] {
  if (!items.some((item) => item.kind === "star" && item.alias === undefined)) return items;
  const added = sources.flatMap((source) => columnsOf(source));
  const resolved = items.map((item) => (item.kind === "star" && item.alias === undefined ? starNode(undefined, [...item.columns, ...added]) : item));
  uniqueKeys(resolved);
  return Object.freeze(resolved);
}

function uniqueKeys(items: readonly SelectItemNode[]): void {
  const keys = new Set<string>();
  for (const item of resultColumns(items)) {
    const key = outputKey(item);
    if (keys.has(key)) throw new PbQueryError(`Duplicate output key ${key}; alias one of the columns with .as()`);
    keys.add(key);
  }
}

/**
 * star() items after a join take the joined source's columns, except the columns a USING or NATURAL join merges, which star()
 * reads once. After a RIGHT or FULL join an unmatched right row fills a merged column, so star() reads it as COALESCE(left,
 * right): one scan slot reads both only when they scan alike.
 */
function joinedItems(items: readonly SelectItemNode[], table: JoinableSource, kind: JoinNode["kind"], merged: readonly string[]): readonly SelectItemNode[] {
  if (merged.length === 0) return withSources(items, [table]);
  if (!items.some((item) => item.kind === "star" && item.alias === undefined)) return items;
  const added = columnsOf(table);
  const outer = kind === "right" || kind === "full";
  const resolved = items.map((item) => {
    if (item.kind !== "star" || item.alias !== undefined) return item;
    const columns = item.columns.map((column) => {
      const name = outputKey(column);
      const right = outer && merged.includes(name) ? added.find((field) => field.name === name) : undefined;
      if (right === undefined) return column;
      const left = itemExpr(column);
      if (scanKind(left) !== scanKind(right)) {
        throw new PbQueryError(
          `star() cannot read the merged column ${name} of a ${kind.toUpperCase()} JOIN: one side scans as ${scanKind(left)}, the other as ${scanKind(right)}; select source-qualified columns instead`,
        );
      }
      return exprAliasNode(fnNode("coalesce", [left, right]), name);
    });
    return starNode(undefined, [...columns, ...added.filter((field) => !merged.includes(field.name))]);
  });
  uniqueKeys(resolved);
  return Object.freeze(resolved);
}

/** Declared column names of sources; a jsonRows() source declares none. */
function declaredNames(sources: readonly FromSource[]): Set<string> {
  return new Set(sources.flatMap((source) => (JSON_ROWS in source ? [] : columnsOf(source).map((field) => field.name))));
}

function usingColumns(scope: readonly FromSource[], table: JoinableSource, columns: readonly string[]): readonly string[] {
  if (columns.length === 0) throw new PbQueryError("using() needs at least one column");
  const left = declaredNames(scope);
  const right = declaredNames([table]);
  for (const column of columns) {
    assertIdentifier(column, "USING column");
    if (!left.has(column) || !right.has(column)) throw new PbQueryError(`USING column ${column} is not declared on both sides of the join`);
  }
  return columns;
}

/** The columns a NATURAL join merges: those declared both by the joined source and by a source in scope. */
function commonColumns(scope: readonly FromSource[], table: JoinableSource): readonly string[] {
  const left = declaredNames(scope);
  return [...declaredNames([table])].filter((name) => left.has(name));
}

/**
 * SQLite resolves a table function's arguments against the sources to its left: one that reads another alias (a later
 * source, itself or an enclosing query's table) throws. Subqueries among the arguments are not searched.
 */
function leftOnly(ref: TableSource, declared: readonly string[]): void {
  if (!("args" in ref)) return;
  const visit = (value: unknown): string | undefined => {
    if (typeof value !== "object" || value === null) return undefined;
    const kind = (value as { readonly kind?: unknown }).kind;
    if (kind === "sqlSelect" || kind === "sqlCompound" || kind === "sqlValues") return undefined;
    if (kind === "field" && !declared.includes((value as FieldNode).alias)) return (value as FieldNode).alias;
    for (const entry of Object.values(value)) {
      const found = visit(entry);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const read = visit(ref.args);
  if (read !== undefined) throw new PbQueryError(`${ref.name}() ${ref.alias} reads ${read}, which is not a source to its left in FROM or JOIN`);
}

/** Every alias a select declares in FROM and its joins. */
function aliasesOf(node: SqlSelectNode): string[] {
  return [...fromSources(node), ...node.joins.map((join) => join.table)].flatMap(sourceAliases);
}

/**
 * joinGroup(source): a parenthesized join, (source JOIN ... ON ...), usable in from() and in joins. Each join returns a new
 * frozen group.
 */
export function joinGroup<T extends GroupSource>(source: T): JoinGroup<SourceAlias<T>, LeftOf<T>, OuterOf<T>, ColsOf<T>> {
  return group(refOf(source), [], columnsOf(source)) as never;
}

function group(from: TableSource, joins: readonly JoinNode[], columns: readonly FieldNode[]): AnyJoinGroup {
  const ref = joinGroupRef(from, joins);
  const join = (kind: JoinNode["kind"]) => (table: GroupSource) => {
    const added = refOf(table);
    const taken = sourceAliases(ref);
    const repeated = sourceAliases(added).find((alias) => taken.includes(alias));
    if (repeated !== undefined) throw new PbQueryError(`Table alias ${repeated} is already in the join group; use alias() to join it again`);
    return Object.freeze({
      on: (condition: Condition) => group(from, [...joins, joinNode(kind, added, condition.node)], [...columns, ...columnsOf(table)]),
    });
  };
  return Object.freeze({ [JOIN_GROUP]: ref, [COLUMNS]: Object.freeze([...columns]), innerJoin: join("inner"), leftJoin: join("left"), crossJoin: join("cross") });
}

function hinted<T extends AnyTable>(table: T, index: string | null): IndexedTable<T> {
  if (typeof table !== "object" || table === null || !(META in table)) throw new PbQueryError("indexedBy() and notIndexed() take a table() or collection() declaration");
  if (index !== null) assertIdentifier(index, "index name");
  const meta = table[META];
  return Object.freeze({ [INDEXED]: indexedRef(meta.name, meta.alias, index, schemaOf(table)), [COLUMNS]: columnsOf(table) }) as unknown as IndexedTable<T>;
}

/** table INDEXED BY index: SQLite must use that index for the table, or the query fails. */
export function indexedBy<T extends AnyTable>(table: T, index: string): IndexedTable<T> {
  return hinted(table, index);
}

/** table NOT INDEXED: SQLite may not use an index for the table. */
export function notIndexed<T extends AnyTable>(table: T): IndexedTable<T> {
  return hinted(table, null);
}

function count(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new PbQueryError(`${what} must be a non-negative integer, got ${value}`);
  return value;
}

type Mutable<N> = { -readonly [K in keyof N]: N[K] };

/** Sets limit or offset of a fresh node copy to a count or a numeric expression; only the given form stays. */
function paged(node: Mutable<SqlSelectNode> | Mutable<SqlCompoundNode>, what: "limit" | "offset", value: unknown): void {
  const exprKey = what === "limit" ? "limitExpr" : "offsetExpr";
  if (typeof value === "number") {
    node[what] = count(value, what);
    delete node[exprKey];
    return;
  }
  const expr = typeof value === "object" && value !== null ? (value as { readonly node?: ExprNode }).node : undefined;
  if (expr === undefined || scanKind(expr) !== "NUMERIC") throw new PbQueryError(`${what} takes a non-negative integer or a numeric expression`);
  node[exprKey] = expr;
  delete node[what];
}

const DERIVED_SPECS: Record<"TEXT" | "NUMERIC" | "BOOLEAN", Pick<FieldSpec, "kind" | "valueType" | "sqlType">> = {
  TEXT: { kind: "text", valueType: "string", sqlType: "TEXT" },
  NUMERIC: { kind: "number", valueType: "number", sqlType: "NUMERIC" },
  BOOLEAN: { kind: "bool", valueType: "boolean", sqlType: "BOOLEAN" },
};

function derived(node: SqlQueryNode, alias: string): AnyDerivedTable {
  assertIdentifier(alias, "alias");
  return derivedSource(derivedRef(alias, node), querySlots(node));
}

/**
 * A table-like source over a query's output columns (a derived table or a CTE reference): its fields carry specs built
 * from the scan slots, so the outer query scans them the same way. marks: further symbol members of the frozen source.
 */
export function derivedSource(ref: TableRef, slots: readonly (readonly [key: string, slot: Slot])[], marks?: Readonly<Record<symbol, unknown>>): AnyDerivedTable {
  const alias = ref.alias;
  const table: Record<string | symbol, unknown> = Object.assign({ [DERIVED]: ref }, marks);
  for (const [key, slot] of slots) {
    const base = DERIVED_SPECS[slot.type === "INTEGER" ? "NUMERIC" : slot.type];
    const spec: FieldSpec = Object.freeze(
      Object.assign(
        {},
        base,
        { required: false, notNull: !slot.nullable, multi: false, hidden: false, autogenerate: false },
        slot.blob === true ? { blob: true as const } : {},
      ),
    );
    table[key] = bindField(alias, alias, key, spec);
  }
  return Object.freeze(table) as unknown as AnyDerivedTable;
}

type CompoundInput = { readonly node: SqlSelectNode | SqlValuesNode };

/** The kind a column scans as, BLOB apart from its hex() text. */
export const scanOf = (slot: Slot) => (slot.blob === true ? "BLOB" : slot.type === "INTEGER" ? "NUMERIC" : slot.type);

/**
 * A compound member; a VALUES member needs the first member's column count and, per column, its scan kind (a column of
 * NULL cells fits any), since SQLite matches the columns by position.
 */
function memberOf(first: SqlSelectNode, member: SqlSelectNode | SqlValuesNode): SqlSelectNode | SqlValuesNode {
  if (member.kind !== "sqlValues") return member;
  const expected = querySlots(first);
  const actual = querySlots(member);
  if (actual.length !== expected.length) throw new PbQueryError(`A VALUES member has ${actual.length} columns; the compound query has ${expected.length}`);
  actual.forEach(([key, slot], i) => {
    const [name, column] = expected[i] as readonly [string, Slot];
    const allNull = member.rows.every((row) => {
      const cell = row[i] as ExprNode | ValueNode;
      return cell.kind === "literal" && cell.value === null;
    });
    if (!allNull && scanOf(slot) !== scanOf(column)) {
      throw new PbQueryError(`VALUES ${key} scans as ${scanOf(slot)}, but the compound column ${name} at its position scans as ${scanOf(column)}`);
    }
  });
  return member;
}

/** Window functions belong in the select list and ORDER BY; SQLite evaluates them after WHERE, GROUP BY and HAVING. */
function noWindow(node: unknown, clause: string): void {
  if (hasWindow(node)) throw new PbQueryError(`A window expression (over()) cannot be used in ${clause}`);
}

/** The where or having node after one more condition; undefined, which untyped callers pass, adds none. */
function added(current: ConditionNode, condition: Condition): ConditionNode {
  if (current.kind === "empty" && condition !== undefined) return condition.node;
  return and({ node: current } as Condition, condition).node;
}

/** The starters of a statement that begins with a WITH clause. */
export type StartWith = (clause: WithClause) => SqlSelectStart;

/** A select or VALUES node that starts with the WITH clause, when there is one. */
function withPrefix<N extends SqlSelectNode | SqlValuesNode>(node: N, clause: WithClause | undefined): N {
  return clause === undefined ? node : patchNode<SqlSelectNode | SqlValuesNode>(node, { with: clause }) as N;
}

/**
 * Builds the immutable SQL select builder; the compiler injects compile so dsl never imports it. startWith gives the same
 * starters for a statement with a WITH clause.
 */
export function createSelectStart(compile: (node: SqlQueryNode) => CompiledSql): SqlSelectStart & { readonly startWith: StartWith } {
  // Methods are shared per start and read the immutable node from `this`, so a chained call allocates one frozen object.
  const compoundMethods = {
    union(this: { node: SqlCompoundNode }, other: CompoundInput) {
      return compound(patchNode(this.node, { rest: Object.freeze([...this.node.rest, compoundMember(false, memberOf(this.node.first, other.node))]) }));
    },
    unionAll(this: { node: SqlCompoundNode }, other: CompoundInput) {
      return compound(patchNode(this.node, { rest: Object.freeze([...this.node.rest, compoundMember(true, memberOf(this.node.first, other.node))]) }));
    },
    intersect(this: { node: SqlCompoundNode }, other: CompoundInput) {
      return compound(patchNode(this.node, { rest: Object.freeze([...this.node.rest, compoundMember(false, memberOf(this.node.first, other.node), "intersect")]) }));
    },
    except(this: { node: SqlCompoundNode }, other: CompoundInput) {
      return compound(patchNode(this.node, { rest: Object.freeze([...this.node.rest, compoundMember(false, memberOf(this.node.first, other.node), "except")]) }));
    },
    orderBy(this: { node: SqlCompoundNode }, ...terms: CompoundOrderTerm<Record<string, unknown>>[]) {
      const keys = querySlots(this.node).map(([key]) => key);
      const sorts = terms.map((term) => {
        const { key, direction = "asc", nulls } = typeof term === "string" ? { key: term } : term;
        if (!keys.includes(key)) throw new PbQueryError(`orderBy() key ${key} is not an output column of the compound query (${keys.join(", ")})`);
        if (direction !== "asc" && direction !== "desc") throw new PbQueryError(`orderBy() direction must be "asc" or "desc", got ${String(direction)}`);
        if (nulls !== undefined && nulls !== "first" && nulls !== "last") throw new PbQueryError(`orderBy() nulls must be "first" or "last", got ${String(nulls)}`);
        return compoundSortNode(key, direction, nulls);
      });
      return compound(patchNode(this.node, { orderBy: Object.freeze([...(this.node.orderBy ?? []), ...sorts]) }));
    },
    limit(this: { node: SqlCompoundNode }, value: PagingCount) {
      const node: Mutable<SqlCompoundNode> = Object.assign({}, this.node);
      paged(node, "limit", value);
      return compound(Object.freeze(node));
    },
    offset(this: { node: SqlCompoundNode }, value: PagingCount) {
      const node: Mutable<SqlCompoundNode> = Object.assign({}, this.node);
      paged(node, "offset", value);
      return compound(Object.freeze(node));
    },
    compile(this: { node: SqlCompoundNode }) {
      return compile(this.node);
    },
    as(this: { node: SqlCompoundNode }, alias: string) {
      return derived(this.node, alias);
    },
  };
  const compound = (node: SqlCompoundNode): AnySqlCompound =>
    Object.freeze({ __proto__: compoundMethods, node }) as unknown as AnySqlCompound;

  /** The join's next select: the node with the join appended, and the joined source added to the scope. */
  const join = (self: Built, kind: JoinNode["kind"], table: JoinableSource) => {
    const node = self.node;
    if (node.from === undefined) throw new PbQueryError("A select without FROM cannot join; call from() first");
    const ref = refOf(table);
    const taken = aliasesOf(node);
    const repeated = sourceAliases(ref).find((alias) => taken.includes(alias));
    if (repeated !== undefined) throw new PbQueryError(`Table alias ${repeated} is already in the query; use alias() to join it again`);
    leftOnly(ref, taken);
    const scope = self[SCOPE] ?? NONE;
    const next = (joinTo: (ref: TableSource) => JoinNode, merged: readonly string[]) => {
      const joined = copySelectNode(node);
      joined.joins = Object.freeze([...joined.joins, joinTo(ref)]);
      joined.items = joinedItems(node.items, table, kind, merged);
      return query(Object.freeze(joined), Object.freeze([...scope, table]));
    };
    return { scope, next };
  };
  const step = (self: Built, kind: JoinNode["kind"], table: JoinableSource) => {
    const { scope, next } = join(self, kind, table);
    return Object.freeze({
      on: (condition: Condition) => next((ref) => joinNode(kind, ref, condition.node), NONE),
      using: (...columns: string[]) => {
        const merged = usingColumns(scope, table, columns);
        return next((ref) => constrainedJoinNode(kind, ref, { using: merged }), merged);
      },
      withoutOn: () => next((ref) => constrainedJoinNode(kind, ref, { withoutOn: true }), NONE),
    });
  };
  const natural = (self: Built, kind: JoinNode["kind"], table: JoinableSource) => {
    const { scope, next } = join(self, kind, table);
    return next((ref) => constrainedJoinNode(kind, ref, { natural: true }), commonColumns(scope, table));
  };
  const selectMethods = {
    innerJoin(this: Built, table: JoinableSource) {
      return step(this, "inner", table);
    },
    leftJoin(this: Built, table: JoinableSource) {
      return step(this, "left", table);
    },
    crossJoin(this: Built, table: JoinableSource) {
      return step(this, "cross", table);
    },
    rightJoin(this: Built, table: JoinableSource) {
      return step(this, "right", table);
    },
    fullJoin(this: Built, table: JoinableSource) {
      return step(this, "full", table);
    },
    naturalJoin(this: Built, table: JoinableSource) {
      return natural(this, "inner", table);
    },
    naturalLeftJoin(this: Built, table: JoinableSource) {
      return natural(this, "left", table);
    },
    naturalRightJoin(this: Built, table: JoinableSource) {
      return natural(this, "right", table);
    },
    naturalFullJoin(this: Built, table: JoinableSource) {
      return natural(this, "full", table);
    },
    where(this: Built, condition: Condition) {
      noWindow(condition?.node, "WHERE");
      const node = copySelectNode(this.node);
      node.where = added(node.where, condition);
      return query(Object.freeze(node), this[SCOPE]);
    },
    groupBy(this: Built, ...items: GroupItem[]) {
      noWindow(items.map((item) => item.node), "GROUP BY");
      const node = copySelectNode(this.node);
      const groupBy = [...node.groupBy];
      for (let i = 0; i < items.length; i++) groupBy.push((items[i] as GroupItem).node as ExprNode);
      node.groupBy = Object.freeze(groupBy);
      return query(Object.freeze(node), this[SCOPE]);
    },
    having(this: Built, condition: Condition) {
      noWindow(condition?.node, "HAVING");
      const node = copySelectNode(this.node);
      node.having = added(node.having, condition);
      return query(Object.freeze(node), this[SCOPE]);
    },
    orderBy(this: Built, ...sorts: Sort[]) {
      const node = copySelectNode(this.node);
      const orderBy = [...node.orderBy];
      for (let i = 0; i < sorts.length; i++) orderBy.push((sorts[i] as Sort).node);
      node.orderBy = Object.freeze(orderBy);
      return query(Object.freeze(node), this[SCOPE]);
    },
    limit(this: Built, value: PagingCount) {
      const node = copySelectNode(this.node);
      paged(node, "limit", value);
      return query(Object.freeze(node), this[SCOPE]);
    },
    offset(this: Built, value: PagingCount) {
      const node = copySelectNode(this.node);
      paged(node, "offset", value);
      return query(Object.freeze(node), this[SCOPE]);
    },
    window(this: Built, name: string, spec: { readonly node: WindowNode }) {
      assertIdentifier(name, "window name");
      if (this.node.windows?.some(([defined]) => defined === name) === true) throw new PbQueryError(`The select already defines the window ${name}`);
      if (spec?.node?.kind !== "window") throw new PbQueryError("window() takes a name and a windowSpec()");
      const node = copySelectNode(this.node);
      node.windows = Object.freeze([...(node.windows ?? []), Object.freeze([name, spec.node] as const)]);
      return query(Object.freeze(node), this[SCOPE]);
    },
    union(this: { node: SqlSelectNode }, other: CompoundInput) {
      return compound(sqlCompoundNode(this.node, [compoundMember(false, memberOf(this.node, other.node))]));
    },
    unionAll(this: { node: SqlSelectNode }, other: CompoundInput) {
      return compound(sqlCompoundNode(this.node, [compoundMember(true, memberOf(this.node, other.node))]));
    },
    intersect(this: { node: SqlSelectNode }, other: CompoundInput) {
      return compound(sqlCompoundNode(this.node, [compoundMember(false, memberOf(this.node, other.node), "intersect")]));
    },
    except(this: { node: SqlSelectNode }, other: CompoundInput) {
      return compound(sqlCompoundNode(this.node, [compoundMember(false, memberOf(this.node, other.node), "except")]));
    },
    compile(this: { node: SqlSelectNode }) {
      return compile(this.node);
    },
    as(this: { node: SqlSelectNode }, alias: string) {
      return derived(this.node, alias);
    },
  };
  const query = (node: SqlSelectNode, scope: readonly FromSource[] | undefined): AnySqlSelect =>
    Object.freeze({ __proto__: selectMethods, node, [SCOPE]: scope }) as unknown as AnySqlSelect;

  const start = (distinct: boolean, clause?: WithClause) => (...items: SelectItem[]) => {
    if (items.length === 0) throw new PbQueryError("select() needs at least one column or expression");
    const nodes = items.map((item) => item.node);
    uniqueKeys(nodes);
    // The step runs as a select without FROM; from() is an own closure, so it can be taken off the step.
    return Object.freeze({
      __proto__: selectMethods,
      node: withPrefix(sqlSelectNode(distinct, nodes), clause),
      from: (...sources: FromSource[]) => {
        if (sources.length === 0) throw new PbQueryError("from() needs at least one source");
        const refs = sources.map(refOf);
        const aliases = refs.flatMap(sourceAliases);
        const repeated = aliases.find((alias, i) => aliases.indexOf(alias) !== i);
        if (repeated !== undefined) throw new PbQueryError(`Table alias ${repeated} is already in the query; use alias() to add it again`);
        refs.forEach((ref, i) => leftOnly(ref, refs.slice(0, i).flatMap(sourceAliases)));
        return query(withPrefix(sqlSelectNode(distinct, withSources(nodes, sources), refs[0], refs.slice(1)), clause), Object.freeze([...sources]));
      },
    });
  };

  const valuesMethods = {
    compile(this: { node: SqlValuesNode }) {
      return compile(this.node);
    },
    as(this: { node: SqlValuesNode }, alias: string) {
      return derived(this.node, alias);
    },
  };

  const values = (clause?: WithClause) => (...rows: (readonly unknown[])[]) => {
    if (rows.length === 0) throw new PbQueryError("values() needs at least one row");
    const width = (rows[0] as readonly unknown[]).length;
    const cells = rows.map((row, r) => {
      if (!Array.isArray(row) || row.length === 0 || row.length !== width) {
        throw new PbQueryError(`values() rows must all have the same number of cells (at least one); row ${r} differs`);
      }
      return row.map(operandNode);
    });
    for (let c = 0; c < width; c++) {
      const kinds = new Set(cells.map((row) => row[c] as ExprNode | ValueNode).filter((cell) => !(cell.kind === "literal" && cell.value === null)).map(scanKind));
      if (kinds.size > 1) throw new PbQueryError(`values() column${c + 1} mixes ${[...kinds].join(" and ")} cells`);
    }
    return Object.freeze({ __proto__: valuesMethods, node: withPrefix(sqlValuesNode(cells), clause) });
  };

  const startWith = (clause: WithClause) => Object.freeze({ select: start(false, clause), selectDistinct: start(true, clause), values: values(clause) }) as unknown as SqlSelectStart;
  return Object.freeze({ select: start(false), selectDistinct: start(true), values: values(), startWith }) as unknown as SqlSelectStart & { readonly startWith: StartWith };
}
