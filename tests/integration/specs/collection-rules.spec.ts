import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { and, not, or, type Condition } from "pb-query";
import { changed, comment, compileRule, eq, gt, gte, isset, lower, ne, path, publicRule, request, superuserFilter, type RequestTarget } from "pb-query/filter";
import { createRecords } from "pb-query/sdk";
import PocketBase, { ClientResponseError } from "pocketbase";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCOUNTS, CASES, GUARDED, IDS, ITEMS, ITEM_STATS, MINE, NUMBERS, REFUSED, REMARKS, TEXTS, type Results } from "../hooks/collection-rules.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;
const PASSWORD = "pb-query-test";
const ROLES = ["guest", "ann", "bob", "superuser"] as const;
type Role = (typeof ROLES)[number];
type Rule = string | null;
type ItemRule = Condition<RequestTarget, "items">;

describe("collection rules next to hand-written ones on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let clients: Record<Role, PocketBase>;
  const results: Results[] = [];

  const newClient = () => {
    const pb = new PocketBase(server.url);
    pb.autoCancellation(false);
    return pb;
  };
  const answer = async (call: () => Promise<unknown>): Promise<unknown> => {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof ClientResponseError)) throw error;
      return `${error.status} ${String(error.response.message ?? "")}`;
    }
  };
  /** Saves the rule and returns the stored one. */
  const save = async (collection: string, kind: string, rule: Rule): Promise<Rule> => {
    const { collections } = clients.superuser;
    if (kind === "mfa") {
      const saved = await collections.update(collection, { mfa: { enabled: true, duration: 1800, rule } });
      return (saved as unknown as { mfa: { rule: string } }).mfa.rule;
    }
    const saved = await collections.update(collection, { [`${kind}Rule`]: rule });
    return (saved as unknown as Record<string, Rule>)[`${kind}Rule`] as Rule;
  };
  /** What every role gets under the hand-written rule, which has to be what it gets under the compiled one. */
  const decisions = async (collection: string, kind: string, native: Rule, compiled: Rule, ask: (pb: PocketBase) => Promise<unknown>): Promise<Record<Role, unknown>> => {
    const under = async (rule: Rule) => {
      expect(await save(collection, kind, rule)).toBe(rule);
      const answers: Partial<Record<Role, unknown>> = {};
      for (const role of ROLES) answers[role] = await answer(() => ask(clients[role]));
      return answers as Record<Role, unknown>;
    };
    const expected = await under(native);
    expect(await under(compiled), `${kind}: ${compiled}`).toEqual(expected);
    return expected;
  };
  /** Puts both items back to what they were at the start. */
  const restore = async () => {
    const items = clients.superuser.collection("items");
    const first = { id: IDS.mine, slug: "mine", ...MINE };
    const second = { id: IDS.other, slug: "other", title: "Other", state: "draft", score: 1, owner: IDS.bob };
    for (const { id, ...data } of [first, second]) {
      const updated = await answer(() => items.update(id, data));
      if (typeof updated === "string") await items.create({ id, ...data });
    }
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-collection-rules-hooks-"));
    await Promise.all(BUNDLERS.map((bundler) => bundleHooks(join(hooksSource, "collection-rules.ts"), bundler, join(bundleDir, `collection-rules-${bundler}.js`))));
    await copyFile(join(hooksSource, "collection-rules-routes.pb.js"), join(bundleDir, "collection-rules-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir });
    clients = { guest: newClient(), ann: newClient(), bob: newClient(), superuser: newClient() };
    const { superuser } = clients;
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const group = (await superuser.collection("groups").create({ name: "team" })).id;
    const secret = { password: PASSWORD, passwordConfirm: PASSWORD };
    await superuser.collection("accounts").create({ ...secret, id: IDS.ann, email: "ann@example.test", name: "Ann", level: 95, group, verified: true, private_note: "secret" });
    await superuser.collection("accounts").create({ ...secret, id: IDS.bob, email: "bob@example.test", name: "Bob", level: 10 });
    await superuser.collection("guarded_accounts").create({ ...secret, email: "high@example.test", level: 5 });
    await superuser.collection("guarded_accounts").create({ ...secret, email: "low@example.test", level: 0 });
    await superuser.collection("labels").create({ id: IDS.red, title: "red", weight: 1 });
    await superuser.collection("labels").create({ id: IDS.blue, title: "blue", weight: 9 });
    await restore();
    for (const bundler of BUNDLERS) results.push(await superuser.send(`/api/pb-query-test/collection-rules/${bundler}`, { method: "GET" }));
  });

  afterAll(async () => {
    await server?.stop();
    await rm(bundleDir, { recursive: true, force: true });
  });

  /** Both rules decide alike in both bundles, some request passes, some does not, and so it is for not(). */
  const decided = (prefix: string, count: number) => {
    const names = Object.keys(CASES).filter((name) => name === prefix || name.startsWith(`${prefix}-`));
    expect(names).toHaveLength(count);
    expect(results).toHaveLength(BUNDLERS.length);
    for (const { cases } of results) {
      for (const name of names.flatMap((own) => [own, `not-${own}`])) {
        const { native, pbq } = cases[name] as { native: string; pbq: string };
        expect(pbq, name).toBe(native);
        expect(native, name).toMatch(/^[01 ]*$/);
        expect(native, name).toContain("1");
        expect(native, name).toContain("0");
      }
    }
  };
  const refusedNextToNative = async (names: readonly string[]) => {
    for (const name of names) {
      const { native, error } = REFUSED[name] as (typeof REFUSED)[string];
      for (const { refused } of results) expect(refused[name], name).toBe("PbQueryError");
      const saved: unknown = await clients.superuser.collections.update("items", { viewRule: native }).catch((reason: unknown) => reason);
      if (error === undefined) {
        // Native saves it, although it does not mean what it says.
        expect(saved, name).toMatchObject({ viewRule: native });
        continue;
      }
      if (!(saved instanceof ClientResponseError)) throw new Error(`native saved ${native}`);
      const { message } = (saved.response.data as { viewRule: { message: string } }).viewRule;
      expect(message, name).toContain("Invalid rule. Raw error: ");
      expect(message, name).toContain(error);
    }
  };

  it("knows every context [api:rule.request.context] [api:rule.request.context.default] [api:rule.request.context.expand] [api:rule.request.context.realtime] [api:rule.request.context.protectedFile] [api:rule.request.context.batch] [api:rule.request.context.oauth2] [api:rule.request.context.otp] [api:rule.request.context.password]", () => {
    decided("context", 8);
  });

  it("reads the method, query parameters and headers [api:rule.request.method] [api:rule.request.query] [api:rule.request.headers] [api:rule.modifier.static-lower]", () => {
    decided("method", 1);
    decided("query", 2);
    decided("headers", 1);
    decided("static-lower", 1);
  });

  it("reads the signed-in record and its relations [api:rule.request.auth-field] [api:rule.request.auth-relation]", () => {
    decided("auth", 10);
  });

  it("reads the body and its relations [api:rule.request.body-field] [api:rule.request.body-relation]", () => {
    decided("body", 11);
  });

  it("has the body modifiers [api:rule.modifier.isset] [api:rule.modifier.changed] [api:rule.modifier.lower] [api:rule.modifier.length] [api:rule.modifier.each]", () => {
    decided("isset", 6);
    decided("changed", 9);
    decided("lower", 1);
    decided("length", 2);
    decided("each", 3);
  });

  it("joins other collections, groups and comments [api:rule.collection-reference]", () => {
    decided("collection-reference", 1);
    decided("expression", 1);
    decided("comment", 1);
  });

  it("writes literals that PocketBase stores and reads back unchanged", async () => {
    expect(results).toHaveLength(BUNDLERS.length);
    for (const { literals } of results) {
      expect(Object.keys(literals)).toHaveLength(Object.keys(TEXTS).length + NUMBERS.length);
      for (const [name, read] of Object.entries(literals)) expect(read, name).toEqual({ same: true, other: false });
    }
    for (const value of Object.values(TEXTS)) {
      const rule = compileRule(ITEMS, "create", and(eq(ITEMS.title, value), or(eq(lower(ITEMS.title), value), ITEMS.title.contains(value))));
      expect(await save("items", "create", rule)).toBe(rule);
    }
  });

  it("refuses modifiers and names that native refuses or ignores [api:rule.modifier.refused-static]", async () => {
    await refusedNextToNative(Object.keys(REFUSED).filter((name) => !["unknown-field", "other-collection"].includes(name)));
  });

  it("refuses what makes a rule invalid [api:rule.refused-invalid]", async () => {
    await refusedNextToNative(["unknown-field", "other-collection"]);
  });

  describe("by role", () => {
    const own = eq(ITEMS.owner, request.auth.id);

    beforeEach(async () => {
      await clients.superuser.collections.update("items", { listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null });
      await restore();
      await save("accounts", "auth", "");
      // PocketBase makes the tokens of a collection invalid when its auth rule changes.
      for (const name of ["ann", "bob"] as const) await clients[name].collection("accounts").authWithPassword(`${name}@example.test`, PASSWORD);
    });

    it("decides list and view [api:rule.kind.list] [api:rule.kind.view] [api:rule.value.null] [api:rule.value.empty] [api:rule.value.expression]", async () => {
      const list = async (pb: PocketBase) => (await pb.collection("items").getFullList({ sort: "slug" })).map(({ slug }) => slug as string);
      const view = async (pb: PocketBase) => {
        const one = (id: string) => answer(async () => (await pb.collection("items").getOne(id)).slug);
        return [await one(IDS.mine), await one(IDS.other)];
      };
      const both = ["mine", "other"];
      const visible: ItemRule = or(eq(ITEMS.active, true), and(ne(request.auth.id, ""), own));
      const native = "active = true || (@request.auth.id != '' && owner = @request.auth.id)";
      const forbidden = expect.stringMatching(/^403/) as string;
      const missing = expect.stringMatching(/^404/) as string;

      expect(await decisions("items", "list", null, compileRule(ITEMS, "list", null), list)).toEqual({ guest: forbidden, ann: forbidden, bob: forbidden, superuser: both });
      expect(await decisions("items", "list", "", compileRule(ITEMS, "list", publicRule), list)).toEqual({ guest: both, ann: both, bob: both, superuser: both });
      expect(await decisions("items", "list", native, compileRule(ITEMS, "list", visible), list)).toEqual({ guest: ["mine"], ann: ["mine"], bob: both, superuser: both });

      const lockedView = [forbidden, forbidden];
      expect(await decisions("items", "view", null, compileRule(ITEMS, "view", null), view)).toEqual({ guest: lockedView, ann: lockedView, bob: lockedView, superuser: both });
      expect(await decisions("items", "view", "", compileRule(ITEMS, "view", publicRule), view)).toEqual({ guest: both, ann: both, bob: both, superuser: both });
      expect(await decisions("items", "view", native, compileRule(ITEMS, "view", visible), view)).toEqual({ guest: ["mine", missing], ann: ["mine", missing], bob: both, superuser: both });
    });

    it("decides list and view of a view collection", async () => {
      const list = async (pb: PocketBase) => (await pb.collection("item_stats").getFullList({ sort: "title" })).map(({ title }) => title as string);
      const compiled = compileRule(ITEM_STATS, "list", eq(ITEM_STATS.owner, request.auth.id));
      expect(await decisions("item_stats", "list", "owner = @request.auth.id", compiled, list)).toEqual({ guest: [], ann: ["Mine"], bob: ["Other"], superuser: ["Mine", "Other"] });
      const view = async (pb: PocketBase) => (await pb.collection("item_stats").getOne(IDS.mine)).title as string;
      const viewed = await decisions("item_stats", "view", "@request.auth.id != ''", compileRule(ITEM_STATS, "view", ne(request.auth.id, "")), view);
      expect(viewed).toEqual({ guest: expect.stringMatching(/^404/), ann: "Mine", bob: "Mine", superuser: "Mine" });
    });

    it("decides create [api:rule.kind.create]", async () => {
      const create = async (pb: PocketBase) => {
        const send = (data: Record<string, unknown>) =>
          answer(async () => {
            await pb.collection("items").create({ title: "new", state: "draft", ...data });
            return "created";
          });
        return [await send({ owner: IDS.ann }), await send({ owner: IDS.bob, score: 5 }), await send({})];
      };
      const rule: ItemRule = and(ne(request.auth.id, ""), eq(request.body(ITEMS.owner), request.auth.id), not(isset(request.body(ITEMS.score))));
      const native = "@request.auth.id != '' && @request.body.owner = @request.auth.id && @request.body.score:isset = false";
      const refused = expect.stringMatching(/^400/) as string;
      const all = ["created", "created", "created"];
      const none = [refused, refused, refused];
      expect(await decisions("items", "create", native, compileRule(ITEMS, "create", rule), create)).toEqual({ guest: none, ann: ["created", refused, refused], bob: none, superuser: all });
      const locked = Array(3).fill(expect.stringMatching(/^403/));
      expect(await decisions("items", "create", null, compileRule(ITEMS, "create", null), create)).toEqual({ guest: locked, ann: locked, bob: locked, superuser: all });
      expect(await decisions("items", "create", "", compileRule(ITEMS, "create", publicRule), create)).toEqual({ guest: all, ann: all, bob: all, superuser: all });
    });

    it("decides update [api:rule.kind.update]", async () => {
      const update = async (pb: PocketBase) => {
        const answers: unknown[] = [];
        for (const data of [{ title: "x" }, { title: "x", owner: IDS.ann }, { owner: IDS.bob }, { "marks+": "c" }]) {
          await restore();
          answers.push(await answer(async () => (await pb.collection("items").update(IDS.mine, data)).id));
        }
        return answers;
      };
      const rule: ItemRule = and(own, not(changed(request.body(ITEMS.owner))), not(changed(request.body(ITEMS.marks))));
      const native = "owner = @request.auth.id && @request.body.owner:changed = false && @request.body.marks:changed = false";
      const refused = expect.stringMatching(/^404/) as string;
      const all = Array(4).fill(IDS.mine);
      const none = Array(4).fill(refused);
      expect(await decisions("items", "update", native, compileRule(ITEMS, "update", rule), update)).toEqual({ guest: none, ann: [IDS.mine, IDS.mine, refused, refused], bob: none, superuser: all });
      const locked = Array(4).fill(expect.stringMatching(/^403/));
      expect(await decisions("items", "update", null, compileRule(ITEMS, "update", null), update)).toEqual({ guest: locked, ann: locked, bob: locked, superuser: all });
      expect(await decisions("items", "update", "", compileRule(ITEMS, "update", publicRule), update)).toEqual({ guest: all, ann: all, bob: all, superuser: all });
    });

    it("decides delete [api:rule.kind.delete]", async () => {
      const remove = async (pb: PocketBase) => {
        await restore();
        return [await answer(() => pb.collection("items").delete(IDS.mine)), await answer(() => pb.collection("items").delete(IDS.other, { query: { force: "YES" } }))];
      };
      const rule: ItemRule = or(and(own, eq(path(ITEMS.owner, ACCOUNTS.level), 95)), and(own, eq(lower(request.query("force")), "yes"), eq(request.method, "DELETE")));
      const native = "(owner = @request.auth.id && owner.level = 95) || (owner = @request.auth.id && @request.query.force:lower = 'yes' && @request.method = 'DELETE')";
      const refused = expect.stringMatching(/^404/) as string;
      const all = [true, true];
      expect(await decisions("items", "delete", native, compileRule(ITEMS, "delete", rule), remove)).toEqual({ guest: [refused, refused], ann: [true, refused], bob: [refused, true], superuser: all });
      const locked = Array(2).fill(expect.stringMatching(/^403/));
      expect(await decisions("items", "delete", null, compileRule(ITEMS, "delete", null), remove)).toEqual({ guest: locked, ann: locked, bob: locked, superuser: all });
      expect(await decisions("items", "delete", "", compileRule(ITEMS, "delete", publicRule), remove)).toEqual({ guest: all, ann: all, bob: all, superuser: all });
    });

    it("decides auth [api:rule.kind.auth]", async () => {
      const login = async () => {
        const sign = (name: string) => answer(async () => (await newClient().collection("accounts").authWithPassword(`${name}@example.test`, PASSWORD)).record.name as string);
        return [await sign("ann"), await sign("bob")];
      };
      const refused = expect.stringMatching(/^403/) as string;
      const rule = and(gt(ACCOUNTS.level, 50), eq(request.context, "password"));
      expect((await decisions("accounts", "auth", "level > 50 && @request.context = 'password'", compileRule(ACCOUNTS, "auth", rule), login)).guest).toEqual(["Ann", refused]);
      expect((await decisions("accounts", "auth", null, compileRule(ACCOUNTS, "auth", null), login)).guest).toEqual([refused, refused]);
      expect((await decisions("accounts", "auth", "", compileRule(ACCOUNTS, "auth", publicRule), login)).guest).toEqual(["Ann", "Bob"]);
    });

    it("decides manage [api:rule.kind.manage]", async () => {
      await save("accounts", "update", "");
      const verify = async (pb: PocketBase) => {
        await clients.superuser.collection("accounts").update(IDS.bob, { verified: false });
        return (await pb.collection("accounts").update(IDS.bob, { verified: true })).verified as boolean;
      };
      const refused = expect.stringMatching(/^400/) as string;
      const rule = gte(request.auth(ACCOUNTS)(ACCOUNTS.level), 90);
      expect(await decisions("accounts", "manage", "@request.auth.level >= 90", compileRule(ACCOUNTS, "manage", rule), verify)).toEqual({ guest: refused, ann: true, bob: refused, superuser: true });
      expect(await decisions("accounts", "manage", null, compileRule(ACCOUNTS, "manage", null), verify)).toEqual({ guest: refused, ann: refused, bob: refused, superuser: true });
      expect(() => compileRule(ACCOUNTS, "manage", publicRule as never)).toThrow("empty manage rule");
      expect(await answer(() => save("accounts", "manage", ""))).toMatch(/^400/);
    });

    it("decides who needs MFA [api:rule.kind.mfa]", async () => {
      const login = async () => {
        const sign = async (name: string) => {
          const signed: unknown = await newClient().collection("guarded_accounts").authWithPassword(`${name}@example.test`, PASSWORD).catch((reason: unknown) => reason);
          if (!(signed instanceof ClientResponseError)) return "signed in";
          return typeof signed.response.mfaId === "string" ? "needs MFA" : String(signed);
        };
        return [await sign("high"), await sign("low")];
      };
      expect((await decisions("guarded_accounts", "mfa", "level > 0", compileRule(GUARDED, "mfa", gt(GUARDED.level, 0)), login)).guest).toEqual(["needs MFA", "signed in"]);
      expect((await decisions("guarded_accounts", "mfa", "", compileRule(GUARDED, "mfa", publicRule), login)).guest).toEqual(["needs MFA", "needs MFA"]);
      expect(() => compileRule(GUARDED, "mfa", null as never)).toThrow("empty MFA rule");
      // Native takes null without an error and stores the rule that asks everyone.
      expect(await save("guarded_accounts", "mfa", null)).toBe("");
    });

    it("gets the context from the server when it expands, serves a file and runs a batch", async () => {
      const { ann, superuser } = clients;
      const remark = (await superuser.collection("remarks").create({ item: IDS.mine, message: "x" })).id;
      await save("remarks", "view", compileRule(REMARKS, "view", publicRule));
      const form = new FormData();
      form.append("contract", new File(["1"], "contract.txt"));
      const contract = (await superuser.collection("items").update(IDS.mine, form)).contract as string;
      const asks = {
        expand: async () => (await ann.collection("remarks").getOne(remark, { expand: "item" })).expand?.item !== undefined,
        protectedFile: async () => (await fetch(`${server.url}/api/files/items/${IDS.mine}/${contract}?token=${await ann.files.getToken()}`)).ok,
        default: async () => typeof (await answer(() => ann.collection("items").getOne(IDS.mine))) === "object",
      };
      for (const context of ["expand", "protectedFile", "default"] as const) {
        for (const rule of [`@request.context = '${context}'`, compileRule(ITEMS, "view", eq(request.context, context))]) {
          await save("items", "view", rule);
          for (const [asked, ask] of Object.entries(asks)) expect(await ask(), `${asked} under ${rule}`).toBe(asked === context);
        }
      }
      for (const rule of ["@request.context = 'batch'", compileRule(ITEMS, "create", eq(request.context, "batch"))]) {
        await save("items", "create", rule);
        expect(await answer(() => ann.collection("items").create({ title: "single", state: "live" }))).toMatch(/^400/);
        const batch = ann.createBatch();
        batch.collection("items").create({ title: "batch", state: "live" });
        expect((await batch.send())[0]?.status).toBe(200);
      }
    });

    it("refuses the comments of a list rule that break filters over relations to the collection", async () => {
      await save("remarks", "list", "");
      await clients.superuser.collection("remarks").create({ item: IDS.mine, message: "reach" });
      const reach = () => answer(async () => (await clients.guest.collection("remarks").getFullList({ filter: "item.title = 'Mine' && message = 'reach'" })).length);
      await save("items", "list", compileRule(ITEMS, "list", comment(eq(ITEMS.active, true), "only active ones")));
      expect(await reach()).toBe(1);
      for (const text of ["it's", "a )", "(b"]) {
        expect(() => compileRule(ITEMS, "list", comment(eq(ITEMS.active, true), text))).toThrow("comment of a list rule");
        await save("items", "list", `// ${text}\nactive = true`);
        expect(await reach()).toMatch(/^400/);
      }
    });

    it("sends @request operands only when marked, and the server lets only superusers use them [api:filter.request.refused-client] [api:filter.request.superuser]", async () => {
      await save("items", "list", "");
      const onlyOurs = "(slug = 'mine' || slug = 'other')";
      const ours = or(eq(ITEMS.slug, "mine"), eq(ITEMS.slug, "other"));
      const filters: [string, ItemRule, string[]][] = [
        ["@request.auth.collectionName = '_superusers' && title = 'Mine'", and(eq(request.auth.collectionName, "_superusers"), eq(ITEMS.title, "Mine")), ["mine"]],
        ["@request.method = 'POST'", eq(request.method, "POST"), []],
        ["@request.body.title:isset = false && @request.query.fields = 'slug'", and(not(isset(request.body(ITEMS.title))), eq(request.query("fields"), "slug")), ["mine", "other"]],
      ];
      for (const [native, condition, rows] of filters) {
        for (const role of ROLES) {
          const pb = newClient();
          pb.authStore.save(clients[role].authStore.token, clients[role].authStore.record);
          let requests = 0;
          pb.beforeSend = (url, options) => {
            requests++;
            return { url, options };
          };
          const query = createRecords(pb).select(ITEMS.slug).from(ITEMS);
          expect(() => query.where(condition as never).fetchAll()).toThrow("superuserFilter()");
          expect(requests).toBe(0);
          const pbq = await answer(() => query.where(and(superuserFilter(condition), ours)).orderBy(ITEMS.slug.asc()).fetchAll());
          expect(requests).toBe(1);
          expect(pbq).toEqual(await answer(() => pb.collection("items").getFullList({ filter: `(${native}) && ${onlyOurs}`, fields: "slug", sort: "slug" })));
          expect(pbq).toEqual(role === "superuser" ? rows.map((slug) => ({ slug })) : expect.stringMatching(/^403 Only superusers can filter by @request\./));
        }
      }
    });
  });
});
