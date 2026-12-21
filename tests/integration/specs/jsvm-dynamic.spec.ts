import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;
type Values = { readonly [field: string]: unknown };
interface Read {
  kinds: string[];
  whole: Values;
  selected: { [way: string]: Values };
}

describe("dynamicCollection() in hooks of PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-jsvm-dynamic-hooks-"));
    await Promise.all(BUNDLERS.map((bundler) => bundleHooks(join(hooksSource, "jsvm-dynamic.ts"), bundler, join(bundleDir, `jsvm-dynamic-${bundler}.js`))));
    await copyFile(join(hooksSource, "jsvm-dynamic-routes.pb.js"), join(bundleDir, "jsvm-dynamic-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  const call = async <T>(bundler: string, action: string): Promise<T> => {
    const response = await fetch(`${server.url}/api/pb-query-test/jsvm-dynamic/${bundler}/${action}`);
    const answer = await response.text();
    expect(response.status, `${answer}\n${server.output().slice(-2000)}`).toBe(200);
    return JSON.parse(answer) as T;
  };

  describe.each(BUNDLERS)("%s bundle", (bundler) => {
    it("reads every visible field by name as a whole read does, in every collection", async () => {
      const read = await call<{ [collection: string]: Read }>(bundler, "values");
      expect(Object.keys(read)).toHaveLength(10);
      for (const [name, { whole, selected }] of Object.entries(read)) {
        expect(Object.keys(selected).sort()).toEqual(["findById", "findByIds", "getField", "query"]);
        for (const [way, values] of Object.entries(selected)) expect(values, `${name} ${way}`).toEqual(whole);
      }
      expect([...new Set(Object.values(read).flatMap(({ kinds }) => kinds))].sort()).toEqual(
        ["autodate", "bool", "date", "editor", "email", "file", "geoPoint", "json", "number", "relation", "select", "text", "url"],
      );
      expect(read.items?.whole).toMatchObject({ title: "123", score: 7.5, active: true, marks: ["a", "c"], meta: { n: 1, deep: ["x", null] }, place: { lon: 1.5, lat: 2.5 } });
      expect(read.strict_items?.whole).toMatchObject({ text: "false", editor: "0", json: "text in JSON" });
      expect(read.item_stats?.whole).toMatchObject({ title: "123" });
    });

    it("reads the fields of expanded records too", async () => {
      const { selected, whole } = await call<{ [way: string]: { expand: { owner: Values; labels: Values[] } } }>(bundler, "expanded");
      const owner = { id: "dynaccounts0000", name: "null", level: 3, verified: true };
      expect(selected?.expand).toEqual({ owner, labels: [{ title: "[1]", weight: 2.5 }] });
      expect(whole?.expand).toMatchObject({ owner, labels: [{ title: "[1]", weight: 2.5 }] });
    });

    it("gives texts that look like JSON as they are stored", async () => {
      const texts = await call<{ text: string; selected: unknown; getField: unknown }[]>(bundler, "texts");
      expect(texts).toHaveLength(10);
      for (const { text, selected, getField } of texts) expect([selected, getField]).toEqual([text, text]);
    });

    it("refuses hidden, password and missing fields without their value", async () => {
      const { private_note, password, tokenKey, gone } = await call<{ [field: string]: string[] }>(bundler, "refusals");
      expect(private_note).toEqual(Array(5).fill(expect.stringMatching(/^PbQueryError: .*private_note is a hidden field of accounts/)));
      expect(password).toEqual(Array(5).fill(expect.stringMatching(/^PbQueryError: .*password is a password/)));
      expect(tokenKey).toEqual(Array(5).fill(expect.stringMatching(/^PbQueryError: .*tokenKey signs the tokens/)));
      expect(gone).toEqual(Array(3).fill(expect.stringMatching(/^PbQueryError: .*accounts has no field gone/)));
    });
  });
});
