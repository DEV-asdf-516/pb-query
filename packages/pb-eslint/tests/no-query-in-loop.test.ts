import rule from "../src/rules/no-query-in-loop.js";
import { asRule, jsvmTester } from "./rule-tester.js";

const sdk = 'import PocketBase from "pocketbase"; const pb = new PocketBase();';

jsvmTester.run("no-query-in-loop", asRule(rule), {
  valid: [
    // save() in a loop is not reported by default.
    "for (const record of records) { $app.save(record); }",
    `${sdk} for (const item of items) { await pb.collection("posts").create(item); }`,
    // The iterable and init clauses run once.
    "for (const r of $app.findRecordsByFilter(POSTS, \"id != ''\")) { r.set(\"n\", 1); }",
    "for (let rows = $app.findAllRecords(POSTS), i = 0; i < 3; i++) { use(rows); }",
    // A function declared in a loop body is not called per iteration by the loop itself.
    "for (const id of ids) { handlers.push(() => $app.findRecordById(POSTS, id)); }",
    // Unrelated receivers with the same method names, and SQL functions.
    "for (const id of ids) { repo.getOne(id); client.findRecordById(POSTS, id); }",
    "items.map((i) => other.collection(POSTS).getOne(i));",
    '$app.db().select("lower(title)", "count(*)").from(POSTS).all(rows);',
    // Building a query is not running it.
    'const qs = ids.map((id) => $app.db().select("id").from(POSTS).where($dbx.hashExp({ id })));',
    "for (const id of ids) { queries.push($app.recordQuery(POSTS).where($dbx.hashExp({ id }))); }",
    // dbx writes are only reported with includeWrites.
    'for (const id of ids) { $app.db().delete(POSTS, $dbx.hashExp({ id })).execute(); }',
  ],
  invalid: [
    { code: "for (const id of ids) { $app.findRecordById(POSTS, id); }", errors: [{ messageId: "queryInLoop", data: { method: "findRecordById" } }] },
    { code: `${sdk} await Promise.all(ids.map((id) => pb.collection(POSTS).getOne(id)));`, errors: [{ messageId: "queryInLoop" }] },
    { code: 'while (more) { const rows = $app.db().select("id").from(POSTS).all(r); }', errors: [{ messageId: "queryInLoop", data: { method: "all" } }] },
    { code: 'ids.forEach(function (id) { $app.db().newQuery("SELECT 1").all(rows); });', errors: [{ messageId: "queryInLoop", data: { method: "all" } }] },
    {
      // A builder bound before the loop and executed in it still queries per iteration.
      code: 'const q = $app.db().select("id").from(POSTS); for (const id of ids) { q.one(row); }',
      errors: [{ messageId: "queryInLoop", data: { method: "one" } }],
    },
    {
      code: 'routerAdd("GET", "/x", (e) => { for (let i = 0; i < 3; i++) { e.app.recordQuery(POSTS).all(rows); } });',
      errors: [{ messageId: "queryInLoop", data: { method: "all" } }],
    },
    {
      // recordQuery() returns a select builder; running it per iteration is the N+1.
      code: "const q = $app.recordQuery(POSTS); for (const id of ids) { q.all(rows); }",
      errors: [{ messageId: "queryInLoop", data: { method: "all" } }],
    },
    {
      code: "for (const id of ids) { $app.recordQuery(POSTS).where($dbx.hashExp({ id })).rows(); }",
      errors: [{ messageId: "queryInLoop", data: { method: "rows" } }],
    },
    {
      code: 'ids.forEach((id) => { $app.db().select("id").from(POSTS).where($dbx.hashExp({ id })).model(id, post); });',
      errors: [{ messageId: "queryInLoop", data: { method: "model" } }],
    },
    {
      code: `${sdk} do { await pb.collection(POSTS).getFullList(); } while (again);`,
      errors: [{ messageId: "queryInLoop", data: { method: "getFullList" } }],
    },
    {
      code: `for (const record of records) { $app.save(record); } ${sdk} items.forEach((item) => pb.collection(POSTS).create(item));`,
      options: [{ includeWrites: true }],
      errors: [{ messageId: "writeInLoop", data: { method: "save" } }, { messageId: "writeInLoop", data: { method: "create" } }],
    },
    {
      code: 'for (const id of ids) { $app.db().delete(POSTS, $dbx.hashExp({ id })).execute(); }',
      options: [{ includeWrites: true }],
      errors: [{ messageId: "writeInLoop", data: { method: "execute" } }],
    },
  ],
});

const loop = (body: string) => `for (const id of ids) { ${body} }`;
const jsvm = 'import { createAuthRecords, createCollections, createRecords, createUnsafeRecords } from "pb-query/jsvm"; const records = createRecords($app);\n';
const remote = 'import { createAuth, createBatch, createCollections, createFiles, createRealtime, createRecords } from "pb-query/sdk";\n';
const writes = [{ includeWrites: true }];
const reads = (method: string, column: number) => ({ messageId: "queryInLoop", data: { method }, line: 2, column });

jsvmTester.run("no-query-in-loop (pb-query entries)", asRule(rule), {
  valid: [
    // Building a query, a batch, a Record or a URL runs nothing.
    jsvm + loop("queries.push(records.from(POSTS).expand(POSTS.author, { select: [USERS.name] }).where(POSTS.id.eq(id)));"),
    { code: jsvm + loop("const post = records.build(POSTS, { id }); records.load(POSTS, post, data); createUnsafeRecords($app).setRaw(POSTS, post, POSTS.title, id);"), options: writes },
    { code: `${remote}let batch = createBatch(pb); ${loop("batch = batch.create(POSTS, { id }).update(POSTS, id, data).upsert(POSTS, { id }).delete(POSTS, id);")} await batch.send();`, options: writes },
    { code: remote + loop("urls.push(createFiles(pb).url(POSTS, id, POSTS.cover, name));"), options: writes },
    // Writes are reported with includeWrites only.
    jsvm + loop("records.save(POSTS, post); createUnsafeRecords($app).saveNoValidate(POSTS, post); createAuthRecords($app).deleteAllOTPsByRecord(USERS, user);"),
    remote + loop("createAuth(pb).requestVerification(USERS, id); createRecords(pb).deleteWithResult(POSTS, id); createRealtime(pb).unsubscribe(POSTS, id);"),
    // A let that can hold something else than a batch is not followed.
    `${remote}let batch = createBatch(pb); batch = other; ${loop("batch.send();")}`,
    `${remote}let batch = retry ? createBatch(pb) : other; ${loop("batch.send();")}`,
    // The iterable runs once.
    `${jsvm}for (const post of records.findByFilter(POSTS, condition, { limit: 10 })) { use(post); }`,
  ],
  invalid: [
    ...[
      "findById(POSTS, id)",
      "findByIds(POSTS, [id])",
      "findAll(POSTS, POSTS.id.eq(id))",
      "findFirstByData(POSTS, POSTS.slug, id)",
      "findFirstByFilter(POSTS, condition)",
      "findByFilter(POSTS, condition)",
      "count(POSTS)",
      "findByViewFile(STATS, STATS.cover, id)",
      "findByEmail(USERS, id)",
      "findByToken(USERS, id)",
      "canAccess(post, info, rule)",
      "expand(POSTS, post, [POSTS.author])",
    ].map((call) => ({ code: jsvm + loop(`records.${call};`), errors: [reads(call.slice(0, call.indexOf("(")), 25)] })),
    { code: jsvm + loop("records.select(POSTS.id).findById(POSTS, id);"), errors: [reads("findById", 25)] },
    { code: `${jsvm}ids.map((id) => createAuthRecords($app).findMFAById(id));`, errors: [reads("findMFAById", 17)] },
    { code: jsvm + loop("createCollections($app).rules(POSTS); createCollections($app).get(POSTS);"), errors: [reads("rules", 25), reads("get", 63)] },
    {
      code: jsvm + loop("records.save(POSTS, post); createUnsafeRecords($app).saveNoValidate(POSTS, post); createUnsafeRecords($app).truncate(POSTS); createAuthRecords($app).deleteExpiredOTPs();"),
      options: writes,
      errors: ["save", "saveNoValidate", "truncate", "deleteExpiredOTPs"].map((method) => ({ messageId: "writeInLoop", data: { method } })),
    },
    { code: remote + loop("createRecords(pb).from(POSTS).getFirstListItem(); createAuth(pb).listExternalAuths(USERS, id); createFiles(pb).token();"), errors: [{ messageId: "queryInLoop", data: { method: "getFirstListItem" } }, { messageId: "queryInLoop", data: { method: "listExternalAuths" } }, { messageId: "queryInLoop", data: { method: "token" } }] },
    { code: remote + loop("createRealtime(pb).subscribe(POSTS, id, callback);"), errors: [reads("subscribe", 25)] },
    { code: remote + loop("createCollections(pb).rules(POSTS); createCollections(pb).fetchPage(id, 20);"), errors: [reads("rules", 25), reads("fetchPage", 61)] },
    {
      code: remote + loop("createAuth(pb).authRefresh(USERS); createRecords(pb).deleteWithResult(POSTS, id); createRealtime(pb).unsubscribe(POSTS, id);"),
      options: writes,
      errors: ["authRefresh", "deleteWithResult", "unsubscribe"].map((method) => ({ messageId: "writeInLoop", data: { method } })),
    },
    // send() is reported without includeWrites, also on a batch that is filled through a let binding.
    { code: remote + loop("createBatch(pb).create(POSTS, { id }).send();"), errors: [{ messageId: "sendInLoop", line: 2, column: 25 }] },
    { code: `${remote}for (const part of parts) { let batch = createBatch(pb); for (const id of part) batch = batch.delete(POSTS, id); await batch.send(); }`, errors: [{ messageId: "sendInLoop" }] },
    { code: `${remote}let batch = createBatch(pb); ${loop("batch = batch.create(POSTS, { id }); if (full) { await batch.send(); batch = createBatch(pb); }")}`, errors: [{ messageId: "sendInLoop" }] },
  ],
});
