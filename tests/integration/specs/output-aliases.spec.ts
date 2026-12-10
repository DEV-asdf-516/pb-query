import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

describe("output keys DynamicModel cannot return under their own name on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  const call = async (action: string, key = "") => fetch(`${server.url}/api/pb-query-test/output-aliases/${action}?key=${encodeURIComponent(key)}`);

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-alias-hooks-"));
    await bundleHooks(join(hooksSource, "output-aliases.ts"), "esbuild", join(bundleDir, "output-aliases.js"));
    await copyFile(join(hooksSource, "output-aliases-routes.pb.js"), join(bundleDir, "output-aliases-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });
    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    await superuser.collection("posts").create({ title: "alias-a", score: 1.5, meta: { a: 1 } });
    await superuser.collection("posts").create({ title: "alias-b", score: 2 });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it.each([
    ["sF", "sf"],
    ["bT", "bt"],
    ["aBCd", "abCd"],
    ["a_B", "a_b"],
    ["Foo", "foo"],
    ["ID", "id"],
    ["x1Y", "x1y"],
    ["oAuth2", "oauth2"],
  ])("a plain DynamicModel loses %s (it arrives as %s)", async (key, arrives) => {
    const response = await call("native", key);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ keys: [arrives], value: null });
  });

  it.each(["_x", "__proto__"])("a plain DynamicModel fails the request for %s", async (key) => {
    expect((await call("native", key)).status).toBe(500);
  });

  it.each([
    "sF", "bT", "aBCd", "a_B", "Foo", "ID", "x1Y", "oAuth2", "_x", "__proto__", "A_b", "X", "aB1",
    "aBc", "fooBar", "fooID", "a_b", "a__b", "a_1", "foo_Bar", "id1B", "a1Bc", "x", "x1", "constructor", "toString", "c0",
  ])("createDbx returns the output key %s with its value", async (key) => {
    const response = await call("adapter", key);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ keys: [key], values: ["alias-a"] });
  });

  it("returns typed values for such keys in fetch, paging, case-only pairs, aggregates, raw columns, unions, derived tables and jsonRows", async () => {
    const response = await call("shapes");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      fetch: [
        { sF: "alias-a", bT: 1.5, _m: '{"a":1}' },
        { sF: "alias-b", bT: 2, _m: null },
      ],
      types: [
        ["string", "number", "string"],
        ["string", "number", "null"],
      ],
      first: "alias-a",
      paged: "alias-b",
      collisions: { keys: ["sF", "sf", "foo", "Foo"], values: ["alias-a", 1.5, "alias-a", 1.5] },
      aggregate: { keys: ["nN", "tS"], values: [2, 2] },
      raw: { keys: ["iN", "bO", "rN"], values: [7, true, null] },
      union: ["alias-a", "alias-b"],
      derived: [
        ["alias-a", 1.5],
        ["alias-b", 2],
      ],
      json: ["x"],
    });
  });
});
