import { describe, expectTypeOf, it } from "vitest";
import { and, collection, f, table } from "../src/index.js";
import { anyEq, collectionRef, path } from "../src/filter.js";
import { createRecordSql, createRecords, getField, type FinderFilter, type JsvmApp, type JsvmWritableRecord, type NativeRecord, type PartialRecord } from "../src/jsvm.js";
import { exists, select } from "../src/sql.js";
import { MEMBERS, POSTS } from "./schema-fixture.js";

declare const app: JsvmApp;

const STATS = collection("stats", "view", { id: f.text({ required: true }), total: f.number(), cover: f.file() });
const TOTALS = table("totals", { total: f.number() });
type Post = NativeRecord<typeof POSTS>;

/** The finders as an application declares them after PocketBase's types.d.ts. */
interface ConsumerQuery {
  select(...columns: string[]): ConsumerQuery;
  andWhere(expression: { build(db: object, params: object): string }): ConsumerQuery;
}
interface ConsumerApp extends JsvmApp {
  findRecordById(collection: string, id: string, ...filters: ((q: ConsumerQuery) => void)[]): JsvmWritableRecord & { email(): string };
  findRecordsByIds(collection: string, ids: string[], ...filters: ((q: ConsumerQuery) => void)[]): (JsvmWritableRecord | undefined)[];
  findAllRecords(collection: string, ...exprs: { build(db: object, params: object): string }[]): (JsvmWritableRecord | undefined)[];
  findFirstRecordByFilter(collection: string, filter: string, ...params: { [name: string]: unknown }[]): JsvmWritableRecord;
  countRecords(collection: string): number;
}

describe("types of the native finders", () => {
  it("findById and findByIds give native Records and take filters on the collection [api:jsvm.App.findRecordById] [api:jsvm.findRecordById.not-found] [api:jsvm.findRecordById.filters] [api:jsvm.App.findRecordsByIds] [api:jsvm.findRecordsByIds.filters] [api:jsvm.findRecordsByIds.order]", () => {
    // Type-only: never executed.
    const check = (ids: readonly string[]) => {
      const records = createRecords(app);
      expectTypeOf(records.findById(POSTS, "a")).toEqualTypeOf<Post>();
      expectTypeOf(records.findById(MEMBERS, "a").email()).toEqualTypeOf<string>();
      expectTypeOf(records.findById(POSTS, "a", POSTS.published.eq(true), and(), (q) => q.where(POSTS.score.gt(1)).orderBy(POSTS.score.desc()).limit(1).offset(1))).toEqualTypeOf<Post>();
      expectTypeOf(records.findByIds(POSTS, ids, (q) => void q.orderBy(POSTS.id.asc()))).toEqualTypeOf<Post[]>();
      records.findById(POSTS, "a", exists(select(MEMBERS.id).from(MEMBERS).where(MEMBERS.id.eq(POSTS.author))));
      const published: FinderFilter<typeof POSTS> = (q) => q.where(POSTS.published.eq(true));
      records.update(POSTS, records.findById(POSTS, "a", published), { score: 1 });
      // @ts-expect-error: a condition on another collection
      records.findById(POSTS, "a", MEMBERS.level.gt(1));
      // @ts-expect-error: a condition on another collection
      records.findByIds(POSTS, ids, (q) => q.where(MEMBERS.level.gt(1)));
      // @ts-expect-error: a sort by another collection
      records.findByIds(POSTS, ids, (q) => q.orderBy(MEMBERS.level.asc()));
      // @ts-expect-error: path() works in Record conditions only
      records.findByIds(POSTS, ids, path(POSTS.author, MEMBERS.nickname).eq("x"));
      // @ts-expect-error: the columns are selected with select()
      records.findById(POSTS, "a", (q) => q.select("id"));
      // @ts-expect-error: an SQL table has no Records
      records.findById(TOTALS, "a");
    };
    void check;
  });

  it("findAll and count take SQL conditions on the collection [api:jsvm.App.findAllRecords] [api:jsvm.findAllRecords.expressions] [api:jsvm.App.countRecords] [api:jsvm.countRecords.expressions]", () => {
    // Type-only: never executed.
    const check = () => {
      const records = createRecords(app);
      expectTypeOf(records.findAll(POSTS)).toEqualTypeOf<Post[]>();
      expectTypeOf(records.findAll(STATS, STATS.total.gt(1), STATS.id.ne("x"))).toEqualTypeOf<NativeRecord<typeof STATS>[]>();
      expectTypeOf(records.count(POSTS, POSTS.score.gt(1))).toEqualTypeOf<number>();
      // @ts-expect-error: a condition on another collection
      records.findAll(POSTS, MEMBERS.level.gt(1));
      // @ts-expect-error: a condition on another collection
      records.count(POSTS, MEMBERS.level.gt(1));
      // @ts-expect-error: @collection references belong in Record conditions
      records.findAll(POSTS, anyEq(collectionRef(MEMBERS)(MEMBERS.nickname), "x"));
    };
    void check;
  });

  it("findFirstByData takes a value of the field [api:jsvm.App.findFirstRecordByData] [api:jsvm.findFirstRecordByData.refused-field]", () => {
    // Type-only: never executed.
    const check = () => {
      const records = createRecords(app);
      expectTypeOf(records.findFirstByData(POSTS, POSTS.title, "t")).toEqualTypeOf<Post>();
      records.findFirstByData(POSTS, POSTS.score, 1);
      records.findFirstByData(POSTS, POSTS.published, true);
      records.findFirstByData(POSTS, POSTS.status, "draft");
      records.findFirstByData(POSTS, POSTS.publish_at, "2026-01-01 00:00:00.000Z");
      records.findFirstByData(POSTS, POSTS.cover, "a.png");
      // @ts-expect-error: a number field
      records.findFirstByData(POSTS, POSTS.score, "1");
      // @ts-expect-error: not a value of the select
      records.findFirstByData(POSTS, POSTS.status, "gone");
      // @ts-expect-error: a field of another collection
      records.findFirstByData(POSTS, MEMBERS.nickname, "x");
      // @ts-expect-error: a field behind a relation
      records.findFirstByData(POSTS, path(POSTS.author, MEMBERS.nickname), "x");
      // @ts-expect-error: a list is stored as JSON text
      records.findFirstByData(POSTS, POSTS.tags, ["news"]);
      // @ts-expect-error: JSON is stored as text
      records.findFirstByData(POSTS, POSTS.meta, { views: 1 });
      // @ts-expect-error: a password is stored as its hash
      records.findFirstByData(MEMBERS, MEMBERS.password, "secret");
    };
    void check;
  });

  it("the filter finders take Record conditions, sorts and paging [api:jsvm.App.findFirstRecordByFilter] [api:jsvm.findFirstRecordByFilter.not-found] [api:jsvm.App.findRecordsByFilter] [api:jsvm.findRecordsByFilter.sort] [api:jsvm.findRecordsByFilter.limit] [api:jsvm.findRecordsByFilter.offset] [api:jsvm.findRecordsByFilter.params] [api:jsvm.findRecordsByFilter.empty-filter]", () => {
    // Type-only: never executed.
    const check = () => {
      const records = createRecords(app);
      expectTypeOf(records.findFirstByFilter(POSTS, path(POSTS.author, MEMBERS.nickname).eq("x"))).toEqualTypeOf<Post>();
      expectTypeOf(records.findByFilter(POSTS, and())).toEqualTypeOf<Post[]>();
      records.findByFilter(POSTS, anyEq(collectionRef(MEMBERS)(MEMBERS.nickname), POSTS.title), { orderBy: [POSTS.score.desc(), POSTS.id.asc()], limit: 1, offset: 2 });
      // @ts-expect-error: a condition on another collection
      records.findFirstByFilter(POSTS, MEMBERS.level.gt(1));
      // @ts-expect-error: a subquery is an SQL condition
      records.findByFilter(POSTS, exists(select(MEMBERS.id).from(MEMBERS)));
      // @ts-expect-error: a sort by another collection
      records.findByFilter(POSTS, and(), { orderBy: [MEMBERS.level.asc()] });
      // @ts-expect-error: no such option
      records.findByFilter(POSTS, and(), { sort: "-score" });
    };
    void check;
  });

  it("findByViewFile takes a file field of a view and gives a Record of no named collection [api:jsvm.App.findRecordByViewFile]", () => {
    // Type-only: never executed.
    const check = () => {
      const records = createRecords(app);
      const source = records.findByViewFile(STATS, STATS.cover, "a.png");
      expectTypeOf(source).toEqualTypeOf<JsvmWritableRecord & { readonly id: string }>();
      expectTypeOf(getField(source, POSTS.title)).toEqualTypeOf<string>();
      records.update(POSTS, source, { score: 1 });
      // @ts-expect-error: no file field
      records.findByViewFile(STATS, STATS.total, "a.png");
      // @ts-expect-error: a field of another collection
      records.findByViewFile(STATS, POSTS.cover, "a.png");
      // @ts-expect-error: no view
      records.findByViewFile(POSTS, POSTS.cover, "a.png");
    };
    void check;
  });

  it("createRecordSql is the typed record query [api:jsvm.App.recordQuery] [api:jsvm.recordQuery.one] [api:jsvm.recordQuery.all]", () => {
    // Type-only: never executed.
    const check = () => {
      const query = createRecordSql(app).from(POSTS).where(POSTS.score.gt(1));
      expectTypeOf(query.fetchFirst()).toEqualTypeOf<Post | null>();
      expectTypeOf(query.fetchOne()).toEqualTypeOf<Post>();
      expectTypeOf(query.fetch()).toEqualTypeOf<Post[]>();
      // @ts-expect-error: a condition on another collection
      query.where(MEMBERS.level.gt(1));
    };
    void check;
  });

  it("select() gives partial Records that update and delete refuse", () => {
    // Type-only: never executed.
    const check = () => {
      const records = createRecords(app);
      const partial = records.select(POSTS.id, POSTS.tags).findById(POSTS, "a", POSTS.score.gt(1));
      expectTypeOf(partial).toEqualTypeOf<PartialRecord<[typeof POSTS.id, typeof POSTS.tags]>>();
      expectTypeOf(partial.tags).toEqualTypeOf<("news" | "guide")[]>();
      expectTypeOf(records.select(POSTS.id).findByIds(POSTS, ["a"], (q) => q.limit(1))).toEqualTypeOf<{ readonly id: string }[]>();
      // @ts-expect-error: the column was not read
      void partial.title;
      // @ts-expect-error: it is read-only
      partial.id = "b";
      // @ts-expect-error: a partial record
      records.update(POSTS, partial, { score: 1 });
      // @ts-expect-error: a partial record
      records.delete(POSTS, partial);
      // @ts-expect-error: a column of another collection
      records.select(MEMBERS.id).findById(POSTS, "a");
    };
    void check;
  });

  it("accept an application's own app type, whose Record and query types stay its own", () => {
    // Type-only: never executed.
    const check = (consumer: ConsumerApp) => {
      expectTypeOf(createRecords(consumer).findById(POSTS, "a")).toEqualTypeOf<Post>();
      expectTypeOf(createRecords(consumer).count(POSTS, POSTS.score.gt(1))).toEqualTypeOf<number>();
    };
    void check;
  });
});
