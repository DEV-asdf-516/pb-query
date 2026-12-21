import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;
const OUTCOMES = ["direct", "commit", "rollback"] as const;
type Outcome = (typeof OUTCOMES)[number];

interface Truncated {
  error: string;
  calls: string[];
  events: string[];
  after: { [collection: string]: { [field: string]: unknown }[] };
  unchanged: boolean;
}
interface Saved extends Omit<Truncated, "events" | "unchanged"> {
  same: boolean;
  isNew: boolean;
  validated: boolean;
  events: string;
}
interface Seen<T> {
  error: string;
  seen: T;
}

describe("bypass operations next to the calls of PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let requests = 0;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-jsvm-unsafe-hooks-"));
    await Promise.all(BUNDLERS.map((bundler) => bundleHooks(join(hooksSource, "jsvm-unsafe.ts"), bundler, join(bundleDir, `jsvm-unsafe-${bundler}.js`))));
    await copyFile(join(hooksSource, "jsvm-unsafe-routes.pb.js"), join(bundleDir, "jsvm-unsafe-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir, dev: true });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  /** Replaces what differs between two requests, and secrets, so that no failure prints one. */
  const masked = (text: string, tag: string): string =>
    text
      .replaceAll(tag, "<tag>")
      .replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}Z/g, "<time>")
      .replace(/\$2[aby]\$\d\d\$[./\w]{53}/g, "<hash>")
      .replace(/_[a-z0-9]{10}\.txt/g, "_<random>.txt")
      .replace(/(?<![\w<])[a-zA-Z0-9]{40,60}(?![\w>])/g, "<key>");

  /** One request: its result, the statements between its marks and its tag. */
  const call = async <T>(bundler: string, action: string, name: string, side: string, outcome: Outcome) => {
    const tag = `x${String(++requests).padStart(4, "0")}`;
    const start = server.output().length;
    const response = await fetch(`${server.url}/api/pb-query-test/jsvm-unsafe/${bundler}/${action}/${name}/${side}/${outcome}/${tag}`);
    const body = masked(await response.text(), tag);
    expect(response.status, `${action} ${name} ${side}`).toBe(200);
    if (action === "refusals" || action === "secrets") return { tag, result: JSON.parse(body) as T, statements: [] };
    await vi.waitFor(() => expect(server.output().slice(start).includes("SELECT 'ju_done'")).toBe(true), { timeout: 10_000 });
    const lines = server.output().slice(start).split("\n").flatMap((line) => /^\[[\d.]+ms\] (.+)$/.exec(line)?.[1] ?? []);
    const statements = lines.slice(lines.indexOf("SELECT 'ju_start'") + 1, lines.indexOf("SELECT 'ju_done'")).map((sql) => masked(sql, tag));
    return { tag, result: JSON.parse(body) as T, statements };
  };

  /** Runs a case natively and through pb-query in both bundles and returns the result they share. */
  const equal = async <T>(action: string, name: string, outcome: Outcome) => {
    const sides = [];
    for (const bundler of BUNDLERS) {
      const native = await call<T>(bundler, action, name, "native", outcome);
      const pbq = await call<T>(bundler, action, name, "pbq", outcome);
      expect(pbq.result, `${action} ${name} ${bundler} ${outcome}`).toEqual(native.result);
      // The references of a record are handled in no fixed order.
      expect([...pbq.statements].sort(), `${action} ${name} ${bundler} ${outcome}`).toEqual([...native.statements].sort());
      sides.push(native, pbq);
    }
    const { result, statements } = sides[0] as (typeof sides)[number];
    return { result, statements, tags: sides.map(({ tag }) => tag) };
  };

  /** The names of the item records of a request that have files in the storage directory. */
  const filesOf = async (tag: string): Promise<string[]> => {
    const storage = join(server.dataDir, "pb_data", "storage");
    const entries = await readdir(storage, { recursive: true });
    return entries.filter((entry) => entry.includes(tag) && entry.endsWith(".txt")).map((entry) => (entry.split("/").pop() as string).replace(/_[a-z0-9]{10}/, "")).sort();
  };
  const FILES = ["draft.txt", "notes.txt", "one.txt", "two.txt"];
  const size = (rows: Truncated["after"]) => Object.fromEntries(Object.entries(rows).map(([name, list]) => [name, list.length]));
  const FULL = { profiles: 1, remarks: 2, strict_items: 0, items: 2, accounts: 2, labels: 2, groups: 1, vault: 0 };

  it("truncates a collection with its hooks, files and references like native [api:jsvm.App.truncateCollection]", async () => {
    for (const outcome of ["direct", "commit"] as const) {
      const { result, tags } = await equal<Truncated>("truncate", "items", outcome);
      expect(result.error).toBe("");
      expect(size(result.after)).toEqual({ ...FULL, items: 0, remarks: 0 });
      const deletes = result.events.filter((event) => event.startsWith("delete "));
      expect(deletes).toHaveLength(4);
      expect(deletes.every((event) => event.endsWith(" true"))).toBe(true);
      expect(result.events.filter((event) => event.startsWith("deleted "))).toHaveLength(4);
      for (const tag of tags) await vi.waitFor(async () => expect(await filesOf(tag)).toEqual([]), { timeout: 10_000 });
    }
  });

  it("truncates groups and clears the optional references to them [api:jsvm.App.truncateCollection]", async () => {
    const { result } = await equal<Truncated>("truncate", "groups", "direct");
    expect(result.error).toBe("");
    expect(size(result.after)).toEqual({ ...FULL, groups: 0 });
    expect([...(result.after.items ?? []), ...(result.after.accounts ?? [])].map(({ group }) => group)).toEqual(["", "", "", ""]);
  });

  it("truncates an auth collection and an empty one [api:jsvm.App.truncateCollection]", async () => {
    const accounts = await equal<Truncated>("truncate", "accounts", "direct");
    expect(accounts.result.error).toBe("");
    expect(size(accounts.result.after)).toEqual({ ...FULL, accounts: 0, profiles: 0 });
    const vault = await equal<Truncated>("truncate", "vault", "direct");
    expect(vault.result).toMatchObject({ error: "", unchanged: true, events: [""] });
  });

  it("leaves every record and file when a hook, a required reference or a rollback stops it [api:jsvm.App.truncateCollection]", async () => {
    const hook = await equal<Truncated>("truncate", "items-hook", "direct");
    expect(hook.result.error).toMatch(/hook keeps this record/i);
    const required = await equal<Truncated>("truncate", "labels", "direct");
    expect(required.result.error).toMatch(/^GoError: /);
    expect(size(required.result.after)).toEqual({ ...FULL, strict_items: 1 });
    const back = await equal<Truncated>("truncate", "items", "rollback");
    expect(back.result.error).toBe("Error: roll back");
    for (const { result, tags } of [hook, required, back]) {
      expect(result.unchanged).toBe(true);
      expect(result.events.some((event) => event.startsWith("deleted "))).toBe(false);
      for (const tag of tags) expect(await filesOf(tag)).toEqual(FILES);
    }
  });

  it("passes on the native refusal of a view that is declared as a base collection", async () => {
    const { result } = await equal<Truncated>("truncate", "view", "direct");
    expect(result.error).toContain("view collections cannot be truncated since they don't store their own records");
    expect(result.unchanged).toBe(true);
  });

  it("saves what the validation refuses like native, with the other hooks [api:jsvm.App.saveNoValidate]", async () => {
    for (const outcome of OUTCOMES) {
      const { result } = await equal<Saved>("save", "new-invalid", outcome);
      expect(result).toMatchObject({ error: outcome === "rollback" ? "Error: roll back" : "", same: true, isNew: false, validated: true, events: "create;" });
      expect(result.after.items).toHaveLength(outcome === "rollback" ? 2 : 3);
    }
    const stored = await equal<Saved>("save", "stored-invalid", "direct");
    expect(stored.result.after.items?.find(({ id }) => String(id).startsWith("one"))).toMatchObject({ title: "", cover: "one_<random>.txt" });
    const duplicate = await equal<Saved>("save", "duplicate", "direct");
    expect(duplicate.result.error).toMatch(/^GoError: /);
  });

  it("writes every column like native unless unchanged ones are ignored", async () => {
    const one = ({ after }: Saved) => after.items?.find(({ id }) => String(id).startsWith("one"));
    expect(one((await equal<Saved>("save", "subset", "direct")).result)).toMatchObject({ title: "", group: "", labels: [] });
    expect(one((await equal<Saved>("save", "subset-unchanged", "direct")).result)).toMatchObject({ title: "", group: expect.stringContaining("team"), labels: [expect.any(String), expect.any(String)] });
  });

  it("makes the calls and SQL statements of native for bypass saves and truncates [api:jsvm.App.saveNoValidate] [api:jsvm.App.truncateCollection]", async () => {
    const truncated = await equal<Truncated>("truncate", "items", "commit");
    expect(truncated.result.calls).toEqual(["findCachedCollectionByNameOrId", "truncateCollection"]);
    expect(truncated.statements.filter((sql) => sql.startsWith("DELETE FROM"))).toHaveLength(4);
    const saved = await equal<Saved>("save", "new-invalid", "direct");
    expect(saved.result.calls).toEqual(["saveNoValidate"]);
    expect(saved.statements.filter((sql) => sql.startsWith("INSERT INTO"))).toHaveLength(1);
  });

  interface Records {
    [name: string]: unknown;
    secrets: { [name: string]: boolean };
    tokens: { [name: string]: { rest: { [claim: string]: unknown }; lasts: number; valid: boolean } };
    keys: boolean[];
    visibility: { shown: string[][]; same: boolean[]; fresh: string[] };
  }
  const recordsOf = async () => {
    const results = [];
    for (const outcome of ["direct", "rollback"] as const) {
      const { result } = await equal<Seen<Records>>("records", "all", outcome);
      expect(result.error).toBe(outcome === "rollback" ? "Error: roll back" : "");
      results.push(result.seen);
    }
    expect(results[1]).toEqual(results[0]);
    return results[0] as Records;
  };

  it("reads and sets raw values, hashes and the saved state like native [api:jsvm.Record.getRaw] [api:jsvm.Record.setRaw] [api:jsvm.Record.dbExport] [api:jsvm.Record.postScan] [api:field.password.hash]", async () => {
    const seen = await recordsOf();
    expect(seen.raw).toEqual([["string", '"one"'], ["object", "[123,34,110,34,58,49,125]"], ["object", '["a","c"]']]);
    expect(seen.setRaw).toEqual(["number", "5", "text", 0]);
    expect(seen.dbExport).toEqual({ title: "changed", score: 4, internal: "inside", marks: ["a", "c"] });
    expect(seen.postScan).toEqual(["one", "changed", ["id"]]);
    expect(seen.postScanNew).toContain("missing record primary key");
    expect(seen.secrets).toEqual({ hash: true, raw: true, exported: true, tokenKey: true });
  });

  it("reads every field of a base and an auth Record like native [api:jsvm.Record.fieldsData]", async () => {
    const seen = await recordsOf();
    expect(seen.fieldsData).toMatchObject({ title: "changed", score: 4, internal: "inside", marks: ["a", "c"] });
    expect(seen.fieldsDataAccount).toMatchObject({ name: "ann", private_note: "noted", email: "ann@example.test", password: "", tokenKey: true });
  });

  it("reads hidden fields by name, but neither the password nor the token key", async () => {
    for (const bundler of BUNDLERS) {
      const { result } = await call<{ [field: string]: { [way: string]: string } }>(bundler, "secrets", "all", "pbq", "direct");
      const each = (value: unknown) => ({ getField: value, select: value, expand: value, findById: value, findByIds: value });
      expect(result.hidden).toEqual(each("noted"));
      expect(result.password).toEqual(each(expect.stringMatching(/^PbQueryError: .*password is a password/)));
      expect(result.tokenKey).toEqual(each(expect.stringMatching(/^PbQueryError: .*tokenKey signs the tokens/)));
    }
  });

  it("shows and hides fields on the given Record only, like native [api:jsvm.Record.hide] [api:jsvm.Record.unhide] [api:jsvm.Record.ignoreEmailVisibility] [api:jsvm.Record.withCustomData]", async () => {
    const { visibility } = await recordsOf();
    expect(visibility).toEqual({
      shown: [["title", "score"], ["title", "score", "internal", "extra"], ["internal", "extra"], [], ["email", "private_note"]],
      same: [true, true, true, true, true],
      fresh: [],
    });
  });

  it("changes token keys and passwords like native [api:jsvm.Record.tokenKey] [api:jsvm.Record.setTokenKey] [api:jsvm.Record.refreshTokenKey] [api:jsvm.Record.setRandomPassword]", async () => {
    const { keys, secrets } = await recordsOf();
    expect(secrets.tokenKey).toBe(true);
    expect(keys).toEqual([true, true, false, true, true, true, true, true]);
  });

  it("creates tokens with the claims and lifetimes of native [api:jsvm.Record.newAuthToken] [api:jsvm.Record.newStaticAuthToken] [api:jsvm.Record.newVerificationToken] [api:jsvm.Record.newPasswordResetToken] [api:jsvm.Record.newEmailChangeToken] [api:jsvm.Record.newFileToken]", async () => {
    const { tokens, base } = await recordsOf();
    expect(Object.values(tokens).map(({ valid }) => valid)).toEqual(Array(8).fill(true));
    const type = Object.fromEntries(Object.entries(tokens).map(([name, { rest }]) => [name, [rest.type, rest.refreshable ?? null, rest.newEmail ?? null]]));
    expect(type).toEqual({
      auth: ["auth", true, null],
      static: ["auth", false, null],
      staticDefault: ["auth", false, null],
      staticDuration: ["auth", false, null],
      verification: ["verification", null, null],
      passwordReset: ["passwordReset", null, null],
      emailChange: ["emailChange", null, "new@example.test"],
      file: ["file", null, null],
    });
    expect(tokens.static?.lasts).toBe(60);
    expect([tokens.staticDefault?.lasts, tokens.staticDuration?.lasts]).toEqual([tokens.auth?.lasts, tokens.auth?.lasts]);
    expect(base).toContain("not an auth collection record");
  });

  it("leaves the native bypasses of the app as they are, with the same statements [api:jsvm.App.saveNoValidateWithContext] [api:jsvm.App.unsafeWithoutHooks]", async () => {
    for (const outcome of ["direct", "rollback"] as const) {
      const { result } = await equal<Seen<unknown[]>>("members", "all", outcome);
      expect(result).toEqual({ error: outcome === "rollback" ? "Error: roll back" : "", seen: [false, "Not A Slug", "create;", "silent", 0, true, ""] });
    }
  });

  it("refuses views, plain objects, other collections and base records before any native call", async () => {
    for (const bundler of BUNDLERS) {
      const { result } = await call<{ errors: { [name: string]: string }; calls: string[] }>(bundler, "refusals", "all", "pbq", "direct");
      expect(Object.keys(result.errors)).toHaveLength(11);
      for (const [name, error] of Object.entries(result.errors)) expect(error, name).toMatch(/^PbQueryError: /);
      expect(result.calls).toEqual([]);
    }
  });
});
