// Compiles queries without a server and runs the programmatic code generator. Throws when an expectation fails.
import { InvalidIdentifierError, alias, and, collection, f, or, table } from "pb-query";
import { generateSchemaModule } from "pb-query/codegen";
import { compileFilter, compileRecordQuery, filter, path, recordQuery } from "pb-query/filter";
import { select } from "pb-query/sql";
import { COMMENTS, MEMBERS, POSTS } from "../generated/schema.js";

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(`example failed: ${message}`);
}

const published = POSTS.published.eq(true);
const keyword = POSTS.title.contains("50% off");
const record = compileRecordQuery(
  recordQuery().select(POSTS.id, POSTS.title).from(POSTS).where(and(published, keyword)).expand(POSTS.author).orderBy(POSTS.created.desc()),
);
expect(record.collection === "posts", "collection name");
expect(record.filter === "published = {:p0} && title ~ {:p1}", `record filter ${record.filter}`);
expect(record.params.p0 === true && record.params.p1 === "%50\\% off%", `record params ${JSON.stringify(record.params)}`);
expect(record.fields.includes("title") && record.expand === "author", "fields and expand");

const nested = compileFilter(or(path(COMMENTS.post, POSTS.title).eq("x"), filter`${COMMENTS.message} ~ ${"it's"}`));
expect(nested.expression.includes("post.title = {:p0}") && nested.params.p1 === "it's", `nested filter ${nested.expression}`);

const author = alias(MEMBERS, "a");
const compiled = select(POSTS.title, author.nickname)
  .from(POSTS)
  .leftJoin(author)
  .on(POSTS.author.eq(author.id))
  .where(POSTS.score.gt(3))
  .limit(10)
  .compile();
expect(compiled.sql.includes("{{posts}}") && compiled.sql.includes("[[a.nickname]]") && compiled.params.p0 === 3, compiled.sql);
expect(select(POSTS.id).from(POSTS).where(POSTS.id.in([])).compile().sql.includes("1 = 0"), "in([]) matches no rows");

const LEGACY = table("legacy_events", { id: f.text({ required: true }), kind: f.text() });
expect(select(LEGACY.kind).from(LEGACY).compile().sql.includes("{{legacy_events}}"), "manual SQL table");
const NOTES = collection("notes", "base", { id: f.text({ required: true }), body: f.text() });
expect(compileFilter(NOTES.body.eq("a")).expression === "body = {:p0}", "manual collection");

let rejected = false;
try {
  alias(MEMBERS, "bad name");
} catch (error) {
  rejected = error instanceof InvalidIdentifierError;
}
expect(rejected, "alias names are validated");

const generated = generateSchemaModule([{ id: "c1", name: "notes", type: "base", system: false, fields: [{ id: "f1", name: "id", type: "text", required: true, system: true, hidden: false, primaryKey: true }] }]);
expect(generated.ok && generated.code.includes("export const NOTES"), "programmatic codegen");
expect(!generateSchemaModule([{ name: "x", type: "unknown" }]).ok, "codegen diagnostics");
