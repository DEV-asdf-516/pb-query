import { describe, expectTypeOf, it } from "vitest";
import { collection, f, table } from "../src/index.js";
import { collectionRef, compileRule, eq, path, publicRule, request, via } from "../src/filter.js";
import {
  createAuthRecords, createCollections, createContext, createRecords,
  type ExpandFailures, type JsvmApp, type JsvmRequestInfo, type JsvmWritableRecord, type NativeAuthOrigin, type NativeDateTime, type NativeExternalAuth, type NativeMFA, type NativeOTP, type NativeRecord,
} from "../src/jsvm.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;
declare const info: JsvmRequestInfo;

const COMMENTS = collection("comments", "base", { id: f.text({ required: true }), post: f.relation<{ id: string }, "posts">("posts") });
const EXTERNAL_AUTHS = collection("_externalAuths", "base", { provider: f.text({ required: true }) });
const TOTALS = table("totals", { total: f.number() });
type Member = NativeRecord<typeof MEMBERS>;

describe("types of related data", () => {
  it("expand takes relations of the collection and gives the failed paths [api:jsvm.App.expandRecord] [api:jsvm.App.expandRecords] [api:jsvm.expandRecords.failed]", () => {
    // Type-only: never executed.
    const check = (list: (JsvmWritableRecord | undefined)[]) => {
      const records = createRecords(app);
      const post = records.findById(POSTS, "a");
      expectTypeOf(records.expand(POSTS, post, [POSTS.author, path(POSTS.editors, via(POSTS.author)), via(COMMENTS.post)])).toEqualTypeOf<ExpandFailures>();
      expectTypeOf(records.expand(POSTS, records.findAll(POSTS), [POSTS.author]).author?.error()).toEqualTypeOf<string | undefined>();
      records.expand(POSTS, list, [POSTS.author]);
      // @ts-expect-error: no relation
      records.expand(POSTS, post, [POSTS.title]);
      // @ts-expect-error: a relation of another collection
      records.expand(POSTS, post, [POSTS.author, COMMENTS.post]);
      // @ts-expect-error: a path is no string
      records.expand(POSTS, post, ["author"]);
      const member = records.findById(MEMBERS, "m");
      // @ts-expect-error: a record of another collection
      records.expand(POSTS, member, [POSTS.author]);
      // @ts-expect-error: PocketBase takes the first collection for all, so a list mixes none
      records.expand(POSTS, [post, member], [POSTS.author]);
      // @ts-expect-error: a partial record has no expand
      records.expand(POSTS, records.select(POSTS.id, POSTS.author).findById(POSTS, "a"), [POSTS.author]);
      // @ts-expect-error: an SQL table has no Records
      records.expand(TOTALS, post, []);
    };
    void check;
  });

  it("expand takes a fetch function that returns native Records [api:jsvm.expandRecords.fetch]", () => {
    // Type-only: never executed.
    const check = (post: JsvmWritableRecord) => {
      const records = createRecords(app);
      records.expand(POSTS, post, [POSTS.author], { fetch: (related, ids) => (related.name === "members" ? records.findByIds(MEMBERS, ids, MEMBERS.level.gt(1)) : []) });
      // @ts-expect-error: plain objects are no native Records
      records.expand(POSTS, post, [POSTS.author], { fetch: () => [{ id: "a" }] });
    };
    void check;
  });

  it("canAccess takes a rule value or a condition on the collection of the record [api:jsvm.App.canAccessRecord] [api:jsvm.canAccessRecord.null] [api:jsvm.canAccessRecord.superuser]", () => {
    // Type-only: never executed.
    const check = (own: JsvmWritableRecord) => {
      const records = createRecords(app);
      const post = records.findById(POSTS, "a");
      expectTypeOf(records.canAccess(post, info, null)).toEqualTypeOf<boolean>();
      records.canAccess(post, info, createCollections(app).rules(POSTS).viewRule);
      records.canAccess(post, info, compileRule(POSTS, "view", publicRule));
      records.canAccess(post, info, eq(POSTS.author, request.auth.id).or(POSTS.published.eq(true), eq(collectionRef(MEMBERS)(MEMBERS.id), request.auth.id)));
      records.canAccess(own, info, POSTS.published.eq(true));
      // @ts-expect-error: a condition on another collection
      records.canAccess(post, info, MEMBERS.level.gt(1));
      // @ts-expect-error: an SQL-only condition
      records.canAccess(post, info, POSTS.author.isNull());
      // @ts-expect-error: a plain object is no request info
      records.canAccess(post, { auth: null }, "");
      // @ts-expect-error: a partial record
      records.canAccess(records.select(POSTS.id).findById(POSTS, "a"), info, "");
    };
    void check;
  });

  it("findByEmail and findByToken give native Records of auth collections only [api:jsvm.App.findAuthRecordByEmail] [api:jsvm.findAuthRecordByEmail.refused-base] [api:jsvm.App.findAuthRecordByToken] [api:jsvm.findAuthRecordByToken.auth] [api:jsvm.findAuthRecordByToken.file] [api:jsvm.findAuthRecordByToken.verification] [api:jsvm.findAuthRecordByToken.passwordReset] [api:jsvm.findAuthRecordByToken.emailChange]", () => {
    // Type-only: never executed.
    const check = () => {
      const records = createRecords(app);
      expectTypeOf(records.findByEmail(MEMBERS, "a@x.test")).toEqualTypeOf<Member>();
      expectTypeOf(records.findByToken(MEMBERS, "token")).toEqualTypeOf<Member>();
      records.findByToken(MEMBERS, "token", "auth", "file", "verification", "passwordReset", "emailChange");
      // @ts-expect-error: a base collection
      records.findByEmail(POSTS, "a@x.test");
      // @ts-expect-error: a base collection
      records.findByToken(POSTS, "token");
      // @ts-expect-error: an unknown token type
      records.findByToken(MEMBERS, "token", "refresh");
    };
    void check;
  });

  it("createAuthRecords has the reads and deletes of linked auth data for auth collections only [api:jsvm.App.findAllExternalAuthsByRecord] [api:jsvm.App.findAllExternalAuthsByCollection] [api:jsvm.App.findFirstExternalAuthByExpr] [api:jsvm.App.deleteAllExternalAuthsByRecord] [api:jsvm.App.findAllMFAsByRecord] [api:jsvm.App.findAllMFAsByCollection] [api:jsvm.App.findMFAById] [api:jsvm.App.deleteAllMFAsByRecord] [api:jsvm.App.deleteExpiredMFAs] [api:jsvm.App.findAllOTPsByRecord] [api:jsvm.App.findAllOTPsByCollection] [api:jsvm.App.findOTPById] [api:jsvm.App.deleteAllOTPsByRecord] [api:jsvm.App.deleteExpiredOTPs] [api:jsvm.App.findAllAuthOriginsByRecord] [api:jsvm.App.findAllAuthOriginsByCollection] [api:jsvm.App.findAuthOriginById] [api:jsvm.App.findAuthOriginByRecordAndFingerprint] [api:jsvm.App.deleteAllAuthOriginsByRecord]", () => {
    // Type-only: never executed.
    const check = (member: Member) => {
      const auth = createAuthRecords(app);
      expectTypeOf(auth.findAllExternalAuthsByRecord(MEMBERS, member)).toEqualTypeOf<NativeExternalAuth[]>();
      expectTypeOf(auth.findAllExternalAuthsByCollection(MEMBERS)).toEqualTypeOf<NativeExternalAuth[]>();
      expectTypeOf(auth.findFirstExternalAuthByExpr(EXTERNAL_AUTHS.provider.eq("google"))).toEqualTypeOf<NativeExternalAuth>();
      expectTypeOf(auth.deleteAllExternalAuthsByRecord(MEMBERS, member)).toEqualTypeOf<void>();
      expectTypeOf(auth.findAllMFAsByRecord(MEMBERS, member)).toEqualTypeOf<NativeMFA[]>();
      expectTypeOf(auth.findAllMFAsByCollection(MEMBERS)).toEqualTypeOf<NativeMFA[]>();
      expectTypeOf(auth.findMFAById("a")).toEqualTypeOf<NativeMFA>();
      expectTypeOf(auth.deleteAllMFAsByRecord(MEMBERS, member)).toEqualTypeOf<void>();
      expectTypeOf(auth.deleteExpiredMFAs()).toEqualTypeOf<void>();
      expectTypeOf(auth.findAllOTPsByRecord(MEMBERS, member)).toEqualTypeOf<NativeOTP[]>();
      expectTypeOf(auth.findAllOTPsByCollection(MEMBERS)).toEqualTypeOf<NativeOTP[]>();
      expectTypeOf(auth.findOTPById("a")).toEqualTypeOf<NativeOTP>();
      expectTypeOf(auth.deleteAllOTPsByRecord(MEMBERS, member)).toEqualTypeOf<void>();
      expectTypeOf(auth.deleteExpiredOTPs()).toEqualTypeOf<void>();
      expectTypeOf(auth.findAllAuthOriginsByRecord(MEMBERS, member)).toEqualTypeOf<NativeAuthOrigin[]>();
      expectTypeOf(auth.findAllAuthOriginsByCollection(MEMBERS)).toEqualTypeOf<NativeAuthOrigin[]>();
      expectTypeOf(auth.findAuthOriginById("a")).toEqualTypeOf<NativeAuthOrigin>();
      expectTypeOf(auth.findAuthOriginByRecordAndFingerprint(MEMBERS, member, "x")).toEqualTypeOf<NativeAuthOrigin>();
      expectTypeOf(auth.deleteAllAuthOriginsByRecord(MEMBERS, member)).toEqualTypeOf<void>();
      // @ts-expect-error: a base collection
      auth.findAllMFAsByCollection(POSTS);
      // @ts-expect-error: a base collection
      auth.deleteAllAuthOriginsByRecord(POSTS, member);
      // @ts-expect-error: a condition on another collection
      auth.findFirstExternalAuthByExpr(MEMBERS.level.gt(1));
      // @ts-expect-error: a plain object
      auth.findAllOTPsByRecord(MEMBERS, { id: "a" });
      // @ts-expect-error: the default context has no auth records
      void createContext(app).authRecords;
    };
    void check;
  });

  it("types the members of the linked models [api:jsvm.ExternalAuth.preValidate] [api:jsvm.ExternalAuth.proxyRecord] [api:jsvm.ExternalAuth.setProxyRecord] [api:jsvm.ExternalAuth.collectionRef] [api:jsvm.ExternalAuth.setCollectionRef] [api:jsvm.ExternalAuth.recordRef] [api:jsvm.ExternalAuth.setRecordRef] [api:jsvm.ExternalAuth.provider] [api:jsvm.ExternalAuth.setProvider] [api:jsvm.ExternalAuth.providerId] [api:jsvm.ExternalAuth.setProviderId] [api:jsvm.ExternalAuth.created] [api:jsvm.ExternalAuth.updated] [api:jsvm.MFA.preValidate] [api:jsvm.MFA.proxyRecord] [api:jsvm.MFA.setProxyRecord] [api:jsvm.MFA.collectionRef] [api:jsvm.MFA.setCollectionRef] [api:jsvm.MFA.recordRef] [api:jsvm.MFA.setRecordRef] [api:jsvm.MFA.method] [api:jsvm.MFA.setMethod] [api:jsvm.MFA.created] [api:jsvm.MFA.updated] [api:jsvm.MFA.hasExpired] [api:jsvm.OTP.preValidate] [api:jsvm.OTP.proxyRecord] [api:jsvm.OTP.setProxyRecord] [api:jsvm.OTP.collectionRef] [api:jsvm.OTP.setCollectionRef] [api:jsvm.OTP.recordRef] [api:jsvm.OTP.setRecordRef] [api:jsvm.OTP.sentTo] [api:jsvm.OTP.setSentTo] [api:jsvm.OTP.created] [api:jsvm.OTP.updated] [api:jsvm.OTP.hasExpired] [api:jsvm.AuthOrigin.preValidate] [api:jsvm.AuthOrigin.proxyRecord] [api:jsvm.AuthOrigin.setProxyRecord] [api:jsvm.AuthOrigin.collectionRef] [api:jsvm.AuthOrigin.setCollectionRef] [api:jsvm.AuthOrigin.recordRef] [api:jsvm.AuthOrigin.setRecordRef] [api:jsvm.AuthOrigin.fingerprint] [api:jsvm.AuthOrigin.setFingerprint] [api:jsvm.AuthOrigin.created] [api:jsvm.AuthOrigin.updated]", () => {
    // Type-only: never executed.
    const check = (external: NativeExternalAuth, mfa: NativeMFA, otp: NativeOTP, origin: NativeAuthOrigin, duration: { nanoseconds(): number }) => {
      for (const model of [external, mfa, otp, origin]) {
        expectTypeOf([model.id, model.collectionRef(), model.recordRef()]).toEqualTypeOf<string[]>();
        expectTypeOf([model.created(), model.updated()]).toEqualTypeOf<NativeDateTime[]>();
        expectTypeOf(model).toExtend<{ tableName(): string; pk(): unknown; lastSavedPK(): unknown; isNew(): boolean; markAsNew(): void; markAsNotNew(): void }>();
        expectTypeOf(model.proxyRecord().id).toEqualTypeOf<string>();
        model.setProxyRecord(model.proxyRecord());
        model.setCollectionRef("c");
        model.setRecordRef("r");
        expectTypeOf(model.preValidate({}, app)).toEqualTypeOf<void>();
      }
      expectTypeOf([external.provider(), external.providerId(), mfa.method(), otp.sentTo(), origin.fingerprint()]).toEqualTypeOf<string[]>();
      external.setProvider("google");
      external.setProviderId("1");
      mfa.setMethod("otp");
      otp.setSentTo("a@x.test");
      origin.setFingerprint("x");
      expectTypeOf([mfa.hasExpired(1), otp.hasExpired(duration)]).toEqualTypeOf<boolean[]>();
      createRecords(app).save(EXTERNAL_AUTHS, external);
      // @ts-expect-error: an external auth does not expire
      external.hasExpired(1);
      // @ts-expect-error: a fingerprint is text
      origin.setFingerprint(1);
      // @ts-expect-error: a plain object is no Record
      mfa.setProxyRecord({ id: "a" });
    };
    void check;
  });
});
