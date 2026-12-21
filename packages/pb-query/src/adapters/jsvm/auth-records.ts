import type { SqlCondition } from "../../dsl/conditions.js";
import { collection as declareCollection } from "../../dsl/tables.js";
import type { AnyRecordCollection } from "../../schema/tables.js";
import type { NativeDateTime, NativeRecord } from "./native.js";
import { authName, checkRecordOf, expressions, memberOf, toArray, type AuthCollection, type JsvmRecord, type JsvmWritableRecord, type JsvmWritableRecordInput } from "./records.js";

/** The app methods createAuthRecords uses. The optional ones are needed only by the method of the same name. */
export interface JsvmAuthRecordsApp {
  findCachedCollectionByNameOrId(nameOrId: string): unknown;
  findAllExternalAuthsByRecord?(record: unknown): ArrayLike<unknown>;
  findAllExternalAuthsByCollection?(collection: unknown): ArrayLike<unknown>;
  findFirstExternalAuthByExpr?(expression: unknown): unknown;
  deleteAllExternalAuthsByRecord?(record: unknown): void;
  findAllMFAsByRecord?(record: unknown): ArrayLike<unknown>;
  findAllMFAsByCollection?(collection: unknown): ArrayLike<unknown>;
  findMFAById?(id: string): unknown;
  deleteAllMFAsByRecord?(record: unknown): void;
  deleteExpiredMFAs?(): void;
  findAllOTPsByRecord?(record: unknown): ArrayLike<unknown>;
  findAllOTPsByCollection?(collection: unknown): ArrayLike<unknown>;
  findOTPById?(id: string): unknown;
  deleteAllOTPsByRecord?(record: unknown): void;
  deleteExpiredOTPs?(): void;
  findAllAuthOriginsByRecord?(record: unknown): ArrayLike<unknown>;
  findAllAuthOriginsByCollection?(collection: unknown): ArrayLike<unknown>;
  findAuthOriginById?(id: string): unknown;
  findAuthOriginByRecordAndFingerprint?(record: unknown, fingerprint: string): unknown;
  deleteAllAuthOriginsByRecord?(record: unknown): void;
}

/** What PocketBase's models of linked auth data share. Each is also the Record of its system collection, which app.delete() takes. */
interface LinkedModel extends JsvmWritableRecord, Pick<NativeRecord<AnyRecordCollection>, "tableName" | "pk" | "lastSavedPK" | "markAsNew" | "markAsNotNew"> {
  readonly id: string;
  isNew(): boolean;
  /** The ID of the auth collection. */
  collectionRef(): string;
  setCollectionRef(collectionId: string): void;
  /** The ID of the auth record. */
  recordRef(): string;
  setRecordRef(recordId: string): void;
  created(): NativeDateTime;
  updated(): NativeDateTime;
  proxyRecord(): JsvmWritableRecord & { readonly id: string };
  setProxyRecord(record: JsvmRecord): void;
  /** Throws when the model holds no Record of its system collection. context: a new Context(). */
  preValidate(context: object, app: object): void;
}

/** maxElapsed: nanoseconds, or a native duration such as collection.mfa.durationTime(). */
interface Expiring {
  hasExpired(maxElapsed: number | { nanoseconds(): number }): boolean;
}

export interface NativeExternalAuth extends LinkedModel {
  provider(): string;
  setProvider(provider: string): void;
  /** The ID of the user at the provider. */
  providerId(): string;
  setProviderId(providerId: string): void;
}
export interface NativeMFA extends LinkedModel, Expiring {
  /** The first auth method the user completed. */
  method(): string;
  setMethod(method: string): void;
}
export interface NativeOTP extends LinkedModel, Expiring {
  sentTo(): string;
  setSentTo(email: string): void;
}
export interface NativeAuthOrigin extends LinkedModel {
  fingerprint(): string;
  setFingerprint(fingerprint: string): void;
}

/**
 * PocketBase's own methods under their own names. Each makes the one native call, after a cached collection lookup where it
 * takes a collection only. Lists start with the newest, and methods for a single model throw the native error when there is none.
 */
export interface AuthRecords {
  findAllExternalAuthsByRecord(collection: AuthCollection, record: JsvmWritableRecordInput): NativeExternalAuth[];
  findAllExternalAuthsByCollection(collection: AuthCollection): NativeExternalAuth[];
  /** The newest external auth that matches an SQL condition on the _externalAuths collection of the generated module. */
  findFirstExternalAuthByExpr(condition: SqlCondition<"_externalAuths">): NativeExternalAuth;
  deleteAllExternalAuthsByRecord(collection: AuthCollection, record: JsvmWritableRecordInput): void;
  findAllMFAsByRecord(collection: AuthCollection, record: JsvmWritableRecordInput): NativeMFA[];
  findAllMFAsByCollection(collection: AuthCollection): NativeMFA[];
  findMFAById(id: string): NativeMFA;
  deleteAllMFAsByRecord(collection: AuthCollection, record: JsvmWritableRecordInput): void;
  /** Deletes the expired MFAs of every auth collection. */
  deleteExpiredMFAs(): void;
  findAllOTPsByRecord(collection: AuthCollection, record: JsvmWritableRecordInput): NativeOTP[];
  findAllOTPsByCollection(collection: AuthCollection): NativeOTP[];
  findOTPById(id: string): NativeOTP;
  deleteAllOTPsByRecord(collection: AuthCollection, record: JsvmWritableRecordInput): void;
  /** Deletes the expired OTPs of every auth collection. */
  deleteExpiredOTPs(): void;
  findAllAuthOriginsByRecord(collection: AuthCollection, record: JsvmWritableRecordInput): NativeAuthOrigin[];
  findAllAuthOriginsByCollection(collection: AuthCollection): NativeAuthOrigin[];
  findAuthOriginById(id: string): NativeAuthOrigin;
  findAuthOriginByRecordAndFingerprint(collection: AuthCollection, record: JsvmWritableRecordInput, fingerprint: string): NativeAuthOrigin;
  deleteAllAuthOriginsByRecord(collection: AuthCollection, record: JsvmWritableRecordInput): void;
}

type Model = "ExternalAuths" | "MFAs" | "OTPs" | "AuthOrigins";

/**
 * The external auths, MFAs, OTPs and auth origins of auth records. They are PocketBase's internal collections, so createContext()
 * does not have them. Create it from txApp inside a transaction.
 */
export function createAuthRecords(app: JsvmAuthRecordsApp): AuthRecords {
  const check = (operation: string, collection: AuthCollection, record: JsvmWritableRecordInput) => checkRecordOf(operation, authName(operation, collection), record);
  const allByRecord = (model: Model) => (collection: AuthCollection, record: JsvmWritableRecordInput) => {
    const name = `findAll${model}ByRecord` as const;
    check(name, collection, record);
    return toArray(memberOf(app, name)(record));
  };
  const allByCollection = (model: Model) => (collection: AuthCollection) => {
    const name = `findAll${model}ByCollection` as const;
    const live = app.findCachedCollectionByNameOrId(authName(name, collection));
    return toArray(memberOf(app, name)(live));
  };
  const deleteByRecord = (model: Model) => (collection: AuthCollection, record: JsvmWritableRecordInput) => {
    const name = `deleteAll${model}ByRecord` as const;
    check(name, collection, record);
    memberOf(app, name)(record);
  };
  return Object.freeze({
    findAllExternalAuthsByRecord: allByRecord("ExternalAuths"),
    findAllExternalAuthsByCollection: allByCollection("ExternalAuths"),
    findFirstExternalAuthByExpr: (condition: SqlCondition) =>
      memberOf(app, "findFirstExternalAuthByExpr")(expressions(declareCollection("_externalAuths", "base", {}))(condition)),
    deleteAllExternalAuthsByRecord: deleteByRecord("ExternalAuths"),
    findAllMFAsByRecord: allByRecord("MFAs"),
    findAllMFAsByCollection: allByCollection("MFAs"),
    findMFAById: (id: string) => memberOf(app, "findMFAById")(id),
    deleteAllMFAsByRecord: deleteByRecord("MFAs"),
    deleteExpiredMFAs: () => memberOf(app, "deleteExpiredMFAs")(),
    findAllOTPsByRecord: allByRecord("OTPs"),
    findAllOTPsByCollection: allByCollection("OTPs"),
    findOTPById: (id: string) => memberOf(app, "findOTPById")(id),
    deleteAllOTPsByRecord: deleteByRecord("OTPs"),
    deleteExpiredOTPs: () => memberOf(app, "deleteExpiredOTPs")(),
    findAllAuthOriginsByRecord: allByRecord("AuthOrigins"),
    findAllAuthOriginsByCollection: allByCollection("AuthOrigins"),
    findAuthOriginById: (id: string) => memberOf(app, "findAuthOriginById")(id),
    findAuthOriginByRecordAndFingerprint: (collection: AuthCollection, record: JsvmWritableRecordInput, fingerprint: string) => {
      check("findAuthOriginByRecordAndFingerprint", collection, record);
      return memberOf(app, "findAuthOriginByRecordAndFingerprint")(record, fingerprint);
    },
    deleteAllAuthOriginsByRecord: deleteByRecord("AuthOrigins"),
  }) as AuthRecords;
}
