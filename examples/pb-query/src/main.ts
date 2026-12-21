// Compiles queries without a server and runs the programmatic code generator. Throws when an expectation fails.
import { InvalidIdentifierError, alias, and, collection, collectionIdOf, desc, f, not, or, table } from "pb-query";
import { generateSchemaModule } from "pb-query/codegen";
import {
  anyEq, anyGt, anyGte, anyLike, anyLt, anyLte, anyNe, anyNotLike, changed, collectionRef, comment, compileFilter, compileRecordQuery, compileRule,
  each, eq, filter, geoDistance, gt, gte, isset, jsonPath, lat, length, like, lon, lower, lt, lte, macro, ne, notLike, path, publicRule, recordQuery, request, strftime, via,
} from "pb-query/filter";
import { select } from "pb-query/sql";
import { COMMENTS, MEMBERS, POSTS, TEAMS, USERS } from "../generated/schema.js";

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

// The comparison functions take a field, a value or another operand on either side. Literals stay literals, other values are bound.
const filters: [ReturnType<typeof compileFilter>, string][] = [
  [compileFilter(eq(POSTS.title, POSTS.body)), "title = body"],
  [compileFilter(and(ne(POSTS.contact, null), lt(POSTS.score, 5), lte(POSTS.score, 4), gt(POSTS.score, 1), gte(POSTS.score, 2))), "contact != null && score < {:p0} && score <= {:p1} && score > {:p2} && score >= {:p3}"],
  [compileFilter(and(like(POSTS.title, "a%"), notLike(POSTS.title, "%z"))), "title ~ {:p0} && title !~ {:p1}"],
  [compileFilter(anyEq(via(COMMENTS.post, COMMENTS.message), "hi")), "comments_via_post.message ?= {:p0}"],
  [compileFilter(gte(POSTS.created, macro.todayStart)), "created >= @todayStart"],
  [compileFilter(eq(lower(POSTS.title), "hello")), "title:lower = {:p0}"],
  [compileFilter(gt(length(POSTS.tags), 1)), "tags:length > {:p0}"],
  [compileFilter(anyEq(each(POSTS.tags), "news")), "tags:each ?= {:p0}"],
  [compileFilter(eq(jsonPath(POSTS.meta, "list", 0, "name"), "a")), "meta.list.0.name = {:p0}"],
  [compileFilter(lt(geoDistance(lon(POSTS.location), lat(POSTS.location), 127, 37.5), 10)), "geoDistance(location.lon, location.lat, {:p0}, {:p1}) < {:p2}"],
  [compileFilter(eq(strftime("%Y", POSTS.created), "2026")), "strftime({:p0}, created) = {:p1}"],
  [compileFilter(anyEq(collectionRef(TEAMS)(TEAMS.title), POSTS.title)), "@collection.teams.title ?= title"],
];
for (const [{ expression }, text] of filters) expect(expression === text, `${expression} is not ${text}`);

const messages = via(COMMENTS.post, COMMENTS.message);
const editorLevel = path(POSTS.editors, MEMBERS.level);
const anyOf = [anyNe(messages, "a"), anyLike(messages, "a"), anyNotLike(messages, "a"), anyLt(editorLevel, 1), anyLte(editorLevel, 1), anyGt(editorLevel, 1), anyGte(editorLevel, 1)];
expect(anyOf.map((condition) => / (\?\S+) /.exec(compileFilter(condition).expression)?.[1]).join(" ") === "?!= ?~ ?!~ ?< ?<= ?> ?>=", "any-of operators");
expect(compileFilter(comment(published, "only public posts")).expression.startsWith("// only public posts\n"), "comment");
expect(compileFilter(not(eq(POSTS.title, "a"))).expression === "title != {:p0}", "not");
expect(compileRecordQuery(recordQuery().from(POSTS).orderBy(desc(jsonPath(POSTS.meta, "rank")))).sort === "-meta.rank", "sort by a JSON key");

// compileRule() gives the text to store in a collection. null locks the rule, publicRule opens it, and nothing is saved.
expect(compileRule(POSTS, "view", publicRule) === "" && compileRule(POSTS, "delete", null) === null, "public and locked rules");
const ownDraft = and(eq(POSTS.author, request.auth.id), ne(request.auth(USERS)(USERS.name), ""), isset(request.body(POSTS.title)), not(changed(request.body(POSTS.author))));
const updateRule: string = compileRule(POSTS, "update", ownDraft);
expect(updateRule.startsWith("author = @request.auth.id && @request.auth.name != ") && updateRule.includes("@request.body.title:isset"), updateRule);

// The ID of the schema snapshot this module was generated from. Another environment can have other IDs.
expect(collectionIdOf(POSTS) === "pbc_1125843985", "collection ID");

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
