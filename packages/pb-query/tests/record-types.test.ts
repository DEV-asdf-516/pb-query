import { describe, expectTypeOf, it } from "vitest";
import { filter, path, recordQuery, via } from "../src/filter.js";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { COMMENTS, DAILY_TOTALS, MEMBERS, POSTS, TEAMS, type MemberRecord, type TeamRecord } from "./record-fixture.js";

declare const pb: SdkClient;

type Origin = { collectionId: string; collectionName: string };
/** R as a response has it when no select() narrows it. */
type OfResponse<R> = { [K in keyof (R & Origin)]: (R & Origin)[K] };

describe("Record query types", () => {
  it("infers selected fields and requested expands", () => {
    // Type-only: never executed.
    const check = async () => {
      const page = await createRecords(pb)
        .select(POSTS.id, POSTS.title, POSTS.tags, POSTS.editors, POSTS.meta)
        .from(POSTS)
        .where(POSTS.title.contains("x"))
        .expand(POSTS.author)
        .expand(POSTS.editors, { select: [MEMBERS.nickname] })
        .orderBy(POSTS.created.desc(), POSTS.id.asc())
        .fetchPage(1, 20);
      expectTypeOf(page.items[0]!).toEqualTypeOf<{
        id: string;
        title: string;
        tags: ("news" | "guide")[];
        editors: string[];
        meta: { views: number } | null;
        expand?: { author?: OfResponse<MemberRecord>; editors?: { nickname: string }[] };
      }>();
      expectTypeOf(page.totalItems).toEqualTypeOf<number>();
    };
    void check;
  });

  it("omits expand when none is requested and selects readable fields by default", () => {
    // Type-only: never executed.
    const check = async () => {
      const first = await createRecords(pb).from(MEMBERS).fetchFirst();
      expectTypeOf(first).toEqualTypeOf<{ collectionId: string; collectionName: string; id: string; email?: string; nickname: string; team: string } | null>();
      const one = await createRecords(pb).select(POSTS.id).from(POSTS).fetchOne();
      expectTypeOf(one).toEqualTypeOf<{ id: string }>();
    };
    void check;
  });

  it("types nested relation paths in expand", () => {
    // Type-only: never executed.
    const check = () => {
      const q = recordQuery().select(POSTS.id).from(POSTS).expand(path(POSTS.author, MEMBERS.team));
      expectTypeOf(q.item!).toEqualTypeOf<{ id: string; expand?: { author?: OfResponse<MemberRecord> & { expand?: { team?: OfResponse<TeamRecord> } } } }>();
      const narrowed = recordQuery().from(POSTS).expand(path(POSTS.author, MEMBERS.team), { select: [TEAMS.title] });
      expectTypeOf(narrowed.item!.expand).toEqualTypeOf<{ author?: { expand?: { team?: { title: string } } } } | undefined>();
    };
    void check;
  });

  it("keeps every step of a composed relation path in expand, however the path is grouped", () => {
    // Type-only: never executed.
    const check = () => {
      const left = recordQuery().select(COMMENTS.id).from(COMMENTS).expand(path(path(COMMENTS.post, POSTS.author), MEMBERS.team), { select: [TEAMS.title] });
      const right = recordQuery().select(COMMENTS.id).from(COMMENTS).expand(path(COMMENTS.post, path(POSTS.author, MEMBERS.team)), { select: [TEAMS.title] });
      type Nested = { post?: { expand?: { author?: { expand?: { team?: { title: string } } } } } } | undefined;
      expectTypeOf(left.item!.expand).toEqualTypeOf<Nested>();
      expectTypeOf(right.item!.expand).toEqualTypeOf<Nested>();
      // @ts-expect-error PocketBase nests each step, so no key names the whole path
      void left.item!.expand?.["post.author"];
    };
    void check;
  });

  it("builds record-only conditions from relation paths and back-relations", () => {
    const byAuthor = path(POSTS.author, MEMBERS.nickname).eq("ann");
    const byComment = via(COMMENTS.post, COMMENTS.message).any().contains("hi");
    recordQuery().from(POSTS).where(byAuthor.and(byComment));
    recordQuery().from(POSTS).where(POSTS.tags.any().eq("news"));
    recordQuery().from(POSTS).where(filter`${POSTS.title} ~ ${"x"} && ${POSTS.score.gt(1)} && ${POSTS.title.isEmpty()}`);
    // @ts-expect-error path conditions are not SQL conditions
    const sqlOnly: import("../src/index.js").SqlCondition = byAuthor;
    void sqlOnly;
  });

  it("rejects SQL-only tables, foreign fields and SQL conditions", () => {
    const invalid = () => {
      // @ts-expect-error an SQL-only table is not a Record API collection
      createRecords(pb).from(DAILY_TOTALS);
      // @ts-expect-error an SQL-only table is not a Record API collection
      recordQuery().from(DAILY_TOTALS);
      // @ts-expect-error selected field belongs to another collection
      createRecords(pb).select(MEMBERS.nickname).from(POSTS);
      // @ts-expect-error isNull is an SQL condition
      recordQuery().from(POSTS).where(POSTS.score.isNull());
      // @ts-expect-error only relations can be expanded
      recordQuery().from(POSTS).expand(POSTS.title);
      // @ts-expect-error relation of another collection
      recordQuery().from(POSTS).expand(MEMBERS.team);
      // @ts-expect-error expand select must come from the relation target
      recordQuery().from(POSTS).expand(POSTS.author, { select: [TEAMS.title] });
      // @ts-expect-error a condition of another collection
      recordQuery().from(POSTS).where(MEMBERS.nickname.eq("ann"));
      // @ts-expect-error a multi-value condition of another collection
      recordQuery().from(MEMBERS).where(POSTS.tags.any().eq("news"));
      // @ts-expect-error a relation-path condition rooted in another collection
      recordQuery().from(COMMENTS).where(path(POSTS.author, MEMBERS.nickname).eq("ann"));
      // @ts-expect-error a raw filter interpolating another collection's field
      recordQuery().from(MEMBERS).where(filter`${POSTS.title} ~ ${"x"}`);
      // @ts-expect-error sort on another collection
      recordQuery().from(POSTS).orderBy(MEMBERS.nickname.asc());
      // @ts-expect-error path target must be in the relation's target collection
      path(POSTS.author, TEAMS.title);
      // @ts-expect-error via field must be in the relation's collection
      via(COMMENTS.post, POSTS.title);
      // @ts-expect-error inJson() is an SQL condition
      recordQuery().from(POSTS).where(POSTS.id.inJson(["p1"]));
      // @ts-expect-error path() fields have Record API operators only
      path(POSTS.author, MEMBERS.nickname).inJson(["ann"]);
      // @ts-expect-error path() needs a relation field
      path(POSTS.title, MEMBERS.nickname);
    };
    void invalid;
  });
});
