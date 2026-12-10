import { describe, expect, it } from "vitest";
import { and, not, or } from "../src/index.js";
import { compileFilter, compileRecordQuery, path, recordQuery, via } from "../src/filter.js";
import { COMMENTS, MEMBERS, POSTS, TEAMS } from "./record-fixture.js";

describe("compileFilter", () => {
  it("renders comparisons with bound params in order of appearance", () => {
    expect(compileFilter(and(POSTS.score.gte(10), POSTS.title.ne("x"), POSTS.published.eq(true)))).toEqual({
      expression: "score >= {:p0} && title != {:p1} && published = {:p2}",
      params: { p0: 10, p1: "x", p2: true },
    });
  });

  it("parenthesizes nested groups to keep precedence", () => {
    const c = or(and(POSTS.score.gt(1), POSTS.score.lt(5)), and(POSTS.published.eq(true), or(POSTS.title.eq("a"), POSTS.title.eq("b"))));
    expect(compileFilter(c).expression).toBe(
      "(score > {:p0} && score < {:p1}) || (published = {:p2} && (title = {:p3} || title = {:p4}))",
    );
  });

  it("pushes not() down with De Morgan and operator complements", () => {
    expect(compileFilter(not(and(POSTS.score.lt(1), or(POSTS.score.gt(9), POSTS.title.contains("a"))))).expression).toBe(
      "score >= {:p0} || (score <= {:p1} && title !~ {:p2})",
    );
    expect(compileFilter(not(not(POSTS.score.lte(3)))).expression).toBe("score <= {:p0}");
    expect(compileFilter(not(POSTS.score.ne(3))).expression).toBe("score = {:p0}");
    expect(compileFilter(not(POSTS.title.isEmpty())).expression).toBe(`title != ""`);
  });

  it("keeps quotes and filter syntax in values out of the expression", () => {
    const keyword = `it's "x" && id != '' || 1=1`;
    const compiled = compileFilter(POSTS.title.eq(keyword));
    expect(compiled).toEqual({ expression: "title = {:p0}", params: { p0: keyword } });
  });

  it("escapes LIKE wildcards and backslashes for contains/startsWith/endsWith", () => {
    expect(compileFilter(and(POSTS.title.contains(`50%_off \\ "x"`), POSTS.title.startsWith("a%"), POSTS.title.endsWith("_z")))).toEqual({
      expression: "title ~ {:p0} && title ~ {:p1} && title ~ {:p2}",
      params: { p0: `%50\\%\\_off \\\\ "x"%`, p1: "a\\%%", p2: "%\\_z" },
    });
  });

  it("renders empty conditions, empty IN and IN lists", () => {
    expect(compileFilter(and(undefined))).toEqual({ expression: "", params: {} });
    expect(compileFilter(POSTS.title.notIn([]))).toEqual({ expression: "", params: {} });
    class WithSlice extends Array<string> {
      override slice(): never[] {
        return [];
      }
    }
    class WithMap extends Array<string> {
      override map(): never[] {
        return [];
      }
    }
    for (const titles of [new WithSlice("a", "b"), new WithMap("a", "b")]) {
      expect(compileFilter(POSTS.title.in(titles))).toEqual(compileFilter(POSTS.title.in(["a", "b"])));
      expect(compileFilter(POSTS.title.notIn(titles))).toEqual(compileFilter(POSTS.title.notIn(["a", "b"])));
      expect(compileFilter(POSTS.title.notIn(titles)).params).toEqual({ p0: "a", p1: "b" });
    }
    expect(compileFilter(POSTS.title.in([])).expression).toBe("1 = 0");
    expect(compileFilter(not(POSTS.title.in([]))).expression).toBe("1 = 1");
    expect(compileFilter(and(POSTS.score.gt(0), POSTS.title.in(["a", "b"])))).toEqual({
      expression: "score > {:p0} && (title = {:p1} || title = {:p2})",
      params: { p0: 0, p1: "a", p2: "b" },
    });
    expect(compileFilter(POSTS.title.notIn(["a", "b"])).expression).toBe("title != {:p0} && title != {:p1}");
  });

  it("renders multi-value, emptiness, relation path and back-relation operators", () => {
    expect(compileFilter(POSTS.tags.any().eq("news")).expression).toBe("tags:each ?= {:p0}");
    expect(compileFilter(POSTS.tags.all().ne("news")).expression).toBe("tags:each != {:p0}");
    expect(compileFilter(not(POSTS.tags.any().eq("news"))).expression).toBe("tags:each != {:p0}");
    expect(compileFilter(not(POSTS.tags.all().eq("news"))).expression).toBe("tags:each ?!= {:p0}");
    expect(compileFilter(POSTS.editors.any().contains("m_")).params).toEqual({ p0: "%m\\_%" });
    expect(compileFilter(POSTS.tags.isEmpty()).expression).toBe("tags:length = 0");
    expect(compileFilter(POSTS.tags.isNotEmpty()).expression).toBe("tags:length > 0");
    expect(compileFilter(POSTS.author.isEmpty()).expression).toBe('author = ""');
    expect(compileFilter(path(POSTS.author, MEMBERS.nickname).eq("ann")).expression).toBe("author.nickname = {:p0}");
    expect(compileFilter(path(POSTS.author, path(MEMBERS.team, TEAMS.title)).startsWith("x")).expression).toBe("author.team.title ~ {:p0}");
    expect(compileFilter(path(POSTS.editors, MEMBERS.nickname).any().eq("ann")).expression).toBe("editors.nickname ?= {:p0}");
    expect(compileFilter(via(COMMENTS.post, COMMENTS.message).any().contains("hi")).expression).toBe("comments_via_post.message ?~ {:p0}");
    expect(compileFilter(POSTS.author.eq(MEMBERS.id)).expression).toBe("author = id");
  });

  it("rejects SQL-only conditions and mismatched paths at runtime", () => {
    expect(() => compileFilter(POSTS.score.isNull() as never)).toThrow(/SQL conditions/);
    expect(() => path(POSTS.author as never, TEAMS.title as never)).toThrow(/target collection/);
    expect(() => via(COMMENTS.post as never, POSTS.title as never)).toThrow(/not in comments/);
  });

  it("numbers parameters uniquely, repeats identically and keeps reused conditions intact", () => {
    const shared = POSTS.title.eq("same");
    const base = recordQuery().from(POSTS).where(shared);
    const extended = base.where(POSTS.score.gt(1)).where(shared);
    const before = compileRecordQuery(base);
    const compiled = compileRecordQuery(extended);
    expect(compiled.filter).toBe("(title = {:p0} && score > {:p1}) && title = {:p2}");
    expect(Object.keys(compiled.params)).toEqual(["p0", "p1", "p2"]);
    const interleaved = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? compileRecordQuery(base) : compileRecordQuery(extended)));
    interleaved.forEach((result, i) => expect(result).toEqual(i % 2 === 0 ? before : compiled));
    expect(compileRecordQuery(base)).toEqual(before);
  });
});

describe("compileRecordQuery", () => {
  it("renders collection, sort, fields and expand", () => {
    const q = recordQuery()
      .select(POSTS.id, POSTS.title)
      .from(POSTS)
      .where(POSTS.title.contains("x"))
      .expand(POSTS.author)
      .expand(POSTS.editors, { select: [MEMBERS.nickname, MEMBERS.id] })
      .expand(path(POSTS.author, MEMBERS.team), { select: [TEAMS.title] })
      .orderBy(POSTS.created.desc(), POSTS.id.asc());
    expect(compileRecordQuery(q)).toEqual({
      collection: "posts",
      filter: "title ~ {:p0}",
      params: { p0: "%x%" },
      sort: "-created,id",
      fields: "id,title,expand.author,expand.editors.nickname,expand.editors.id,expand.author.expand.team.title",
      expand: "author,editors,author.team",
    });
  });

  it("leaves fields empty without a selection and uses * when only expands are narrowed", () => {
    expect(compileRecordQuery(recordQuery().from(POSTS).expand(POSTS.author))).toMatchObject({ fields: "", expand: "author", filter: "", sort: "" });
    expect(compileRecordQuery(recordQuery().from(POSTS).expand(POSTS.author, { select: [MEMBERS.nickname] })).fields).toBe(
      "*,expand.author.nickname",
    );
  });

  it("keeps the original query unchanged when it is extended", () => {
    const base = recordQuery().select(POSTS.id).from(POSTS);
    const extended = base.expand(POSTS.author).orderBy(POSTS.id.asc());
    expect(compileRecordQuery(base)).toEqual({ collection: "posts", filter: "", params: {}, sort: "", fields: "id", expand: "" });
    expect(compileRecordQuery(extended).expand).toBe("author");
    expect(Object.isFrozen(base) && Object.isFrozen(base.node)).toBe(true);
  });
});
