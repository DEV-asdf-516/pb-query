import { describe, expect, it, vi } from "vitest";
import { EMPTY_CONDITION, PbQueryError, and, collection, f, not, or, table, type Condition } from "../src/index.js";
import {
  anyEq, changed, collectionRef, comment, compileFilter, compileRecordQuery, compileRule, each, eq, filter, geoDistance, gt, isset, jsonPath, lat, length, like, lon, lower, lt, ne, path, publicRule, recordQuery, request, strftime, superuserFilter, via,
  type RequestTarget,
} from "../src/filter.js";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { select } from "../src/sql.js";
import { COMMENTS, MEMBERS, POSTS, TEAMS } from "./record-fixture.js";

const TOTALS = collection("totals", "view", { id: f.text(), total: f.number() });
const PLACES = collection("places", "base", { id: f.text(), spot: f.geoPoint(), secret: f.password(), marks: f.select(["a", "b"], { multi: true }), starts: f.date(), next: f.relation<{ id: string }, "places">("places") });

const me = request.auth(MEMBERS);
const text = (condition: Condition<RequestTarget, "posts">) => compileRule(POSTS, "update", condition);
const placeText = (condition: Condition<RequestTarget, "places">) => compileRule(PLACES, "update", condition);
/** Calls without the types, as JavaScript code can. */
const untyped = <F>(fn: F) => fn as unknown as (...args: unknown[]) => never;
const refused = (build: () => unknown, message: string | RegExp = "") => {
  expect(build).toThrow(PbQueryError);
  expect(build).toThrow(message);
};

describe("rule values and kinds", () => {
  it("keeps null, the empty rule and a condition apart [api:rule.value.null] [api:rule.value.empty] [api:rule.value.expression]", () => {
    expect(compileRule(POSTS, "list", null)).toBeNull();
    expect(compileRule(POSTS, "list", publicRule)).toBe("");
    expect(compileRule(POSTS, "list", eq(POSTS.published, true))).toBe("published = true");
  });

  it("refuses empty conditions, whose text would be the public rule", () => {
    for (const empty of [EMPTY_CONDITION, and(), and(undefined), POSTS.title.notIn([]), or(eq(POSTS.score, 1), EMPTY_CONDITION), superuserFilter(EMPTY_CONDITION), comment(EMPTY_CONDITION, "x")]) {
      refused(() => text(empty), "An empty condition is no rule");
    }
    expect(text(not(EMPTY_CONDITION))).toBe("1 = 0");
    for (const bad of ["", "id = 1", undefined, true, {}]) refused(() => untyped(compileRule)(POSTS, "list", bad), "null, publicRule or a condition");
  });

  it("has the rules of each collection kind [api:rule.kind.list] [api:rule.kind.view] [api:rule.kind.create] [api:rule.kind.update] [api:rule.kind.delete] [api:rule.kind.auth] [api:rule.kind.manage] [api:rule.kind.mfa]", () => {
    const all = ["list", "view", "create", "update", "delete", "auth", "manage", "mfa"];
    for (const [target, kinds] of [[TOTALS, all.slice(0, 2)], [POSTS, all.slice(0, 5)], [MEMBERS, all]] as const) {
      for (const kind of all) {
        const build = () => untyped(compileRule)(target, kind, eq(target.id, "x"));
        if (kinds.includes(kind)) expect(build()).toBe('id = "x"');
        else refused(build, `has no ${kind} rule`);
      }
    }
    refused(() => untyped(compileRule)(TOTALS, "create", null));
    refused(() => untyped(compileRule)(POSTS, "toString", null));
    refused(() => untyped(compileRule)(table("plain", { id: f.text() }), "list", null));
  });

  it("refuses the values PocketBase refuses or changes", () => {
    refused(() => untyped(compileRule)(MEMBERS, "manage", publicRule), "empty manage rule");
    refused(() => untyped(compileRule)(MEMBERS, "mfa", null), "stores null as the empty MFA rule");
    expect(compileRule(MEMBERS, "manage", null)).toBeNull();
    expect(compileRule(MEMBERS, "mfa", publicRule)).toBe("");
    expect(compileRule(MEMBERS, "auth", null)).toBeNull();
    expect(compileRule(MEMBERS, "auth", publicRule)).toBe("");
  });
});

describe("literals", () => {
  it("writes every value inline and escapes text", () => {
    expect(text(eq(POSTS.title, `a"b'c\\d\n\r\t%_{:p0}`))).toBe(`title = "a\\"b'c\\\\d\\n\\r\\t%_{:p0}"`);
    expect(text(POSTS.title.contains("5%_\\"))).toBe('title ~ "%5\\\\%\\\\_\\\\\\\\%"');
    expect(text(POSTS.title.in(["a", "b"]))).toBe('title = "a" || title = "b"');
    expect(text(and(POSTS.published.eq(true), eq(POSTS.meta, null)))).toBe("published = true && meta = null");
    expect(text(eq(POSTS.title, "한글 😀 \u2028\u0001"))).toBe('title = "한글 😀 \u2028\u0001"');
    expect(text(filter`title = ${"x"}`)).toBe('title = "x"');
    expect(text(lt(POSTS.created, new Date("2026-01-02T00:00:00Z")))).toBe('created < "2026-01-02 00:00:00.000Z"');
    expect(text(eq(strftime("%Y", POSTS.created), "2026"))).toBe('strftime("%Y", created) = "2026"');
  });

  it("writes numbers without an exponent", () => {
    for (const [value, written] of [
      [0, "0"], [-0, "0"], [-1.5, "-1.5"], [1e21, "1000000000000000000000"], [-1.25e22, "-12500000000000000000000"], [1e-7, "0.0000001"], [-1.234e-8, "-0.00000001234"],
    ] as const) expect(text(eq(POSTS.score, value))).toBe(`score = ${written}`);
    for (const value of [Number.MAX_VALUE, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, 1.7976931348623157e-300]) {
      const written = (text(eq(POSTS.score, value))).slice("score = ".length);
      expect(written).toMatch(/^\d+(\.\d+)?$/);
      expect(Number(written)).toBe(value);
    }
  });

  it("refuses what the rule text cannot hold", () => {
    for (const bad of ["a\0b", "\ud800", "x\udc00y"]) refused(() => text(eq(POSTS.title, bad)), "cannot be written into a rule");
    for (const bad of [NaN, Infinity, -Infinity]) refused(() => text(eq(POSTS.score, bad)), "cannot be written into a rule");
    refused(() => text(untyped(eq)(POSTS.title, new Uint8Array([1]))), "BLOB");
    refused(() => text(POSTS.score.isNull() as never), "SQL conditions");
    refused(() => text(POSTS.score.between(1, 2) as never), "SQL-only");
  });

  it("writes comments before the expression and none that breaks a list rule", () => {
    expect(text(comment(eq(POSTS.score, 1), "it's (one"))).toBe("// it's (one\nscore = 1");
    expect(compileRule(POSTS, "list", comment(eq(POSTS.title, "// ("), "plain"))).toBe('// plain\ntitle = "// ("');
    for (const bad of ["it's", 'a "', "a )", "(b"]) refused(() => compileRule(POSTS, "list", and(eq(POSTS.score, 1), comment(eq(POSTS.score, 2), bad))), "comment of a list rule");
  });
});

describe("request operands", () => {
  it("names the context and the method [api:rule.request.context] [api:rule.request.method] [api:rule.request.context.default] [api:rule.request.context.expand] [api:rule.request.context.realtime] [api:rule.request.context.protectedFile] [api:rule.request.context.batch] [api:rule.request.context.oauth2] [api:rule.request.context.otp] [api:rule.request.context.password]", () => {
    for (const context of ["default", "expand", "realtime", "protectedFile", "batch", "oauth2", "otp", "password"] as const) {
      expect(text(eq(request.context, context))).toBe(`@request.context = "${context}"`);
    }
    expect(text(not(eq(request.method, "GET")))).toBe('@request.method != "GET"');
  });

  it("names query parameters and headers [api:rule.request.query] [api:rule.request.headers] [api:rule.modifier.static-lower]", () => {
    expect(text(eq(request.query("page_2"), "x"))).toBe('@request.query.page_2 = "x"');
    expect(text(eq(lower(request.query("Q")), "x"))).toBe('@request.query.Q:lower = "x"');
    expect(text(eq(lower(request.headers("x_token")), POSTS.title))).toBe("@request.headers.x_token:lower = title");
    for (const bad of ["", "a.b", "a:lower", "a-b", "a b", "é", "a = 1 ||"]) {
      refused(() => untyped(request.query)(bad));
      refused(() => untyped(request.headers)(bad));
    }
    refused(() => untyped(request.headers)("X_Token"), "x_token");
  });

  it("names the signed-in record's fields and relations [api:rule.request.auth-field] [api:rule.request.auth-relation]", () => {
    expect(text(eq(POSTS.author, request.auth.id))).toBe("author = @request.auth.id");
    expect(text(and(eq(request.auth.collectionName, "members"), eq(request.auth.verified, true), ne(request.auth.email, "")))).toBe(
      '@request.auth.collectionName = "members" && @request.auth.verified = true && @request.auth.email != ""',
    );
    expect(text(eq(me(MEMBERS.nickname), "x"))).toBe('@request.auth.nickname = "x"');
    expect(text(eq(lower(me(path(MEMBERS.team, TEAMS.title))), "x"))).toBe('@request.auth.team.title:lower = "x"');
    expect(text(eq(path(me(MEMBERS.team), TEAMS.title), "x"))).toBe('@request.auth.team.title = "x"');
    expect(text(not(anyEq(me(via(POSTS.editors, POSTS.id)), POSTS.id)))).toBe("@request.auth.posts_via_editors.id != id");
    refused(() => untyped(request.auth)(POSTS), "no auth collection");
    for (const bad of [POSTS.title, via(POSTS.author), "nickname", undefined, request.auth.id]) refused(() => untyped(me)(bad), "@request.auth takes a field of members");
    refused(() => untyped(eq)(me(MEMBERS.password), "x"), "password");
  });

  it("names the submitted fields and relations [api:rule.request.body-field] [api:rule.request.body-relation]", () => {
    expect(text(eq(request.body(POSTS.title), POSTS.title))).toBe("@request.body.title = title");
    expect(text(eq(request.body(path(POSTS.author, MEMBERS.nickname)), "x"))).toBe('@request.body.author.nickname = "x"');
    expect(text(eq(path(request.body(POSTS.author), path(MEMBERS.team, TEAMS.title)), "x"))).toBe('@request.body.author.team.title = "x"');
    expect(text(eq(jsonPath(request.body(POSTS.meta), "views"), 1))).toBe("@request.body.meta.views = 1");
    expect(text(anyEq(request.body(path(POSTS.author, via(POSTS.author, POSTS.title))), "x"))).toBe('@request.body.author.posts_via_author.title ?= "x"');
    expect(placeText(lt(geoDistance(lon(request.body(PLACES.spot)), lat(request.body(PLACES.spot)), 1, 2), 5))).toBe("geoDistance(@request.body.spot.lon, @request.body.spot.lat, 1, 2) < 5");
    refused(() => untyped(request.body)(via(COMMENTS.post, COMMENTS.message)), "no back-relations");
    for (const bad of [via(COMMENTS.post), request.auth.id, request.body(POSTS.title), collectionRef(POSTS)(POSTS.title), "title", undefined]) refused(() => untyped(request.body)(bad), "@request.body takes");
  });

  it("takes :lower, :length and :each where PocketBase has them [api:rule.modifier.lower] [api:rule.modifier.length] [api:rule.modifier.each]", () => {
    expect(text(eq(lower(request.body(POSTS.title)), "x"))).toBe('@request.body.title:lower = "x"');
    expect(text(not(gt(length(request.body(POSTS.editors)), 2)))).toBe("@request.body.editors:length <= 2");
    expect(text(anyEq(each(request.body(POSTS.editors)), request.auth.id))).toBe("@request.body.editors:each ?= @request.auth.id");
    expect(text(eq(request.body(POSTS.tags), "news"))).toBe('@request.body.tags:each = "news"');
    expect(text(not(eq(request.body(POSTS.tags), "news")))).toBe('@request.body.tags:each ?!= "news"');
    expect(text(eq(length(request.body(POSTS.author)), 1))).toBe("@request.body.author:length = 1");
  });

  it("asks whether a value was sent or changed [api:rule.modifier.isset] [api:rule.modifier.changed]", () => {
    expect(text(isset(request.body(POSTS.title)))).toBe("@request.body.title:isset = true");
    expect(text(not(isset(request.body(POSTS.tags))))).toBe("@request.body.tags:isset != true");
    expect(text(isset(jsonPath(request.body(POSTS.meta), "views")))).toBe("@request.body.meta.views:isset = true");
    expect(text(or(isset(request.query("q")), isset(request.headers("x_token"))))).toBe("@request.query.q:isset = true || @request.headers.x_token:isset = true");
    expect(placeText(and(isset(request.body(PLACES.secret)), isset(request.body(PLACES.spot)), isset(request.body(PLACES.next))))).toBe(
      "@request.body.secret:isset = true && @request.body.spot:isset = true && @request.body.next:isset = true",
    );
    expect(text(not(changed(request.body(POSTS.author))))).toBe("@request.body.author:changed != true");
    expect(text(changed(request.body(POSTS.tags)))).toBe("@request.body.tags:changed = true");
  });

  it("refuses modifiers where PocketBase refuses or ignores them [api:rule.modifier.refused-static]", () => {
    const query = request.query("q");
    for (const modify of [length, each, (field: unknown) => untyped(jsonPath)(field, "a"), changed]) refused(() => untyped(modify)(query));
    for (const bare of [request.context, request.method, request.auth.collectionName, request.auth.collectionId]) {
      for (const modify of [lower, length, each, isset, changed]) refused(() => untyped(modify)(bare));
    }
    const nested = path(request.body(PLACES.next), PLACES.marks);
    for (const bad of [request.auth.id, me(MEMBERS.nickname), POSTS.title, nested, jsonPath(POSTS.meta, "views"), lower(request.body(POSTS.title)), length(request.body(POSTS.tags)), lon(request.body(PLACES.spot)), "q"]) {
      refused(() => untyped(isset)(bad), "isset() takes");
    }
    for (const bad of [request.auth.id, POSTS.title, nested, jsonPath(request.body(POSTS.meta), "views"), query]) refused(() => untyped(changed)(bad), "changed() takes");
    for (const always of [PLACES.secret, PLACES.spot]) refused(() => untyped(changed)(request.body(always)), "whenever it is submitted");
    refused(() => untyped(length)(request.body(POSTS.title)));
    refused(() => untyped(lower)(request.body(POSTS.tags)));
  });
});

describe("the collection of a rule", () => {
  it("refuses fields and body fields of another collection [api:rule.refused-invalid]", () => {
    for (const condition of [eq(TEAMS.title, "x"), and(eq(POSTS.score, 1), not(eq(TEAMS.title, "x"))), eq(request.body(TEAMS.title), "x"), isset(request.body(TEAMS.title)), TEAMS.title.in(["x"]), eq(lower(TEAMS.title), "x"), filter`${TEAMS.title} = 1`]) {
      refused(() => text(condition as never), "teams.title is no field of posts");
    }
    expect(compileRule(TEAMS, "view", eq(request.body(TEAMS.title), "x"))).toBe('@request.body.title = "x"');
  });

  it("takes references to other collections, each alias for one [api:rule.collection-reference]", () => {
    const member = collectionRef(MEMBERS, "m");
    expect(text(and(anyEq(member(MEMBERS.id), request.auth.id), anyEq(member(MEMBERS.team), POSTS.id)))).toBe("@collection.members:m.id ?= @request.auth.id && @collection.members:m.team ?= id");
    refused(() => text(and(anyEq(member(MEMBERS.id), "x"), anyEq(collectionRef(TEAMS, "m")(TEAMS.id), "x"))), "share one alias");
    expect(text(superuserFilter(anyEq(member(MEMBERS.id), "x")))).toBe('@collection.members:m.id ?= "x"');
  });
});

describe("request operands in queries", () => {
  const own = eq(POSTS.author, request.auth.id);
  const sent = isset(request.body(POSTS.title));

  it("are refused by JSVM queries, SQL and unmarked SDK queries before a request [api:filter.request.refused-client]", () => {
    const service = vi.fn();
    const query = createRecords({ filter: (raw: string) => raw, collection: service } as unknown as SdkClient).from(POSTS);
    for (const condition of [own, sent, and(superuserFilter(own), sent), eq(request.context, "default")]) {
      refused(() => query.where(condition as never).fetchAll(), "outside superuserFilter()");
      refused(() => compileFilter(condition as never), "queries take no @request operands");
      refused(() => compileFilter(superuserFilter(condition) as never), "queries take no @request operands");
      refused(() => select(POSTS.id).from(POSTS).where(condition as never).compile());
    }
    expect(service).not.toHaveBeenCalled();
  });

  it("are sent inside superuserFilter() [api:filter.request.superuser]", () => {
    const query = recordQuery().from(POSTS).where(superuserFilter(or(own, not(sent), like(request.body(POSTS.title), "x"))) as never);
    expect(compileRecordQuery(query, "sdk")).toMatchObject({
      filter: "author = @request.auth.id || (@request.body.title:isset != true) || @request.body.title ~ {:p0}",
      params: { p0: "x" },
    });
  });
});
