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
const TRICKY = `it's "q" ]] {{x}} {:p0} 50%_off \\`;

describe("SQL select queries through createDbx on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  const ids: Record<string, string> = {};

  const route = async (bundler: string, name: string): Promise<unknown> => {
    const response = await fetch(`${server.url}/api/pb-query-test/jsvm-sql/${bundler}/${name}`);
    expect(response.status).toBe(200);
    return response.json();
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-sql-hooks-"));
    for (const bundler of BUNDLERS) {
      await bundleHooks(join(hooksSource, "sql.ts"), bundler, join(bundleDir, `sql-${bundler}.js`));
    }
    await copyFile(join(hooksSource, "sql-routes.pb.js"), join(bundleDir, "sql-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    for (const [nickname, level] of [
      ["ann", 30],
      ["bob", 20],
      ["cat", 40],
      ["dan", 10],
    ] as const) {
      const member = await superuser
        .collection("members")
        .create({ email: `${nickname}@example.test`, password: "password123", passwordConfirm: "password123", nickname, level });
      ids[nickname] = member.id;
    }
    const posts = [
      { title: "ann first", author: ids.ann, score: 10.5, published: true, tags: ["news"], meta: { views: 3 } },
      { title: "ann second", author: ids.ann, score: 2 },
      { title: TRICKY, author: ids.bob, score: 5, published: true },
      { title: "dan post", author: ids.dan, score: 1 },
    ];
    for (const post of posts) await superuser.collection("posts").create(post);
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  describe.each(BUNDLERS)("%s bundle", (bundler) => {
    it("runs the goal example with title null for a member without posts and matches newQuery [cov:syntax.join-operator.left] [cov:syntax.join-constraint.on] [cov:syntax.select-core.where] [cov:syntax.select-core.from-table] [cov:syntax.expr.greater-equal] [cov:syntax.expr.not-equal-ansi] [cov:syntax.expr.and] [cov:syntax.expr.equal] [cov:syntax.select-stmt.order-by] [cov:syntax.ordering-term.asc] [cov:syntax.result-column.alias]", async () => {
      const result = (await route(bundler, "example")) as { compiled: { sql: string; params: unknown }; rows: unknown[]; raw: unknown[] };
      expect(result.rows).toEqual([
        { userId: ids.ann, name: "ann", title: "ann first" },
        { userId: ids.ann, name: "ann", title: "ann second" },
        { userId: ids.bob, name: "bob", title: TRICKY },
        { userId: ids.cat, name: "cat", title: null },
      ]);
      expect(result.raw).toEqual(result.rows);
      expect(result.compiled).toEqual({
        sql:
          "SELECT [[members.id]] AS [[userId]], [[members.nickname]] AS [[name]], [[posts.title]] AS [[title]] " +
          "FROM {{members}} LEFT JOIN {{posts}} ON [[posts.author]] = [[members.id]] " +
          "WHERE [[members.level]] >= {:p0} AND [[members.nickname]] <> {:p1} " +
          "ORDER BY [[members.nickname]] ASC, [[posts.title]] ASC",
        params: { p0: 18, p1: "" },
      });
    });

    it("scans stored values per SQL storage type like newQuery", async () => {
      const result = (await route(bundler, "stored")) as { rows: unknown[]; raw: unknown[] };
      expect(result.rows).toEqual(result.raw);
      expect(result.rows).toContainEqual({ title: "ann first", score: 10.5, published: true, tags: '["news"]', meta: '{"views":3}' });
      expect(result.rows).toContainEqual({ title: "ann second", score: 2, published: false, tags: "[]", meta: null });
    });

    it("handles aliases, distinct, LEFT JOIN nulls, NULL checks, paging and bound special characters [cov:syntax.ordering-term.desc] [cov:syntax.select-stmt.limit] [cov:syntax.join-operator.inner]", async () => {
      expect(await route(bundler, "alias")).toEqual([
        { authorName: "bob", authorLevel: 20 },
        { authorName: "ann", authorLevel: 30 },
      ]);
      expect(await route(bundler, "left-nullable")).toEqual([{ nickname: "cat", score: null, published: null }]);
      expect(await route(bundler, "null-check")).toEqual([{ nickname: "cat" }]);
      expect(await route(bundler, "page")).toEqual([{ title: "ann second" }, { title: "dan post" }]);
      expect(await route(bundler, "special")).toEqual([{ title: TRICKY }]);
    });

    it("treats empty IN as no rows and empty conditions as no filter", async () => {
      expect(await route(bundler, "in-empty")).toEqual([]);
      expect(await route(bundler, "notin-empty")).toBe(4);
      expect(await route(bundler, "empty-and")).toBe(4);
    });

    it("keeps the fetchFirst and fetchOne contracts and propagates native errors", async () => {
      expect(await route(bundler, "first")).toEqual({ first: { nickname: "ann" } });
      expect(await route(bundler, "first-none")).toEqual({ first: null });
      expect(await route(bundler, "one")).toEqual({ nickname: "cat", level: 40 });
      expect(await route(bundler, "one-none")).toMatchObject({ error: "NoRowsError" });
      expect(await route(bundler, "one-many")).toMatchObject({ error: "TooManyRowsError" });
      const native = (await route(bundler, "native-error")) as { error: string; message: string };
      expect(native.error).not.toMatch(/PbQueryError|NoRowsError|TooManyRowsError/);
      expect(native.message).toContain("no such table");
    });
  });
});
