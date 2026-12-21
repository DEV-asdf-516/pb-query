import { PbQueryError } from "../../ast/errors.js";
import type { FieldInfoOf, RecordPath } from "../../dsl/field.js";
import type { AliasOf, AnyField, Within } from "../../dsl/record.js";
import type { WritableCollection } from "../../dsl/record-write.js";
import { META, type AnyRecordCollection, type AnyTable } from "../../schema/tables.js";
import { checkWritableRecord, rejectSlot, type FieldsData } from "./native.js";
import { authName, checkRecordOf, memberOf, type AuthCollection, type JsvmWritableRecordInput } from "./records.js";

/** The app methods createUnsafeRecords uses. The optional ones are needed only by the method that calls them. */
export interface JsvmUnsafeRecordsApp {
  findCachedCollectionByNameOrId(nameOrId: string): unknown;
  saveNoValidate?(record: unknown): void;
  truncateCollection?(collection: unknown): void;
}

/** The members of PocketBase's Record that NativeRecord leaves out. */
interface NativeBypasses {
  getString(name: string): string;
  getRaw(name: string): unknown;
  setRaw(name: string, value: unknown): void;
  hide(...names: string[]): unknown;
  unhide(...names: string[]): unknown;
  ignoreEmailVisibility(state: boolean): unknown;
  withCustomData(state: boolean): unknown;
  dbExport(app: unknown): unknown;
  fieldsData(): unknown;
  postScan(): void;
  tokenKey(): string;
  setTokenKey(key: string): void;
  refreshTokenKey(): void;
  setRandomPassword(): string;
  newAuthToken(): string;
  newStaticAuthToken(duration: NativeDuration): string;
  newVerificationToken(): string;
  newPasswordResetToken(): string;
  newEmailChangeToken(newEmail: string): string;
  newFileToken(): string;
}

/** Nanoseconds, or a native duration such as collection.authToken.durationTime(). */
type NativeDuration = number | { nanoseconds(): number };
type OwnField<C, F> = F extends RecordPath ? never : Within<F, AliasOf<C>>;
type OwnFields<C, S extends readonly unknown[]> = { [K in keyof S]: OwnField<C, S[K]> };
type PasswordField<F> = FieldInfoOf<F>["def"]["kind"] extends "password" ? unknown : never;

/**
 * Operations that skip validation, visibility or normalization, or give secrets. Each is PocketBase's own call on the same
 * Record, which has to be a native Record of the collection.
 */
export interface UnsafeRecords {
  /**
   * Saves without PocketBase's validation; the other hooks run. Like app.saveNoValidate() it writes every column, so it clears
   * those a Record read with a column subset does not have, unless record.ignoreUnchangedFields(true) was called.
   */
  saveNoValidate<C extends WritableCollection>(collection: C, record: JsvmWritableRecordInput): void;
  /**
   * Deletes every record of a base or auth collection in one transaction, with the delete hooks, files and references of each.
   * It checks no API rule, empties auth collections too and cannot be undone after the commit.
   */
  truncate<C extends WritableCollection>(collection: C): void;
  /** The stored Go value of a field, without the conversion of get(). Of a password it holds the hash. */
  getRaw<C extends AnyRecordCollection, F extends AnyField>(collection: C, record: JsvmWritableRecordInput, field: F & OwnField<C, F>): unknown;
  /** Sets a value as it is, without the normalization of set(). */
  setRaw<C extends AnyRecordCollection, F extends AnyField>(collection: C, record: JsvmWritableRecordInput, field: F & OwnField<C, F>, value: unknown): void;
  /** The bcrypt hash of a password field. */
  passwordHash<C extends AnyRecordCollection, F extends AnyField>(collection: C, record: JsvmWritableRecordInput, field: F & OwnField<C, F> & PasswordField<F>): string;
  /** Leaves fields out of publicExport() and responses, for this Record object only. */
  hide<C extends AnyRecordCollection, R extends JsvmWritableRecordInput, const S extends readonly AnyField[]>(collection: C, record: R, ...fields: S & OwnFields<C, S>): R;
  /** Puts hidden fields into publicExport() and responses, for this Record object only. */
  unhide<C extends AnyRecordCollection, R extends JsvmWritableRecordInput, const S extends readonly AnyField[]>(collection: C, record: R, ...fields: S & OwnFields<C, S>): R;
  /** Whether publicExport() and responses have the email although its owner hides it. */
  ignoreEmailVisibility<C extends AuthCollection, R extends JsvmWritableRecordInput>(collection: C, record: R, state: boolean): R;
  /** Whether publicExport() and responses have the values set under names that are no field. */
  withCustomData<C extends AnyRecordCollection, R extends JsvmWritableRecordInput>(collection: C, record: R, state: boolean): R;
  /** The column values a save would write, with the password hash and the token key. */
  dbExport<C extends AnyRecordCollection>(collection: C, record: JsvmWritableRecordInput): { readonly [K in Exclude<keyof C, typeof META>]?: unknown };
  /** Every field with the values of get(), hidden ones and the token key included. Never send it. */
  fieldsData<C extends AnyRecordCollection>(collection: C, record: JsvmWritableRecordInput): FieldsData<C>;
  /** Makes the current values the ones later changes are compared with, as if they had just been read. */
  postScan<C extends AnyRecordCollection>(collection: C, record: JsvmWritableRecordInput): void;
  /** The secret every token of the record is signed with. */
  tokenKey<C extends AuthCollection>(collection: C, record: JsvmWritableRecordInput): string;
  /** Once saved, a new key makes every earlier token of the record invalid. */
  setTokenKey<C extends AuthCollection>(collection: C, record: JsvmWritableRecordInput, key: string): void;
  /** Sets a random token key, which makes every earlier token of the record invalid once saved. */
  refreshTokenKey<C extends AuthCollection>(collection: C, record: JsvmWritableRecordInput): void;
  /** Sets a random password and token key and returns the password; the rules of the password field are not checked. */
  setRandomPassword<C extends AuthCollection>(collection: C, record: JsvmWritableRecordInput): string;
  /** A token that signs in as the record, without its password, MFA or authRule. */
  newAuthToken<C extends AuthCollection>(collection: C, record: JsvmWritableRecordInput): string;
  /** An auth token that cannot be refreshed. A duration of 0 or less gives that of the collection. */
  newStaticAuthToken<C extends AuthCollection>(collection: C, record: JsvmWritableRecordInput, duration: NativeDuration): string;
  newVerificationToken<C extends AuthCollection>(collection: C, record: JsvmWritableRecordInput): string;
  newPasswordResetToken<C extends AuthCollection>(collection: C, record: JsvmWritableRecordInput): string;
  newEmailChangeToken<C extends AuthCollection>(collection: C, record: JsvmWritableRecordInput, newEmail: string): string;
  /** A token for the protected files the record may see. */
  newFileToken<C extends AuthCollection>(collection: C, record: JsvmWritableRecordInput): string;
}

function nativeOf(operation: string, collection: AnyRecordCollection, record: JsvmWritableRecordInput): NativeBypasses {
  checkRecordOf(operation, collection[META].name, record);
  return record as unknown as NativeBypasses;
}

function authRecordOf(operation: string, collection: AuthCollection, record: JsvmWritableRecordInput): NativeBypasses {
  authName(operation, collection);
  return nativeOf(operation, collection, record);
}

function storedName(operation: string, collection: WritableCollection): string {
  const { name, kind } = (collection as AnyTable)[META];
  if (kind !== "base" && kind !== "auth") throw new PbQueryError(`${operation}(): ${name} is a ${kind}, which stores no records of its own`);
  return name;
}

function ownNode(operation: string, collection: AnyRecordCollection, { node }: AnyField): AnyField["node"] {
  const { name } = collection[META];
  if (node.recordPath === true || node.table !== name) throw new PbQueryError(`${operation}(): ${node.table}.${node.name} is no field of ${name}`);
  return node;
}

/**
 * The bypasses of PocketBase's safeguards, apart from createRecords() and createContext(), which have none of them. Create it
 * from txApp inside a transaction.
 */
export function createUnsafeRecords(app: JsvmUnsafeRecordsApp): UnsafeRecords {
  return Object.freeze({
    saveNoValidate: (collection: WritableCollection, record: JsvmWritableRecordInput) => {
      checkWritableRecord("saveNoValidate", storedName("saveNoValidate", collection), record);
      memberOf(app, "saveNoValidate")(record);
    },
    truncate: (collection: WritableCollection) => {
      const name = storedName("truncate", collection);
      memberOf(app, "truncateCollection")(app.findCachedCollectionByNameOrId(name));
    },
    getRaw: (collection: AnyRecordCollection, record: JsvmWritableRecordInput, field: AnyField) =>
      nativeOf("getRaw", collection, record).getRaw(ownNode("getRaw", collection, field).name),
    setRaw: (collection: AnyRecordCollection, record: JsvmWritableRecordInput, field: AnyField, value: unknown) => {
      const { name, spec } = ownNode("setRaw", collection, field);
      rejectSlot(spec.kind, name, value);
      nativeOf("setRaw", collection, record).setRaw(name, value);
    },
    passwordHash: (collection: AnyRecordCollection, record: JsvmWritableRecordInput, field: AnyField) => {
      const { name, spec } = ownNode("passwordHash", collection, field);
      if (spec.kind !== "password") throw new PbQueryError(`passwordHash(): ${name} is a ${spec.kind} field, not a password`);
      return nativeOf("passwordHash", collection, record).getString(`${name}:hash`);
    },
    hide: (collection: AnyRecordCollection, record: JsvmWritableRecordInput, ...fields: AnyField[]) =>
      nativeOf("hide", collection, record).hide(...fields.map((field) => ownNode("hide", collection, field).name)),
    unhide: (collection: AnyRecordCollection, record: JsvmWritableRecordInput, ...fields: AnyField[]) =>
      nativeOf("unhide", collection, record).unhide(...fields.map((field) => ownNode("unhide", collection, field).name)),
    ignoreEmailVisibility: (collection: AuthCollection, record: JsvmWritableRecordInput, state: boolean) => authRecordOf("ignoreEmailVisibility", collection, record).ignoreEmailVisibility(state),
    withCustomData: (collection: AnyRecordCollection, record: JsvmWritableRecordInput, state: boolean) => nativeOf("withCustomData", collection, record).withCustomData(state),
    dbExport: (collection: AnyRecordCollection, record: JsvmWritableRecordInput) => nativeOf("dbExport", collection, record).dbExport(app),
    fieldsData: (collection: AnyRecordCollection, record: JsvmWritableRecordInput) => nativeOf("fieldsData", collection, record).fieldsData(),
    postScan: (collection: AnyRecordCollection, record: JsvmWritableRecordInput) => nativeOf("postScan", collection, record).postScan(),
    tokenKey: (collection: AuthCollection, record: JsvmWritableRecordInput) => authRecordOf("tokenKey", collection, record).tokenKey(),
    setTokenKey: (collection: AuthCollection, record: JsvmWritableRecordInput, key: string) => authRecordOf("setTokenKey", collection, record).setTokenKey(key),
    refreshTokenKey: (collection: AuthCollection, record: JsvmWritableRecordInput) => authRecordOf("refreshTokenKey", collection, record).refreshTokenKey(),
    setRandomPassword: (collection: AuthCollection, record: JsvmWritableRecordInput) => authRecordOf("setRandomPassword", collection, record).setRandomPassword(),
    newAuthToken: (collection: AuthCollection, record: JsvmWritableRecordInput) => authRecordOf("newAuthToken", collection, record).newAuthToken(),
    newStaticAuthToken: (collection: AuthCollection, record: JsvmWritableRecordInput, duration: NativeDuration) =>
      authRecordOf("newStaticAuthToken", collection, record).newStaticAuthToken(duration),
    newVerificationToken: (collection: AuthCollection, record: JsvmWritableRecordInput) => authRecordOf("newVerificationToken", collection, record).newVerificationToken(),
    newPasswordResetToken: (collection: AuthCollection, record: JsvmWritableRecordInput) => authRecordOf("newPasswordResetToken", collection, record).newPasswordResetToken(),
    newEmailChangeToken: (collection: AuthCollection, record: JsvmWritableRecordInput, newEmail: string) =>
      authRecordOf("newEmailChangeToken", collection, record).newEmailChangeToken(newEmail),
    newFileToken: (collection: AuthCollection, record: JsvmWritableRecordInput) => authRecordOf("newFileToken", collection, record).newFileToken(),
  }) as unknown as UnsafeRecords;
}
