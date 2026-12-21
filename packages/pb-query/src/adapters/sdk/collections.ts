import { PbQueryError } from "../../ast/errors.js";
import { compileRecordQuery } from "../../compiler/record.js";
import type { Condition, SuperuserTarget } from "../../dsl/conditions.js";
import type { Sort } from "../../dsl/field.js";
import { recordQuery, type RecordQuery, type RecordSort } from "../../dsl/record.js";
import { collection as declareCollection } from "../../dsl/tables.js";
import { f, type FieldKind } from "../../schema/fields.js";
import { META, type AnyRecordCollection } from "../../schema/tables.js";
import type { LiveAuthRules, LiveCollection, LiveField, LiveRule, LiveRules, LiveRulesOf, LiveViewRules } from "../jsvm/collections.js";
import { reserved, type BatchSizeOf, type MetadataOptions, type MetadataPageOptions, type Reserved, type SdkCollectionsClient, type SdkValues } from "./client.js";
import type { SdkListResult } from "./records.js";

/** A collection of a list with its rules: those of auth collections beside the others when its kind is "auth", and the list and view rules alone for a view. */
export type ListedCollection = Omit<LiveCollection, "kind"> &
  (
    | { readonly kind: "auth"; readonly rules: LiveAuthRules }
    | { readonly kind: "base"; readonly rules: LiveRules }
    | { readonly kind: "view"; readonly rules: LiveViewRules }
  );

/** Compiles metadata queries only: no Record API serves it, so no record read or write takes it. */
const METADATA_COLLECTION = /* @__PURE__ */ declareCollection("_collections", "base", {
  id: f.text({ required: true }),
  name: f.text({ required: true }),
  type: f.select(["base", "auth", "view"], { required: true }),
  system: f.bool(),
  created: f.autodate(),
  updated: f.autodate(),
});
declare const FIELD_SORT: unique symbol;
/**
 * A sort of collection metadata: asc() or desc() of a field of COLLECTION_METADATA, or a Record API sort such as randomSort.
 * Only those fields carry the mark, so an SQL-only sort (an expression, a collation, nullsFirst or nullsLast) is no MetadataSort,
 * also once widened to this type.
 */
export type MetadataSort = (Sort<"_collections"> & { readonly [FIELD_SORT]: true }) | RecordSort<"_collections">;
type MetadataField<F> = Omit<F, "asc" | "desc"> & { asc(): MetadataSort; desc(): MetadataSort };
const metadataField = <F>(field: F) => field as unknown as MetadataField<F>;

/** The fields of collection metadata that a list filters and sorts by, as PocketBase 0.40.6 allows them. */
export const COLLECTION_METADATA = /* @__PURE__ */ Object.freeze({
  id: metadataField(METADATA_COLLECTION.id),
  name: metadataField(METADATA_COLLECTION.name),
  type: metadataField(METADATA_COLLECTION.type),
  system: metadataField(METADATA_COLLECTION.system),
  created: metadataField(METADATA_COLLECTION.created),
  updated: metadataField(METADATA_COLLECTION.updated),
});

/** A condition over COLLECTION_METADATA. */
export type MetadataCondition = Condition<SuperuserTarget, "_collections">;
/** A filter and an order of collection metadata, compiled and bound in place of a filter and a sort text. */
export interface MetadataQuery {
  where?: MetadataCondition;
  orderBy?: readonly MetadataSort[];
}
/** The options of a list read: where and orderBy, or a filter and a sort text. */
type ListOptions<P> = P & ((MetadataQuery & Reserved<{ filter?: never; sort?: never }>) | { where?: undefined; orderBy?: undefined });

/** S: the collection service of the client. Every call is one request, which PocketBase answers to superusers only. */
interface CollectionReads<S> {
  /** The ID, name, kind, system flag and fields the collection has now. */
  get(collection: AnyRecordCollection, options?: MetadataOptions<S, "getOne", 1, SdkValues>): Promise<LiveCollection>;
  /** The API rules the collection has now. Reading them decides no access. */
  rules<C extends AnyRecordCollection>(collection: C, options?: MetadataOptions<S, "getOne", 1, SdkValues>): Promise<LiveRulesOf<C>>;
  fetchPage(page: number, perPage: number, options?: ListOptions<MetadataPageOptions<S, "getList", 2>>): Promise<SdkListResult<ListedCollection>>;
  /** Every collection, read in pages of the SDK's batch size. */
  fetchAll(options?: ListOptions<MetadataPageOptions<S, "getFullList", 0>>): Promise<ListedCollection[]>;
  fetchAll(batch: BatchSizeOf<S>, options?: ListOptions<MetadataPageOptions<S, "getFullList", 1, 1>>): Promise<ListedCollection[]>;
  /**
   * The first match, or the SDK's 404 error: of a condition over COLLECTION_METADATA, whose values are bound, or of a native
   * filter text over id, name, type, system, created and updated.
   */
  getFirstListItem(filter: MetadataCondition | string, options?: MetadataPageOptions<S, "getFirstListItem", 1> & Reserved<{ filter?: never }>): Promise<ListedCollection>;
}

export type SdkCollections<P extends SdkCollectionsClient = SdkCollectionsClient> = Readonly<CollectionReads<P["collections"]>>;

interface Service {
  getOne(name: string, options: SdkValues): Promise<unknown>;
  getList(page: number, perPage: number, options: SdkValues): Promise<SdkListResult<unknown>>;
  getFullList(...args: [options: SdkValues] | [batch: number, options: SdkValues]): Promise<unknown[]>;
  getFirstListItem(filter: string, options: SdkValues): Promise<unknown>;
}

function member(response: unknown, name: string, owner: string): unknown {
  const value = (response as Readonly<Record<string, unknown>> | null | undefined)?.[name];
  if (value === undefined) throw new PbQueryError(`createCollections(): the ${owner} of the response has no ${name}`);
  return value;
}

function fieldOf(response: unknown): LiveField {
  for (const name of ["id", "name", "type"]) member(response, name, "field");
  const { type, ...settings } = response as Omit<LiveField, "kind"> & { type: FieldKind };
  return { ...settings, kind: type };
}

/** Only these members: the response also holds the secrets and provider settings of auth collections. */
function metadataOf(response: unknown): LiveCollection {
  const read = (name: string) => member(response, name, "collection");
  return {
    id: read("id") as string,
    name: read("name") as string,
    kind: read("type") as LiveCollection["kind"],
    system: read("system") as boolean,
    fields: (read("fields") as unknown[]).map(fieldOf),
  };
}

function rulesOf(response: unknown, kind: LiveCollection["kind"]): LiveViewRules | LiveRules | LiveAuthRules {
  const read = (name: string) => member(response, name, "collection") as LiveRule;
  const views: LiveViewRules = { listRule: read("listRule"), viewRule: read("viewRule") };
  if (kind === "view") return views;
  const rules: LiveRules = { ...views, createRule: read("createRule"), updateRule: read("updateRule"), deleteRule: read("deleteRule") };
  if (kind !== "auth") return rules;
  const authRules: LiveAuthRules = { ...rules, authRule: read("authRule"), manageRule: read("manageRule"), mfaRule: member(read("mfa"), "rule", "mfa") as LiveRule };
  return authRules;
}

function listedOf(response: unknown): ListedCollection {
  const metadata = metadataOf(response);
  return { ...metadata, rules: rulesOf(response, metadata.kind) } as ListedCollection;
}

const start = /* @__PURE__ */ recordQuery();

/**
 * Live collection metadata through the client's own collection service, in the types of createCollections of pb-query/jsvm.
 * Creating it sends nothing; its reads need a superuser client and fail with the SDK's errors for others.
 */
export function createCollections<P extends SdkCollectionsClient>(pb: P): SdkCollections<P> {
  const service = () => pb.collections as unknown as Service;
  const bound = (operation: string, query: RecordQuery<typeof METADATA_COLLECTION, undefined, unknown>) => {
    const { filter, params, sort } = compileRecordQuery(query as never, "sdk");
    if (filter === "") return { filter, sort };
    if (pb.filter === undefined) throw new PbQueryError(`${operation}(): a condition needs a client with filter() to bind its values`);
    return { filter: pb.filter(filter, params), sort };
  };
  /** The options with the filter and the sort of where and orderBy, which leave no room for a filter or a sort text. */
  const listed = (operation: string, passed: SdkValues | undefined) => {
    const { where, orderBy, ...rest } = (passed ?? {}) as SdkValues & MetadataQuery;
    if (where === undefined && orderBy === undefined) return reserved.metadataPage(operation, rest);
    const options = reserved.metadataQuery(operation, rest);
    let query = start.from(METADATA_COLLECTION);
    if (where !== undefined) query = query.where(where as never);
    if (orderBy !== undefined) query = query.orderBy(...(orderBy as never[]));
    const { filter, sort } = bound(operation, query as never);
    if (filter !== "") options.filter = filter;
    if (sort !== "") options.sort = sort;
    return options;
  };
  return Object.freeze({
    get: async (collection: AnyRecordCollection, options?: SdkValues) => metadataOf(await service().getOne(collection[META].name, reserved.metadata("get", options))),
    rules: async (collection: AnyRecordCollection, options?: SdkValues) => {
      const { name, kind } = collection[META];
      const response = await service().getOne(name, reserved.metadata("rules", options));
      if (kind === "auth" && member(response, "type", "collection") !== "auth") {
        throw new PbQueryError(`rules(): ${name} is declared as an auth collection, but the live one is not`);
      }
      return rulesOf(response, kind);
    },
    fetchPage: async (page: number, perPage: number, options?: SdkValues) => {
      const result = await service().getList(page, perPage, listed("fetchPage", options));
      return { ...result, items: result.items.map(listedOf) };
    },
    fetchAll: async (first?: number | SdkValues, second?: SdkValues) => {
      const all = typeof first === "number" ? service().getFullList(first, listed("fetchAll", second)) : service().getFullList(listed("fetchAll", first));
      return (await all).map(listedOf);
    },
    getFirstListItem: async (filter: MetadataCondition | string, options?: SdkValues) => {
      const text = typeof filter === "string" ? filter : bound("getFirstListItem", start.from(METADATA_COLLECTION).where(filter as never) as never).filter;
      return listedOf(await service().getFirstListItem(text, reserved.metadataFirst("getFirstListItem", options)));
    },
  }) as unknown as SdkCollections<P>;
}
