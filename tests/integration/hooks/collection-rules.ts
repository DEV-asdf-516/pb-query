import { PbQueryError, and, collection, f, not, or, type Condition } from "pb-query";
import {
  anyEq, anyGt, anyLike, changed, collectionRef, comment, compileRule, each, eq, geoDistance, gt, gte, isset, jsonPath, lat, length, like, lon, lower, lt, ne, path, request, strftime, via,
  type RequestTarget,
} from "pb-query/filter";
import { HOSTILE } from "./filter-grammar.js";

const LABELS = collection("labels", "base", { id: f.text({ required: true }), title: f.text({ required: true }), weight: f.number() });
const GROUPS = collection("groups", "base", { id: f.text({ required: true }), name: f.text({ required: true }) });
export const ACCOUNTS = collection("accounts", "auth", {
  id: f.text({ required: true }),
  email: f.email(),
  verified: f.bool(),
  name: f.text(),
  level: f.number(),
  blocked: f.bool(),
  group: f.relation<{ id: string }, "groups">("groups"),
  private_note: f.text({ hidden: true }),
});
export const GUARDED = collection("guarded_accounts", "auth", { id: f.text({ required: true }), level: f.number() });
export const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  slug: f.text(),
  score: f.number(),
  active: f.bool(),
  starts: f.date(),
  category: f.select(["news", "guide", "event"]),
  state: f.select(["draft", "review", "live"], { required: true }),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  owner: f.relation<{ id: string }, "accounts">("accounts"),
  labels: f.relation<{ id: string }, "labels">("labels", { multi: true }),
  meta: f.json<unknown>(),
  place: f.geoPoint(),
});
export const REMARKS = collection("remarks", "base", {
  id: f.text({ required: true }),
  item: f.relation<{ id: string }, "items">("items", { required: true }),
  message: f.text({ required: true }),
});
export const ITEM_STATS = collection("item_stats", "view", { id: f.text(), title: f.text(), owner: f.relation<{ id: string }, "accounts">("accounts") });

/** The spec stores the records under these IDs. */
export const IDS = { ann: "ann000000000001", bob: "bob000000000001", red: "red000000000001", blue: "blue00000000001", mine: "mine00000000001", other: "other0000000001" } as const;
/** What the spec stores as the item of Ann; the body of one request repeats it. */
export const MINE = {
  title: "Mine", score: 2, active: true, starts: "2026-01-02 00:00:00.000Z", category: "news", state: "live", marks: ["a", "b"], labels: [IDS.red, IDS.blue], owner: IDS.ann, meta: { a: [1, { z: "x" }], b: 1 },
} as const;

export interface Case {
  native: string;
  /** The native complement: the rule language has no negation. */
  negated: string;
  condition: Condition<RequestTarget, "items">;
}

interface Request {
  context?: string;
  method?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
  auth?: "ann" | "bob";
}

const CONTEXTS = ["default", "expand", "realtime", "protectedFile", "batch", "oauth2", "otp", "password"] as const;

/** Every case is decided for each of these requests on both items. */
const REQUESTS: Request[] = [
  {},
  { auth: "ann" },
  { auth: "bob", method: "PATCH" },
  ...CONTEXTS.map((context) => ({ context })),
  { auth: "ann", body: MINE, method: "POST" },
  { auth: "bob", query: { q: "Mine", Page: "2" }, headers: { x_token: "MINE" } },
  { query: { q: "" }, headers: { x_token: "" }, body: { title: null, marks: [], labels: [], owner: "", meta: null } },
  {
    auth: "bob",
    body: { title: "LOUD", score: 5, active: false, starts: "2025-05-05 00:00:00.000Z", marks: ["a"], labels: [IDS.red], owner: IDS.bob, meta: { a: 1, list: [10, 20] }, place: { lon: 23.32, lat: 42.69 } },
  },
  { body: { labels: [IDS.blue], marks: ["c", "d"], owner: "missing00000001", meta: "text", category: "guide", place: { lon: -70.6, lat: -33.5 } } },
];

const me = request.auth(ACCOUNTS);
const { body } = request;
const label = collectionRef(LABELS, "x");

export const CASES: Record<string, Case> = {
  "method": { native: "@request.method = 'PATCH'", negated: "@request.method != 'PATCH'", condition: eq(request.method, "PATCH") },
  "query": { native: "@request.query.q = title", negated: "@request.query.q != title", condition: eq(request.query("q"), ITEMS.title) },
  "query-case": { native: "@request.query.Page = '2'", negated: "@request.query.Page != '2'", condition: eq(request.query("Page"), "2") },
  "headers": { native: "@request.headers.x_token != ''", negated: "@request.headers.x_token = ''", condition: ne(request.headers("x_token"), "") },
  "static-lower": { native: "@request.headers.x_token:lower = title:lower", negated: "@request.headers.x_token:lower != title:lower", condition: eq(lower(request.headers("x_token")), lower(ITEMS.title)) },
  "auth-id": { native: "owner = @request.auth.id", negated: "owner != @request.auth.id", condition: eq(ITEMS.owner, request.auth.id) },
  "auth-guest": { native: "@request.auth.id = ''", negated: "@request.auth.id != ''", condition: eq(request.auth.id, "") },
  "auth-collection": { native: "@request.auth.collectionName = 'accounts'", negated: "@request.auth.collectionName != 'accounts'", condition: eq(request.auth.collectionName, "accounts") },
  "auth-email": { native: "@request.auth.email ~ 'ann@%'", negated: "@request.auth.email !~ 'ann@%'", condition: like(request.auth.email, "ann@%") },
  "auth-verified": { native: "@request.auth.verified = true", negated: "@request.auth.verified != true", condition: eq(request.auth.verified, true) },
  "auth-field": { native: "@request.auth.level >= 90", negated: "@request.auth.level < 90", condition: gte(me(ACCOUNTS.level), 90) },
  "auth-hidden": { native: "@request.auth.private_note = 'secret'", negated: "@request.auth.private_note != 'secret'", condition: eq(me(ACCOUNTS.private_note), "secret") },
  "auth-lower": { native: "@request.auth.name:lower = 'ann'", negated: "@request.auth.name:lower != 'ann'", condition: eq(lower(me(ACCOUNTS.name)), "ann") },
  "auth-relation": { native: "@request.auth.group.name = 'team'", negated: "@request.auth.group.name != 'team'", condition: eq(me(path(ACCOUNTS.group, GROUPS.name)), "team") },
  "auth-back-any": { native: "@request.auth.items_via_owner.id ?= id", negated: "@request.auth.items_via_owner.id != id", condition: anyEq(me(via(ITEMS.owner, ITEMS.id)), ITEMS.id) },
  "body-field": { native: "@request.body.title = title", negated: "@request.body.title != title", condition: eq(body(ITEMS.title), ITEMS.title) },
  "body-number": { native: "@request.body.score > score", negated: "@request.body.score <= score", condition: gt(body(ITEMS.score), ITEMS.score) },
  "body-bool": { native: "@request.body.active = true", negated: "@request.body.active != true", condition: eq(body(ITEMS.active), true) },
  "body-strftime": { native: "strftime('%Y', @request.body.starts) = '2026'", negated: "strftime('%Y', @request.body.starts) != '2026'", condition: eq(strftime("%Y", body(ITEMS.starts)), "2026") },
  "body-json": { native: "@request.body.meta.a.1.z = 'x'", negated: "@request.body.meta.a.1.z != 'x'", condition: eq(jsonPath(body(ITEMS.meta), "a", 1, "z"), "x") },
  "body-geo": {
    native: "geoDistance(@request.body.place.lon, @request.body.place.lat, 23.32, 42.69) < 5",
    negated: "geoDistance(@request.body.place.lon, @request.body.place.lat, 23.32, 42.69) >= 5",
    condition: lt(geoDistance(lon(body(ITEMS.place)), lat(body(ITEMS.place)), 23.32, 42.69), 5),
  },
  "body-relation": { native: "@request.body.owner.name = 'Ann'", negated: "@request.body.owner.name != 'Ann'", condition: eq(body(path(ITEMS.owner, ACCOUNTS.name)), "Ann") },
  "body-relation-nested": { native: "@request.body.owner.group.name = 'team'", negated: "@request.body.owner.group.name != 'team'", condition: eq(path(body(ITEMS.owner), path(ACCOUNTS.group, GROUPS.name)), "team") },
  "body-relation-all": { native: "@request.body.labels.title = 'red'", negated: "@request.body.labels.title ?!= 'red'", condition: eq(body(path(ITEMS.labels, LABELS.title)), "red") },
  "body-relation-any": { native: "@request.body.labels.title ?= 'red'", negated: "@request.body.labels.title != 'red'", condition: anyEq(body(path(ITEMS.labels, LABELS.title)), "red") },
  "body-relation-back": { native: "@request.body.owner.items_via_owner.id ?= id", negated: "@request.body.owner.items_via_owner.id != id", condition: anyEq(body(path(ITEMS.owner, via(ITEMS.owner, ITEMS.id))), ITEMS.id) },
  "isset": { native: "@request.body.title:isset = true", negated: "@request.body.title:isset = false", condition: isset(body(ITEMS.title)) },
  "isset-multiple": { native: "@request.body.marks:isset = true", negated: "@request.body.marks:isset = false", condition: isset(body(ITEMS.marks)) },
  "isset-geo": { native: "@request.body.place:isset = true", negated: "@request.body.place:isset = false", condition: isset(body(ITEMS.place)) },
  "isset-json": { native: "@request.body.meta.list:isset = true", negated: "@request.body.meta.list:isset = false", condition: isset(jsonPath(body(ITEMS.meta), "list")) },
  "isset-query": { native: "@request.query.q:isset = true", negated: "@request.query.q:isset = false", condition: isset(request.query("q")) },
  "isset-headers": { native: "@request.headers.x_token:isset = true", negated: "@request.headers.x_token:isset = false", condition: isset(request.headers("x_token")) },
  "lower": { native: "@request.body.title:lower = 'loud'", negated: "@request.body.title:lower != 'loud'", condition: eq(lower(body(ITEMS.title)), "loud") },
  "length": { native: "@request.body.labels:length = 2", negated: "@request.body.labels:length != 2", condition: eq(length(body(ITEMS.labels)), 2) },
  "length-single": { native: "@request.body.owner:length > 0", negated: "@request.body.owner:length <= 0", condition: gt(length(body(ITEMS.owner)), 0) },
  "each-all": { native: "@request.body.marks:each = 'a'", negated: "@request.body.marks:each ?!= 'a'", condition: eq(body(ITEMS.marks), "a") },
  "each-any": { native: "@request.body.marks:each ?= 'a'", negated: "@request.body.marks:each != 'a'", condition: anyEq(each(body(ITEMS.marks)), "a") },
  "each-like": { native: "@request.body.labels:each ?~ 'blue'", negated: "@request.body.labels:each !~ 'blue'", condition: anyLike(body(ITEMS.labels), "blue") },
  "collection-reference": {
    native: "@collection.labels:x.title ?= @request.body.labels.title && @collection.labels:x.weight ?> 5",
    negated: "@collection.labels:x.title != @request.body.labels.title || @collection.labels:x.weight <= 5",
    condition: and(anyEq(label(LABELS.title), body(path(ITEMS.labels, LABELS.title))), anyGt(label(LABELS.weight), 5)),
  },
  "expression": {
    native: "(active = true || owner = @request.auth.id) && @request.body.state:isset = false",
    negated: "(active != true && owner != @request.auth.id) || @request.body.state:isset = true",
    condition: and(or(eq(ITEMS.active, true), eq(ITEMS.owner, request.auth.id)), not(isset(body(ITEMS.state)))),
  },
  "comment": { native: "// it's (native\nscore = 2", negated: "score != 2", condition: comment(eq(ITEMS.score, 2), "it's (a comment") },
};
for (const context of CONTEXTS) CASES[`context-${context}`] = { native: `@request.context = '${context}'`, negated: `@request.context != '${context}'`, condition: eq(request.context, context) };

const CHANGED = { title: ITEMS.title, score: ITEMS.score, active: ITEMS.active, starts: ITEMS.starts, category: ITEMS.category, marks: ITEMS.marks, labels: ITEMS.labels, owner: ITEMS.owner, meta: ITEMS.meta } as const;
for (const [name, field] of Object.entries(CHANGED)) {
  CASES[`changed-${name}`] = { native: `@request.body.${name}:changed = true`, negated: `@request.body.${name}:changed = false`, condition: changed(body(field)) };
}

/** What native refuses when a rule is saved (error), or ignores without an error, next to the typed call that refuses it. */
export const REFUSED: Record<string, { native: string; error?: string; build: () => unknown }> = {
  "query-length": { native: "@request.query.name:length = 1", error: "invalid modifier sequence name:length", build: () => length(request.query("name") as never) },
  "query-each": { native: "@request.query.name:each = 1", error: "invalid modifier sequence name:each", build: () => each(request.query("name") as never) },
  "query-changed": { native: "@request.query.name:changed = true", error: "invalid modifier sequence name:changed", build: () => changed(request.query("name") as never) },
  "body-text-length": { native: "@request.body.title:length = 1", error: "doesn't support multivalue operations", build: () => length(body(ITEMS.title) as never) },
  "json-path-changed": { native: "@request.body.meta.a:changed = true", error: "invalid modifier sequence a:changed", build: () => changed(jsonPath(body(ITEMS.meta), "a") as never) },
  "context-lower": { native: "@request.context:lower = 'default'", error: "failed to resolve field", build: () => lower(request.context as never) },
  "hyphen-header": { native: "@request.headers.x-token = 'a'", error: "", build: () => request.headers("x-token" as never) },
  "unknown-field": { native: "missing = 1", error: "unknown field", build: () => eq((ITEMS as unknown as { missing: never }).missing, 1 as never) },
  "other-collection": { native: "weight = 1", error: "unknown field", build: () => compileRule(ITEMS, "list", eq(LABELS.weight, 1) as never) },
  "ignored-auth-isset": { native: "@request.auth.name:isset = true", build: () => isset(me(ACCOUNTS.name) as never) },
  "ignored-relation-isset": { native: "@request.body.owner.name:isset = true", build: () => isset(body(path(ITEMS.owner, ACCOUNTS.name)) as never) },
  "ignored-collection-lower": { native: "@request.auth.collectionName:lower = 'accounts'", build: () => lower(request.auth.collectionName as never) },
  "ignored-dotted-query": { native: "@request.query.a.b = 'x'", build: () => request.query("a.b" as never) },
  "ignored-body-back-relation": { native: "@request.body.remarks_via_item.message != null", build: () => body(via(REMARKS.item, REMARKS.message) as never) },
};

/** Texts and numbers a rule holds as literals; PocketBase has to read back exactly these. No rule can hold NUL. */
export const TEXTS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(HOSTILE).map(([name, value]) => [name, value.split("\0").join("")])),
  "only-backslashes": "\\\\\\", "backslash-n": "\\n", "backslash-quote": `\\"`, "trailing-backslash": "x\\", "replacement": "\ufffd", "byte-order-mark": "\ufeffx", "empty": "", "null": "null", "spaces": "  x  ",
};
export const NUMBERS = [0, -1.5, 0.1, 1e21, -1.25e22, 1e-7, -1.234e-8, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE, 2.2250738585072014e-308];

interface RuleApp {
  findRecordById(collection: string, id: string): object;
  canAccessRecord(record: object, info: object, rule: string | null): boolean;
}
declare const RequestInfo: new (init: object) => { auth: object };

const refusal = (build: () => unknown): string => {
  try {
    build();
    return "accepted";
  } catch (error) {
    return error instanceof PbQueryError ? "PbQueryError" : String(error);
  }
};

export interface Results {
  cases: Record<string, { native: string; pbq: string }>;
  refused: Record<string, string>;
  literals: Record<string, { same: boolean; other: boolean }>;
}

/** Lets PocketBase decide every rule, hand-written and compiled, for the same requests: one digit for each request and item. */
export function run(app: RuleApp): Results {
  const items = [IDS.mine, IDS.other].map((id) => app.findRecordById("items", id));
  const info = ({ context = "default", method = "GET", query = {}, headers = {}, body: data = {}, auth }: Request) => {
    const built = new RequestInfo({ context, method, query, headers, body: data });
    if (auth !== undefined) built.auth = app.findRecordById("accounts", IDS[auth]);
    return built;
  };
  const decide = (rule: string | null): string => {
    try {
      return REQUESTS.map((req) => items.map((item) => (app.canAccessRecord(item, info(req), rule) ? "1" : "0")).join("")).join(" ");
    } catch (error) {
      return String(error);
    }
  };
  const results: Results = { cases: {}, refused: {}, literals: {} };
  for (const [name, { native, negated, condition }] of Object.entries(CASES)) {
    results.cases[name] = { native: decide(native), pbq: decide(compileRule(ITEMS, "update", condition)) };
    results.cases[`not-${name}`] = { native: decide(negated), pbq: decide(compileRule(ITEMS, "update", not(condition))) };
  }
  for (const [name, { build }] of Object.entries(REFUSED)) results.refused[name] = refusal(build);
  const reads = (rule: string | null, data: Record<string, unknown>) => app.canAccessRecord(items[0] as object, info({ body: data }), rule);
  for (const [name, value] of Object.entries(TEXTS)) {
    const rule = compileRule(ITEMS, "create", eq(body(ITEMS.title), value));
    results.literals[name] = { same: reads(rule, { title: value }), other: reads(rule, { title: `${value}x` }) };
  }
  for (const value of NUMBERS) {
    const rule = compileRule(ITEMS, "create", eq(body(ITEMS.score), value));
    results.literals[String(value)] = { same: reads(rule, { score: value }), other: reads(rule, { score: value === 0 ? 1 : value / 2 }) };
  }
  return results;
}
