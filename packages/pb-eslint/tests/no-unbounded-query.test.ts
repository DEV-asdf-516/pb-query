import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import rule from "../src/rules/no-unbounded-query.js";
import { asRule, jsvmTester } from "./rule-tester.js";

const sdk = 'import PocketBase from "pocketbase"; const pb = new PocketBase();';

jsvmTester.run("no-unbounded-query", asRule(rule), {
  valid: [
    `${sdk} pb.collection(POSTS).getFullList({ filter: pb.filter("author = {:a}", { a }) });`,
    `${sdk} pb.collection(POSTS).getFullList(200, { filter: "published = true" });`,
    `${sdk} pb.collection(POSTS).getFullList({ "filter": "published = true" });`,
    // Options that cannot be read statically are not judged.
    `${sdk} pb.collection(POSTS).getFullList(options); pb.collection(POSTS).getFullList({ ...options });`,
    '$app.findRecordsByFilter(POSTS, "published = true", "-created", 50, 0);',
    '$app.db().select("id", "lower(title)").from(POSTS).limit(20).all(rows);',
    'const q = $app.db().select("id").from(POSTS); q.limit(10); q.all(rows);',
    // The last limit() before the execution decides.
    'const q = $app.db().select("id").from(POSTS); q.limit(-1); q.limit(10); q.all(rows);',
    'const q = $app.db().select("id").from(POSTS); const alias = q; q.limit(-1); alias.limit(10); q.all(rows);',
    '$app.db().select("id").from(POSTS).limit(50).rows();',
    // recordQuery() chains are not checked.
    '$app.recordQuery(POSTS).select("id").all(rows);',
    '$app.db().select("id").from(POSTS).one(row);',
    '$app.db().newQuery("SELECT id FROM posts").all(rows);',
    // Unrelated receivers with the same method names.
    "client.getFullList(); other.select('id').all(); repo.findRecordsByFilter(POSTS, '', '', 0);",
  ],
  invalid: [
    { code: `${sdk} pb.collection(POSTS).getFullList();`, errors: [{ messageId: "fullListWithoutFilter" }] },
    { code: `${sdk} pb.collection(POSTS).getFullList({ sort: "-created" });`, errors: [{ messageId: "fullListWithoutFilter" }] },
    { code: '$app.findRecordsByFilter(POSTS, "published = true", "-created", 0, 0);', errors: [{ messageId: "zeroLimit" }] },
    { code: '$app.findRecordsByFilter(POSTS, "published = true", "-created", -1, 0);', errors: [{ messageId: "zeroLimit" }] },
    // A negative limit means no limit in dbx.
    { code: '$app.db().select("id").from(POSTS).limit(-1).all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    { code: 'const q = $app.db().select("id").from(POSTS); q.limit(-1); q.all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    // dbx limit() overwrites the previous value, so a later limit(-1) removes an earlier bound.
    { code: 'const q = $app.db().select("id").from(POSTS); q.limit(10); q.limit(-1); q.all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    { code: '$app.db().select("id").from(POSTS).limit(10).limit(-1).all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    { code: 'const q = $app.db().select("id").from(POSTS).limit(10); q.limit(-1); q.all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    {
      code: 'const q = $app.db().select("id").from(POSTS); const r = q.limit(10); q.limit(-1); r.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const q = $app.db().select("id").from(POSTS); const alias = q; q.limit(10); alias.limit(-1); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const q = $app.db().select("id").from(POSTS); const a = q; const b = q; q.limit(10); b.limit(-1); a.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const q = $app.db().select("id").from(POSTS); const r = q.where($dbx.exp("1 = 1")); q.limit(10); r.limit(-1); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const q = $app.db().select("id").from(POSTS); q.limit(10); q.orderBy("id").limit(-1); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const q = $app.db().select("id").from(POSTS); const r = q?.orderBy("id"); q.limit(10); r?.limit(-1); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    { code: '$app.db().select("id").from(POSTS).orderBy("created DESC").all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    { code: '$app.db().select("id").from(POSTS).rows();', errors: [{ messageId: "selectWithoutLimit", data: { method: "rows" } }] },
    { code: 'const q = $app.db().select("id").from(POSTS); q.limit(10); q.limit(-1); q.rows();', errors: [{ messageId: "selectWithoutLimit", data: { method: "rows" } }] },
    {
      // limit() after the execution does not bound the earlier all().
      code: 'const q = $app.db().select("id").from(POSTS); q.all(rows); q.limit(10);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      // limit() on an unrelated builder does not bound this one.
      code: 'const q = $app.db().select("id").from(POSTS); const other = $app.db().select("id").from(MEMBERS); other.limit(10); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'const db = $app.db(); const q = db.select("id").from(POSTS); const other = db.select("id").from(MEMBERS); other.limit(10); q.all(rows);',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
    {
      code: 'routerAdd("GET", "/x", (e) => { const q = e.app.db().select("id").from(POSTS); const r = q.where($dbx.exp("1 = 1")); r.all(rows); });',
      errors: [{ messageId: "selectWithoutLimit" }],
    },
  ],
});

// Goal 9.1 and 9.2: the bound of the final result decides.
const pbq =
  'import { createContext, createDbx, createRecordSql, createRecords } from "pb-query/jsvm"; import { createRecords as sdkRecords } from "pb-query/sdk"; ' +
  "const db = createDbx($app); const a = db.select(POSTS.id).from(POSTS); const b = db.select(DRAFTS.id).from(DRAFTS); ";
const selectError = [{ messageId: "pbQuerySelectWithoutLimit" }];
const records = (method: string) => [{ messageId: "recordsWithoutLimit", data: { method } }];
const invalidLimit = (value: string) => ({ messageId: "invalidLimit", data: { value } });

jsvmTester.run("no-unbounded-query (final bounds)", asRule(rule), {
  valid: [
    // A limit on the compound bounds the final result, also when every member is bounded.
    `${pbq}a.unionAll(b).limit(5).fetch();`,
    `${pbq}a.limit(5).unionAll(b.limit(5)).fetch(); a.limit(5).union(b.limit(2)).intersect(b.limit(1)).fetch();`,
    `${pbq}const both = a.limit(5).unionAll(b.limit(5)); both.fetch();`,
    // limit(0) is SQL LIMIT 0; the last limit() decides, a dynamic count is taken as a bound.
    `${pbq}a.limit(0).fetch(); a.limit(10).limit(5).fetch(); a.limit(count).fetch();`,
    // An SQL expression limit that is a known non-negative constant is a proven bound, also behind an alias or namespace.
    `${pbq}import { value } from "pb-query/sql"; a.limit(value(5)).fetch(); const n = value(10); a.limit(n).fetch();`,
    `${pbq}import * as q from "pb-query/sql"; a.limit(q.value(5)).fetch();`,
    `${pbq}import { value } from "pb-query/sql"; const n = value(10); const m = n; const k = m; a.limit(k).fetch();`,
    `${pbq}import { value as v } from "pb-query/sql"; const n = v(0); const m = n; a.limit(m).fetch();`,
    `${pbq}import * as q from "pb-query/sql"; const n = q.value(3); const m = n; const k = m; a.limit(k).fetch();`,
    `${pbq}import * as q from "pb-query/sql"; const alias = q; a.limit(alias.value(5)).fetch(); const a2 = alias; const a3 = a2; const ok = a3.value(0); const ok2 = ok; a.limit(ok2).fetch();`,
    `${pbq}import * as q from "pb-query/sql"; const { value: v } = q; a.limit(v(3)).fetch(); const { value } = q; const n = value(2); a.limit(n).fetch();`,
    `${pbq}const n = 5; const m = n; const k = m; a.limit(k).fetch(); const dyn = size(); const alias = dyn; a.limit(alias).fetch();`,
    // fetchFirst() and fetchOne() ask for at most one and two rows.
    `${pbq}a.fetchFirst(); a.fetchOne(); a.unionAll(b).fetchFirst();`,
    // Bounded record reads.
    `${pbq}createRecordSql($app, $dbx).from(POSTS).limit(20).offset(40).fetch(); createRecordSql($app, $dbx).from(POSTS).fetchFirst(); createRecordSql($app, $dbx).from(POSTS).limit(0).fetch();`,
    `${pbq}createRecords($app).from(POSTS).fetchPage(1, 20); sdkRecords(pb).from(POSTS).fetchPage(2, perPage); createContext($app).records.from(POSTS).fetchFirst();`,
    // A builder chosen by a condition is not followed (its provenance is lost), so it is not judged.
    `${pbq}const q = retry ? a.limit(5) : a; q.fetch();`,
    // Not pb-query: same-named methods.
    "repo.from(POSTS).fetchAll(); repo.fetchPage(1, 0); repo.limit(-1).fetch();",
    // Native dbx: the last limit() sure to run before the execution, through aliases.
    'const q = $app.db().select("id").from(POSTS); const alias = q; alias.limit(10); if (x) { q.limit(5); } q.all(rows);',
  ],
  invalid: [
    // Only the first member is bounded.
    { code: `${pbq}a.limit(5).unionAll(b).fetch();`, errors: selectError },
    { code: `${pbq}a.unionAll(b.limit(5)).fetch();`, errors: selectError },
    { code: `${pbq}const first = a.limit(5); first.union(b).fetch();`, errors: selectError },
    // A discarded limit() leaves the builder unbounded.
    { code: `${pbq}a.limit(5); a.fetch();`, errors: selectError },
    // A filter is not a bound.
    { code: `${pbq}a.where(POSTS.author.eq(userId)).fetch();`, errors: selectError },
    // An offset-only builder.
    { code: `${pbq}a.offset(20).fetch();`, errors: selectError },
    // A limit given as an SQL expression may be negative, which SQLite reads as no limit: it is no proven bound.
    { code: `${pbq}import { value } from "pb-query/sql"; a.limit(value(-1)).fetch();`, errors: selectError },
    { code: `${pbq}import { value } from "pb-query/sql"; const n = value(-1); a.limit(n).fetch();`, errors: selectError },
    // The whole const chain is followed: aliases of aliases, renamed and namespace imports.
    { code: `${pbq}import { value } from "pb-query/sql"; const n = value(-1); const m = n; a.limit(m).fetch();`, errors: selectError },
    { code: `${pbq}import { value } from "pb-query/sql"; const n = value(-1); const m = n; const k = m; a.limit(k).fetch();`, errors: selectError },
    { code: `${pbq}import { value as v } from "pb-query/sql"; const n = v(-1); const m = n; a.limit(m).fetch();`, errors: selectError },
    { code: `${pbq}import * as q from "pb-query/sql"; const n = q.value(-1); const m = n; const k = m; a.limit(k).fetch();`, errors: selectError },
    { code: `${pbq}import { value } from "pb-query/sql"; const n = value(count); const m = n; a.limit(m).fetch();`, errors: selectError },
    { code: `${pbq}import { value } from "pb-query/sql"; const make = value; a.limit(make(-1)).fetch();`, errors: selectError },
    { code: `${pbq}import { value as v } from "pb-query/sql"; a.limit(v(count)).fetch();`, errors: selectError },
    { code: `${pbq}import * as q from "pb-query/sql"; a.limit(q.value(-1)).fetch();`, errors: selectError },
    { code: `${pbq}import { add } from "pb-query/sql"; a.limit(add(1, 1)).fetch();`, errors: selectError },
    // A namespace reached through const aliases (depth 1 to 3) or destructured from it is still the pb-query builder.
    { code: `${pbq}import * as q from "pb-query/sql"; const alias = q; const bound = alias.value(-1); a.limit(bound).fetch();`, errors: selectError },
    { code: `${pbq}import * as q from "pb-query/sql"; const alias = q; const negative = alias.value(-1); const bound = negative; a.limit(bound).fetch();`, errors: selectError },
    { code: `${pbq}import * as q from "pb-query/sql"; const a1 = q; const a2 = a1; const a3 = a2; a.limit(a3.value(-1)).fetch();`, errors: selectError },
    { code: `${pbq}import * as q from "pb-query/sql"; const alias = q; a.limit(alias.value(count)).fetch();`, errors: selectError },
    { code: `${pbq}import * as q from "pb-query/sql"; const { value } = q; a.limit(value(-1)).fetch();`, errors: selectError },
    { code: `${pbq}import * as q from "pb-query/sql"; const alias = q; const { value: v } = alias; const n = v(-1); a.limit(n).fetch();`, errors: selectError },
    // A negative literal is an invalid argument, reported once on the limit() call.
    { code: `${pbq}a.limit(-1).fetch();`, errors: [invalidLimit("-1")] },
    { code: `${pbq}a.unionAll(b).limit(-5).fetch();`, errors: [invalidLimit("-5")] },
    { code: `${pbq}createRecordSql($app, $dbx).from(POSTS).limit(-1).fetchFirst();`, errors: [invalidLimit("-1")] },
    // Record adapters: fetchAll(), a page size of 0 or less, and createRecordSql fetch() without a limit.
    { code: `${pbq}createRecords($app).from(POSTS).fetchAll();`, errors: records("fetchAll") },
    { code: `${pbq}createContext($app).records.from(POSTS).where(POSTS.author.eq(id)).fetchPage(1, 0);`, errors: records("fetchPage") },
    { code: `${pbq}createRecords($app).from(POSTS).fetchPage(1, -1);`, errors: records("fetchPage") },
    { code: `${pbq}sdkRecords(pb).from(POSTS).fetchAll(); sdkRecords(pb).from(POSTS).fetchPage(1, 0);`, errors: [...records("fetchAll"), ...records("fetchPage")] },
    { code: `${pbq}createRecordSql($app, $dbx).from(POSTS).where(POSTS.author.eq(id)).fetch();`, errors: records("fetch") },
    { code: `${pbq}createRecordSql($app, $dbx).from(POSTS).offset(20).fetch();`, errors: records("fetch") },
    { code: `${pbq}const posts = createRecordSql($app, $dbx).from(POSTS); posts.limit(5); posts.fetch();`, errors: records("fetch") },
    // Native dbx: a conditional limit() does not bound, and a later conditional limit(-1) may undo a bound.
    { code: 'const q = $app.db().select("id").from(POSTS); if (x) { q.limit(10); } q.all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    { code: 'const q = $app.db().select("id").from(POSTS); q.limit(10); flag && q.limit(-1); q.all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
    { code: 'const q = $app.db().select("id").from(POSTS); q.offset(20); q.all(rows);', errors: [{ messageId: "selectWithoutLimit" }] },
  ],
});

describe("no-unbounded-query line-level exception", () => {
  it("a disable comment with a reason suppresses only its line", () => {
    const code = [
      'import { createRecords } from "pb-query/jsvm";',
      "const posts = createRecords($app).from(POSTS);",
      "// eslint-disable-next-line pb/no-unbounded-query -- nightly export reads every post",
      "posts.fetchAll();",
      "posts.fetchAll();",
    ].join("\n");
    const messages = new Linter().verify(code, [
      {
        files: ["**/*.js"],
        languageOptions: { sourceType: "module" },
        linterOptions: { reportUnusedDisableDirectives: "error" },
        plugins: { pb: { rules: { "no-unbounded-query": asRule(rule) } } },
        rules: { "pb/no-unbounded-query": "error" },
      },
    ]);
    expect(messages.map((message) => [message.messageId, message.line])).toEqual([["recordsWithoutLimit", 5]]);
  });
});
