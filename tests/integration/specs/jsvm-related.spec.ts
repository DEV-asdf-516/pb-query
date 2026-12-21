import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CASES, type Outcome, type Sides } from "../hooks/jsvm-related.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;
const MODES = ["direct", "transaction", "nested"] as const;
const NO_ROWS = "GoError: sql: no rows in result set";
const id = (name: string) => name.padEnd(15, "0");
const ids = (...names: string[]) => names.map(id).sort();

interface Run {
  bundler: string;
  mode: (typeof MODES)[number];
  results: { [name: string]: Sides };
  left: string[][];
  /** The statements each side of a case logged. */
  statements: { [marker: string]: string[] };
}
interface Shown {
  id: string;
  expand?: { [relation: string]: unknown };
  [field: string]: unknown;
}
interface Expanded {
  failed: { [path: string]: string };
  records: Shown[];
}

describe("related data of native Records next to the calls of PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let pb: PocketBase;
  const runs: Run[] = [];
  const send = <T>(bundler: string, mode: string) => pb.send<T>(`/api/pb-query-test/jsvm-related/${bundler}/${mode}`, { method: "GET" });

  /** The log of a server in --dev mode, split at the markers of the hook. The deletes of expired data compare with the current time. */
  const statementsSince = (start: number): Run["statements"] => {
    const statements: Run["statements"] = {};
    let current: string[] = [];
    for (const line of server.output().slice(start).split("\n")) {
      const sql = /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1];
      if (sql === undefined) continue;
      const marker = /^SELECT 'jr:(.+)'$/.exec(sql)?.[1];
      if (marker === undefined) current.push(sql.replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}Z/g, "<time>"));
      else statements[marker] = current = [];
    }
    return statements;
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-jsvm-related-hooks-"));
    await Promise.all(BUNDLERS.map((bundler) => bundleHooks(join(hooksSource, "jsvm-related.ts"), bundler, join(bundleDir, `jsvm-related-${bundler}.js`))));
    await copyFile(join(hooksSource, "jsvm-related-routes.pb.js"), join(bundleDir, "jsvm-related-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir, dev: true });
    pb = new PocketBase(server.url);
    await pb.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await send("esbuild", "seed");
    for (const bundler of BUNDLERS) {
      for (const mode of MODES) {
        const start = server.output().length;
        const { results, left } = await send<Pick<Run, "results" | "left">>(bundler, mode);
        await vi.waitFor(() => expect(server.output().slice(start)).toMatch(new RegExp(`jr:done:${mode}.*\\n`)), { timeout: 10_000 });
        runs.push({ bundler, mode, results, left, statements: statementsSince(start) });
      }
    }
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  /** The outcome of a case, which is the native one in both bundles, direct and in transactions. */
  const outcomeOf = (name: string): Outcome => {
    expect(runs).toHaveLength(BUNDLERS.length * MODES.length);
    for (const run of runs) {
      const { native, pbq } = run.results[name] as Sides;
      expect(pbq, `${name} ${run.bundler} ${run.mode}`).toEqual(native);
    }
    return runs[0]?.results[name]?.pbq as Outcome;
  };
  const resultOf = <T = Shown>(name: string): T => {
    const { result, error } = outcomeOf(name);
    expect(error, name).toBeUndefined();
    return result as T;
  };
  const idsOf = (name: string) => resultOf<Shown[]>(name).map((row) => row.id);
  const errorOf = (name: string): string => {
    const { result, error } = outcomeOf(name);
    expect(result, name).toBeUndefined();
    return error as string;
  };

  it("expands one or several Records and returns the failed paths [api:jsvm.App.expandRecord] [api:jsvm.App.expandRecords] [api:jsvm.expandRecords.failed]", () => {
    const one = resultOf<Expanded>("expand-one");
    expect(one.failed).toEqual({});
    expect(one.records[0]?.expand).toMatchObject({ owner: { id: id("ann"), expand: { group: { name: "team" } } }, labels: [{ title: "blue" }, { title: "red" }] });
    const remarks = one.records[0]?.expand?.remarks_via_item as { expand: { author: Shown } }[];
    expect(remarks.map(({ expand }) => expand.author.name).sort()).toEqual(["ann", "bob"]);
    const many = resultOf<Expanded>("expand-many");
    expect(many.records.map(({ expand }) => Object.keys(expand ?? {}).sort())).toEqual([["labels", "owner"], ["labels"]]);
    expect(resultOf<Expanded>("expand-missing")).toMatchObject({ failed: {}, records: [{ owner: id("absent"), expand: { labels: [{ title: "red" }] } }] });
    const failed = resultOf<Expanded>("expand-failed");
    expect(failed.failed).toEqual({ gone: `couldn't find relation field "gone" in collection "items"` });
    expect(failed.records[0]?.expand).toMatchObject({ owner: { name: "ann" } });
    expect(resultOf("expand-nothing")).toEqual([{}, {}]);
  });

  it("expands with the records a fetch function returns and reports its errors [api:jsvm.expandRecords.fetch]", () => {
    const fetched = resultOf<Expanded>("fetch-one");
    expect(fetched.failed).toEqual({});
    expect(fetched.records[0]?.expand).toEqual({ labels: [expect.objectContaining({ title: "red" })] });
    const failed = resultOf<Expanded>("fetch-throws");
    expect(Object.keys(failed.failed)).toEqual(["owner.group"]);
    expect(failed.failed["owner.group"]).toContain("no groups");
    expect(failed.records[0]?.expand).toMatchObject({ labels: [{ title: "blue" }, { title: "red" }] });
  });

  it("gives the native access decision for every form of a rule [api:jsvm.App.canAccessRecord] [api:jsvm.canAccessRecord.null] [api:jsvm.canAccessRecord.superuser]", () => {
    // For a guest, the owner, another user, a superuser and the request of the route, which a superuser sent.
    expect(resultOf("access-null")).toEqual([false, false, false, true, true]);
    expect(resultOf("access-empty")).toEqual([true, true, true, true, true]);
    for (const name of ["access-text", "access-live", "access-condition", "access-compiled"]) expect(resultOf(name), name).toEqual([false, true, false, true, true]);
    expect(errorOf("access-invalid")).toContain('unknown field "missing"');
  });

  it("finds an auth record by email, or fails like native [api:jsvm.App.findAuthRecordByEmail]", () => {
    expect(resultOf("email")).toMatchObject({ id: id("ann"), collectionName: "accounts" });
    expect(errorOf("email-missing")).toBe(NO_ROWS);
  });

  it("passes on the native error of a collection that is no auth collection [api:jsvm.findAuthRecordByEmail.refused-base]", () => {
    expect(errorOf("email-base")).toBe('GoError: "labels" is not an auth collection');
  });

  it("finds an auth record by a token of each type, or fails like native [api:jsvm.App.findAuthRecordByToken] [api:jsvm.findAuthRecordByToken.auth] [api:jsvm.findAuthRecordByToken.file] [api:jsvm.findAuthRecordByToken.verification] [api:jsvm.findAuthRecordByToken.passwordReset] [api:jsvm.findAuthRecordByToken.emailChange]", () => {
    for (const type of ["auth", "file", "verification", "passwordReset", "emailChange", "any"]) expect(resultOf(`token-${type}`), type).toMatchObject({ id: id("ann") });
    expect(errorOf("token-type")).toBe('GoError: invalid token type "file", expects "auth,verification"');
    expect(errorOf("token-malformed")).toContain("token is malformed");
  });

  it("reads and deletes external auths like native, with the delete hooks [api:jsvm.App.findAllExternalAuthsByRecord] [api:jsvm.App.findAllExternalAuthsByCollection] [api:jsvm.App.findFirstExternalAuthByExpr] [api:jsvm.App.deleteAllExternalAuthsByRecord]", () => {
    expect(idsOf("external-record")).toEqual([id("github"), id("google")]);
    expect(idsOf("external-collection")).toEqual([id("discord"), id("gitlab"), id("github"), id("google")]);
    expect(resultOf("external-first")).toMatchObject({ id: id("gitlab"), provider: "gitlab" });
    expect(errorOf("external-missing")).toBe(NO_ROWS);
    const deleted = outcomeOf("external-delete");
    expect(deleted.result).toBeNull();
    expect(deleted.state[0]).toEqual(ids("discord", "gitlab"));
    expect(deleted.events).toMatch(/^github0+ \w+;google0+ \w+;$/);
    const kept = outcomeOf("external-delete-hook");
    expect(kept.error).toMatch(/hook keeps discord/i);
    expect(kept.state[0]).toEqual(ids("discord", "github", "google"));
  });

  it("reads and deletes MFAs and OTPs like native [api:jsvm.App.findAllMFAsByRecord] [api:jsvm.App.findAllMFAsByCollection] [api:jsvm.App.findMFAById] [api:jsvm.App.deleteAllMFAsByRecord] [api:jsvm.App.deleteExpiredMFAs] [api:jsvm.App.findAllOTPsByRecord] [api:jsvm.App.findAllOTPsByCollection] [api:jsvm.App.findOTPById] [api:jsvm.App.deleteAllOTPsByRecord] [api:jsvm.App.deleteExpiredOTPs]", () => {
    for (const [at, kind] of [[1, "mfa"], [2, "otp"]] as const) {
      expect(idsOf(`${kind}-record`)).toEqual([id(`${kind}new`), id(`${kind}old`)]);
      expect(idsOf(`${kind}-collection`)).toEqual([id(`${kind}bob`), id(`${kind}new`), id(`${kind}old`)]);
      expect(resultOf(`${kind}-id`)).toMatchObject({ id: id(`${kind}bob`), recordRef: id("bob") });
      expect(errorOf(`${kind}-missing`)).toBe(NO_ROWS);
      expect(outcomeOf(`${kind}-delete`).state[at]).toEqual(ids(`${kind}bob`));
      expect(outcomeOf(`${kind}-expired`).state[at]).toEqual(ids(`${kind}bob`, `${kind}new`));
    }
  });

  it("reads and deletes auth origins like native [api:jsvm.App.findAllAuthOriginsByRecord] [api:jsvm.App.findAllAuthOriginsByCollection] [api:jsvm.App.findAuthOriginById] [api:jsvm.App.findAuthOriginByRecordAndFingerprint] [api:jsvm.App.deleteAllAuthOriginsByRecord]", () => {
    expect(idsOf("origin-record")).toEqual([id("originnew"), id("originold")]);
    expect(idsOf("origin-collection")).toEqual([id("originbob"), id("originnew"), id("originold")]);
    expect(resultOf("origin-id")).toMatchObject({ id: id("originbob") });
    expect(resultOf("origin-fingerprint")).toMatchObject({ id: id("originold"), fingerprint: "laptop" });
    expect([errorOf("origin-missing"), errorOf("origin-no-fingerprint")]).toEqual([NO_ROWS, NO_ROWS]);
    expect(outcomeOf("origin-delete").state[3]).toEqual(ids("originbob"));
  });

  it("keeps deletes of a committed call and undoes those of a transaction that rolls back", () => {
    const mfas = { direct: ids("mfabob"), transaction: ids("mfaold", "mfanew", "mfabob"), nested: ids("mfaold", "mfanew", "mfabob") };
    for (const { mode, left } of runs) {
      expect(left, mode).toEqual([ids("google", "github", "gitlab", "discord"), mfas[mode], ids("otpold", "otpnew", "otpbob"), ids("originold", "originnew", "originbob")]);
    }
  });

  it("makes the calls and SQL statements of native for related data [api:jsvm.App.expandRecord] [api:jsvm.App.expandRecords] [api:jsvm.expandRecords.failed] [api:jsvm.expandRecords.fetch] [api:jsvm.App.canAccessRecord] [api:jsvm.canAccessRecord.null] [api:jsvm.canAccessRecord.superuser] [api:jsvm.App.findAuthRecordByEmail] [api:jsvm.findAuthRecordByEmail.refused-base] [api:jsvm.App.findAuthRecordByToken] [api:jsvm.findAuthRecordByToken.auth] [api:jsvm.findAuthRecordByToken.file] [api:jsvm.findAuthRecordByToken.verification] [api:jsvm.findAuthRecordByToken.passwordReset] [api:jsvm.findAuthRecordByToken.emailChange] [api:jsvm.App.findAllExternalAuthsByRecord] [api:jsvm.App.findAllExternalAuthsByCollection] [api:jsvm.App.findFirstExternalAuthByExpr] [api:jsvm.App.deleteAllExternalAuthsByRecord] [api:jsvm.App.findAllAuthOriginsByRecord] [api:jsvm.App.findAllAuthOriginsByCollection] [api:jsvm.App.findAuthOriginById] [api:jsvm.App.findAuthOriginByRecordAndFingerprint] [api:jsvm.App.deleteAllAuthOriginsByRecord] [api:jsvm.App.findAllMFAsByRecord] [api:jsvm.App.findAllMFAsByCollection] [api:jsvm.App.findMFAById] [api:jsvm.App.deleteAllMFAsByRecord] [api:jsvm.App.deleteExpiredMFAs] [api:jsvm.App.findAllOTPsByRecord] [api:jsvm.App.findAllOTPsByCollection] [api:jsvm.App.findOTPById] [api:jsvm.App.deleteAllOTPsByRecord] [api:jsvm.App.deleteExpiredOTPs]", () => {
    expect(runs).toHaveLength(BUNDLERS.length * MODES.length);
    for (const { results, statements, mode } of runs) {
      for (const name of Object.keys(CASES)) {
        const { native, pbq } = results[name] as Sides;
        expect(native.calls.length, name).toBeGreaterThan(0);
        expect(pbq.calls, `${name} ${mode}`).toEqual(native.calls);
        expect(statements[`${name}:native`], name).toBeDefined();
        expect(statements[`${name}:pbq`], `${name} ${mode}`).toEqual(statements[`${name}:native`]);
      }
      expect(statements["email:pbq"]).toHaveLength(1);
      expect(statements["expand-many:pbq"]).toHaveLength(2);
    }
  });

  it("returns models whose members read, change and save like native [api:jsvm.ExternalAuth.preValidate] [api:jsvm.ExternalAuth.proxyRecord] [api:jsvm.ExternalAuth.setProxyRecord] [api:jsvm.ExternalAuth.collectionRef] [api:jsvm.ExternalAuth.setCollectionRef] [api:jsvm.ExternalAuth.recordRef] [api:jsvm.ExternalAuth.setRecordRef] [api:jsvm.ExternalAuth.provider] [api:jsvm.ExternalAuth.setProvider] [api:jsvm.ExternalAuth.providerId] [api:jsvm.ExternalAuth.setProviderId] [api:jsvm.ExternalAuth.created] [api:jsvm.ExternalAuth.updated] [api:jsvm.MFA.preValidate] [api:jsvm.MFA.proxyRecord] [api:jsvm.MFA.setProxyRecord] [api:jsvm.MFA.collectionRef] [api:jsvm.MFA.setCollectionRef] [api:jsvm.MFA.recordRef] [api:jsvm.MFA.setRecordRef] [api:jsvm.MFA.method] [api:jsvm.MFA.setMethod] [api:jsvm.MFA.created] [api:jsvm.MFA.updated] [api:jsvm.MFA.hasExpired] [api:jsvm.OTP.preValidate] [api:jsvm.OTP.proxyRecord] [api:jsvm.OTP.setProxyRecord] [api:jsvm.OTP.collectionRef] [api:jsvm.OTP.setCollectionRef] [api:jsvm.OTP.recordRef] [api:jsvm.OTP.setRecordRef] [api:jsvm.OTP.sentTo] [api:jsvm.OTP.setSentTo] [api:jsvm.OTP.created] [api:jsvm.OTP.updated] [api:jsvm.OTP.hasExpired] [api:jsvm.AuthOrigin.preValidate] [api:jsvm.AuthOrigin.proxyRecord] [api:jsvm.AuthOrigin.setProxyRecord] [api:jsvm.AuthOrigin.collectionRef] [api:jsvm.AuthOrigin.setCollectionRef] [api:jsvm.AuthOrigin.recordRef] [api:jsvm.AuthOrigin.setRecordRef] [api:jsvm.AuthOrigin.fingerprint] [api:jsvm.AuthOrigin.setFingerprint] [api:jsvm.AuthOrigin.created] [api:jsvm.AuthOrigin.updated]", async () => {
    const shared = (model: string, collection: string) => ({
      read: [id(model), id(model), collection, true, id("ann"), false, true, false, collection, true, true],
      stored: id("bob"),
      changed: "changed",
      proxied: true,
      invalid: expect.stringMatching(/missing or invalid \w+ ProxyRecord/),
    });
    for (const bundler of BUNDLERS) {
      const { native, pbq } = await send<{ [side: string]: unknown }>(bundler, "models");
      expect(pbq).toEqual(native);
      expect(pbq).toEqual({
        provider: ["google", "a1", "apple", "a9"],
        expired: [true, false, true, false, true, false],
        method: ["password", "otp"],
        sentTo: ["ann@example.test", "new@example.test"],
        fingerprint: ["laptop", "tablet"],
        models: [shared("google", "_externalAuths"), shared("mfaold", "_mfas"), shared("otpold", "_otps"), shared("originold", "_authOrigins")],
      });
    }
  });

  it("refuses plain objects, other collections and foreign tokens before a native call could use them", async () => {
    for (const bundler of BUNDLERS) {
      const refused = await send<{ [name: string]: { error: string; calls: string[] } }>(bundler, "refusals");
      expect(Object.keys(refused)).toHaveLength(11);
      for (const [name, { error, calls }] of Object.entries(refused)) {
        expect(error, name).toMatch(/^PbQueryError: /);
        expect(calls, name).toEqual(name === "token-collection" ? ["findAuthRecordByToken"] : []);
      }
      expect(refused["token-collection"]?.error).toContain("the record belongs to guarded_accounts, not accounts");
    }
  });
});
