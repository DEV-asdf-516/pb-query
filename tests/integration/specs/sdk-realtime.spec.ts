import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase, { BaseAuthStore, ClientResponseError } from "pocketbase";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { anyEq, collectionRef, recordQuery, superuserFilter } from "../../../packages/pb-query/src/filter.js";
import { collection, f } from "../../../packages/pb-query/src/index.js";
import { createRealtime, createRecords } from "../../../packages/pb-query/src/sdk.js";
import { ensurePocketBase } from "../support/pocketbase-bin.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const GROUPS = collection("groups", "base", { id: f.text({ required: true }), name: f.text({ required: true }), region: f.text() });
const ACCOUNTS = collection("accounts", "auth", { id: f.text({ required: true }), email: f.email(), name: f.text() });
const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  score: f.number(),
  active: f.bool(),
  owner: f.relation<{ id: string; name: string }, "accounts">("accounts"),
  group: f.relation<{ id: string; name: string }, "groups">("groups"),
  internal: f.text({ hidden: true }),
});
const VAULT = collection("vault", "base", { id: f.text({ required: true }), secret: f.text() });

const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const PASSWORD = "pb-query-test";
const GROUP = "group0000000001";
const DEADLINE = 20_000;
const realFetch = globalThis.fetch;
const RealEventSource = globalThis.EventSource;

type Side = "native" | "pbq";
const SIDES = ["native", "pbq"] as const;
interface Event {
  action: string;
  record: { id: string; [key: string]: unknown };
}

/** Rejects at the deadline, so a test never waits for a fixed time. */
function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not happen within ${DEADLINE} ms`)), DEADLINE);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/** A callback that keeps its events and tells when one of them has arrived. */
function listener() {
  const events: Event[] = [];
  const waiting: { test: (event: Event) => boolean; resolve: () => void }[] = [];
  return {
    events,
    on: (event: { action: string; record: object }) => {
      events.push(event as Event);
      for (const { test, resolve } of waiting) if (test(event as Event)) resolve();
    },
    has: (action: string, id: string) => {
      const test = (event: Event) => event.action === action && event.record.id === id;
      if (events.some(test)) return Promise.resolve();
      return within(new Promise<void>((resolve) => waiting.push({ test, resolve })), `the event ${action} ${id}`);
    },
  };
}
const brief = ({ events }: { events: Event[] }) => events.map(({ action, record }) => `${action} ${record.id}`);

describe("createRealtime next to the native SDK on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let superuser: PocketBase;
  let owner: string;
  let count = 0;
  let sources: EventSource[] = [];
  let requests: { clientId: string; subscriptions: string[] }[] = [];
  const clients: PocketBase[] = [];

  const nextId = () => `item${String((count += 1)).padStart(11, "0")}`;
  const item = (id: string, data: object = {}) => ({ id, title: id, state: "draft", slug: id, owner, group: GROUP, active: true, score: 5, internal: "hidden", ...data });

  async function client(kind: "guest" | "ann" | "bob" | "superuser", url = server.url) {
    const pb = new PocketBase(url, new BaseAuthStore());
    if (kind === "superuser") await pb.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    else if (kind !== "guest") await pb.collection("accounts").authWithPassword(`${kind}@example.test`, PASSWORD);
    clients.push(pb);
    return pb;
  }

  /** What the calls opened and sent, with the client ID masked and the options of the topics decoded. */
  async function traffic(run: () => Promise<unknown>) {
    const [opened, sent] = [sources.length, requests.length];
    await run();
    const topic = (text: string) => {
      const [name, options] = text.split("?options=");
      return options === undefined ? { name } : { name, options: JSON.parse(decodeURIComponent(options)) as unknown };
    };
    return { connections: sources.length - opened, requests: requests.slice(sent).map(({ subscriptions }) => subscriptions.map(topic)) };
  }

  beforeAll(async () => {
    server = await startPocketBase({ migrationsDir });
    superuser = await client("superuser");
    await superuser.collection("groups").create({ id: GROUP, name: "core" });
    for (const name of ["ann", "bob"]) {
      const { id } = await superuser.collection("accounts").create({ name, email: `${name}@example.test`, password: PASSWORD, passwordConfirm: PASSWORD });
      if (name === "ann") owner = id;
    }
  });
  beforeEach(() => {
    sources = [];
    requests = [];
    vi.stubGlobal(
      "EventSource",
      class extends RealEventSource {
        constructor(url: string) {
          super(url);
          sources.push(this);
        }
      },
    );
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/realtime")) requests.push(JSON.parse(init?.body as string));
      return realFetch(url, init);
    });
  });
  afterEach(async () => {
    for (const pb of clients) await pb.realtime.unsubscribe();
    vi.unstubAllGlobals();
  });
  afterAll(() => server?.stop());

  it("delivers the events of filtered, expanded, collection and record subscriptions over one connection [api:sdk.RecordService.subscribe] [api:sdk.RecordSubscribeOptions.fields] [api:sdk.RecordSubscribeOptions.filter] [api:sdk.RecordSubscribeOptions.expand] [api:sdk.RecordSubscription.action] [api:sdk.RecordSubscription.record] [api:sdk.realtime.all] [api:sdk.realtime.record] [api:sdk.realtime.action.create] [api:sdk.realtime.action.update] [api:sdk.realtime.action.delete]", async () => {
    const [id, other, marker] = [nextId(), nextId(), nextId()];
    const title = `it's {:p1} "x"`;
    const sent = { query: { q: "1" }, headers: { x_token: "a" } };
    const logs = { native: [listener(), listener(), listener(), listener()], pbq: [listener(), listener(), listener(), listener()] } as const;

    const native = (await client("ann")).collection("items");
    const pb = await client("ann");
    const realtime = createRealtime(pb);
    const left = await traffic(async () => {
      const [all, filtered, record, expanded] = logs.native;
      await native.subscribe("*", all.on);
      await native.subscribe("*", filtered.on, {
        filter: superuser.filter("score > {:p0} && title != {:p1}", { p0: 1, p1: title }),
        fields: "id,title,expand.owner.name",
        expand: "owner",
      });
      await native.subscribe(id, record.on);
      await native.subscribe("*", expanded.on, { ...structuredClone(sent), expand: "group" });
    });
    const right = await traffic(async () => {
      const [all, filtered, record, expanded] = logs.pbq;
      await realtime.subscribe(ITEMS, "*", all.on);
      const returning = recordQuery().select(ITEMS.id, ITEMS.title).from(ITEMS).expand(ITEMS.owner, { select: [ACCOUNTS.name] }).where(ITEMS.score.gt(1)).where(ITEMS.title.ne(title));
      await realtime.subscribe(ITEMS, "*", filtered.on, { returning });
      await realtime.subscribe(ITEMS, id, record.on);
      await realtime.subscribe(ITEMS, "*", expanded.on, { ...sent, returning: recordQuery().from(ITEMS).expand(ITEMS.group) });
    });
    expect(right).toEqual(left);
    expect(right.connections).toBe(1);
    expect(right.requests).toHaveLength(4);

    const items = superuser.collection("items");
    const reached = async (action: string, changed: string, indexes: readonly number[]) => {
      for (const side of SIDES) for (const index of indexes) await logs[side][index]!.has(action, changed);
    };
    await items.create(item(id));
    await reached("create", id, [0, 1, 2, 3]);
    await items.create(item(other, { title }));
    await reached("create", other, [0, 3]);
    await items.update(id, { score: 0 });
    await reached("update", id, [0, 2, 3]);
    await items.update(id, { score: 9, title: "changed" });
    // The filtered listener has no other update of this record, so this is the one it waits for.
    await reached("update", id, [1]);
    for (const side of SIDES) await vi.waitUntil(() => [0, 2, 3].every((index) => brief(logs[side][index]!).filter((event) => event === `update ${id}`).length === 2), { timeout: DEADLINE });
    await items.delete(id);
    await reached("delete", id, [0, 1, 2, 3]);
    await items.create(item(marker));
    await reached("create", marker, [0, 1, 3]);

    const views = (side: Side) => logs[side].map(({ events }) => events);
    expect(views("pbq")).toEqual(views("native"));
    const every = [`create ${id}`, `create ${other}`, `update ${id}`, `update ${id}`, `delete ${id}`, `create ${marker}`];
    expect(logs.pbq.map(brief)).toEqual([
      every,
      [`create ${id}`, `update ${id}`, `delete ${id}`, `create ${marker}`],
      [`create ${id}`, `update ${id}`, `update ${id}`, `delete ${id}`],
      every,
    ]);
    const [all, filtered, , expanded] = logs.pbq;
    expect(filtered.events[2]).toEqual({ action: "delete", record: { id, title: "changed", expand: { owner: { name: "ann" } } } });
    expect(expanded.events[0]?.record).toMatchObject({ id, collectionName: "items", expand: { group: { id: GROUP, name: "core" } } });
    expect(all.events[0]?.record).not.toHaveProperty("expand");
    expect(sent).toEqual({ query: { q: "1" }, headers: { x_token: "a" } });
    expect(sources).toHaveLength(2);
  });

  it("stops one listener, every listener of a topic and every subscription of a collection as native [api:sdk.RecordService.unsubscribe] [api:sdk.UnsubscribeFunc]", async () => {
    const run = async (side: Side) => {
      const pb = await client("ann");
      const realtime = createRealtime(pb);
      const source = { items: ITEMS, groups: GROUPS };
      const subscribe = (name: keyof typeof source, topic: string, on: ReturnType<typeof listener>["on"]) =>
        side === "native" ? pb.collection(name).subscribe(topic, on) : realtime.subscribe(source[name], topic, on);
      const unsubscribe = (name: keyof typeof source, ...topic: [string?]) => (side === "native" ? pb.collection(name).unsubscribe(...topic) : realtime.unsubscribe(source[name], ...topic));

      const id = nextId();
      await superuser.collection("items").create(item(id));
      const logs = { first: listener(), second: listener(), record: listener(), again: listener() };
      const markers = listener();
      let round = 0;
      /** Changes the record and then the group, whose event proves that no event of the record is still to come. */
      const seen = async (expected: (keyof typeof logs)[]) => {
        for (const { events } of Object.values(logs)) events.length = 0;
        round += 1;
        await superuser.collection("items").update(id, { score: round });
        for (const name of expected) await logs[name].has("update", id);
        markers.events.length = 0;
        await superuser.collection("groups").update(GROUP, { region: `${side}${round}` });
        await markers.has("update", GROUP);
        return Object.entries(logs).map(([name, { events }]) => `${name} ${events.length}`);
      };

      const steps: unknown[] = [];
      const sent = await traffic(async () => {
        const stop = await subscribe("items", "*", logs.first.on);
        await subscribe("items", "*", logs.second.on);
        await subscribe("items", id, logs.record.on);
        await subscribe("groups", "*", markers.on);
        steps.push(await seen(["first", "second", "record"]));
        steps.push(await stop(), await seen(["second", "record"]));
        steps.push(await unsubscribe("items", "*"), await seen(["record"]));
        await subscribe("items", "*", logs.again.on);
        steps.push(await seen(["record", "again"]));
        steps.push(await unsubscribe("items"), await seen([]));
        steps.push(pb.realtime.isConnected);
        steps.push(await unsubscribe("groups"), pb.realtime.isConnected);
      });
      return { steps, ...sent, requests: sent.requests.map((topics) => topics.map(({ name }) => name!.replace(id, "<id>"))) };
    };
    const native = await run("native");
    const pbq = await run("pbq");
    expect(pbq).toEqual(native);
    expect(pbq.steps).toEqual([
      ["first 1", "second 1", "record 1", "again 0"],
      undefined,
      ["first 0", "second 1", "record 1", "again 0"],
      undefined,
      ["first 0", "second 0", "record 1", "again 0"],
      ["first 0", "second 0", "record 1", "again 1"],
      undefined,
      ["first 0", "second 0", "record 0", "again 0"],
      true,
      undefined,
      false,
    ]);
    expect(pbq.connections).toBe(1);
    expect(pbq.requests.at(-1)).toEqual(["groups/*"]);
    expect(sources.map(({ readyState }) => readyState)).toEqual([2, 2]);
  });

  it("gives guests, members and superusers the events PocketBase gives them [api:sdk.realtime.access]", async () => {
    const [inactive, marker, secret] = [nextId(), nextId(), nextId()];
    const run = async (side: Side, kind: "guest" | "bob" | "ann" | "superuser") => {
      const pb = await client(kind);
      const realtime = createRealtime(pb);
      const logs = { items: listener(), record: listener(), vault: listener(), referenced: listener() };
      const sent = await traffic(async () => {
        if (side === "native") {
          await pb.collection("items").subscribe("*", logs.items.on);
          await pb.collection("items").subscribe(inactive, logs.record.on);
          await pb.collection("vault").subscribe("*", logs.vault.on);
          await pb.collection("items").subscribe("*", logs.referenced.on, { filter: "@collection.groups.name ?= title" });
        } else {
          await realtime.subscribe(ITEMS, "*", logs.items.on);
          await realtime.subscribe(ITEMS, inactive, logs.record.on);
          await realtime.subscribe(VAULT, "*", logs.vault.on);
          // Sent by every client here, to compare what PocketBase does with it.
          const referenced = superuserFilter(anyEq(collectionRef(GROUPS)(GROUPS.name), ITEMS.title));
          await realtime.subscribe(ITEMS, "*", logs.referenced.on, { returning: createRecords(pb).from(ITEMS).where(referenced).query });
        }
      });
      return { kind, logs, sent };
    };
    const kinds = ["guest", "bob", "ann", "superuser"] as const;
    const native: Awaited<ReturnType<typeof run>>[] = [];
    const pbq: Awaited<ReturnType<typeof run>>[] = [];
    for (const kind of kinds) {
      native.push(await run("native", kind));
      pbq.push(await run("pbq", kind));
    }
    await superuser.collection("vault").create({ id: secret, secret: "s" });
    await superuser.collection("items").create(item(inactive, { active: false }));
    await superuser.collection("items").create(item(marker, { title: "core" }));
    for (const { logs, kind } of [...native, ...pbq]) {
      await logs.items.has("create", marker);
      if (kind === "ann" || kind === "superuser") for (const log of [logs.items, logs.record]) await log.has("create", inactive);
      if (kind === "superuser") await Promise.all([logs.vault.has("create", secret), logs.referenced.has("create", marker)]);
    }
    const view = ({ kind, logs, sent }: (typeof native)[number]) => ({ kind, sent, events: Object.values(logs).map(({ events }) => events) });
    expect(pbq.map(view)).toEqual(native.map(view));
    const seen = Object.fromEntries(pbq.map(({ kind, logs }) => [kind, Object.values(logs).map(brief)]));
    const stranger = [[`create ${marker}`], [], [], []];
    expect(seen).toEqual({
      guest: stranger,
      bob: stranger,
      ann: [[`create ${inactive}`, `create ${marker}`], [`create ${inactive}`], [], []],
      superuser: [[`create ${inactive}`, `create ${marker}`], [`create ${inactive}`], [`create ${secret}`], [`create ${marker}`]],
    });
    expect(pbq[2]?.logs.items.events[0]?.record).not.toHaveProperty("internal");
    expect(pbq[3]?.logs.items.events[0]?.record).toMatchObject({ internal: "hidden" });
    expect(pbq.map(({ sent }) => sent.connections)).toEqual([1, 1, 1, 1]);
  });

  it("rejects with the native errors", async () => {
    const failure = (promise: Promise<unknown>) =>
      promise.then(
        () => "resolved",
        (error: ClientResponseError) => ({ isNative: error instanceof ClientResponseError, url: error.url, status: error.status, isAbort: error.isAbort, response: error.response, message: error.message }),
      );
    const run = async (side: Side) => {
      const on = () => {};
      const subscribe = (pb: PocketBase, topic: string, callback: typeof on = on) => (side === "native" ? pb.collection("items").subscribe(topic, callback) : createRealtime(pb).subscribe(ITEMS, topic, callback));
      const pb = await client("ann");
      const errors = [await failure(subscribe(pb, "")), await failure(subscribe(pb, "*", null as never))];
      await subscribe(pb, "*");
      const { token, record } = (await client("bob")).authStore;
      pb.authStore.save(token, record);
      errors.push(await failure(subscribe(pb, nextId().replace(/\d/g, "0"))));
      errors.push(await failure(subscribe(await client("ann"), "x".repeat(3000))));
      errors.push(await failure(subscribe(await client("guest", "http://127.0.0.1:1"), "*")));
      return errors;
    };
    const native = await run("native");
    const pbq = await run("pbq");
    expect(pbq).toEqual(native);
    expect(pbq).toMatchObject([{ message: "Missing topic." }, { message: "Missing subscription callback." }, { isNative: true, status: 403 }, { isNative: true }, { isNative: true, status: 0 }]);
  });

  it("goes on after a server restart with the SDK's own reconnect and members [api:sdk.realtime.reconnect] [api:sdk.Client.realtime] [api:sdk.RealtimeService.clientId] [api:sdk.RealtimeService.isConnected] [api:sdk.RealtimeService.onDisconnect] [api:sdk.RealtimeService.client] [api:sdk.RealtimeService.constructor]", async () => {
    const bin = await ensurePocketBase();
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, "127.0.0.1", () => {
        const { port } = probe.address() as AddressInfo;
        probe.close(() => resolve(port));
      });
    });
    const url = `http://127.0.0.1:${port}`;
    let child: ChildProcess;
    // A second process on the data of the running server, because only this one can be stopped without losing the data.
    const start = async () => {
      const dirs = [["dir", "pb_data"], ["migrationsDir", "pb_migrations"], ["hooksDir", "pb_hooks"]].map(([flag, name]) => `--${flag}=${join(server.dataDir, name!)}`);
      child = spawn(bin, ["serve", `--http=127.0.0.1:${port}`, "--hooksWatch=false", ...dirs], { stdio: "ignore" });
      await vi.waitUntil(() => realFetch(`${url}/api/health`).then(({ ok }) => ok, () => false), { timeout: DEADLINE, interval: 50 });
    };
    const stop = async () => {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await within(exited, "the exit of PocketBase");
    };

    const run = async (side: Side) => {
      await start();
      try {
        const pb = await client("ann", url);
        const writer = await client("superuser", url);
        const service = pb.realtime;
        const realtime = createRealtime(pb);
        const lost: string[][] = [];
        const log = listener();
        if (side === "native") await pb.collection("items").subscribe("*", log.on);
        else await realtime.subscribe(ITEMS, "*", log.on);
        const firstClient = service.clientId;
        const disconnected = new Promise<void>((resolve) => {
          service.onDisconnect = (active) => {
            lost.push(active);
            resolve();
          };
        });
        const [before, after] = [nextId(), nextId()];
        await writer.collection("items").create(item(before));
        await log.has("create", before);
        await stop();
        await within(disconnected, "the disconnect");
        const whileDown = service.isConnected;
        await start();
        await vi.waitUntil(() => service.isConnected, { timeout: DEADLINE });
        await writer.collection("items").create(item(after));
        await log.has("create", after);
        const view = {
          events: brief(log).map((event) => event.replace(before, "<before>").replace(after, "<after>")),
          members: [pb.realtime === service, service.client === pb, whileDown, service.isConnected, service.clientId !== firstClient],
          constructed: (Reflect.construct(service.constructor, [pb]) as typeof service).isConnected,
          lost: lost.slice(0, 1),
          topics: requests.map(({ subscriptions }) => subscriptions),
          clientIds: new Set(requests.map(({ clientId }) => clientId)).size,
          open: sources.filter(({ readyState }) => readyState !== 2).length,
        };
        await service.unsubscribe();
        return view;
      } finally {
        if (child.exitCode === null && child.signalCode === null) await stop();
        requests.length = 0;
      }
    };
    const native = await run("native");
    const pbq = await run("pbq");
    expect(pbq).toEqual(native);
    expect(pbq).toEqual({
      events: ["create <before>", "create <after>"],
      members: [true, true, false, true, true],
      constructed: false,
      lost: [["items/*"]],
      topics: [["items/*"], ["items/*"]],
      clientIds: 2,
      open: 1,
    });
  });
});
