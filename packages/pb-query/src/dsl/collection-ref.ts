import { PbQueryError } from "../ast/errors.js";
import { META, type AnyRecordCollection, type TableMeta } from "../schema/tables.js";
import { assertIdentifier } from "../schema/identifiers.js";
import type { DefInfo } from "../schema/fields.js";
import { isField, type FieldBase, type FieldInfo, type FieldInfoOf, type RecordPath } from "./field.js";
import { BACK_RELATION, type AliasOf, type AnyField, type Within } from "./record.js";

type NameOf<C> = C extends { readonly [META]: TableMeta<string, infer N> } ? N : never;

/** A reference has the values of every record of the collection. select and file keep their own cardinality, which lower() reads. */
type JoinedDef<D extends DefInfo> = D["kind"] extends "select" | "file" ? D : Omit<D, "multi"> & { multi: true };

/** A field of another collection in a filter: an operand of the comparison functions and of the modifier and path functions. */
export type CollectionField<C extends string, F> = FieldBase<FieldInfo<`@collection.${C}`, FieldInfoOf<F>["name"], JoinedDef<FieldInfoOf<F>["def"]>>> & RecordPath;

export type CollectionReference<C extends AnyRecordCollection> = <const F extends AnyField & { readonly [BACK_RELATION]?: never }>(
  field: F & Within<F, AliasOf<C>>,
) => CollectionField<NameOf<C>, F>;

/**
 * @collection.<name>, or @collection.<name>:<alias>, the records of any collection in a filter, whether or not a relation leads to
 * them: const tag = collectionRef(TAGS); anyEq(tag(TAGS.label), POSTS.title). It takes the collection's fields and path() and via()
 * fields that start there. All records are compared, so the any-of functions ask for one match and the others for every record.
 *
 * Conditions on the same reference are about the same record; another alias joins the collection once more. An alias belongs to one
 * collection in a filter. JSVM queries take references; SDK queries only inside superuserFilter().
 */
export function collectionRef<C extends AnyRecordCollection>(collection: C, alias?: string): CollectionReference<C> {
  const { name, recordApi } = collection[META] as TableMeta;
  if (!recordApi) throw new PbQueryError(`${name} is an SQL table; @collection references a PocketBase collection`);
  if (alias !== undefined) assertIdentifier(alias, "alias");
  const table = alias === undefined ? `@collection.${name}` : `@collection.${name}:${alias}`;
  return ((field: unknown) => {
    if (!isField(field) || BACK_RELATION in field || field.node.table !== name) {
      throw new PbQueryError(`${table} takes a field of ${name}, or a path() or via() field that starts there`);
    }
    const { node } = field;
    const spec = Object.freeze({ ...node.spec, multi: true });
    return Object.freeze({ node: Object.freeze({ ...node, table, alias: table, spec, recordPath: true }) });
  }) as unknown as CollectionReference<C>;
}
