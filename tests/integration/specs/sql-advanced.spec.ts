import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;

describe("advanced SQL queries through createDbx on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  const route = async (bundler: string, name: string): Promise<unknown> => {
    const response = await fetch(`${server.url}/api/pb-query-test/jsvm-sql-advanced/${bundler}/${name}`);
    expect(response.status).toBe(200);
    return response.json();
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-advanced-hooks-"));
    for (const bundler of BUNDLERS) {
      await bundleHooks(join(hooksSource, "sql-advanced.ts"), bundler, join(bundleDir, `sql-advanced-${bundler}.js`));
    }
    await copyFile(join(hooksSource, "sql-advanced-routes.pb.js"), join(bundleDir, "sql-advanced-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const ids: Record<string, string> = {};
    for (const [nickname, level] of [
      ["ann", 30],
      ["bob", 20],
      ["cat", 40],
    ] as const) {
      const member = await superuser
        .collection("members")
        .create({ email: `${nickname}@example.test`, password: "password123", passwordConfirm: "password123", nickname, level });
      ids[nickname] = member.id;
    }
    const posts = [
      { title: "alpha", author: ids.ann, score: 10.5, published: true },
      { title: "beta", author: ids.ann, score: 2, published: false },
      { title: "gamma", author: ids.bob, score: 5, published: true },
      { title: "delta", author: ids.bob, score: 7, published: true },
    ];
    for (const post of posts) await superuser.collection("posts").create(post);
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  describe.each(BUNDLERS)("%s bundle", (bundler) => {
    it("groups with aggregates that are NULL over empty groups and filters with HAVING [cov:syntax.select-core.group-by] [cov:syntax.select-core.having] [cov:fn.count/0] [cov:syntax.aggregate-function-invocation.star] [cov:fn.sum/1] [cov:syntax.aggregate-function-invocation.args] [cov:fn.min/1] [cov:fn.max/1] [cov:fn.avg/1]", async () => {
      expect(await route(bundler, "group")).toEqual([
        { nickname: "ann", posts: 2, total: 12.5, low: 2, lastTitle: "beta", mean: 6.25 },
        { nickname: "bob", posts: 2, total: 12, low: 5, lastTitle: "gamma", mean: 6 },
        { nickname: "cat", posts: 0, total: null, low: null, lastTitle: null, mean: null },
      ]);
      expect(await route(bundler, "having")).toEqual([{ nickname: "ann", posts: 2 }]);
      expect(await route(bundler, "empty-aggregates")).toEqual({ n: 0, s: null, low: null, high: null, mean: null });
    });

    it("runs EXISTS, IN and scalar subqueries with correlated references [cov:syntax.expr.in-select] [cov:syntax.expr.exists] [cov:syntax.expr.scalar-subquery]", async () => {
      expect(await route(bundler, "exists")).toEqual({
        exists: [{ nickname: "ann" }, { nickname: "bob" }],
        notExists: [{ nickname: "cat" }],
      });
      expect(await route(bundler, "in-subquery")).toEqual({
        in: [{ nickname: "ann" }, { nickname: "bob" }],
        notIn: [{ nickname: "cat" }],
      });
      expect(await route(bundler, "scalar")).toEqual([
        { nickname: "ann", best: 10.5 },
        { nickname: "bob", best: 7 },
        { nickname: "cat", best: null },
      ]);
    });

    it("runs UNION and UNION ALL through newQuery [cov:syntax.compound-operator.union] [cov:syntax.select-stmt.compound] [cov:syntax.compound-operator.union-all]", async () => {
      const result = (await route(bundler, "union")) as Record<string, { title?: string; nickname?: string }[] | { title: string }>;
      const titles = (rows: unknown) => (rows as { title: string }[]).map((row) => row.title).sort();
      expect(titles(result.union)).toEqual(["ann", "beta", "cat"]);
      expect(result.unionAll).toEqual([{ nickname: "ann" }, { nickname: "ann" }]);
      expect(titles(result.limited)).toEqual(["alpha", "beta"]);
      expect(result.first).toEqual({ title: "alpha" });
      expect(await route(bundler, "union-many")).toMatchObject({ error: "TooManyRowsError" });
    });

    it("evaluates SQL functions [cov:fn.lower/1] [cov:fn.length/1] [cov:fn.coalesce/-4] [cov:fn.nullif/2] [cov:fn.date/-1]", async () => {
      const row = (await route(bundler, "functions")) as Record<string, unknown>;
      expect(row).toMatchObject({
        upper: "ALPHA",
        lower: "alpha",
        trimmed: "x",
        length: 5,
        sub: "lph",
        replaced: "AlphA",
        abs: 10.5,
        rounded: 11,
        nulled: null,
        year: String(new Date().getUTCFullYear()),
      });
      expect(row.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(row.tomorrow).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(await route(bundler, "coalesce")).toEqual([{ nickname: "cat", title: "none" }]);
    });

    it("pages with keyset conditions", async () => {
      expect(await route(bundler, "keyset")).toEqual({ first: ["alpha", "delta"], second: ["gamma", "beta"] });
    });

    it("binds sql`...` interpolations so SQL syntax in a string changes no rows", async () => {
      expect(await route(bundler, "raw")).toEqual({
        attack: [],
        match: [{ title: "alpha" }],
        column: [{ loud: "ALPHA!" }],
        total: { n: 4 },
        typed: { len: 5, double: 21, high: true, upper: "ALPHA", none: null },
      });
    });

    it("produces the same EXPLAIN QUERY PLAN as hand-written dbx builder queries", async () => {
      const plans = (await route(bundler, "explain")) as Record<string, { library: string[]; native: string[] }>;
      expect(Object.keys(plans).sort()).toEqual(["aggregate", "join", "select", "subquery"]);
      for (const { library, native } of Object.values(plans)) {
        expect(library.length).toBeGreaterThan(0);
        expect(library).toEqual(native);
      }
    });
  });
});
