import { describe, expect, it } from "vitest";
import { EMPTY_CONDITION, PbQueryError, and, collection, f, not, or, type RecordCondition } from "../src/index.js";
import {
  anyEq, anyGt, anyGte, anyLike, anyLt, anyLte, anyNe, anyNotLike, comment, compileFilter, compileRecordQuery, eq, filter, gt, gte, like, lt, lte, ne, notLike, path, recordQuery, via,
} from "../src/filter.js";
import { fn, param, select } from "../src/sql.js";
import { COMMENTS, MEMBERS, POSTS, TEAMS } from "./record-fixture.js";

const text = (condition: RecordCondition) => compileFilter(condition).expression;
const editors = path(POSTS.editors, MEMBERS.nickname);

describe("filter operators", () => {
  it("renders every sign and its complement under not() [api:filter.sign.eq] [api:filter.sign.neq] [api:filter.sign.lt] [api:filter.sign.lte] [api:filter.sign.gt] [api:filter.sign.gte] [api:filter.sign.like] [api:filter.sign.not-like]", () => {
    const cases = [
      [eq(POSTS.score, 1), "=", "!="],
      [ne(POSTS.score, 1), "!=", "="],
      [lt(POSTS.score, 1), "<", ">="],
      [lte(POSTS.score, 1), "<=", ">"],
      [gt(POSTS.score, 1), ">", "<="],
      [gte(POSTS.score, 1), ">=", "<"],
      [like(POSTS.title, "x"), "~", "!~"],
      [notLike(POSTS.title, "x"), "!~", "~"],
    ] as const;
    for (const [condition, sign, complement] of cases) {
      const name = sign.includes("~") ? "title" : "score";
      expect(text(condition)).toBe(`${name} ${sign} {:p0}`);
      expect(text(not(condition))).toBe(`${name} ${complement} {:p0}`);
      expect(text(not(not(condition)))).toBe(`${name} ${sign} {:p0}`);
      expect(Object.isFrozen(condition) && Object.isFrozen(condition.node)).toBe(true);
    }
  });

  it("renders every any-of sign; not() turns any into all for several values [api:filter.sign.any-eq] [api:filter.sign.any-neq] [api:filter.sign.any-lt] [api:filter.sign.any-lte] [api:filter.sign.any-gt] [api:filter.sign.any-gte] [api:filter.sign.any-like] [api:filter.sign.any-not-like]", () => {
    const cases = [
      [anyEq(editors, "x"), eq(editors, "x"), "=", "!="],
      [anyNe(editors, "x"), ne(editors, "x"), "!=", "="],
      [anyLt(editors, "x"), lt(editors, "x"), "<", ">="],
      [anyLte(editors, "x"), lte(editors, "x"), "<=", ">"],
      [anyGt(editors, "x"), gt(editors, "x"), ">", "<="],
      [anyGte(editors, "x"), gte(editors, "x"), ">=", "<"],
      [anyLike(editors, "x"), like(editors, "x"), "~", "!~"],
      [anyNotLike(editors, "x"), notLike(editors, "x"), "!~", "~"],
    ] as const;
    for (const [any, all, sign, complement] of cases) {
      expect(text(any)).toBe(`editors.nickname ?${sign} {:p0}`);
      expect(text(not(any))).toBe(`editors.nickname ${complement} {:p0}`);
      expect(text(all)).toBe(`editors.nickname ${sign} {:p0}`);
      expect(text(not(all))).toBe(`editors.nickname ?${complement} {:p0}`);
    }
    // With one value on each side both forms mean the same, so the form stays.
    expect(text(not(anyEq(POSTS.score, 1)))).toBe("score ?!= {:p0}");
    // A value on the left does not hide the several values on the right.
    expect(text(not(eq("x", editors)))).toBe("{:p0} ?!= editors.nickname");
  });

  it("takes fields, paths and values on either side", () => {
    expect(compileFilter(eq("x", POSTS.title))).toEqual({ expression: "{:p0} = title", params: { p0: "x" } });
    expect(text(gt(POSTS.created, POSTS.title))).toBe("created > title");
    expect(text(like(path(POSTS.author, MEMBERS.nickname), POSTS.title))).toBe("author.nickname ~ title");
    expect(text(anyLike(via(COMMENTS.post, COMMENTS.message), POSTS.title))).toBe("comments_via_post.message ?~ title");
    expect(text(anyEq(POSTS.tags, "news"))).toBe("tags:each ?= {:p0}");
    expect(text(eq(POSTS.editors, POSTS.author))).toBe("editors:each = author");
    expect(text(eq(POSTS.meta, 1))).toBe("meta = {:p0}");
    expect(compileFilter(gte(POSTS.created, new Date(0))).params).toEqual({ p0: "1970-01-01 00:00:00.000Z" });
    expect(compileFilter(eq(1, 2))).toEqual({ expression: "{:p0} = {:p1}", params: { p0: 1, p1: 2 } });
  });

  it("writes true, false and null as literals and binds text and numbers [api:filter.literal.true] [api:filter.literal.false] [api:filter.literal.null] [api:filter.literal.number] [api:filter.literal.text-double] [api:filter.literal.text-single] [api:filter.literal.text-escape] [api:filter.parameter] [api:filter.parameter.null]", () => {
    const hostile = `{:p1} " ' \\ \n || 1 = 1 // `;
    expect(compileFilter(and(eq(POSTS.published, true), ne(false, POSTS.published), eq(POSTS.meta, null), ne(null, POSTS.author), eq(POSTS.score, -1.5), eq(POSTS.title, hostile)))).toEqual({
      expression: "published = true && false != published && meta = null && null != author && score = {:p0} && title = {:p1}",
      params: { p0: -1.5, p1: hostile },
    });
  });

  it("passes a pattern on as it is, where contains() escapes it [api:filter.like.auto-wildcard] [api:filter.like.explicit-wildcard] [api:filter.like.field-pattern]", () => {
    expect(compileFilter(or(like(POSTS.title, "a_b"), like(POSTS.title, "a%_\\%"), POSTS.title.contains("a%_"), like(POSTS.title, MEMBERS.nickname as never)))).toEqual({
      expression: "title ~ {:p0} || title ~ {:p1} || title ~ {:p2} || title ~ nickname",
      params: { p0: "a_b", p1: "a%_\\%", p2: "%a\\%\\_%" },
    });
  });

  it("compares with empty text like isEmpty() [api:filter.empty.equal] [api:filter.empty.not-equal]", () => {
    expect(compileFilter(eq(POSTS.title, ""))).toEqual({ expression: "title = {:p0}", params: { p0: "" } });
    expect(compileFilter(ne(POSTS.title, ""))).toEqual({ expression: "title != {:p0}", params: { p0: "" } });
    expect(text(POSTS.title.isEmpty())).toBe('title = ""');
    expect(text(POSTS.title.isNotEmpty())).toBe('title != ""');
  });

  it("joins and groups with the existing conditions and numbers their parameters together [api:filter.join.and] [api:filter.join.or] [api:filter.join.precedence] [api:filter.group]", () => {
    const condition = or(POSTS.title.eq("a"), and(gt(POSTS.score, 1), or(anyEq(POSTS.tags, "news"), POSTS.score.in([2, 3]))));
    expect(compileFilter(condition)).toEqual({
      expression: "title = {:p0} || (score > {:p1} && (tags:each ?= {:p2} || (score = {:p3} || score = {:p4})))",
      params: { p0: "a", p1: 1, p2: "news", p3: 2, p4: 3 },
    });
    expect(text(not(condition))).toBe("title != {:p0} && (score <= {:p1} || (tags:each != {:p2} && (score != {:p3} && score != {:p4})))");
    expect(text(eq(POSTS.score, 1).and(eq(POSTS.published, true)).or(lt(POSTS.score, 0)))).toBe("(score = {:p0} && published = true) || score < {:p1}");
    expect(text(filter`${eq(POSTS.score, 1)} || ${POSTS.title} = ${"x"}`)).toBe("(score = {:p0}) || title = {:p1}");
    expect(compileRecordQuery(recordQuery().from(POSTS).where(gt(POSTS.score, 1))).filter).toBe("score > {:p0}");
  });

  it("puts comments on their own lines before the expression, outside every group [api:filter.comment]", () => {
    const one = comment(eq(POSTS.score, 1), `it's ) "one" {:p0}`);
    expect(compileFilter(one)).toEqual({ expression: `// it's ) "one" {:p0}\nscore = {:p0}`, params: { p0: 1 } });
    const nested = and(or(one, comment(gt(POSTS.score, 5), "two")), not(comment(or(eq(POSTS.published, true), lt(POSTS.score, 9)), "three")));
    expect(compileFilter(nested)).toEqual({
      expression: `// it's ) "one" {:p0}\n// two\n// three\n(score = {:p0} || score > {:p1}) && (published != true && score >= {:p2})`,
      params: { p0: 1, p1: 5, p2: 9 },
    });
    expect(text(and(comment(or(eq(POSTS.score, 1), eq(POSTS.score, 2)), "kept in a group"), eq(POSTS.published, true)))).toBe(
      "// kept in a group\n(score = {:p0} || score = {:p1}) && published = true",
    );
    expect(text(filter`${one} && ${POSTS.published.eq(true)}`)).toBe(`// it's ) "one" {:p0}\n(score = {:p0}) && (published = {:p1})`);
    expect(text(one)).toBe(text(one));
    expect(comment(EMPTY_CONDITION, "no filter")).toBe(EMPTY_CONDITION);
  });

  it.each(["\n", "\r", "\u2028", "\u2029", "\0"])("refuses %j in a comment", (end) => {
    expect(() => comment(eq(POSTS.score, 1), `a${end}|| 1 = 1`)).toThrow(PbQueryError);
  });

  it("adds no limit of its own [api:filter.limit.length] [api:filter.limit.expressions]", () => {
    expect(text(or(...Array.from({ length: 201 }, (_, i) => eq(POSTS.score, i)))).split(" || ")).toHaveLength(201);
    expect(compileFilter(like(POSTS.title, "x".repeat(4000))).params.p0).toHaveLength(4000);
  });

  it("refuses operands that are no filter value", () => {
    const FILES = collection("files", "auth", { id: f.text(), secret: f.password(), place: f.geoPoint() });
    const refused: unknown[] = [undefined, new Uint8Array([1]), [1], {}, () => 1, 1n, Symbol("x"), fn.lower(POSTS.title), param.text("x"), POSTS.title.as("t"), POSTS, FILES.secret, FILES.place, via(COMMENTS.post), eq(POSTS.score, 1)];
    for (const operand of refused) {
      for (const build of [eq, anyEq, gt, like]) {
        expect(() => build(POSTS.title, operand as never)).toThrow(PbQueryError);
        expect(() => build(operand as never, "x" as never)).toThrow(PbQueryError);
      }
    }
  });

  it("is refused by the SQL compiler, alone and in a group", () => {
    const conditions = [eq(POSTS.score, 1), comment(eq(POSTS.score, 1), "x"), and(POSTS.score.eq(1), anyEq(POSTS.score, 2)), not(like(POSTS.title, "x")), filter`score = 1`];
    for (const condition of conditions) expect(() => select(POSTS.id).from(POSTS).where(condition as never).compile()).toThrow(PbQueryError);
  });

  it("leaves the text of the existing conditions unchanged", () => {
    expect(text(not(and(POSTS.tags.any().eq("news"), path(POSTS.author, path(MEMBERS.team, TEAMS.title)).eq("x"))))).toBe("tags:each != {:p0} || author.team.title != {:p1}");
    expect(compileFilter(POSTS.published.eq(true))).toEqual({ expression: "published = {:p0}", params: { p0: true } });
  });
});
