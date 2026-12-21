import PocketBase, { BaseAuthStore, ClientResponseError } from "pocketbase";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectionRef, eq, recordQuery, superuserFilter } from "../src/filter.js";
import { PbQueryError, alias, collection, f } from "../src/index.js";
import { createRealtime, createRecords } from "../src/sdk.js";
import { COMMENTS, DAILY_TOTALS, MEMBERS, POSTS } from "./record-fixture.js";

type Listener = (event: { lastEventId: string; data: string }) => void;

/** The server side of the SDK's realtime client: it connects at once and delivers messages and failures when asked. */
class FakeEventSource {
  static opened: FakeEventSource[] = [];
  onerror: ((event: unknown) => void) | undefined;
  closed = false;
  readonly listeners = new Map<string, Set<Listener>>();
  constructor(readonly url: string) {
    FakeEventSource.opened.push(this);
  }
  addEventListener(name: string, listener: Listener) {
    this.listeners.set(name, (this.listeners.get(name) ?? new Set()).add(listener));
    if (name === "PB_CONNECT") queueMicrotask(() => listener({ lastEventId: `client${FakeEventSource.opened.length}`, data: "{}" }));
  }
  removeEventListener(name: string, listener: Listener) {
    this.listeners.get(name)?.delete(listener);
  }
  close() {
    this.closed = true;
  }
  deliver(topic: string, message: unknown) {
    for (const listener of this.listeners.get(topic) ?? []) listener({ lastEventId: "", data: JSON.stringify(message) });
  }
}

function clientOf(status = 204) {
  FakeEventSource.opened = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  const sent: { clientId: string; subscriptions: string[] }[] = [];
  vi.stubGlobal("fetch", async (_url: string, { body }: RequestInit) => {
    sent.push(JSON.parse(body as string));
    return new Response(status === 204 ? null : JSON.stringify({ status, message: "no", data: {} }), { status });
  });
  const pb = new PocketBase("http://pb.test", new BaseAuthStore());
  return { pb, sent, topics: () => sent.at(-1)?.subscriptions ?? [] };
}

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: ClientResponseError) => ({ name: error.name, status: error.status, message: error.message }),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("createRealtime subscribe()", () => {
  it("makes the one native call with the same topic, callback and options [api:sdk.RecordService.subscribe] [api:sdk.RecordService.unsubscribe] [api:sdk.UnsubscribeFunc]", async () => {
    const stop = async () => {};
    const subscribe = vi.fn<(...args: unknown[]) => Promise<typeof stop>>(async () => stop);
    const unsubscribe = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const service = vi.fn<(name: string) => { subscribe: typeof subscribe; unsubscribe: typeof unsubscribe }>(() => ({ subscribe, unsubscribe }));
    const realtime = createRealtime({ filter: (raw: string) => raw, collection: service });
    const callback = () => {};
    expect(await realtime.subscribe(POSTS, "*", callback)).toBe(stop);
    await realtime.subscribe(alias(POSTS, "p"), "p1", callback, {});
    await realtime.unsubscribe(POSTS, "p1");
    await realtime.unsubscribe(POSTS);
    expect(service.mock.calls).toEqual([["posts"], ["posts"], ["posts"], ["posts"]]);
    expect(subscribe.mock.calls).toEqual([["*", callback], ["p1", callback, {}]]);
    expect(subscribe.mock.calls[0]?.[1]).toBe(callback);
    expect(unsubscribe.mock.calls).toEqual([["p1"], []]);
  });

  it("subscribes to the native topics for every option and leaves the options as they were [api:sdk.RecordSubscribeOptions.fields] [api:sdk.RecordSubscribeOptions.filter] [api:sdk.RecordSubscribeOptions.expand] [api:sdk.realtime.all] [api:sdk.realtime.record]", async () => {
    const native = clientOf();
    const on = () => {};
    const value = `it's {:p1} "x" \\ %`;
    const shared = { query: { q: 1 }, headers: { x_token: "a" }, trace: "on" };
    await native.pb.collection("posts").subscribe("*", on);
    await native.pb.collection("posts").subscribe("p1", on, structuredClone(shared));
    await native.pb.collection("posts").subscribe("*", on, {
      ...structuredClone(shared),
      filter: native.pb.filter("title = {:p0} && score > {:p1}", { p0: value, p1: 1 }),
      fields: "id,title,expand.author.nickname",
      expand: "author",
    });
    const marked = "@collection.comments.message = title";
    await native.pb.collection("posts").subscribe("*", on, { filter: marked });

    const pbq = clientOf();
    const realtime = createRealtime(pbq.pb);
    await realtime.subscribe(POSTS, "*", on);
    await realtime.subscribe(POSTS, "p1", on, shared);
    const returning = recordQuery().select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author, { select: [MEMBERS.nickname] }).where(POSTS.title.eq(value)).where(POSTS.score.gt(1));
    await realtime.subscribe(POSTS, "*", on, { ...shared, returning });
    await realtime.subscribe(POSTS, "*", on, { returning: createRecords(pbq.pb).from(POSTS).where(superuserFilter(eq(collectionRef(COMMENTS)(COMMENTS.message), POSTS.title))).query });

    const decoded = (topics: string[]) =>
      topics.map((topic) => {
        const [name, options] = topic.split("?options=");
        return { name, options: options === undefined ? undefined : JSON.parse(decodeURIComponent(options)) };
      });
    expect(decoded(pbq.topics())).toEqual(decoded(native.topics()));
    expect(pbq.topics()).toHaveLength(4);
    expect(pbq.sent).toHaveLength(native.sent.length);
    expect(FakeEventSource.opened).toHaveLength(1);
    expect(shared).toEqual({ query: { q: 1 }, headers: { x_token: "a" }, trace: "on" });
  });

  it("passes each event on as it arrives and stops the listeners as the three native forms do [api:sdk.RecordSubscription.action] [api:sdk.RecordSubscription.record] [api:sdk.realtime.action.create] [api:sdk.realtime.action.update] [api:sdk.realtime.action.delete]", async () => {
    const { pb, topics } = clientOf();
    const realtime = createRealtime(pb);
    const seen: string[] = [];
    const listen = (name: string) => (event: { action: string; record: { id: string } }) => void seen.push(`${name} ${event.action} ${event.record.id}`);
    const stop = await realtime.subscribe(POSTS, "*", listen("a"));
    await realtime.subscribe(POSTS, "*", listen("b"));
    await realtime.subscribe(POSTS, "p1", listen("c"));
    await realtime.subscribe(COMMENTS, "*", listen("d"));
    const [source] = FakeEventSource.opened;
    const deliver = (action: string) => {
      seen.length = 0;
      for (const topic of ["posts/*", "posts/p1", "comments/*"]) source?.deliver(topic, { action, record: { id: "p1" } });
      return [...seen];
    };
    expect(deliver("create")).toEqual(["a create p1", "b create p1", "c create p1", "d create p1"]);
    await stop();
    expect(deliver("update")).toEqual(["b update p1", "c update p1", "d update p1"]);
    await realtime.unsubscribe(POSTS, "*");
    expect(deliver("delete")).toEqual(["c delete p1", "d delete p1"]);
    await realtime.subscribe(POSTS, "*", listen("e"));
    await realtime.unsubscribe(POSTS);
    expect(deliver("delete")).toEqual(["d delete p1"]);
    expect(topics()).toEqual(["comments/*"]);
    expect(source?.closed).toBe(false);
    await realtime.unsubscribe(COMMENTS);
    expect(source?.closed).toBe(true);
    expect(FakeEventSource.opened).toHaveLength(1);
  });

  it("ends the subscriptions of collections whose name starts alike, as the native call without a topic does", async () => {
    const ARCHIVE = collection("posts_archive", "base", { id: f.text({ required: true }) });
    const native = clientOf();
    for (const name of ["posts", "posts_archive", "comments"]) await native.pb.collection(name).subscribe("*", () => {});
    await native.pb.collection("posts").unsubscribe();
    const pbq = clientOf();
    const realtime = createRealtime(pbq.pb);
    for (const source of [POSTS, ARCHIVE, COMMENTS]) await realtime.subscribe(source, "*", () => {});
    await realtime.unsubscribe(POSTS);
    expect(pbq.topics()).toEqual(native.topics());
    expect(pbq.topics()).toEqual(["comments/*"]);
  });

  it("rejects as native when the server refuses the subscription or an argument is missing [api:sdk.realtime.access]", async () => {
    for (const [topic, callback] of [["*", () => {}], ["", () => {}], ["*", undefined]] as const) {
      const native = await failure(clientOf(403).pb.collection("posts").subscribe(topic, callback as never));
      expect(await failure(createRealtime(clientOf(403).pb).subscribe(POSTS, topic, callback as never))).toEqual(native);
      expect(native).toBeDefined();
    }
  });

  it("refuses tables, sorts, other collections and unmarked references before any call", () => {
    const service = vi.fn();
    const realtime = createRealtime({ filter: (raw: string) => raw, collection: service });
    const on = () => {};
    expect(() => realtime.subscribe(DAILY_TOTALS as never, "*", on)).toThrow(PbQueryError);
    expect(() => realtime.unsubscribe(DAILY_TOTALS as never)).toThrow("unsubscribe(): daily_totals is an SQL table");
    expect(() => realtime.subscribe(POSTS, "*", on, { returning: recordQuery().from(POSTS).orderBy(POSTS.title.asc()) as never })).toThrow("remove orderBy()");
    expect(() => realtime.subscribe(COMMENTS, "*", on, { returning: recordQuery().from(POSTS) as never })).toThrow("returning selects from posts, not from comments");
    const reference = eq(collectionRef(COMMENTS)(COMMENTS.message), POSTS.title);
    expect(() => realtime.subscribe(POSTS, "*", on, { returning: recordQuery().from(POSTS).where(reference as never) })).toThrow("superuserFilter()");
    expect(service).not.toHaveBeenCalled();
  });
});

describe("the SDK's own realtime service next to createRealtime", () => {
  it("keeps its members and sends the subscriptions again after a reconnect [api:sdk.Client.realtime] [api:sdk.RealtimeService.clientId] [api:sdk.RealtimeService.isConnected] [api:sdk.RealtimeService.onDisconnect] [api:sdk.RealtimeService.client] [api:sdk.RealtimeService.constructor] [api:sdk.realtime.reconnect]", async () => {
    vi.useFakeTimers();
    const { pb, sent } = clientOf();
    const service = pb.realtime;
    const realtime = createRealtime(pb);
    expect(pb.realtime).toBe(service);
    expect(service.client).toBe(pb);
    expect(Reflect.construct(service.constructor, [pb])).toMatchObject({ clientId: "", isConnected: false });
    const lost: string[][] = [];
    service.onDisconnect = (active) => void lost.push(active);
    const seen: unknown[] = [];
    await realtime.subscribe(POSTS, "*", (event) => void seen.push(event));
    expect([service.clientId, service.isConnected]).toEqual(["client1", true]);
    FakeEventSource.opened[0]?.onerror?.({});
    expect([service.clientId, service.isConnected]).toEqual(["", false]);
    await vi.advanceTimersByTimeAsync(200);
    expect([service.clientId, service.isConnected]).toEqual(["client2", true]);
    expect(sent).toEqual(["client1", "client2"].map((clientId) => ({ clientId, subscriptions: ["posts/*"] })));
    FakeEventSource.opened[1]?.deliver("posts/*", { action: "update", record: { id: "p1" } });
    expect(seen).toEqual([{ action: "update", record: { id: "p1" } }]);
    await realtime.unsubscribe(POSTS);
    expect(lost).toEqual([["posts/*"], []]);
  });
});
