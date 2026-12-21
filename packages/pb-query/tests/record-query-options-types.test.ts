import { describe, expectTypeOf, it } from "vitest";
import { allFields, asc, collection, desc, excerpt, f, pick, randomSort, rowidSort } from "../src/index.js";
import { collectionRef, eq, jsonPath, lat, length, lower, macro, path, recordQuery, strftime, via } from "../src/filter.js";
import { createRecords as createJsvmRecords, createRecordSql, type JsvmApp } from "../src/jsvm.js";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { select } from "../src/sql.js";

interface Meta {
  rank: number;
  author?: { name: string; age: number };
  rows: { key: string; value: number }[];
}
const TEAMS = collection("teams", "base", { id: f.text(), title: f.text() });
const MEMBERS = collection("members", "auth", { id: f.text(), name: f.text(), bio: f.editor(), team: f.relation<{ id: string; title: string }, "teams">("teams") });
const POSTS = collection("posts", "base", {
  id: f.text(),
  body: f.editor(),
  secret: f.text({ hidden: true }),
  tags: f.select(["a", "b"], { multi: true }),
  meta: f.json<Meta>(),
  free: f.json(),
  place: f.geoPoint(),
  author: f.relation<{ id: string; name: string }, "members">("members"),
});
const NOTES = collection("notes", "base", { id: f.text(), text: f.text(), writer: f.relation<{ id: string; name: string }, "members">("members") });
const STATS = collection("stats", "view", { id: f.text(), total: f.number() });

describe("sort types", () => {
  it("take field, path, operand and special sorts [api:query.sort.asc] [api:query.sort.desc] [api:query.sort.multiple] [api:query.sort.path] [api:query.sort.random] [api:query.sort.rowid] [api:query.sort.refused-value]", () => {
    const check = (pb: SdkClient, app: JsvmApp) => {
      const sorted = recordQuery().from(POSTS).orderBy(POSTS.id.asc(), POSTS.body.desc(), path(POSTS.author, MEMBERS.name).asc(), asc(jsonPath(POSTS.meta, "rank")), desc(lat(POSTS.place)), desc(length(POSTS.tags)), rowidSort.desc(), randomSort);
      void sorted;
      createRecords(pb).from(POSTS).orderBy(rowidSort.asc(), asc(lower(POSTS.body)));
      createJsvmRecords(app).from(POSTS).orderBy(randomSort);
      createJsvmRecords(app).from(STATS).orderBy(randomSort, STATS.total.asc());
      // @ts-expect-error: a view has no rowid
      createRecords(pb).from(STATS).orderBy(rowidSort.asc());
      // @ts-expect-error: a view has no rowid
      createJsvmRecords(app).from(STATS).orderBy(STATS.id.asc(), rowidSort.asc());
      // @ts-expect-error: a field of another collection
      recordQuery().from(POSTS).orderBy(asc(lower(TEAMS.title)));
      // @ts-expect-error: a macro is no column
      asc(macro.now);
      // @ts-expect-error: a function is no column
      desc(strftime("%Y", POSTS.body));
      // @ts-expect-error: not a column of the query
      asc(lower(collectionRef(MEMBERS)(MEMBERS.name)));
      // @ts-expect-error: a field has asc() itself
      asc(POSTS.id);
      // @ts-expect-error: no such key
      asc(jsonPath(POSTS.meta, "missing"));
      // @ts-expect-error: SQL has no Record sorts
      select(POSTS.id).from(POSTS).orderBy(randomSort);
      // @ts-expect-error: SQL has no Record sorts
      select(POSTS.id).from(POSTS).orderBy(asc(lower(POSTS.id)));
      // @ts-expect-error: SQL has no Record sorts
      createRecordSql(app, {} as never).from(POSTS).orderBy(rowidSort.asc());
    };
    void check;
  });
});

describe("fields types", () => {
  it("follow the selection [api:query.fields.root] [api:query.fields.nested] [api:query.fields.wildcard] [api:query.fields.nested-wildcard] [api:query.fields.excerpt] [api:query.fields.excerpt-ellipsis]", () => {
    const check = async (pb: SdkClient) => {
      const records = createRecords(pb);
      expectTypeOf(await records.select(POSTS.id, excerpt(POSTS.body, 5), excerpt(POSTS.secret, 5, true)).from(POSTS).fetchOne()).toEqualTypeOf<{ id: string; body: string; secret?: string }>();
      expectTypeOf(await records.select(pick(POSTS.meta, "author", "name"), pick(POSTS.place, "lon"), pick(POSTS.free, "any")).from(POSTS).fetchOne()).toEqualTypeOf<{
        meta: { author?: { name: string } } | null;
        place: { lon: number };
        free: unknown;
      }>();
      expectTypeOf((await records.select(pick(POSTS.meta, "rows", "key")).from(POSTS).fetchOne()).meta).toEqualTypeOf<{ rows: { key: string }[] } | null>();
      const two = await records.select(pick(POSTS.meta, "rank"), pick(POSTS.meta, "rows")).from(POSTS).fetchOne();
      expectTypeOf(two.meta?.rank).toEqualTypeOf<number | undefined>();
      expectTypeOf(two.meta?.rows).toEqualTypeOf<{ key: string; value: number }[] | undefined>();

      const whole = recordQuery().from(POSTS);
      type Full = NonNullable<typeof whole.item>;
      void whole;
      expectTypeOf(await records.select(allFields(POSTS)).from(POSTS).fetchOne()).toEqualTypeOf<Full>();
      expectTypeOf(await records.select(allFields(POSTS), excerpt(POSTS.body, 5)).from(POSTS).fetchOne()).toEqualTypeOf<Full>();
      // The wildcard leaves a picked field narrowed, and so does the type.
      const narrowed = await records.select(allFields(POSTS), pick(POSTS.meta, "rank")).from(POSTS).fetchOne();
      expectTypeOf(narrowed.meta).toEqualTypeOf<{ rank: number } | null>();
      expectTypeOf(narrowed.tags).toEqualTypeOf<("a" | "b")[]>();

      const expanded = await records.select(POSTS.id).from(POSTS).expand(POSTS.author, { select: [allFields(MEMBERS), excerpt(MEMBERS.bio, 3)] }).fetchOne();
      expectTypeOf(expanded).toEqualTypeOf<{ id: string; expand?: { author?: { collectionId: string; collectionName: string; id: string; name: string; bio: string; team: string } } }>();
    };
    void check;
  });

  it("refuse other modifiers, fields and collections [api:query.fields.refused-excerpt] [api:query.fields.refused-modifier]", () => {
    const check = (pb: SdkClient, app: JsvmApp) => {
      const records = createRecords(pb);
      // @ts-expect-error: the length is needed
      excerpt(POSTS.body);
      // @ts-expect-error: the length is a number
      excerpt(POSTS.body, "5");
      // @ts-expect-error: no text
      excerpt(POSTS.tags, 5);
      // @ts-expect-error: no text
      excerpt(POSTS.meta, 5);
      // @ts-expect-error: a filter modifier
      records.select(lower(POSTS.body));
      // @ts-expect-error: a filter path
      records.select(jsonPath(POSTS.meta, "rank"));
      // @ts-expect-error: a field of a relation is under expand
      records.select(path(POSTS.author, MEMBERS.name));
      // @ts-expect-error: a field of a relation is under expand
      records.from(POSTS).expand(POSTS.author, { select: [path(MEMBERS.team, TEAMS.title)] });
      // @ts-expect-error: no such key
      pick(POSTS.meta, "missing");
      // @ts-expect-error: no index
      pick(POSTS.meta, "rows", 0);
      // @ts-expect-error: no key
      pick(POSTS.meta);
      // @ts-expect-error: not a JSON field
      pick(POSTS.body, "a");
      // @ts-expect-error: the wildcard of another collection
      records.select(allFields(TEAMS)).from(POSTS);
      // @ts-expect-error: the excerpt of another collection
      records.from(POSTS).expand(POSTS.author, { select: [excerpt(POSTS.body, 5)] });
      const jsvm = createJsvmRecords(app);
      // @ts-expect-error: the JSVM has no fields option
      jsvm.select(allFields(POSTS));
      // @ts-expect-error: the JSVM has no fields option
      jsvm.select(excerpt(POSTS.body, 5));
      // @ts-expect-error: the JSVM has no fields option
      jsvm.from(POSTS).expand(POSTS.author, { select: [pick(POSTS.meta, "rank")] });
    };
    void check;
  });
});

describe("expand types", () => {
  it("nest relations and back-relations [api:query.expand.single] [api:query.expand.multiple] [api:query.expand.nested] [api:query.expand.back-relation] [api:query.expand.legacy-back-relation] [api:query.expand.depth]", () => {
    const check = (app: JsvmApp) => {
      const query = createJsvmRecords(app).select(POSTS.id).from(POSTS);
      expectTypeOf(query.expand(path(POSTS.author, via(NOTES.writer)), { select: [NOTES.text] }).fetchOne()).toEqualTypeOf<{
        id: string;
        expand?: { author?: { expand?: { notes_via_writer?: { text: string }[] } } };
      }>();
      const members = createJsvmRecords(app).select(MEMBERS.id).from(MEMBERS);
      expectTypeOf(members.expand(path(via(NOTES.writer), path(NOTES.writer, MEMBERS.team)), { select: [TEAMS.title] }).expand(MEMBERS.team, { select: [TEAMS.id] }).fetchOne()).toEqualTypeOf<{
        id: string;
        expand?: { notes_via_writer?: { expand?: { writer?: { expand?: { team?: { title: string } } } } }[]; team?: { id: string } };
      }>();
      // @ts-expect-error: the notes do not point at posts
      query.expand(via(NOTES.writer));
      // @ts-expect-error: teams have no notes
      path(MEMBERS.team, via(NOTES.writer));
      // @ts-expect-error: a back-relation is no value
      eq(path(POSTS.author, via(NOTES.writer)), "x");
      expectTypeOf(members.expand(via(NOTES.writer, NOTES.writer), { select: [MEMBERS.name] }).fetchOne()).toEqualTypeOf<{
        id: string;
        expand?: { notes_via_writer?: { expand?: { writer?: { name: string } } }[] };
      }>();
      // @ts-expect-error: a text is no relation
      members.expand(via(NOTES.writer, NOTES.text));
      // @ts-expect-error: a text is no relation
      query.expand(path(POSTS.author, MEMBERS.name));
    };
    void check;
  });
});

describe("paging types", () => {
  it("belong to their runtime [api:query.page] [api:query.per-page] [api:query.skip-total]", () => {
    const check = (pb: SdkClient, app: JsvmApp) => {
      const sdk = createRecords(pb).from(POSTS);
      const jsvm = createJsvmRecords(app).from(POSTS);
      void sdk.fetchPage(1, 20, { skipTotal: true });
      jsvm.fetchPage(1, 20);
      jsvm.fetchAll({ limit: 5, offset: 5 });
      // @ts-expect-error: the JSVM counts nothing
      jsvm.fetchPage(1, 20, { skipTotal: true });
      // @ts-expect-error: the SDK pages instead
      void sdk.fetchAll({ limit: 5 });
      // @ts-expect-error: no such option
      jsvm.fetchAll({ page: 1 });
    };
    void check;
  });
});
