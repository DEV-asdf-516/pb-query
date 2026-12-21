import { PbQueryError } from "../../ast/errors.js";
import type { FieldInfoOf, RecordPath } from "../../dsl/field.js";
import { collectionIdOf } from "../../dsl/names.js";
import type { AliasOf, AnyField, Within } from "../../dsl/record.js";
import { META, type AnyRecordCollection, type CollectionKind, type FieldDefs, type TableMeta } from "../../schema/tables.js";
import type { ArgumentOf, SdkCommonOptions, SdkFilesClient, SdkValues } from "./client.js";
import { copied } from "./records.js";

/** A declaration with an ID takes a record ID or any response with an id; without one, the response must bring its collectionId. */
export type SdkFileRecord<C> = C extends { readonly [META]: TableMeta<string, string, CollectionKind, FieldDefs, string> }
  ? string | { readonly id: string; readonly collectionId?: string | undefined }
  : { readonly id: string; readonly collectionId: string };

type FileFieldOf<C, F> = F extends RecordPath ? never : FieldInfoOf<F>["def"]["kind"] extends "file" ? Within<F, AliasOf<C>> : never;

export interface SdkFileUrlOptions<F = AnyField> {
  /** A size the field is configured with, or 100x100, which PocketBase makes for every field. */
  thumb?: FieldInfoOf<F>["def"]["thumbs"] | "100x100";
  /** true makes browsers save the file instead of showing it. */
  download?: boolean;
  /** The answer of token(), for a file of a protected field. */
  token?: string;
}

export interface SdkFiles<P extends SdkFilesClient = SdkFilesClient> {
  /** The SDK's URL of a stored file; it sends no request. name is a value of the field in a response. */
  url<C extends AnyRecordCollection, F extends AnyField>(collection: C, record: SdkFileRecord<C>, field: F & FileFieldOf<C, F>, name: string, options?: SdkFileUrlOptions<F>): string;
  /** Requests a short-lived token for the signed-in record. A client without files.getToken cannot call it. */
  token(...options: "getToken" extends keyof P["files"] ? [options?: ArgumentOf<P["files"], "getToken", 0, SdkCommonOptions>] : [never]): Promise<string>;
}

/** File URLs and tokens of the client's own file service, with the collection ID of the response or of the schema snapshot. */
export function createFiles<P extends SdkFilesClient>(pb: P): SdkFiles<P> {
  return Object.freeze({
    url: (collection: AnyRecordCollection, record: SdkFileRecord<AnyRecordCollection> | string, { node }: AnyField, name: string, options?: SdkFileUrlOptions) => {
      if (node.spec.kind !== "file" || node.recordPath === true || node.table !== collection[META].name) {
        throw new PbQueryError(`url(): ${node.table}.${node.name} is not a file field of ${collection[META].name}`);
      }
      const { id, collectionId }: { id: string; collectionId?: string } = typeof record === "string" ? { id: record } : record;
      return pb.files.getURL({ id, collectionId: collectionId ?? collectionIdOf(collection as Parameters<typeof collectionIdOf>[0]) }, name, { ...options });
    },
    token: (options?: SdkValues) => (pb.files as unknown as { getToken(options: SdkValues): Promise<string> }).getToken(copied(options)),
  }) as unknown as SdkFiles<P>;
}
