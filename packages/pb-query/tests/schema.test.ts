import { describe, expect, it } from "vitest";
import { InvalidIdentifierError, META, alias, collection, f } from "../src/index.js";
import { DAILY_TOTALS, MEMBERS, POSTS } from "./schema-fixture.js";

describe("schema declarations", () => {
  it("freezes collections and keeps metadata under a symbol key only", () => {
    expect(Object.isFrozen(POSTS)).toBe(true);
    expect(Object.keys(POSTS)).toEqual([
      "id", "title", "body", "score", "published", "publish_at", "created", "status",
      "tags", "author", "editors", "cover", "attachments", "meta", "location",
    ]);
    expect(Object.values(POSTS).every((value) => typeof value === "object")).toBe(true);
    expect(POSTS[META]).toMatchObject({ name: "posts", alias: "posts", kind: "base", recordApi: true, id: undefined, system: false });
    expect(DAILY_TOTALS[META]).toMatchObject({ name: "daily_totals", kind: "table", recordApi: false });
  });

  it("lets field names that look like library members stay plain fields", () => {
    const odd = collection("odd", "base", { node: f.text(), and: f.number(), alias: f.bool() });
    expect(odd.node.node).toMatchObject({ name: "node", table: "odd" });
    expect(odd.and.node.spec.kind).toBe("number");
  });

  it("records Record API and SQL storage metadata separately", () => {
    expect(POSTS.title.node.spec).toMatchObject({ kind: "text", valueType: "string", sqlType: "TEXT", required: true, notNull: true, multi: false });
    expect(POSTS.body.node.spec).toMatchObject({ required: false, notNull: true });
    expect(POSTS.tags.node.spec).toMatchObject({ valueType: "string[]", sqlType: "JSON", multi: true, values: ["news", "guide"] });
    expect(POSTS.author.node.spec.relation).toEqual({ target: "members", cardinality: "single" });
    expect(POSTS.editors.node.spec).toMatchObject({ valueType: "string[]", relation: { target: "members", cardinality: "multiple" } });
    expect(POSTS.meta.node.spec).toMatchObject({ sqlType: "JSON", notNull: false });
    expect(MEMBERS.email.node.spec.hidden).toBe(true);
    expect(Object.isFrozen(POSTS.title)).toBe(true);
    expect(Object.isFrozen(POSTS.title.node.spec)).toBe(true);
  });

  it("offers operators per the field-kind matrix at runtime", () => {
    expect(Object.keys(POSTS.published).sort()).toEqual(["asc", "as", "desc", "eq", "isNotNull", "isNull", "ne", "node"].sort());
    expect("contains" in POSTS.score).toBe(false);
    expect("isEmpty" in POSTS.score).toBe(false);
    expect("eq" in POSTS.tags).toBe(false);
    expect(Object.keys(POSTS.meta)).toEqual(["node", "as"]);
    expect(Object.keys(MEMBERS.password)).toEqual(["node"]);
  });

  it("aliases a table into a new object bound to the alias", () => {
    const author = alias(MEMBERS, "author");
    expect(author[META]).toMatchObject({ name: "members", alias: "author", kind: "auth" });
    expect(alias(collection("notes", "base", {}, { id: "pbc_notes", system: true }), "n")[META]).toMatchObject({ name: "notes", alias: "n", id: "pbc_notes", system: true });
    expect(author.nickname.node).toMatchObject({ table: "members", alias: "author", name: "nickname" });
    expect(MEMBERS.nickname.node.alias).toBe("members");
  });

  it("rejects invalid identifiers when declared", () => {
    expect(() => alias(MEMBERS, "a b")).toThrow(InvalidIdentifierError);
    expect(() => alias(MEMBERS, "1st")).toThrow(InvalidIdentifierError);
    expect(() => POSTS.title.as("x]] OR 1")).toThrow(InvalidIdentifierError);
    expect(() => collection("bad}}", "base", {})).toThrow(InvalidIdentifierError);
    expect(() => collection("ok", "base", { "a-b": f.text() })).toThrow(InvalidIdentifierError);
    expect(POSTS.title.as("headline").node).toMatchObject({ kind: "alias", alias: "headline", expr: { name: "title" } });
  });
});
