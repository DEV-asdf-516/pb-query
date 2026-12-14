import { PbQueryError } from "../ast/errors.js";
import { patchNode, type FieldNode } from "../ast/nodes.js";
import { expandNode, recordQueryNode, type RecordQueryNode } from "../ast/record.js";
import type { DefInfo } from "../schema/fields.js";
import { META, type AnyRecordCollection, type TableMeta } from "../schema/tables.js";
import { and, type Condition, type RecordCondition } from "./conditions.js";
import type { OwnerOf } from "./tables.js";
import { bindField, type Field, type FieldBase, type FieldInfo, type FieldInfoOf, type FieldSorts, type RecordPath, type Sort } from "./field.js";

declare const CHAIN: unique symbol;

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

export type ChainOf<F> = F extends { readonly [CHAIN]?: infer C extends readonly ExpandLink[] }
  ? C
  : FieldInfoOf<F> extends FieldInfo<string, infer N, infer D>
    ? D["kind"] extends "relation"
      ? [LinkOf<D, N>]
      : never
    : never;

export type ValueOf<D extends DefInfo> = D["multi"] extends true ? D["value"][] : D["nullable"] extends true ? D["value"] | null : D["value"];

type EntryOf<F> = F extends unknown
  ? FieldInfoOf<F> extends FieldInfo<string, infer N, infer D>
    ? D["hidden"] extends true
      ? { [K in N]?: ValueOf<D> }
      : { [K in N]: ValueOf<D> }
    : never
  : never;

export type SelectedRecord<S extends readonly unknown[]> = Simplify<UnionToIntersection<EntryOf<S[number]>>>;

type CollectionFields<C> = { [K in Exclude<keyof C, typeof META>]: C[K] }[Exclude<keyof C, typeof META>];
type ReadableFields<C> = CollectionFields<C> extends infer F ? (F extends FieldBase<FieldInfo<string, string, DefInfo<"password">>> ? never : F) : never;

export type FullRecord<C> = SelectedRecord<ReadableFields<C>[]>;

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
        R extends readonly [] ? Leaf : Full extends true ? H["record"] & { expand?: Nest<R, Leaf, Full> } : { expand?: Nest<R, Leaf, Full> }
      >;
    }
  : never;

export type ExpandOf<F, S extends readonly unknown[] | undefined> = S extends readonly unknown[]
  ? Nest<ChainOf<F>, SelectedRecord<S>, false>
  : Nest<ChainOf<F>, LastRecord<ChainOf<F>>, true>;

export type RecordItem<C, S extends readonly unknown[] | undefined, E> = Simplify<
  (S extends readonly unknown[] ? SelectedRecord<S> : SelectedRecord<ReadableFields<C>[]>) &
    ([E] extends [Record<never, never>] ? (keyof E extends never ? unknown : { expand?: Simplify<E> }) : unknown)
>;

export type AnyField = { readonly node: FieldNode };
type TableOf<F> = FieldInfoOf<F>["table"];
export type Within<F, T> = [TableOf<F>] extends [T] ? unknown : never;

export type ExpandRelation<C, F> = F & Within<F, AliasOf<C>> & ([ChainOf<F>] extends [never] ? never : unknown);
export type ExpandOptions<F, X> = { select: X & (X extends readonly AnyField[] ? Within<X[number], LastTarget<ChainOf<F>>> : unknown) };

export interface RecordQuery<C extends AnyRecordCollection, S extends readonly unknown[] | undefined, E> {
  readonly node: RecordQueryNode;
  readonly item?: RecordItem<C, S, E>;
  where(condition: RecordCondition<AliasOf<C>>): RecordQuery<C, S, E>;
  expand<const F extends AnyField, const X extends readonly AnyField[] | undefined = undefined>(
    relation: ExpandRelation<C, F>,
    options?: ExpandOptions<F, X>,
  ): RecordQuery<C, S, E & ExpandOf<F, X>>;
  orderBy<const O extends readonly Sort<AliasOf<C>>[]>(...sorts: O & FieldSorts<O>): RecordQuery<C, S, E>;
}

export interface RecordSelectStep<S extends readonly unknown[]> {
  from<C extends AnyRecordCollection>(collection: C & Within<S[number], AliasOf<C>>): RecordQuery<C, S, unknown>;
}

export interface RecordQueryStart {
  select<const S extends readonly AnyField[]>(...fields: S): RecordSelectStep<S>;
  from<C extends AnyRecordCollection>(collection: C): RecordQuery<C, undefined, unknown>;
}

function relationSegments(node: FieldNode): string[] {
  if (node.spec.kind !== "relation") throw new PbQueryError(`expand() needs a relation field, got ${node.name}`);
  return node.name.split(".");
}

function query(node: RecordQueryNode): RecordQuery<AnyRecordCollection, undefined, unknown> {
  const next = (patch: Partial<RecordQueryNode>) => query(patchNode(node, patch));
  return Object.freeze({
    node,
    where: (condition: Condition) => next({ where: and({ node: node.where } as Condition, condition).node }),
    expand: (relation: FieldBase, options?: { select?: readonly FieldBase[] }) =>
      next({
        expand: Object.freeze([
          ...node.expand,
          expandNode(
            relationSegments(relation.node),
            (options?.select ?? []).map((f) => f.node),
            BACK_RELATION in relation ? relation.node.spec.multi : undefined,
          ),
        ]),
      }),
    orderBy: (...sorts: Sort[]) => next({ sort: Object.freeze([...node.sort, ...sorts.map((s) => s.node)]) }),
  }) as unknown as RecordQuery<AnyRecordCollection, undefined, unknown>;
}

function start(collection: AnyRecordCollection, select: readonly FieldBase[]) {
  return query(
    recordQueryNode(
      collection[META].name,
      select.map((f) => f.node),
    ),
  );
}

export function recordQuery(): RecordQueryStart {
  return Object.freeze({
    select: (...fields: FieldBase[]) => Object.freeze({ from: (collection: AnyRecordCollection) => start(collection, fields) }),
    from: (collection: AnyRecordCollection) => start(collection, []),
  }) as unknown as RecordQueryStart;
}

function recordField(table: string, name: string, spec: FieldNode["spec"]): object {
  const field = bindField(table, table, name, spec, true) as Record<string, unknown>;
  return Object.freeze(Object.fromEntries(Object.entries(field).filter(([key]) => key !== "as" && key !== "isNull" && key !== "isNotNull")));
}

type IsRelation<R> = FieldInfoOf<R>["def"]["kind"] extends "relation" ? unknown : never;

export const BACK_RELATION = Symbol("pb-query.backRelation");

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

export function path<R extends AnyField, F extends AnyField>(
  relation: R & IsRelation<R>,
  target: F & Within<F, FieldInfoOf<R>["def"]["target"]>,
): PathField<
  FieldInfoOf<R>["table"],
  `${FieldInfoOf<R>["name"]}.${FieldInfoOf<F>["name"]}`,
  MultiDef<FieldInfoOf<F>["def"], FieldInfoOf<R>["def"]["multi"] extends true ? true : FieldInfoOf<F>["def"]["multi"]>,
  [ChainOf<F>] extends [never] ? never : [LinkOf<FieldInfoOf<R>["def"], FieldInfoOf<R>["name"]>, ...ChainOf<F>]
> {
  const rel = relation.node;
  if (target.node.table !== rel.spec.relation?.target) {
    throw new PbQueryError(`path(): ${target.node.table}.${target.node.name} is not in ${rel.name}'s target collection ${rel.spec.relation?.target}`);
  }
  const multi = rel.spec.multi || target.node.spec.multi;
  return recordField(rel.table, `${rel.name}.${target.node.name}`, Object.freeze({ ...target.node.spec, multi })) as never;
}

export function via<R extends AnyField>(relation: R & IsRelation<R>): BackRelation<R>;
export function via<R extends AnyField, F extends AnyField>(
  relation: R & IsRelation<R>,
  field: F & Within<F, FieldInfoOf<R>["table"]>,
): PathField<
  FieldInfoOf<R>["def"]["target"],
  `${FieldInfoOf<R>["table"]}_via_${FieldInfoOf<R>["name"]}.${FieldInfoOf<F>["name"]}`,
  MultiDef<FieldInfoOf<F>["def"], true>,
  never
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
    return Object.freeze({ node, [BACK_RELATION]: true });
  }
  if (field.node.table !== rel.table) {
    throw new PbQueryError(`via(): ${field.node.table}.${field.node.name} is not in ${rel.table}`);
  }
  const target = rel.spec.relation?.target as string;
  return recordField(target, `${rel.table}_via_${rel.name}.${field.node.name}`, Object.freeze({ ...field.node.spec, multi: true })) as never;
}

