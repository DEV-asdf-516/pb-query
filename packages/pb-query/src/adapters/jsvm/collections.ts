import { PbQueryError } from "../../ast/errors.js";
import type { FieldKind, FieldSettings } from "../../schema/fields.js";
import { META, type AnyRecordCollection, type CollectionKind } from "../../schema/tables.js";

/** The app method createCollections uses; e.app and a txApp from runInTransaction both satisfy it. */
export interface JsvmCollectionsApp {
  findCachedCollectionByNameOrId(nameOrId: string): unknown;
}

/** null: locked, superusers only; "": no condition; else the rule expression. */
export type LiveRule = string | null;

/** A view collection stores no records of its own, so it has these two rules only. */
export interface LiveViewRules {
  readonly listRule: LiveRule;
  readonly viewRule: LiveRule;
}

export interface LiveRules extends LiveViewRules {
  readonly createRule: LiveRule;
  readonly updateRule: LiveRule;
  readonly deleteRule: LiveRule;
}

export interface LiveAuthRules extends LiveRules {
  readonly authRule: LiveRule;
  readonly manageRule: LiveRule;
  readonly mfaRule: LiveRule;
}

type RulesOfKind<K> = K extends "auth" ? LiveAuthRules : K extends "view" ? LiveViewRules : LiveRules;

/** The rules of collection C: the auth ones for auth collections only, and the list and view rules alone for views. */
export type LiveRulesOf<C extends AnyRecordCollection> = RulesOfKind<C[typeof META]["kind"]>;

/** A field of the live collection, holding exactly the settings its kind has, unset ones included. */
export interface LiveField extends Omit<FieldSettings, "min" | "max"> {
  readonly id: string;
  readonly name: string;
  readonly kind: FieldKind;
  readonly system: boolean;
  readonly hidden: boolean;
  readonly presentable: boolean;
  /** The help text of the administration interface; autodate fields have none. */
  readonly help?: string;
  readonly required?: boolean;
  /** null: an unset limit of a number field. */
  readonly min?: number | string | null;
  readonly max?: number | string | null;
  readonly values?: readonly string[];
  readonly collectionId?: string;
}

export interface LiveCollection {
  readonly id: string;
  readonly name: string;
  readonly kind: CollectionKind;
  readonly system: boolean;
  readonly fields: readonly LiveField[];
}

export interface Collections {
  /** The ID, name, kind, system flag and fields the collection has now. */
  get(collection: AnyRecordCollection): LiveCollection;
  /** The API rules the collection has now. Reading them decides no access. */
  rules<C extends AnyRecordCollection>(collection: C): LiveRulesOf<C>;
}

function member(native: unknown, name: string, owner: string): unknown {
  const value = native === null || native === undefined ? undefined : (native as Readonly<Record<string, unknown>>)[name];
  if (value === undefined) throw new PbQueryError(`createCollections(): the native ${owner} has no ${name}`);
  return value;
}

/** Native rules are Go string pointers, which are objects in the JSVM and equal no JavaScript string. */
const ruleOf = (native: unknown): LiveRule => (native === null ? null : String(native));

/** JSON carries a native field's settings, its Go pointers and dates included, as plain values; the kind is a method. */
function fieldOf(native: unknown): LiveField {
  for (const name of ["id", "name", "type"]) member(native, name, "field");
  return { ...JSON.parse(JSON.stringify(native)), kind: (native as { type(): string }).type() };
}

/**
 * Live collection metadata of the app it is created from, read through PocketBase's own collection cache: one
 * findCachedCollectionByNameOrId per call. Create it from txApp inside a transaction.
 */
export function createCollections(app: JsvmCollectionsApp): Collections {
  const find = (collection: AnyRecordCollection) => app.findCachedCollectionByNameOrId(collection[META].name);
  return Object.freeze({
    get: (collection: AnyRecordCollection): LiveCollection => {
      const native = find(collection);
      const read = (name: string) => member(native, name, "collection");
      const list = read("fields") as ArrayLike<unknown>;
      const fields: LiveField[] = [];
      for (let i = 0; i < list.length; i++) fields.push(fieldOf(list[i]));
      return { id: String(read("id")), name: String(read("name")), kind: String(read("type")) as CollectionKind, system: read("system") === true, fields };
    },
    rules: (collection: AnyRecordCollection) => {
      const native = find(collection);
      const read = (name: string) => ruleOf(member(native, name, "collection"));
      const { name, kind } = collection[META];
      const views: LiveViewRules = { listRule: read("listRule"), viewRule: read("viewRule") };
      if (kind === "view") return views;
      const rules: LiveRules = { ...views, createRule: read("createRule"), updateRule: read("updateRule"), deleteRule: read("deleteRule") };
      if (kind !== "auth") return rules;
      // Every native collection has the auth members, so a live base or view collection would read as locked.
      if (member(native, "type", "collection") !== "auth") throw new PbQueryError(`rules(): ${name} is declared as an auth collection, but the live one is not`);
      return { ...rules, authRule: read("authRule"), manageRule: read("manageRule"), mfaRule: ruleOf(member(member(native, "mfa", "collection"), "rule", "mfa options")) };
    },
  }) as Collections;
}
