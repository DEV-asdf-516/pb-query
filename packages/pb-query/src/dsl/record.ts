import { PbQueryError } from "../ast/errors.js";
import { patchNode, type FieldNode } from "../ast/nodes.js";
import { isReference } from "../ast/filter.js";
import { expandNode, recordQueryNode, type AllFieldsNode, type ProjectionNode, type RecordQueryNode, type RecordSortNode, type SelectNode } from "../ast/record.js";
import type { DefInfo } from "../schema/fields.js";
import { META, type AnyRecordCollection, type CollectionKind, type TableMeta } from "../schema/tables.js";
import { and, type Condition, type RecordCondition } from "./conditions.js";
import type { OwnerOf } from "./tables.js";
import { bindField, isField, type Field, type FieldBase, type FieldInfo, type FieldInfoOf, type FieldSorts, type RecordPath, type Sort } from "./field.js";
import { isFilterExpr, type FilterExpr, type FunctionExpr, type TableOfOperand } from "./filter-operands.js";

declare const CHAIN: unique symbol;
declare const PROJECTION: unique symbol;
declare const ALL_FIELDS: unique symbol;
declare const RECORD_SORT: unique symbol;
declare const ROWID: unique symbol;

export interface ExpandLink {
  name: string;
  target: string;
  record: unknown;
  multi: boolean;
}

type Simplify<T> = { [K in keyof T]: T[K] } & {};
type UnionToIntersection<U> = (U extends unknown ? (u: U) => void : never) extends (i: infer I) => void ? I : never;

type RecordOnlyCondition<F> = {
  [K in keyof F]: F[K] extends (...args: infer A) => Condition<never, infer S> ? (...args: A) => RecordCondition<S> : F[K];
};

/** A field reached through relations; usable only in Record API conditions, sorts and expands. */
export type PathField<T extends string, N extends string, D extends DefInfo, C extends readonly ExpandLink[]> = RecordOnlyCondition<
  Omit<Field<T, N, D>, "as" | "isNull" | "isNotNull" | "inJson" | "notInJson" | "between" | "notBetween">
> & { readonly [CHAIN]?: C } & RecordPath;

type MultiDef<D extends DefInfo, M extends boolean> = DefInfo<
  D["kind"], D["value"], M, D["nullable"], D["required"], D["hidden"], D["target"], D["targetRecord"], D["autogenerate"]
>;

type LinkOf<D extends DefInfo, N extends string> = { name: N; target: D["target"]; record: D["targetRecord"]; multi: D["multi"] };

export type ChainOf<F> = typeof CHAIN extends keyof F
  ? Extract<F[typeof CHAIN], readonly ExpandLink[]>
  : FieldInfoOf<F> extends FieldInfo<string, infer N, infer D>
    ? D["kind"] extends "relation"
      ? [LinkOf<D, N>]
      : never
    : never;

/** The empty string PocketBase stores for an optional single select without a value; the other string kinds have it in string. */
type EmptySelect<D extends DefInfo> = D["kind"] extends "select" ? (D["required"] extends true ? never : "") : never;

/** A field's value in the Record API. SQL rows use StoredValue. */
export type ValueOf<D extends DefInfo> = D["multi"] extends true ? D["value"][] : D["nullable"] extends true ? D["value"] | null : D["value"] | EmptySelect<D>;

/** What select() takes beside fields, for SDK queries: T is its table, E what it adds to the result. */
export interface Projection<T extends string = string, E = unknown> {
  readonly node: ProjectionNode | AllFieldsNode;
  readonly [PROJECTION]?: { readonly table: T; readonly entry: E };
}
export interface AllFields<T extends string = string, E = unknown> extends Projection<T, E> {
  readonly [ALL_FIELDS]: true;
}

/** The entry of a field, holding V. */
type EntryWith<F, V> = FieldInfoOf<F>["def"]["hidden"] extends true ? { [K in FieldInfoOf<F>["name"]]?: V } : { [K in FieldInfoOf<F>["name"]]: V };
type EntryOf<F> = F extends Projection<string, infer E> ? E : F extends unknown ? (FieldInfoOf<F> extends FieldInfo<string, string, infer D> ? EntryWith<F, ValueOf<D>> : never) : never;
type EntriesOf<F> = UnionToIntersection<EntryOf<F>>;

/** allFields() adds the fields that no other item names: a pick() beside it still narrows its field. */
export type SelectedRecord<S extends readonly unknown[]> = [Extract<S[number], AllFields>] extends [never]
  ? Simplify<EntriesOf<S[number]>>
  : Simplify<EntriesOf<Exclude<S[number], AllFields>> & Omit<EntriesOf<Extract<S[number], AllFields>>, keyof EntriesOf<Exclude<S[number], AllFields>>>>;

type CollectionFields<C> = { [K in Exclude<keyof C, typeof META>]: C[K] }[Exclude<keyof C, typeof META>];
type ReadableFields<C> = CollectionFields<C> extends infer F ? (F extends FieldBase<FieldInfo<string, string, DefInfo<"password">>> ? never : F) : never;

/** What every unprojected record of a response has beside its fields. */
export type RecordOrigin = { collectionId: string; collectionName: string };

export type FullRecord<C> = Simplify<SelectedRecord<ReadableFields<C>[]> & RecordOrigin>;

export type AliasOf<C> = C extends { readonly [META]: TableMeta<infer A> } ? A : never;

type Arr<M, T> = M extends true ? T[] : T;
type LastRecord<C extends readonly ExpandLink[]> = C extends readonly [...unknown[], infer L extends ExpandLink] ? L["record"] : never;
type LastTarget<C extends readonly ExpandLink[]> = C extends readonly [...unknown[], infer L extends ExpandLink] ? L["target"] : never;

type Nest<C extends readonly ExpandLink[], Leaf, Full extends boolean> = C extends readonly [
  infer H extends ExpandLink,
  ...infer R extends readonly ExpandLink[],
]
  ? {
      [K in H["name"]]?: Arr<
        H["multi"],
        R extends readonly [] ? Leaf : Full extends true ? Simplify<H["record"] & RecordOrigin> & { expand?: Nest<R, Leaf, Full> } : { expand?: Nest<R, Leaf, Full> }
      >;
    }
  : never;

export type ExpandOf<F, S extends readonly unknown[] | undefined> = S extends readonly unknown[]
  ? Nest<ChainOf<F>, SelectedRecord<S>, false>
  : Nest<ChainOf<F>, Simplify<LastRecord<ChainOf<F>> & RecordOrigin>, true>;

export type RecordItem<C, S extends readonly unknown[] | undefined, E> = Simplify<
  (S extends readonly unknown[] ? SelectedRecord<S> : FullRecord<C>) &
    ([E] extends [Record<never, never>] ? (keyof E extends never ? unknown : { expand?: Simplify<E> }) : unknown)
>;

export type AnyField = { readonly node: FieldNode };
export type SelectItem = AnyField | Projection;
type TableOf<F> = F extends Projection<infer T> ? T : FieldInfoOf<F>["table"];
/** A response has the fields of a relation under expand, so path() and via() fields are selected there. */
export type Selectable<S> = { [K in keyof S]: S[K] extends RecordPath ? never : unknown };
export type Within<F, T> = [TableOf<F>] extends [T] ? unknown : never;

export type ExpandRelation<C, F> = F & Within<F, AliasOf<C>> & ([ChainOf<F>] extends [never] ? never : unknown);
export type ExpandOptions<F, X> = { select: X & Selectable<X> & (X extends readonly SelectItem[] ? Within<X[number], LastTarget<ChainOf<F>>> : unknown) };

/** A sort only Record queries take: randomSort, rowidSort, and asc() or desc() of a filter operand. */
export interface RecordSort<T extends string = string> {
  readonly node: RecordSortNode;
  readonly [RECORD_SORT]?: T;
}
export interface RowidSort extends RecordSort<never> {
  readonly [ROWID]: true;
}

type KindOf<C> = C extends { readonly [META]: TableMeta<string, string, infer K extends CollectionKind> } ? K : never;
export type SortOf<C> = Sort<AliasOf<C>> | RecordSort<AliasOf<C>>;
/** Refuses SQL-only sorts, and the rowid of a view, which has none. */
export type RecordSorts<C, O extends readonly unknown[]> = { [K in keyof O]: CheckedSort<C, O[K]> };
type CheckedSort<C, S> = S extends RowidSort ? (KindOf<C> extends "view" ? never : unknown) : S extends RecordSort ? unknown : S extends Sort ? FieldSorts<[S]>[0] : never;

/** The steps a query has taken that some consumers refuse: a where() or an orderBy(). */
export interface QueryMarks {
  readonly filtered?: true;
  readonly sorted?: true;
}
/** A query that has taken neither step; for the consumers that use select() and expand() only. */
export interface UnfilteredMarks extends QueryMarks {
  readonly filtered?: never;
  readonly sorted?: never;
}
/** A query that has not been sorted; for the consumers that have no order of their own. */
export interface UnsortedMarks extends QueryMarks {
  readonly sorted?: never;
}

export interface RecordQuery<C extends AnyRecordCollection, S extends readonly unknown[] | undefined, E, M extends QueryMarks = Record<never, never>> {
  readonly node: RecordQueryNode;
  readonly item?: RecordItem<C, S, E>;
  /** Type only: which steps of QueryMarks the query has taken. */
  readonly marks?: M;
  where(condition: RecordCondition<AliasOf<C>>): RecordQuery<C, S, E, M & { readonly filtered: true }>;
  expand<const F extends AnyField, const X extends readonly SelectItem[] | undefined = undefined>(
    relation: ExpandRelation<C, F>,
    options?: ExpandOptions<F, X>,
  ): RecordQuery<C, S, E & ExpandOf<F, X>, M>;
  orderBy<const O extends readonly SortOf<C>[]>(...sorts: O & RecordSorts<C, O>): RecordQuery<C, S, E, M & { readonly sorted: true }>;
}

export interface RecordSelectStep<S extends readonly unknown[]> {
  from<C extends AnyRecordCollection>(collection: C & Within<S[number], AliasOf<C>>): RecordQuery<C, S, unknown>;
}

export interface RecordQueryStart {
  select<const S extends readonly SelectItem[]>(...fields: S & Selectable<S>): RecordSelectStep<S>;
  from<C extends AnyRecordCollection>(collection: C): RecordQuery<C, undefined, unknown>;
}

function relationSegments(node: FieldNode): string[] {
  if (node.spec.kind !== "relation") throw new PbQueryError(`expand() needs a relation field, got ${node.name}`);
  return node.name.split(".");
}

function selectNode(item: { readonly node: SelectNode }): SelectNode {
  const { node } = item;
  if (node.kind === "field" && node.recordPath === true) throw new PbQueryError(`${node.name}: select the fields of a relation in expand(relation, { select })`);
  return node;
}

function query(node: RecordQueryNode): RecordQuery<AnyRecordCollection, undefined, unknown> {
  const next = (patch: Partial<RecordQueryNode>) => query(patchNode(node, patch));
  return Object.freeze({
    node,
    where: (condition: Condition) => next({ where: and({ node: node.where } as Condition, condition).node }),
    expand: (relation: FieldBase, options?: { select?: readonly SelectItem[] }) =>
      next({
        expand: Object.freeze([
          ...node.expand,
          expandNode(
            relationSegments(relation.node),
            (options?.select ?? []).map(selectNode),
            backSegments(relation),
          ),
        ]),
      }),
    orderBy: (...sorts: (Sort | RecordSort)[]) => next({ sort: Object.freeze([...node.sort, ...sorts.map((s) => s.node)]) }),
  }) as unknown as RecordQuery<AnyRecordCollection, undefined, unknown>;
}

function start(collection: AnyRecordCollection, select: readonly SelectItem[]) {
  return query(
    recordQueryNode(
      collection[META].name,
      select.map(selectNode),
    ),
  );
}

export function recordQuery(): RecordQueryStart {
  return Object.freeze({
    select: (...fields: SelectItem[]) => Object.freeze({ from: (collection: AnyRecordCollection) => start(collection, fields) }),
    from: (collection: AnyRecordCollection) => start(collection, []),
  }) as unknown as RecordQueryStart;
}

function recordField(table: string, name: string, spec: FieldNode["spec"]): object {
  const field = bindField(table, table, name, spec, true) as Record<string, unknown>;
  return Object.freeze(Object.fromEntries(Object.entries(field).filter(([key]) => key !== "as" && key !== "isNull" && key !== "isNotNull")));
}

type IsRelation<R> = FieldInfoOf<R>["def"]["kind"] extends "relation" ? unknown : never;

export const BACK_RELATION = Symbol("pb-query.backRelation");
/** Whether the back-relations in the name of a relation expand to an array, by their index in it. */
const BACK_SEGMENTS = Symbol("pb-query.backSegments");
const backSegments = (relation: object): Readonly<Record<number, boolean>> => (relation as { readonly [BACK_SEGMENTS]?: Readonly<Record<number, boolean>> })[BACK_SEGMENTS] ?? {};

type RelDef<R> = FieldInfoOf<R>["def"];

/**
 * via(relation): the records of the relation's collection that point at this one, expanded under
 * <collection>_via_<field> as an optional array, or an optional single record when the relation is unique.
 */
export type BackRelation<R> = FieldBase<
  FieldInfo<
    RelDef<R>["target"],
    `${FieldInfoOf<R>["table"]}_via_${FieldInfoOf<R>["name"]}`,
    DefInfo<
      "relation",
      string,
      RelDef<R>["unique"] extends true ? false : true,
      false,
      false,
      false,
      FieldInfoOf<R>["table"],
      [OwnerOf<R>] extends [never] ? Record<string, unknown> : OwnerOf<R>,
      false
    >
  >
> & { readonly [BACK_RELATION]: true } & RecordPath;

/** The links of the relation, each step of a path of its own, then those of the target. */
type ChainThrough<R, F> = [ChainOf<F>] extends [never] ? never : [ChainOf<R>] extends [never] ? never : [...ChainOf<R>, ...ChainOf<F>];

/** path(relation, via(other)): a back-relation behind a relation, which expand() and path() take; it has no value to compare. */
export type BackRelationPath<R, F> = FieldBase<
  FieldInfo<FieldInfoOf<R>["table"], `${FieldInfoOf<R>["name"]}.${FieldInfoOf<F>["name"]}`, FieldInfoOf<F>["def"]>
> & { readonly [CHAIN]?: ChainThrough<R, F>; readonly [BACK_RELATION]: true } & RecordPath;

export function path<R extends AnyField, F extends AnyField & { readonly [BACK_RELATION]: true }>(
  relation: R & IsRelation<R>,
  target: F & Within<F, FieldInfoOf<R>["def"]["target"]>,
): BackRelationPath<R, F>;
export function path<R extends AnyField, F extends AnyField>(
  relation: R & IsRelation<R>,
  target: F & Within<F, FieldInfoOf<R>["def"]["target"]>,
): PathField<
  FieldInfoOf<R>["table"],
  `${FieldInfoOf<R>["name"]}.${FieldInfoOf<F>["name"]}`,
  MultiDef<FieldInfoOf<F>["def"], FieldInfoOf<R>["def"]["multi"] extends true ? true : FieldInfoOf<F>["def"]["multi"]>,
  ChainThrough<R, F>
>;
export function path(relation: AnyField, target: AnyField): object {
  const rel = relation.node;
  if (target.node.table !== rel.spec.relation?.target) {
    throw new PbQueryError(`path(): ${target.node.table}.${target.node.name} is not in ${rel.name}'s target collection ${rel.spec.relation?.target}`);
  }
  const multi = rel.spec.multi || target.node.spec.multi;
  return behind(relation, target, recordField(rel.table, `${rel.name}.${target.node.name}`, Object.freeze({ ...target.node.spec, multi })));
}

/** field, which is target behind relation, with what the back-relations in both names expand to. */
function behind(relation: AnyField, target: AnyField, field: object): object {
  const offset = relation.node.name.split(".").length;
  const segments: Record<number, boolean> = { ...backSegments(relation) };
  for (const [index, many] of Object.entries(backSegments(target))) segments[offset + Number(index)] = many;
  if (Object.keys(segments).length === 0) return field;
  const back = { [BACK_SEGMENTS]: Object.freeze(segments) };
  return Object.freeze(BACK_RELATION in target ? { node: (field as AnyField).node, ...back, [BACK_RELATION]: true } : { ...field, ...back });
}

export function via<R extends AnyField>(relation: R & IsRelation<R>): BackRelation<R>;
export function via<R extends AnyField, F extends AnyField>(
  relation: R & IsRelation<R>,
  field: F & Within<F, FieldInfoOf<R>["table"]>,
): PathField<
  FieldInfoOf<R>["def"]["target"],
  `${FieldInfoOf<R>["table"]}_via_${FieldInfoOf<R>["name"]}.${FieldInfoOf<F>["name"]}`,
  MultiDef<FieldInfoOf<F>["def"], true>,
  ChainThrough<BackRelation<R>, F>
>;
export function via(relation: AnyField, field?: AnyField): object {
  const rel = relation.node;
  if (field === undefined) {
    const spec = Object.freeze({
      ...rel.spec,
      multi: rel.spec.relation?.unique !== true,
      relation: Object.freeze({ target: rel.table, cardinality: rel.spec.relation?.unique === true ? "single" : "multiple" } as const),
    });
    const node: FieldNode = Object.freeze({ kind: "field", table: rel.spec.relation?.target as string, alias: rel.spec.relation?.target as string, name: `${rel.table}_via_${rel.name}`, spec, recordPath: true });
    return Object.freeze({ node, [BACK_RELATION]: true, [BACK_SEGMENTS]: Object.freeze({ 0: spec.multi }) });
  }
  if (field.node.table !== rel.table) {
    throw new PbQueryError(`via(): ${field.node.table}.${field.node.name} is not in ${rel.table}`);
  }
  const target = rel.spec.relation?.target as string;
  return behind(via(relation as never), field, recordField(target, `${rel.table}_via_${rel.name}.${field.node.name}`, Object.freeze({ ...field.node.spec, multi: true })));
}

type Allowed<T> = [T] extends [true] ? unknown : never;

/** Every field the response has, the * of the fields option: with excerpt() or pick() beside it, it adds the other fields. */
export function allFields<C extends AnyRecordCollection>(collection: C): AllFields<AliasOf<C>, FullRecord<C>> {
  if (!(collection[META] as TableMeta).recordApi) throw new PbQueryError(`${collection[META].name} is an SQL table; allFields() takes a PocketBase collection`);
  return Object.freeze({ node: Object.freeze({ kind: "allFields" }) }) as never;
}

type ProjectionOf<F, V> = Projection<FieldInfoOf<F>["table"], EntryWith<F, V>>;
const projection = (node: ProjectionNode): never => Object.freeze({ node: Object.freeze(node) }) as never;
const isOwnField = (field: unknown): field is AnyField => isField(field) && field.node.recordPath !== true;

type HasText<F> = F extends RecordPath ? false : FieldInfoOf<F>["def"]["kind"] extends "text" | "editor" | "email" | "url" ? true : false;

/**
 * field:excerpt(max), the text of a field without HTML tags, cut after max characters; with ellipsis = true "..." follows a text
 * that was cut. SDK queries only.
 */
export function excerpt<F extends AnyField>(field: F & Allowed<HasText<F>>, max: number, ellipsis = false): ProjectionOf<F, string> {
  if (!isOwnField(field) || !["text", "editor", "email", "url"].includes(field.node.spec.kind)) throw new PbQueryError("excerpt() takes a text, editor, email or url field of the collection");
  if (!Number.isSafeInteger(max) || max <= 0) throw new PbQueryError(`excerpt() takes a whole number above 0 as the length, got ${max}`);
  return projection({ kind: "projection", field: field.node, keys: Object.freeze([]), excerpt: Object.freeze({ max, ellipsis: ellipsis === true }) });
}

type Keys = readonly [string, ...string[]];
/** Whether the declared type has the keys; arrays are looked through, and a field declared without a type has every key. */
type HasKeys<T, K extends readonly unknown[]> = unknown extends T
  ? true
  : K extends readonly [infer H, ...infer Rest]
    ? T extends readonly (infer E)[]
      ? HasKeys<E, K>
      : H extends keyof T & string
        ? HasKeys<T[H], Rest>
        : false
    : true;
type CanPick<F, K extends Keys> = F extends RecordPath ? false : FieldInfoOf<F>["def"]["kind"] extends "json" | "geoPoint" ? (true extends HasKeys<FieldInfoOf<F>["def"]["value"], K> ? true : false) : false;

/** What is left of T: objects keep the key only, every element of an array is narrowed, and other values stay as they are. */
type Picked<T, K extends readonly unknown[]> = unknown extends T
  ? unknown
  : K extends readonly [infer H, ...infer Rest]
    ? T extends readonly (infer E)[]
      ? Picked<E, K>[]
      : T extends object
        ? { [P in keyof Pick<T, Extract<H, keyof T>>]: Picked<T[P], Rest> }
        : T
    : T;

/**
 * field.key, a part of a JSON or geoPoint field in its place in the response: pick(POSTS.meta, "author", "name") gives
 * { meta: { author: { name } } }. In an array the key is taken from every element; PocketBase has no index here. SDK queries only.
 */
export function pick<F extends AnyField, const K extends Keys>(field: F & Allowed<CanPick<F, K>>, ...keys: K): ProjectionOf<F, Picked<ValueOf<FieldInfoOf<F>["def"]>, K>> {
  if (!isOwnField(field) || !["json", "geoPoint"].includes(field.node.spec.kind)) throw new PbQueryError("pick() takes a json or geoPoint field of the collection");
  if (keys.length === 0) throw new PbQueryError("pick() needs a key");
  for (const key of keys as readonly unknown[]) {
    if (typeof key !== "string" || !/^\w+$/.test(key)) throw new PbQueryError(`${JSON.stringify(key)} is no key of a fields option: use letters, digits and _`);
  }
  return projection({ kind: "projection", field: field.node, keys: Object.freeze([...keys]) });
}

const recordSort = (expr: RecordSortNode["expr"], direction: RecordSortNode["direction"]): never => Object.freeze({ node: Object.freeze({ kind: "recordSort", expr, direction }) }) as never;

/** @random, another order on every request. Pages of such a query can repeat and miss records. */
export const randomSort: RecordSort<never> = /* @__PURE__ */ recordSort(/* @__PURE__ */ Object.freeze({ kind: "specialSort", name: "@random" }), "asc");

const ROWID_SORT = /* @__PURE__ */ Object.freeze({ kind: "specialSort", name: "@rowid" } as const);
/** @rowid, the order in which the records were inserted. A view has none, and a JSVM query that also follows a relation fails. */
export const rowidSort: { asc(): RowidSort; desc(): RowidSort } = /* @__PURE__ */ Object.freeze({
  asc: () => recordSort(ROWID_SORT, "asc"),
  desc: () => recordSort(ROWID_SORT, "desc"),
});

/** A macro names no column, and a function cannot be sorted by. */
type IsSortable<E> = E extends FunctionExpr ? false : [TableOfOperand<E>] extends [never] ? false : [Extract<TableOfOperand<E>, `@${string}`>] extends [never] ? true : false;

const sortBy = (direction: RecordSortNode["direction"]) => (operand: unknown) => {
  const node = isFilterExpr(operand) ? operand.node : undefined;
  if ((node?.kind !== "filterPath" && node?.kind !== "filterModifier") || isReference(node.field)) {
    throw new PbQueryError("asc() and desc() take a jsonPath(), lon(), lat(), lower(), length() or each() of a field; a field has asc() and desc() itself");
  }
  return recordSort(node, direction);
};
type SortBy = <E extends FilterExpr>(operand: E & Allowed<IsSortable<E>>) => RecordSort<TableOfOperand<E>>;

/** Sorts a Record query by a filter operand, smallest first: asc(jsonPath(POSTS.meta, "rank")). */
export const asc: SortBy = /* @__PURE__ */ sortBy("asc");
/** Sorts a Record query by a filter operand, largest first. */
export const desc: SortBy = /* @__PURE__ */ sortBy("desc");
