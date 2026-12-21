# Porting from native PocketBase calls

Each table shows a native call and its pb-query form. The pb-query form makes the same native call, so results, order, errors, hooks and API rules
stay PocketBase's. Where something differs, the text below the table says so. Checked with PocketBase 0.40.6 and the JavaScript SDK
0.29.0.

`POSTS`, `COMMENTS`, `MEMBERS`, `TEAMS` and `USERS` come from a module that `pb-query generate` wrote from `pb_schema.json`. Port one call at a time:
native and pb-query calls work side by side on the same client, app and Record.

## Filters

| Native filter | pb-query |
| --- | --- |
| `published = true && title ~ {:t}` | `and(POSTS.published.eq(true), POSTS.title.contains(t))` |
| `title ~ "a%"` | `like(POSTS.title, "a%")` or `POSTS.title.startsWith("a")` |
| `title = body` | `eq(POSTS.title, POSTS.body)` |
| `contact != null` | `ne(POSTS.contact, null)` |
| `author.nickname = {:n}` | `path(POSTS.author, MEMBERS.nickname).eq(n)` |
| `comments_via_post.message ?= {:m}` | `anyEq(via(COMMENTS.post, COMMENTS.message), m)` |
| `tags:length > 1`, `tags:each ?= "news"` | `gt(length(POSTS.tags), 1)`, `anyEq(each(POSTS.tags), "news")` |
| `title:lower = "a"` | `eq(lower(POSTS.title), "a")` |
| `meta.list.0.name = "a"` | `eq(jsonPath(POSTS.meta, "list", 0, "name"), "a")` |
| `created >= @todayStart` | `gte(POSTS.created, macro.todayStart)` |
| `geoDistance(location.lon, location.lat, 127, 37.5) < 10` | `lt(geoDistance(lon(POSTS.location), lat(POSTS.location), 127, 37.5), 10)` |
| `@collection.teams.title ?= title` | `anyEq(collectionRef(TEAMS)(TEAMS.title), POSTS.title)`, for SDK queries inside `superuserFilter()` |
| `@request.auth.id = author` (rule) | `eq(request.auth.id, POSTS.author)` in `compileRule(POSTS, "view", ...)` |

`contains`, `startsWith` and `endsWith` escape `%` and `_`. A native `~` with your own wildcards is `like()`.

## JavaScript SDK

| Native | pb-query/sdk |
| --- | --- |
| `pb.collection("posts").getList(1, 20, { filter, sort, fields, expand })` | `createRecords(pb).select(...).from(POSTS).where(...).expand(...).orderBy(...).fetchPage(1, 20)` |
| `.getFullList({ batch: 200 })` | `.from(POSTS).fetchAll({ batch: 200 })` |
| `.getFirstListItem(filter)` | `.from(POSTS).where(...).getFirstListItem()`; `fetchFirst()` gives `null` instead of the 404 |
| `.getOne(id)` | `.from(POSTS).getOne(id)` |
| `.create(data)`, `.update(id, data)` | `.create(POSTS, data)`, `.update(POSTS, id, data)` |
| `.create(data, { fields, expand })` | `.select(...).from(POSTS).expand(...).create(data)` |
| `.delete(id)` | `.delete(POSTS, id)`; `deleteWithResult(POSTS, id)` for the boolean |
| `fields: "*,body:excerpt(200,true)"` | `select(allFields(POSTS), excerpt(POSTS.body, 200, true))` |
| `sort: "@random"`, `sort: "-@rowid"` | `orderBy(randomSort)`, `orderBy(rowidSort.desc())` |
| `pb.collection("users").authWithPassword(email, password)` | `createAuth(pb).authWithPassword(USERS, email, password)` |
| `.authWithOAuth2({ provider })`, `.authRefresh()` | `createAuth(pb).authWithOAuth2(USERS, { provider })`, `.authRefresh(USERS)` |
| `pb.createBatch()`, `batch.collection("posts").create(data)`, `batch.send()` | `createBatch(pb).create(POSTS, data).send()` |
| `pb.files.getURL(post, post.cover, { thumb })` | `createFiles(pb).url(POSTS, post, POSTS.cover, post.cover, { thumb })` |
| `pb.files.getToken()` | `createFiles(pb).token()` |
| `pb.collection("posts").subscribe("*", callback)` | `createRealtime(pb).subscribe(POSTS, "*", callback)` |
| `pb.collections.getOne("posts")` | `createCollections(pb).get(POSTS)` and `.rules(POSTS)` |

- Request options such as `requestKey`, `signal` and `headers` go last, as before.
- A native batch changes in place; a pb-query batch is a new value after every step. In a loop assign it again, to a variable with an array
  type: `let batch: SdkBatch<SdkBatchResult<ReadOf<typeof POSTS>>[], PocketBase> = createBatch(pb)`.
- Creating and changing collections, settings, logs, backups and `pb.send()` stay native.

## Server hooks

| Native | pb-query/jsvm |
| --- | --- |
| `app.findRecordById("posts", id)` | `createRecords(app).findById(POSTS, id)` |
| `app.findRecordsByIds("posts", ids)` | `.findByIds(POSTS, ids)` |
| `app.findRecordsByFilter("posts", filter, sort, limit, offset, params)` | `.findByFilter(POSTS, condition, { orderBy, limit, offset })` for native Records, `.from(POSTS).where(condition).fetchAll()` for plain objects |
| `app.findFirstRecordByFilter("posts", filter, params)` | `.findFirstByFilter(POSTS, condition)` |
| `app.findFirstRecordByData("posts", "title", t)` | `.findFirstByData(POSTS, POSTS.title, t)` |
| `app.findAllRecords("posts", $dbx.exp(...))`, `app.countRecords(...)` | `.findAll(POSTS, condition)`, `.count(POSTS, condition)` |
| `app.recordQuery("posts").andWhere($dbx.exp(...)).all(rows)` | `createRecordSql(app).from(POSTS).where(condition).fetch()`, or `dbxExp()` inside your own query |
| `app.findAuthRecordByEmail("users", email)` | `.findByEmail(USERS, email)` |
| `app.findAuthRecordByToken(token, "auth")` | `.findByToken(USERS, token, "auth")`, which throws for a record of another collection |
| `new Record(collection, data)`, `app.validate(record)`, `app.save(record)` | `.build(POSTS, data)`, `.validate(POSTS, record)`, `.save(POSTS, record)`; `.create(POSTS, data)` does all three |
| `record.set("title", t)`, `app.save(record)` | `.update(POSTS, record, { title: t })`, or `setField(record, POSTS.title, t)` and `.save(POSTS, record)` |
| `record.set("tags+", "news")` | `setField(record, POSTS.tags, "news", "append")` or `{ "tags+": "news" }` |
| `record.getString("title")` | `getField(record, POSTS.title)` |
| `app.delete(record)` | `.delete(POSTS, record)` |
| `app.expandRecord(record, ["author"], null)` | `.expand(POSTS, record, [POSTS.author])` |
| `app.canAccessRecord(record, e.requestInfo(), rule)` | `.canAccess(record, e.requestInfo(), rule)` |
| `app.findCachedCollectionByNameOrId("posts").viewRule` | `createCollections(app).rules(POSTS).viewRule`, a real `null` or text |
| `app.findAllMFAsByRecord(user)` | `createAuthRecords(app).findAllMFAsByRecord(USERS, user)` |
| `app.saveNoValidate(record)`, `user.tokenKey()`, `record.fieldsData()` | `createUnsafeRecords(app).saveNoValidate(POSTS, record)`, `.tokenKey(USERS, user)`, `.fieldsData(POSTS, record)` |

Check these points when you port a hook:

- **A save writes what `app.save` writes.** Every column, unless you called `record.ignoreUnchangedFields(true)` on the Record, as before the
  port. Keep that call for a Record read with a column subset.
- **Keep the Record you have.** Pass `e.record`, `e.auth` or a finder's result to `update`, `save` or `delete`. Passing its ID reads it again.
- **Transactions stay native.** Call `app.runInTransaction((txApp) => ...)` and create the adapters from `txApp` inside it.
- **Expand errors.** `expand()` returns failed paths only: `failed.author?.error()`.
- **Passwords and token keys** are not readable through `select()` and `getField()`.
- **Types.** `app: core.App` from PocketBase's `types.d.ts` and `app: JsvmApp` from `pb-query/jsvm` both work without a cast.

## What stays native

Routes and hook registration, mail, cron, settings, backups, logs, migrations and collection changes have no pb-query form. The `...WithContext` methods
are used on the app itself.
