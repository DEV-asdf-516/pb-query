import { describe, expect, expectTypeOf, it } from "vitest";
import { collection, f } from "../src/index.js";
import { compileRecordQuery, recordQuery, via } from "../src/filter.js";
import { createRecords, type JsvmField, type JsvmRecord, type JsvmRecordsApp } from "../src/jsvm.js";
import { createRecords as createSdkRecords, type SdkClient } from "../src/sdk.js";

const AUTHORS = collection("authors", "base", { id: f.text({ required: true }), name: f.text({ required: true }) });
const BOOKS = collection("books", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  author: f.relation<{ id: string; name: string }, "authors">("authors"),
});
const PROFILES = collection("profiles", "base", {
  id: f.text({ required: true }),
  bio: f.text(),
  author: f.relation<{ id: string; name: string }, "authors", { readonly unique: true }>("authors", { unique: true }),
});

describe("via(relation) back-relation expand", () => {
  it("compiles <collection>_via_<field> as expand and fields, keeping the two-argument filter path", () => {
    const query = recordQuery().from(AUTHORS).expand(via(BOOKS.author), { select: [BOOKS.title] }).expand(via(PROFILES.author));
    expect(compileRecordQuery(query)).toMatchObject({
      collection: "authors",
      expand: "books_via_author,profiles_via_author",
      fields: "*,expand.books_via_author.title,expand.profiles_via_author",
    });
    expect(query.node.expand.map((e) => e.backRelationMulti)).toEqual([true, false]);
    expect(compileRecordQuery(recordQuery().from(AUTHORS).where(via(BOOKS.author, BOOKS.title).any().eq("x")))).toMatchObject({
      filter: "books_via_author.title ?= {:p0}",
    });
    expect(PROFILES.author.node.spec.relation).toEqual({ target: "authors", cardinality: "single", unique: true });
    expect(BOOKS.author.node.spec.relation).toEqual({ target: "authors", cardinality: "single" });
  });

  it("types the key as an optional array, or an optional record for a unique relation", () => {
    // Type-only: never executed.
    const check = async (pb: SdkClient) => {
      const author = await createSdkRecords(pb)
        .select(AUTHORS.id)
        .from(AUTHORS)
        .expand(via(BOOKS.author), { select: [BOOKS.title] })
        .expand(via(PROFILES.author), { select: [PROFILES.bio] })
        .fetchOne();
      expectTypeOf(author).toEqualTypeOf<{
        id: string;
        expand?: { books_via_author?: { title: string }[]; profiles_via_author?: { bio: string } };
      }>();
      const full = await createSdkRecords(pb).select(AUTHORS.id).from(AUTHORS).expand(via(BOOKS.author)).expand(via(PROFILES.author)).fetchOne();
      expectTypeOf(full).toEqualTypeOf<{
        id: string;
        expand?: {
          books_via_author?: { collectionId: string; collectionName: string; id: string; title: string; author: string }[];
          profiles_via_author?: { collectionId: string; collectionName: string; id: string; bio: string; author: string };
        };
      }>();
      // @ts-expect-error a back-relation expands on the relation's target collection only
      recordQuery().from(BOOKS).expand(via(BOOKS.author));
      // @ts-expect-error the selected fields belong to the source collection
      recordQuery().from(AUTHORS).expand(via(BOOKS.author), { select: [AUTHORS.name] });
      // @ts-expect-error a back-relation handle is not a filter field
      via(BOOKS.author).eq("x");
    };
    void check;
  });

  it("converts JSVM back-relation expands to an array, a single record, or no key", () => {
    const field = (name: string, type: string): JsvmField => ({ getName: () => name, type: () => type, getHidden: () => false, isMultiple: () => false });
    const record = (name: string, fields: JsvmField[], values: Record<string, unknown>, expanded: Record<string, JsvmRecord[]> = {}): JsvmRecord => ({
      collection: () => ({ id: name, name, fields: Object.assign([...fields], { getByName: (n: string) => fields.find((f) => f.getName() === n) }) }),
      get: (n) => values[n],
      getString: (n) => String(values[n] ?? ""),
      getFloat: () => 0,
      getBool: () => false,
      getStringSlice: () => [],
      expandedOne: (n) => expanded[n]?.[0],
      expandedAll: (n) => expanded[n] ?? [],
    });
    const book = record("books", [field("id", "text"), field("title", "text")], { id: "b1", title: "T" });
    const profile = record("profiles", [field("id", "text"), field("bio", "text")], { id: "p1", bio: "B" });
    const withAll = record("authors", [field("id", "text")], { id: "a1" }, { books_via_author: [book], profiles_via_author: [profile] });
    const empty = record("authors", [field("id", "text")], { id: "a2" });
    const app = {
      findRecordsByFilter: () => [withAll, empty],
      expandRecords: () => undefined,
    } as unknown as JsvmRecordsApp;
    const rows = createRecords(app)
      .select(AUTHORS.id)
      .from(AUTHORS)
      .expand(via(BOOKS.author), { select: [BOOKS.title] })
      .expand(via(PROFILES.author), { select: [PROFILES.bio] })
      .fetchAll();
    expect(rows).toEqual([
      { id: "a1", expand: { books_via_author: [{ title: "T" }], profiles_via_author: { bio: "B" } } },
      { id: "a2", expand: {} },
    ]);
  });
});
