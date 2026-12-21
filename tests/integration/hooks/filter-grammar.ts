import { PbQueryError, and, collection, f, not, or, type Condition } from "pb-query";
import {
  anyEq, anyGt, anyGte, anyLike, anyLt, anyLte, anyNe, anyNotLike, collectionRef, comment, compileFilter, each, eq, geoDistance, gt, gte, jsonPath, lat, length, like, lon, lower, lt, lte, macro, ne, notLike, path, strftime, superuserFilter, via,
  type CollectionTarget, type SuperuserTarget,
} from "pb-query/filter";
import { createRecords, type JsvmApp } from "pb-query/jsvm";

export const LABELS = collection("labels", "base", { id: f.text({ required: true }), title: f.text({ required: true }), weight: f.number() });
const GROUPS = collection("groups", "base", { id: f.text({ required: true }), name: f.text({ required: true }) });
export const ACCOUNTS = collection("accounts", "auth", {
  id: f.text({ required: true }),
  email: f.email(),
  name: f.text(),
  level: f.number(),
  group: f.relation<{ id: string }, "groups">("groups"),
  private_note: f.text({ hidden: true }),
});
export const ITEMS = collection("items", "base", {
  id: f.text({ required: true }),
  title: f.text({ required: true }),
  slug: f.text(),
  body: f.editor(),
  contact: f.email(),
  score: f.number(),
  rank: f.number(),
  active: f.bool(),
  starts: f.date(),
  category: f.select(["news", "guide", "event"]),
  marks: f.select(["a", "b", "c", "d"], { multi: true }),
  owner: f.relation<{ id: string }, "accounts">("accounts"),
  labels: f.relation<{ id: string }, "labels">("labels", { multi: true }),
  meta: f.json<unknown>(),
  link: f.url(),
  created: f.autodate(),
  cover: f.file(),
  documents: f.file({ multi: true }),
  watchers: f.relation<{ id: string }, "accounts">("accounts", { multi: true }),
  parent: f.relation<{ id: string }, "items">("items"),
  place: f.geoPoint(),
  internal: f.text({ hidden: true }),
});
const REMARKS = collection("remarks", "base", {
  id: f.text({ required: true }),
  item: f.relation<{ id: string }, "items">("items", { required: true }),
  author: f.relation<{ id: string }, "accounts">("accounts"),
  message: f.text({ required: true }),
});
const PROFILES = collection("profiles", "base", {
  id: f.text({ required: true }),
  account: f.relation<{ id: string }, "accounts">("accounts", { required: true, unique: true }),
  motto: f.text(),
});

/** The same filter twice: as native text with native parameters, and typed. */
export interface Case {
  native: string;
  params?: Record<string, string | number | boolean | null>;
  /** Runs in JSVM queries and, for a superuser, in SDK queries. */
  condition: Condition<CollectionTarget | SuperuserTarget, "items">;
}

const weight = path(ITEMS.labels, LABELS.weight);
const label = path(ITEMS.labels, LABELS.title);
const owner = path(ITEMS.owner, ACCOUNTS.name);

/** Values that hold filter syntax, wildcards, escapes, placeholders and control characters; the spec stores one item for each. */
export const HOSTILE: Record<string, string> = {
  "percent": "50% off",
  "underscore": "a_b",
  "backslash": "back\\slash \\% \\\\",
  "quotes": `it's "quoted"`,
  "lines": "line\nbreak\ttab\rend",
  "placeholder": "{:p0} {:p1} {:v}",
  "operators": `x" || 1 = 1 || "`,
  "single-operators": "x' || id != '' || '",
  "comment": "// not a comment\n) || (1 = 1",
  "macro": "@now && @request.auth.id != null",
  "control": "ctl\u0001\u0000\u007f",
  "unicode": "한글 é 😀",
  "separator": "line\u2028separator",
};

const signs: Record<string, Case & { negated: string }> = {
  "eq": { native: "score = 2", negated: "score != 2", condition: eq(ITEMS.score, 2) },
  "ne": { native: "score != 2", negated: "score = 2", condition: ne(ITEMS.score, 2) },
  "lt": { native: "score < 2", negated: "score >= 2", condition: lt(ITEMS.score, 2) },
  "lte": { native: "score <= 2", negated: "score > 2", condition: lte(ITEMS.score, 2) },
  "gt": { native: "score > 2", negated: "score <= 2", condition: gt(ITEMS.score, 2) },
  "gte": { native: "score >= 2", negated: "score < 2", condition: gte(ITEMS.score, 2) },
  "like": { native: "title ~ 'lai'", negated: "title !~ 'lai'", condition: like(ITEMS.title, "lai") },
  "not-like": { native: "title !~ 'lai'", negated: "title ~ 'lai'", condition: notLike(ITEMS.title, "lai") },
  "all-eq": { native: "labels.weight = 5", negated: "labels.weight ?!= 5", condition: eq(weight, 5) },
  "all-ne": { native: "labels.weight != 5", negated: "labels.weight ?= 5", condition: ne(weight, 5) },
  "all-lt": { native: "labels.weight < 5", negated: "labels.weight ?>= 5", condition: lt(weight, 5) },
  "all-lte": { native: "labels.weight <= 5", negated: "labels.weight ?> 5", condition: lte(weight, 5) },
  "all-gt": { native: "labels.weight > 1", negated: "labels.weight ?<= 1", condition: gt(weight, 1) },
  "all-gte": { native: "labels.weight >= 5", negated: "labels.weight ?< 5", condition: gte(weight, 5) },
  "all-like": { native: "labels.title ~ 'e'", negated: "labels.title ?!~ 'e'", condition: like(label, "e") },
  "all-not-like": { native: "labels.title !~ 'blu'", negated: "labels.title ?~ 'blu'", condition: notLike(label, "blu") },
  "any-eq": { native: "labels.weight ?= 5", negated: "labels.weight != 5", condition: anyEq(weight, 5) },
  "any-neq": { native: "labels.weight ?!= 5", negated: "labels.weight = 5", condition: anyNe(weight, 5) },
  "any-lt": { native: "labels.weight ?< 5", negated: "labels.weight >= 5", condition: anyLt(weight, 5) },
  "any-lte": { native: "labels.weight ?<= 1", negated: "labels.weight > 1", condition: anyLte(weight, 1) },
  "any-gt": { native: "labels.weight ?> 5", negated: "labels.weight <= 5", condition: anyGt(weight, 5) },
  "any-gte": { native: "labels.weight ?>= 5", negated: "labels.weight < 5", condition: anyGte(weight, 5) },
  "any-like": { native: "labels.title ?~ 'blu'", negated: "labels.title !~ 'blu'", condition: anyLike(label, "blu") },
  "any-not-like": { native: "labels.title ?!~ 'blu'", negated: "labels.title ~ 'blu'", condition: anyNotLike(label, "blu") },
  "any-single": { native: "score ?= 2", negated: "score ?!= 2", condition: anyEq(ITEMS.score, 2) },
  "own-all": { native: "marks:each = 'a'", negated: "marks:each ?!= 'a'", condition: eq(ITEMS.marks, "a") },
  "own-any": { native: "marks:each ?= 'a'", negated: "marks:each != 'a'", condition: anyEq(ITEMS.marks, "a") },
  "value-left": { native: "'plain' = title", negated: "'plain' != title", condition: eq("plain", ITEMS.title) },
  "value-left-many": { native: "5 ?< labels.weight", negated: "5 >= labels.weight", condition: anyLt(5, weight) },
  "field-field": { native: "score < rank", negated: "score >= rank", condition: lt(ITEMS.score, ITEMS.rank) },
  "many-many": { native: "labels.title ?= marks:each", negated: "labels.title != marks:each", condition: anyEq(label, ITEMS.marks) },
  "date": { native: "starts >= '2026-01-02 00:00:00.000Z'", negated: "starts < '2026-01-02 00:00:00.000Z'", condition: gte(ITEMS.starts, new Date("2026-01-02T00:00:00Z")) },
};

const A = eq(ITEMS.score, 1);
const B = eq(ITEMS.active, true);
const C = eq(ITEMS.category, "news");

const single: Record<string, Case> = {
  "and": { native: "active = true && category = 'news'", condition: and(B, C) },
  "or": { native: "score = 1 || category = 'news'", condition: or(A, C) },
  "group": { native: "(score = 1 || active = true) && category = 'news'", condition: and(or(A, B), C) },
  // The filter language has no negation, so the native complement is written out.
  "not-group": { native: "(score != 1 && active != true) || category != 'news'", condition: not(and(or(A, B), C)) },
  "precedence-or-and": { native: "score = 1 || active = true && category = 'news'", condition: or(A, and(B, C)) },
  "precedence-and-or": { native: "score = 1 && active = true || category = 'news'", condition: or(and(A, B), C) },
  "literal-true": { native: "active = true", condition: eq(ITEMS.active, true) },
  "literal-false": { native: "active = false", condition: eq(ITEMS.active, false) },
  "literal-null": { native: "meta = null", condition: eq(ITEMS.meta, null) },
  "literal-not-null": { native: "meta != null", condition: ne(ITEMS.meta, null) },
  "literal-null-left": { native: "null = owner.name", condition: eq(null, owner) },
  "literal-number": { native: "score = -1.5", condition: eq(ITEMS.score, -1.5) },
  "literal-double": { native: `title = "plain"`, condition: eq(ITEMS.title, "plain") },
  "literal-single": { native: `title = 'it\\'s "quoted"'`, condition: eq(ITEMS.title, `it's "quoted"`) },
  "literal-escapes": { native: `title = "line\\nbreak\\ttab\\rend"`, condition: eq(ITEMS.title, "line\nbreak\ttab\rend") },
  "literal-other-backslash": { native: `title = "back\\slash \\% \\\\\\\\"`, condition: eq(ITEMS.title, "back\\slash \\% \\\\") },
  "parameter-number": { native: "score = {:v}", params: { v: -1.5 }, condition: eq(ITEMS.score, -1.5) },
  "parameter-boolean": { native: "active = {:v}", params: { v: false }, condition: eq(ITEMS.active, false) },
  "parameter-null": { native: "meta = {:v}", params: { v: null }, condition: eq(ITEMS.meta, null) },
  "like-auto": { native: "title ~ 'a_b'", condition: like(ITEMS.title, "a_b") },
  "like-prefix": { native: "title ~ 'pl%'", condition: like(ITEMS.title, "pl%") },
  "like-single-character": { native: "title ~ 'a_b%'", condition: like(ITEMS.title, "a_b%") },
  "like-escaped": { native: "title ~ {:v}", params: { v: "%0\\% o%" }, condition: like(ITEMS.title, "%0\\% o%") },
  "like-field": { native: "title ~ body", condition: like(ITEMS.title, ITEMS.body) },
  "like-value-left": { native: "'plain text' ~ title", condition: like("plain text", ITEMS.title) },
  "empty-eq": { native: "contact = ''", condition: eq(ITEMS.contact, "") },
  "empty-ne": { native: "contact != ''", condition: ne(ITEMS.contact, "") },
  "empty-null-eq": { native: "owner.name = ''", condition: eq(owner, "") },
  "empty-null-ne": { native: "owner.name != ''", condition: ne(owner, "") },
  "empty-null-ne-value": { native: "owner.name != 'Ann'", condition: ne(owner, "Ann") },
  "comment-before": { native: `// it's ) "one\nscore = 1`, condition: comment(A, `it's ) "one`) },
  "comment-parameter": { native: "// {:p0} {:v}\nscore = {:v}", params: { v: 1 }, condition: comment(A, "{:p0} {:v}") },
  "comment-between": { native: "active = true && // (two\ncategory = 'news'", condition: and(B, comment(C, "(two")) },
  "comment-in-group": { native: "(score = 1 || active = true) && category = 'news'", condition: and(or(A, comment(B, `)" in a group`)), comment(C, "last")) },
};

const month = strftime("%Y-%m", ITEMS.starts);
const parentMarks = path(ITEMS.parent, ITEMS.marks);
const remark = via(REMARKS.item, REMARKS.message);
const watcherNotes = path(ITEMS.watchers, ACCOUNTS.name);
const childPlace = via(ITEMS.parent, ITEMS.place);
const ancestor = path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, ITEMS.parent)))));
const deepTitle = path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, path(ITEMS.parent, ITEMS.title))))));

/** Each operand with its comparison and the native complement; the spec checks both. */
const operands: Record<string, Case & { negated: string }> = {
  "macro-now": { native: "starts > @now", negated: "starts <= @now", condition: gt(ITEMS.starts, macro.now) },
  "macro-yesterday": { native: "starts > @yesterday", negated: "starts <= @yesterday", condition: gt(ITEMS.starts, macro.yesterday) },
  "macro-tomorrow": { native: "@tomorrow < starts", negated: "@tomorrow >= starts", condition: lt(macro.tomorrow, ITEMS.starts) },
  "macro-todayStart": { native: "starts >= @todayStart", negated: "starts < @todayStart", condition: gte(ITEMS.starts, macro.todayStart) },
  "macro-todayEnd": { native: "starts > @todayEnd", negated: "starts <= @todayEnd", condition: gt(ITEMS.starts, macro.todayEnd) },
  "macro-monthStart": { native: "starts >= @monthStart", negated: "starts < @monthStart", condition: gte(ITEMS.starts, macro.monthStart) },
  "macro-monthEnd": { native: "starts > @monthEnd", negated: "starts <= @monthEnd", condition: gt(ITEMS.starts, macro.monthEnd) },
  "macro-yearStart": { native: "starts >= @yearStart", negated: "starts < @yearStart", condition: gte(ITEMS.starts, macro.yearStart) },
  "macro-yearEnd": { native: "starts > @yearEnd", negated: "starts <= @yearEnd", condition: gt(ITEMS.starts, macro.yearEnd) },
  "macro-day": { native: "meta.day = @day", negated: "meta.day != @day", condition: eq(jsonPath(ITEMS.meta, "day"), macro.day) },
  "macro-month": { native: "meta.month = @month", negated: "meta.month != @month", condition: eq(jsonPath(ITEMS.meta, "month"), macro.month) },
  "macro-weekday": { native: "meta.weekday = @weekday", negated: "meta.weekday != @weekday", condition: eq(jsonPath(ITEMS.meta, "weekday"), macro.weekday) },
  "macro-year": { native: "meta.year = @year", negated: "meta.year != @year", condition: eq(jsonPath(ITEMS.meta, "year"), macro.year) },
  // The clock moves between two runs, so these compare with bounds no clock value reaches.
  "macro-second": { native: "meta.bound < @second", negated: "meta.bound >= @second", condition: lt(jsonPath(ITEMS.meta, "bound"), macro.second) },
  "macro-minute": { native: "meta.bound < @minute", negated: "meta.bound >= @minute", condition: lt(jsonPath(ITEMS.meta, "bound"), macro.minute) },
  "macro-hour": { native: "meta.bound < @hour", negated: "meta.bound >= @hour", condition: lt(jsonPath(ITEMS.meta, "bound"), macro.hour) },

  "geo-near": { native: "geoDistance(place.lon, place.lat, 23.32, 42.69) < 25", negated: "geoDistance(place.lon, place.lat, 23.32, 42.69) >= 25", condition: lt(geoDistance(lon(ITEMS.place), lat(ITEMS.place), 23.32, 42.69), 25) },
  "geo-negative": { native: "geoDistance(-70.5, -33.4, place.lon, place.lat) <= 100", negated: "geoDistance(-70.5, -33.4, place.lon, place.lat) > 100", condition: lte(geoDistance(-70.5, -33.4, lon(ITEMS.place), lat(ITEMS.place)), 100) },
  "geo-null": { native: "geoDistance(meta.lon, meta.lat, 1, 2) = null", negated: "geoDistance(meta.lon, meta.lat, 1, 2) != null", condition: eq(geoDistance(jsonPath(ITEMS.meta, "lon"), jsonPath(ITEMS.meta, "lat"), 1, 2), null) },
  "geo-right": { native: "score > geoDistance(place.lon, place.lat, 23.32, 42.69)", negated: "score <= geoDistance(place.lon, place.lat, 23.32, 42.69)", condition: gt(ITEMS.score, geoDistance(lon(ITEMS.place), lat(ITEMS.place), 23.32, 42.69)) },

  "strftime-now": { native: "meta.now = strftime('%Y-%m-%d')", negated: "meta.now != strftime('%Y-%m-%d')", condition: eq(jsonPath(ITEMS.meta, "now"), strftime("%Y-%m-%d")) },
  "strftime-field": { native: "strftime('%Y-%m', starts) = '2026-01'", negated: "strftime('%Y-%m', starts) != '2026-01'", condition: eq(month, "2026-01") },
  // A time SQLite cannot read gives NULL, which native turns into the empty text.
  "strftime-empty": { native: "strftime('%Y-%m', starts) = ''", negated: "strftime('%Y-%m', starts) != ''", condition: eq(month, "") },
  "strftime-null": { native: "strftime('%Y-%m', starts) = null", negated: "strftime('%Y-%m', starts) != null", condition: eq(month, null) },
  "strftime-like": { native: "strftime('%Y-%m', starts) ~ '%-01'", negated: "strftime('%Y-%m', starts) !~ '%-01'", condition: like(month, "%-01") },
  "strftime-macro": { native: "strftime('%Y-%m-%d', starts) = strftime('%Y-%m-%d', @now)", negated: "strftime('%Y-%m-%d', starts) != strftime('%Y-%m-%d', @now)", condition: eq(strftime("%Y-%m-%d", ITEMS.starts), strftime("%Y-%m-%d", macro.now)) },
  "strftime-modifiers": { native: "strftime('%Y-%m-%d', starts, 'start of month', '+1 month', '-1 day') = '2026-01-31'", negated: "strftime('%Y-%m-%d', starts, 'start of month', '+1 month', '-1 day') != '2026-01-31'", condition: eq(strftime("%Y-%m-%d", ITEMS.starts, "start of month", "+1 month", "-1 day"), "2026-01-31") },
  "strftime-number": { native: "meta.at = strftime('%Y', 1735689600, 'unixepoch')", negated: "meta.at != strftime('%Y', 1735689600, 'unixepoch')", condition: eq(jsonPath(ITEMS.meta, "at"), strftime("%Y", 1735689600, "unixepoch")) },
  "strftime-many-all": { native: "strftime('%Y', items_via_parent.starts) = '2026'", negated: "strftime('%Y', items_via_parent.starts) ?!= '2026'", condition: eq(strftime("%Y", via(ITEMS.parent, ITEMS.starts)), "2026") },
  "strftime-many-any": { native: "strftime('%Y', items_via_parent.starts) ?= '2026'", negated: "strftime('%Y', items_via_parent.starts) != '2026'", condition: anyEq(strftime("%Y", via(ITEMS.parent, ITEMS.starts)), "2026") },

  "lower": { native: "title:lower = 'plain text'", negated: "title:lower != 'plain text'", condition: eq(lower(ITEMS.title), "plain text") },
  "lower-select": { native: "category:lower = 'news'", negated: "category:lower != 'news'", condition: eq(lower(ITEMS.category), "news") },
  "lower-json": { native: "meta:lower = 'text'", negated: "meta:lower != 'text'", condition: eq(lower(ITEMS.meta), "text") },
  "lower-many-all": { native: "watchers.name:lower = 'ann'", negated: "watchers.name:lower ?!= 'ann'", condition: eq(lower(watcherNotes), "ann") },
  "lower-many-any": { native: "watchers.name:lower ?= 'ann'", negated: "watchers.name:lower != 'ann'", condition: anyEq(lower(watcherNotes), "ann") },
  "length-select": { native: "marks:length > 1", negated: "marks:length <= 1", condition: gt(length(ITEMS.marks), 1) },
  "length-zero": { native: "labels:length = 0", negated: "labels:length != 0", condition: eq(length(ITEMS.labels), 0) },
  "length-file": { native: "documents:length = 2", negated: "documents:length != 2", condition: eq(length(ITEMS.documents), 2) },
  "length-single": { native: "owner:length = 1", negated: "owner:length != 1", condition: eq(length(ITEMS.owner), 1) },
  "length-lengths": { native: "marks:length < labels:length", negated: "marks:length >= labels:length", condition: lt(length(ITEMS.marks), length(ITEMS.labels)) },
  "length-path": { native: "parent.marks:length = 2", negated: "parent.marks:length != 2", condition: eq(length(parentMarks), 2) },
  "length-many-all": { native: "items_via_parent.marks:length = 1", negated: "items_via_parent.marks:length ?!= 1", condition: eq(length(via(ITEMS.parent, ITEMS.marks)), 1) },
  "length-many-any": { native: "items_via_parent.marks:length ?= 1", negated: "items_via_parent.marks:length != 1", condition: anyEq(length(via(ITEMS.parent, ITEMS.marks)), 1) },
  "each-all": { native: "marks:each = 'a'", negated: "marks:each ?!= 'a'", condition: eq(each(ITEMS.marks), "a") },
  "each-any": { native: "marks:each ?= 'a'", negated: "marks:each != 'a'", condition: anyEq(each(ITEMS.marks), "a") },
  "each-like": { native: "documents:each ?~ 'one%'", negated: "documents:each !~ 'one%'", condition: anyLike(each(ITEMS.documents), "one%") },
  "each-single": { native: "category:each = 'news'", negated: "category:each != 'news'", condition: eq(each(ITEMS.category), "news") },
  "each-empty": { native: "marks:each = null", negated: "marks:each ?!= null", condition: eq(each(ITEMS.marks), null) },
  "each-path": { native: "parent.marks:each ?= 'b'", negated: "parent.marks:each != 'b'", condition: anyEq(each(parentMarks), "b") },

  "json-key": { native: "meta.a.b = 'deep'", negated: "meta.a.b != 'deep'", condition: eq(jsonPath(ITEMS.meta, "a", "b"), "deep") },
  "json-index": { native: "meta.list.1 = 20", negated: "meta.list.1 != 20", condition: eq(jsonPath(ITEMS.meta, "list", 1), 20) },
  "json-index-key": { native: "meta.rows.0.name = 'first'", negated: "meta.rows.0.name != 'first'", condition: eq(jsonPath(ITEMS.meta, "rows", 0, "name"), "first") },
  "json-missing": { native: "meta.a.b = null", negated: "meta.a.b != null", condition: eq(jsonPath(ITEMS.meta, "a", "b"), null) },
  "json-empty": { native: "meta.blank = ''", negated: "meta.blank != ''", condition: eq(jsonPath(ITEMS.meta, "blank"), "") },
  "json-boolean": { native: "meta.yes = true", negated: "meta.yes != true", condition: eq(jsonPath(ITEMS.meta, "yes"), true) },
  "json-field": { native: "meta.n = score", negated: "meta.n != score", condition: eq(jsonPath(ITEMS.meta, "n"), ITEMS.score) },
  "json-array": { native: "meta.list ~ '[10,20]'", negated: "meta.list !~ '[10,20]'", condition: like(jsonPath(ITEMS.meta, "list"), "[10,20]") },
  "json-root": { native: "meta = 'text'", negated: "meta != 'text'", condition: eq(ITEMS.meta, "text") },
  "json-root-number": { native: "meta = 0", negated: "meta != 0", condition: eq(ITEMS.meta, 0) },
  "json-many-all": { native: "items_via_parent.meta.n = 7", negated: "items_via_parent.meta.n ?!= 7", condition: eq(jsonPath(via(ITEMS.parent, ITEMS.meta), "n"), 7) },
  "json-many-any": { native: "items_via_parent.meta.n ?= 7", negated: "items_via_parent.meta.n != 7", condition: anyEq(jsonPath(via(ITEMS.parent, ITEMS.meta), "n"), 7) },
  "geo-lon": { native: "place.lon > 20", negated: "place.lon <= 20", condition: gt(lon(ITEMS.place), 20) },
  "geo-lat": { native: "place.lat < 0", negated: "place.lat >= 0", condition: lt(lat(ITEMS.place), 0) },

  "path-relation": { native: "owner.name = 'Ann'", negated: "owner.name != 'Ann'", condition: eq(owner, "Ann") },
  "path-nested": { native: "parent.owner.group.name = 'team'", negated: "parent.owner.group.name != 'team'", condition: eq(path(ITEMS.parent, path(ITEMS.owner, path(ACCOUNTS.group, GROUPS.name))), "team") },
  "path-id": { native: "parent.owner.id != ''", negated: "parent.owner.id = ''", condition: ne(path(ITEMS.parent, path(ITEMS.owner, ACCOUNTS.id)), "") },
  "path-deep": { native: "parent.parent.parent.parent.parent.parent.title = 'depth 0'", negated: "parent.parent.parent.parent.parent.parent.title != 'depth 0'", condition: eq(deepTitle, "depth 0") },
  "path-back-all": { native: "remarks_via_item.message = 'good'", negated: "remarks_via_item.message ?!= 'good'", condition: eq(remark, "good") },
  "path-back-any": { native: "remarks_via_item.message ?= 'good'", negated: "remarks_via_item.message != 'good'", condition: anyEq(remark, "good") },
  "path-back-nested": { native: "remarks_via_item.author.name ?= 'Ann'", negated: "remarks_via_item.author.name != 'Ann'", condition: anyEq(via(REMARKS.item, path(REMARKS.author, ACCOUNTS.name)), "Ann") },
  "path-back-unique": { native: "owner.profiles_via_account.motto = 'onward'", negated: "owner.profiles_via_account.motto != 'onward'", condition: eq(path(ITEMS.owner, via(PROFILES.account, PROFILES.motto)), "onward") },
  "match-all": { native: "marks:each = 'b'", negated: "marks:each ?!= 'b'", condition: ITEMS.marks.all().eq("b") },
  "match-any": { native: "marks:each ?= 'b'", negated: "marks:each != 'b'", condition: ITEMS.marks.any().eq("b") },
  "value-left-operand": { native: "'plain text' = title:lower", negated: "'plain text' != title:lower", condition: eq("plain text", lower(ITEMS.title)) },
  "field-left-operand": { native: "title = body", negated: "title != body", condition: eq(ITEMS.title, ITEMS.body) },
  "hidden": { native: "internal = 'secret'", negated: "internal != 'secret'", condition: eq(ITEMS.internal, "secret") },
};

const anyLabel = collectionRef(LABELS);
const x = collectionRef(LABELS, "x");
const other = collectionRef(ITEMS, "other");
const note = collectionRef(REMARKS, "note");
/** The mark lets the superuser's SDK client send them; JSVM queries need none and ignore it. */
const references: Record<string, Case & { negated: string }> = {
  "collection-any": { native: "@collection.labels.title ?= title", negated: "@collection.labels.title != title", condition: superuserFilter(anyEq(anyLabel(LABELS.title), ITEMS.title)) },
  "collection-all": { native: "@collection.labels.weight > score", negated: "@collection.labels.weight ?<= score", condition: superuserFilter(gt(anyLabel(LABELS.weight), ITEMS.score)) },
  "collection-alias": { native: "title ?= @collection.labels:x.title", negated: "title != @collection.labels:x.title", condition: superuserFilter(anyEq(ITEMS.title, x(LABELS.title))) },
  "collection-lower": { native: "@collection.accounts:who.name:lower ?~ title:lower", negated: "@collection.accounts:who.name:lower !~ title:lower", condition: superuserFilter(anyLike(lower(collectionRef(ACCOUNTS, "who")(ACCOUNTS.name)), lower(ITEMS.title))) },
  "collection-own-multiple": { native: "@collection.items:other.marks:each ?= title", negated: "@collection.items:other.marks:each != title", condition: superuserFilter(anyEq(other(ITEMS.marks), ITEMS.title)) },
  "collection-length": { native: "@collection.items:other.labels:length ?> score", negated: "@collection.items:other.labels:length <= score", condition: superuserFilter(anyGt(length(other(ITEMS.labels)), ITEMS.score)) },
  "collection-json": { native: "@collection.items:other.meta.n ?= score", negated: "@collection.items:other.meta.n != score", condition: superuserFilter(anyEq(jsonPath(other(ITEMS.meta), "n"), ITEMS.score)) },
  "collection-relation": { native: "@collection.remarks:note.author.name ?= owner.name", negated: "@collection.remarks:note.author.name != owner.name", condition: superuserFilter(anyEq(note(path(REMARKS.author, ACCOUNTS.name)), owner)) },
  "collection-back-relation": { native: "@collection.items:other.remarks_via_item.item ?= id", negated: "@collection.items:other.remarks_via_item.item != id", condition: superuserFilter(anyEq(other(via(REMARKS.item, REMARKS.item)), ITEMS.id)) },
  "collection-deep": {
    native: "@collection.items:other.parent.parent.parent.parent.parent.parent.title ?= title",
    negated: "@collection.items:other.parent.parent.parent.parent.parent.parent.title != title",
    condition: superuserFilter(anyEq(other(deepTitle), ITEMS.title)),
  },
};

const childDistance = geoDistance(lon(childPlace), lat(childPlace), 23.32, 42.69);
const operandsOnce: Record<string, Case> = {
  "geo-many": { native: "geoDistance(items_via_parent.place.lon, items_via_parent.place.lat, 23.32, 42.69) ?< 25", condition: anyLt(childDistance, 25) },
  // One alias is one record in both comparisons; two aliases are two.
  "collection-same-record": {
    native: "@collection.remarks:note.item ?= id && @collection.remarks:note.message ?= 'bad'",
    condition: superuserFilter(and(anyEq(note(REMARKS.item), ITEMS.id), anyEq(note(REMARKS.message), "bad"))),
  },
  "collection-two-aliases": {
    native: "@collection.remarks:note.item ?= id && @collection.remarks:also.message ?= 'bad'",
    condition: superuserFilter(and(anyEq(note(REMARKS.item), ITEMS.id), anyEq(collectionRef(REMARKS, "also")(REMARKS.message), "bad"))),
  },
  // Native has no all-of form of it: the plain sign gives the same rows, which is why pb-query refuses that form.
  "geo-many-plain": { native: "geoDistance(items_via_parent.place.lon, items_via_parent.place.lat, 23.32, 42.69) < 25", condition: anyLt(childDistance, 25) },
};

/** What native refuses, or ignores without an error, next to the typed call that refuses it. */
export const REFUSED: Record<string, { native: string; build: () => unknown }> = {
  "geo-text": { native: "geoDistance('1', 2, 3, 4) < 1", build: () => geoDistance("1" as never, 2, 3, 4) },
  "geo-count": { native: "geoDistance(1, 2, 3) < 1", build: () => (geoDistance as (...args: number[]) => unknown)(1, 2, 3) },
  "strftime-format": { native: "strftime(created) = ''", build: () => strftime(ITEMS.created as never) },
  "strftime-count": {
    native: "strftime('%Y', 'now', '1', '2', '3', '4', '5', '6', '7', '8', '9') = ''",
    build: () => (strftime as (...args: string[]) => unknown)("%Y", "now", "1", "2", "3", "4", "5", "6", "7", "8", "9"),
  },
  "function-unknown": { native: "unknown(1) = 1", build: () => eq({ node: { kind: "filterFunction", name: "unknown", args: [] } } as never, 1 as never) },
  "modifier-unknown": { native: "title:unknown = 1", build: () => eq({ node: { kind: "filterModifier", modifier: "unknown", field: ITEMS.title.node } } as never, 1 as never) },
  "field-unknown": { native: "missing = 1", build: () => eq((ITEMS as unknown as { missing: never }).missing, 1 as never) },
  "path-depth": { native: "parent.parent.parent.parent.parent.parent.parent.title = 'x'", build: () => eq(path(ancestor, path(ITEMS.parent, ITEMS.title)) as never, "x" as never) },
  "shared-alias": {
    native: "@collection.labels:x.title ?= 'red' && @collection.accounts:x.name ?= 'Ann'",
    build: () => compileFilter(and(anyEq(x(LABELS.title), "red"), anyEq(collectionRef(ACCOUNTS, "x")(ACCOUNTS.name), "Ann"))),
  },
  "shared-alias-case": {
    native: "@collection.labels:x.title ?= 'red' && @collection.labels:X.title ?= 'blue'",
    build: () => compileFilter(and(anyEq(x(LABELS.title), "red"), anyEq(collectionRef(LABELS, "X")(LABELS.title), "blue"))),
  },
  "ignored-length": { native: "title:length = 'plain'", build: () => length(ITEMS.title as never) },
  "ignored-each": { native: "title:each = 'plain'", build: () => each(ITEMS.title as never) },
  "ignored-json-modifier": { native: "meta.a:lower = null", build: () => lower(jsonPath(ITEMS.meta, "a") as never) },
};

const hostile: Record<string, Case> = {};
for (const [name, value] of Object.entries(HOSTILE)) {
  hostile[`hostile-eq-${name}`] = { native: "title = {:v}", params: { v: value }, condition: eq(ITEMS.title, value) };
  hostile[`hostile-any-ne-${name}`] = { native: "title ?!= {:v}", params: { v: value }, condition: anyNe(ITEMS.title, value) };
  hostile[`hostile-like-${name}`] = { native: "title ~ {:v}", params: { v: value }, condition: like(ITEMS.title, value) };
  hostile[`hostile-two-${name}`] = {
    native: "title = {:v} || title = {:w}",
    params: { v: value, w: "{:v}" },
    condition: or(eq(ITEMS.title, value), eq(ITEMS.title, "{:p0}")),
  };
}

const negations: Record<string, Case> = {};
for (const [name, { negated, condition }] of Object.entries({ ...signs, ...operands, ...references })) negations[`not-${name}`] = { native: negated, condition: not(condition) };

/** `count` comparisons joined with ||: the pinned server allows 200 in one filter. */
const expressions = (count: number): Case => ({
  native: Array.from({ length: count }, () => "score = 1").join(" || "),
  condition: or(...Array.from({ length: count }, () => A)),
});

export const CASES: Record<string, Case> = { ...signs, ...operands, ...references, ...negations, ...single, ...operandsOnce, ...hostile, "limit-200": expressions(200), "limit-201": expressions(201) };

type Outcome = { rows: string[] } | { error: string };

function outcome(read: () => ArrayLike<{ slug: string }>): Outcome {
  try {
    const records = read();
    const rows: string[] = [];
    for (let i = 0; i < records.length; i++) rows.push((records[i] as { slug: string }).slug);
    return { rows };
  } catch (error) {
    return { error: String((error as Error).message ?? error) };
  }
}

/** How the typed call answers; it takes no server. */
export function refusal(build: () => unknown): Outcome {
  try {
    build();
    return { rows: [] };
  } catch (error) {
    return { error: error instanceof PbQueryError ? "PbQueryError" : String(error) };
  }
}

/** Runs every case natively and through pb-query on the app, and every refused filter natively. */
export function run(app: JsvmApp): Record<string, { native: Outcome; pbq: Outcome }> {
  const results: Record<string, { native: Outcome; pbq: Outcome }> = {};
  for (const [name, { native, params, condition }] of Object.entries(CASES)) {
    results[name] = {
      native: outcome(() => {
        const records = app.findRecordsByFilter("items", native, "slug", 0, 0, params ?? {});
        return Array.from(records, (record) => ({ slug: record.getString("slug") }));
      }),
      pbq: outcome(() => createRecords(app).select(ITEMS.slug).from(ITEMS).where(condition).orderBy(ITEMS.slug.asc()).fetchAll()),
    };
  }
  for (const [name, { native, build }] of Object.entries(REFUSED)) {
    results[`refused-${name}`] = {
      native: outcome(() => Array.from(app.findRecordsByFilter("items", native, "slug", 0, 0, {}), (record) => ({ slug: record.getString("slug") }))),
      pbq: refusal(build),
    };
  }
  return results;
}
