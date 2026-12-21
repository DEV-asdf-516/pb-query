import { describe, expectTypeOf, it } from "vitest";
import { alias, and, collection, f, not, type Condition } from "../src/index.js";
import {
  anyEq, changed, collectionRef, compileFilter, compileRule, each, eq, gt, isset, jsonPath, length, lon, lower, path, publicRule, request, superuserFilter, via,
  type RequestContext, type RequestTarget, type RuleKind, type RuleKindOf,
} from "../src/filter.js";
import { createRecords as createJsvmRecords, type JsvmApp } from "../src/jsvm.js";
import { createRecords, type SdkClient } from "../src/sdk.js";
import { select } from "../src/sql.js";
import { COMMENTS, DAILY_TOTALS, MEMBERS, POSTS, TEAMS } from "./record-fixture.js";

const TOTALS = collection("totals", "view", { id: f.text(), total: f.number() });
const PLACES = collection("places", "base", { id: f.text(), spot: f.geoPoint(), secret: f.password(), meta: f.json<{ a: string }>(), next: f.relation<{ id: string }, "places">("places") });
const me = request.auth(MEMBERS);

describe("rule types", () => {
  it("give each collection kind its rules [api:rule.kind.list] [api:rule.kind.view] [api:rule.kind.create] [api:rule.kind.update] [api:rule.kind.delete] [api:rule.kind.auth] [api:rule.kind.manage] [api:rule.kind.mfa]", () => {
    expectTypeOf<RuleKindOf<typeof MEMBERS>>().toEqualTypeOf<RuleKind>();
    expectTypeOf<RuleKindOf<typeof POSTS>>().toEqualTypeOf<"list" | "view" | "create" | "update" | "delete">();
    expectTypeOf<RuleKindOf<typeof TOTALS>>().toEqualTypeOf<"list" | "view">();
    const check = () => {
      // @ts-expect-error: a view has no create rule
      compileRule(TOTALS, "create", null);
      // @ts-expect-error: a base collection has no auth rule
      compileRule(POSTS, "auth", null);
      // @ts-expect-error: an SQL table has no rules
      compileRule(DAILY_TOTALS, "list", null);
      // @ts-expect-error: PocketBase refuses an empty manage rule
      compileRule(MEMBERS, "manage", publicRule);
      // @ts-expect-error: the MFA rule has no null
      compileRule(MEMBERS, "mfa", null);
      compileRule(MEMBERS, "manage", null);
      compileRule(MEMBERS, "mfa", publicRule);
    };
    void check;
  });

  it("keep null, the empty rule and a condition apart [api:rule.value.null] [api:rule.value.empty] [api:rule.value.expression]", () => {
    const condition = eq(POSTS.score, 1);
    expectTypeOf(compileRule(POSTS, "list", null)).toEqualTypeOf<null>();
    expectTypeOf(compileRule(POSTS, "list", publicRule)).toEqualTypeOf<"">();
    expectTypeOf(compileRule(POSTS, "list", condition)).toEqualTypeOf<string>();
    const check = (rule: typeof condition | null) => {
      expectTypeOf(compileRule(POSTS, "list", rule)).toEqualTypeOf<string | null>();
      // @ts-expect-error: a rule is no text
      compileRule(POSTS, "list", "");
      // @ts-expect-error: a rule is no text
      compileRule(POSTS, "list", "id = 1");
      // @ts-expect-error: null is written out
      compileRule(POSTS, "list", undefined);
      // @ts-expect-error: an SQL condition
      compileRule(POSTS, "list", POSTS.score.isNull());
    };
    void check;
  });

  it("take fields of the rule's collection only [api:rule.refused-invalid] [api:rule.collection-reference]", () => {
    const check = () => {
      // @ts-expect-error: a field of another collection
      compileRule(POSTS, "list", eq(TEAMS.title, "x"));
      // @ts-expect-error: a body field of another collection
      compileRule(POSTS, "create", eq(request.body(TEAMS.title), "x"));
      // @ts-expect-error: a body field of another collection
      compileRule(POSTS, "create", and(eq(POSTS.score, 1), not(isset(request.body(TEAMS.title)))));
      compileRule(POSTS, "create", and(eq(POSTS.score, 1), isset(request.body(POSTS.title)), eq(request.context, "default"), POSTS.title.eq("x")));
      compileRule(POSTS, "list", anyEq(collectionRef(TEAMS)(TEAMS.title), POSTS.title));
      compileRule(POSTS, "list", superuserFilter(anyEq(collectionRef(TEAMS)(TEAMS.title), request.auth.id)));
      const other = alias(POSTS, "other");
      compileRule(other, "update", changed(request.body(other.title)));
    };
    void check;
  });
});

describe("request operand types", () => {
  it("know the contexts and methods [api:rule.request.context] [api:rule.request.method] [api:rule.request.context.default] [api:rule.request.context.expand] [api:rule.request.context.realtime] [api:rule.request.context.protectedFile] [api:rule.request.context.batch] [api:rule.request.context.oauth2] [api:rule.request.context.otp] [api:rule.request.context.password]", () => {
    expectTypeOf<RequestContext>().toEqualTypeOf<"default" | "expand" | "realtime" | "protectedFile" | "batch" | "oauth2" | "otp" | "password">();
    expectTypeOf(eq(request.context, "protectedFile")).toEqualTypeOf<Condition<RequestTarget, never>>();
    const check = () => {
      for (const context of ["default", "expand", "realtime", "protectedFile", "batch", "oauth2", "otp", "password"] as const) eq(request.context, context);
      eq("PATCH", request.method);
      // @ts-expect-error: no such context
      eq(request.context, "file");
      // @ts-expect-error: methods are upper case
      eq(request.method, "get");
      // @ts-expect-error: no modifiers
      lower(request.context);
      // @ts-expect-error: no modifiers
      lower(request.method);
      // @ts-expect-error: always sent
      isset(request.context);
    };
    void check;
  });

  it("read query parameters and headers as text [api:rule.request.query] [api:rule.request.headers] [api:rule.modifier.static-lower] [api:rule.modifier.refused-static]", () => {
    expectTypeOf(eq(lower(request.headers("x_token")), POSTS.title)).toEqualTypeOf<Condition<RequestTarget, "posts">>();
    expectTypeOf(isset(request.query("Page"))).toEqualTypeOf<Condition<RequestTarget, never>>();
    const check = (name: string) => {
      request.query(name);
      request.headers(name);
      // @ts-expect-error: the parameters are no nested object
      request.query("a.b");
      // @ts-expect-error: PocketBase stores X-Token as x_token
      request.headers("X-Token");
      // @ts-expect-error: PocketBase stores header names in lower case
      request.headers("Authorization");
      // @ts-expect-error: a text
      eq(request.query("page"), 1);
      // @ts-expect-error: one text has no length
      length(request.query("q"));
      // @ts-expect-error: one text
      each(request.headers("x_token"));
      // @ts-expect-error: only a body field
      changed(request.query("q"));
    };
    void check;
  });

  it("type the signed-in record by its collection [api:rule.request.auth-field] [api:rule.request.auth-relation]", () => {
    expectTypeOf(eq(POSTS.author, request.auth.id)).toEqualTypeOf<Condition<RequestTarget, "posts">>();
    expectTypeOf(eq(me(path(MEMBERS.team, TEAMS.title)), "x")).toEqualTypeOf<Condition<RequestTarget, never>>();
    expectTypeOf(anyEq(me(via(POSTS.editors, POSTS.title)), "x")).toEqualTypeOf<Condition<RequestTarget, never>>();
    const check = () => {
      eq(path(me(MEMBERS.team), TEAMS.title), "x");
      eq(request.auth.verified, true);
      // @ts-expect-error: no auth collection
      request.auth(POSTS);
      // @ts-expect-error: a field of another collection
      me(POSTS.title);
      // @ts-expect-error: a back-relation without a field
      me(via(POSTS.author));
      // @ts-expect-error: a password
      eq(me(MEMBERS.password), "x");
      // @ts-expect-error: another domain
      eq(request.auth.verified, "yes");
      // @ts-expect-error: PocketBase finds no field of this name
      lower(request.auth.collectionName);
      // @ts-expect-error: PocketBase ignores :isset here
      isset(request.auth.id);
      // @ts-expect-error: PocketBase ignores :isset here
      isset(me(MEMBERS.nickname));
      // @ts-expect-error: PocketBase ignores :changed here
      changed(me(MEMBERS.nickname));
    };
    void check;
  });

  it("type the body by the rule's collection [api:rule.request.body-field] [api:rule.request.body-relation]", () => {
    expectTypeOf(eq(request.body(POSTS.title), "x")).toEqualTypeOf<Condition<RequestTarget, "posts">>();
    expectTypeOf(eq(request.body(path(POSTS.author, MEMBERS.nickname)), "x")).toEqualTypeOf<Condition<RequestTarget, "posts">>();
    expectTypeOf(eq(path(request.body(POSTS.author), MEMBERS.nickname), "x")).toEqualTypeOf<Condition<RequestTarget, "posts">>();
    const check = () => {
      anyEq(request.body(POSTS.tags), "news");
      eq(jsonPath(request.body(POSTS.meta), "views"), 1);
      // @ts-expect-error: not one of the select's values
      anyEq(request.body(POSTS.tags), "sport");
      // @ts-expect-error: another domain
      eq(request.body(POSTS.score), "1");
      // @ts-expect-error: no such key
      jsonPath(request.body(POSTS.meta), "missing");
      // @ts-expect-error: a body has no back-relations
      request.body(via(COMMENTS.post, COMMENTS.message));
      // @ts-expect-error: a back-relation
      request.body(via(COMMENTS.post));
      // @ts-expect-error: no field of a collection
      request.body(request.auth.id);
      // @ts-expect-error: a body field already
      request.body(request.body(POSTS.title));
      // @ts-expect-error: no field of the collection itself
      request.body(collectionRef(POSTS)(POSTS.title));
    };
    void check;
  });

  it("take modifiers where PocketBase has them [api:rule.modifier.isset] [api:rule.modifier.changed] [api:rule.modifier.lower] [api:rule.modifier.length] [api:rule.modifier.each]", () => {
    expectTypeOf(isset(request.body(POSTS.title))).toEqualTypeOf<Condition<RequestTarget, "posts">>();
    expectTypeOf(changed(request.body(POSTS.author))).toEqualTypeOf<Condition<RequestTarget, "posts">>();
    expectTypeOf(isset(jsonPath(request.body(POSTS.meta), "views"))).toEqualTypeOf<Condition<RequestTarget, "posts">>();
    const check = () => {
      eq(lower(request.body(POSTS.title)), "x");
      gt(length(request.body(POSTS.editors)), 1);
      anyEq(each(request.body(POSTS.editors)), request.auth.id);
      isset(request.body(PLACES.secret));
      isset(request.body(PLACES.next));
      // @ts-expect-error: a title has no length
      length(request.body(POSTS.title));
      // @ts-expect-error: several values have no text
      lower(request.body(POSTS.tags));
      // @ts-expect-error: ignored behind a relation
      isset(request.body(path(POSTS.author, MEMBERS.nickname)));
      // @ts-expect-error: ignored behind a relation
      isset(path(request.body(POSTS.author), MEMBERS.nickname));
      // @ts-expect-error: ignored behind a relation
      isset(jsonPath(request.body(path(PLACES.next, PLACES.meta)), "a"));
      // @ts-expect-error: ignored behind a relation
      isset(jsonPath(path(request.body(PLACES.next), PLACES.meta), "a"));
      // @ts-expect-error: one modifier only
      isset(lower(request.body(POSTS.title)));
      // @ts-expect-error: one modifier only
      isset(length(request.body(POSTS.tags)));
      // @ts-expect-error: ask for the whole geoPoint
      isset(lon(request.body(PLACES.spot)));
      // @ts-expect-error: no request operand
      isset(POSTS.title);
      // @ts-expect-error: no request operand
      changed(POSTS.title);
      // @ts-expect-error: ignored behind a relation
      changed(request.body(path(POSTS.author, MEMBERS.nickname)));
      // @ts-expect-error: a password always counts as changed
      changed(request.body(PLACES.secret));
      // @ts-expect-error: a geoPoint always counts as changed
      changed(request.body(PLACES.spot));
    };
    void check;
  });

  it("stay out of ordinary queries [api:filter.request.refused-client] [api:filter.request.superuser]", () => {
    const own = eq(POSTS.author, request.auth.id);
    const sent = isset(request.body(POSTS.title));
    const check = (pb: SdkClient, app: JsvmApp) => {
      const sdk = createRecords(pb).from(POSTS);
      // @ts-expect-error: not marked
      sdk.where(own);
      // @ts-expect-error: not marked
      sdk.where(sent);
      sdk.where(superuserFilter(own));
      sdk.where(and(eq(POSTS.score, 1), superuserFilter(not(sent))));
      // @ts-expect-error: a body field of another collection
      sdk.where(superuserFilter(isset(request.body(TEAMS.title))));
      // @ts-expect-error: @request belongs in rules
      createJsvmRecords(app).from(POSTS).where(own);
      // @ts-expect-error: @request belongs in rules
      createJsvmRecords(app).from(POSTS).where(superuserFilter(sent));
      // @ts-expect-error: @request belongs in rules
      compileFilter(own);
      // @ts-expect-error: @request belongs in rules
      select(POSTS.id).from(POSTS).where(own);
    };
    void check;
  });
});
