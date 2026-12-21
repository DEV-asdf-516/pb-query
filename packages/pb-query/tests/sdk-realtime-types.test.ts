import PocketBase, { RealtimeService, type RecordModel, type RecordService, type RecordSubscribeOptions, type RecordSubscription, type SendOptions, type UnsubscribeFunc } from "pocketbase";
import { describe, expectTypeOf, it } from "vitest";
import { collectionRef, eq, recordQuery, superuserFilter } from "../src/filter.js";
import { createRealtime, createRecords, type ReadOf, type SdkClient, type SdkRealtimeClient, type SdkRecordEvent } from "../src/sdk.js";
import { COMMENTS, DAILY_TOTALS, MEMBERS, POSTS } from "./record-fixture.js";

declare const pb: PocketBase;

type Post = ReadOf<typeof POSTS>;

describe("createRealtime types with the installed SDK", () => {
  it("types action and record by the collection [api:sdk.RecordService.subscribe] [api:sdk.RecordService.unsubscribe] [api:sdk.RecordSubscription.action] [api:sdk.RecordSubscription.record] [api:sdk.UnsubscribeFunc] [api:sdk.realtime.all] [api:sdk.realtime.record] [api:sdk.realtime.access] [api:sdk.realtime.action.create] [api:sdk.realtime.action.update] [api:sdk.realtime.action.delete]", () => {
    // Type-only: never executed.
    const check = async () => {
      const realtime = createRealtime(pb);
      const stop = await realtime.subscribe(POSTS, "*", (event) => {
        expectTypeOf(event).toEqualTypeOf<SdkRecordEvent<Post>>();
        expectTypeOf(event.action).toEqualTypeOf<"create" | "update" | "delete">();
        expectTypeOf(event.record.collectionId).toEqualTypeOf<string>();
        // @ts-expect-error not a field of the collection
        void event.record.nickname;
        // @ts-expect-error no other action exists
        void (event.action === "insert");
      });
      expectTypeOf(stop).toEqualTypeOf<UnsubscribeFunc>();
      await realtime.subscribe(MEMBERS, "m1", async ({ record }) => {
        expectTypeOf(record.email).toEqualTypeOf<string | undefined>();
      });
      expectTypeOf(realtime.unsubscribe(POSTS, "*")).toEqualTypeOf<Promise<void>>();
      expectTypeOf(realtime.unsubscribe(POSTS)).toEqualTypeOf<Promise<void>>();
      // @ts-expect-error a subscription needs a topic
      void realtime.subscribe(POSTS, () => {});
      // @ts-expect-error a subscription needs a callback
      void realtime.subscribe(POSTS, "*");
      // @ts-expect-error an SQL table has no events
      void realtime.subscribe(DAILY_TOTALS, "*", () => {});
      // @ts-expect-error an SQL table has no events
      void realtime.unsubscribe(DAILY_TOTALS);
      // @ts-expect-error the collection is an object, not a name
      void realtime.subscribe("posts", "*", () => {});
    };
    void check;
  });

  it("types the record by the returning query [api:sdk.RecordSubscribeOptions.fields] [api:sdk.RecordSubscribeOptions.filter] [api:sdk.RecordSubscribeOptions.expand]", () => {
    // Type-only: never executed.
    const check = () => {
      const realtime = createRealtime(pb);
      const returning = recordQuery().select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author, { select: [MEMBERS.nickname] }).where(POSTS.score.gt(1));
      void realtime.subscribe(
        POSTS,
        "*",
        ({ record }) => {
          expectTypeOf(record).toEqualTypeOf<{ id: string; title: string; expand?: { author?: { nickname: string } } }>();
          // @ts-expect-error not selected
          void record.score;
        },
        { returning },
      );
      const title = eq(collectionRef(COMMENTS)(COMMENTS.message), POSTS.title);
      void realtime.subscribe(POSTS, "*", () => {}, { returning: createRecords(pb).from(POSTS).where(superuserFilter(title)).query });
      // @ts-expect-error a query of another collection
      void realtime.subscribe(COMMENTS, "*", () => {}, { returning });
    };
    void check;
  });

  it("takes the client's query and headers and refuses what the query compiles and what the SDK ignores", () => {
    // Type-only: never executed.
    const check = (signal: AbortSignal, options: SendOptions) => {
      const realtime = createRealtime(pb);
      const on = () => {};
      void realtime.subscribe(POSTS, "*", on, { query: { q: 1 }, headers: { x_token: "a" }, trace: "on" });
      // @ts-expect-error header values are strings
      void realtime.subscribe(POSTS, "*", on, { headers: { a: 1 } });
      // @ts-expect-error the filter comes from the returning query
      void realtime.subscribe(POSTS, "*", on, { filter: "score > 1" });
      // @ts-expect-error fields come from the returning query
      void realtime.subscribe(POSTS, "*", on, { fields: "id" });
      // @ts-expect-error expand comes from the returning query
      void realtime.subscribe(POSTS, "*", on, { expand: "author" });
      // @ts-expect-error events come in the order of the changes, so a returning query has no orderBy()
      void realtime.subscribe(POSTS, "*", on, { returning: recordQuery().from(POSTS).orderBy(POSTS.title.asc()) });
      // @ts-expect-error a subscription cannot be cancelled by key
      void realtime.subscribe(POSTS, "*", on, { requestKey: null });
      // @ts-expect-error a subscription cannot be aborted
      void realtime.subscribe(POSTS, "*", on, { signal });
      // @ts-expect-error a subscription has no body
      void realtime.subscribe(POSTS, "*", on, { body: {} });
      // @ts-expect-error the options of a request hold what a subscription has not
      void realtime.subscribe(POSTS, "*", on, options);
    };
    void check;
  });
});

describe("createRealtime types with other clients", () => {
  it("needs only filter() and the realtime methods, which a CRUD client does not have", () => {
    // Type-only: never executed.
    const check = (crud: SdkClient, minimal: SdkRealtimeClient) => {
      createRecords(crud);
      // @ts-expect-error a CRUD client has no subscriptions
      createRealtime(crud);
      void createRealtime(minimal).subscribe(POSTS, "*", ({ record }) => expectTypeOf(record).toEqualTypeOf<Post>());
      // @ts-expect-error the client declares no headers
      void createRealtime(minimal).subscribe(POSTS, "*", () => {}, { headers: { a: "1" } });
    };
    void check;
  });
});

describe("the SDK's own realtime members next to createRealtime", () => {
  it("keeps their types [api:sdk.Client.realtime] [api:sdk.RealtimeService.clientId] [api:sdk.RealtimeService.isConnected] [api:sdk.RealtimeService.onDisconnect] [api:sdk.RealtimeService.client] [api:sdk.RealtimeService.constructor] [api:sdk.realtime.reconnect]", () => {
    // Type-only: never executed.
    const check = () => {
      createRealtime(pb);
      expectTypeOf(pb.realtime).toEqualTypeOf<RealtimeService>();
      expectTypeOf(new RealtimeService(pb).client).toEqualTypeOf<PocketBase>();
      expectTypeOf(pb.realtime.clientId).toEqualTypeOf<string>();
      expectTypeOf(pb.realtime.isConnected).toEqualTypeOf<boolean>();
      expectTypeOf<NonNullable<RealtimeService["onDisconnect"]>>().toEqualTypeOf<(activeSubscriptions: string[]) => void>();
      expectTypeOf<Parameters<RecordService["subscribe"]>[2]>().toEqualTypeOf<RecordSubscribeOptions | undefined>();
      expectTypeOf<RecordSubscription>().toEqualTypeOf<{ action: string; record: RecordModel }>();
    };
    void check;
  });
});
