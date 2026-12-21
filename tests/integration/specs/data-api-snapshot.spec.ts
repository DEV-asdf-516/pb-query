import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { diffItems, extractJsvm } from "../../data-api-coverage/src/extract.js";
import { readJsvmSnapshot, readMeta } from "../../data-api-coverage/src/load.js";
import pinned from "../pocketbase.json" with { type: "json" };
import { ensurePocketBase, hostPlatformName, sha256File } from "../support/pocketbase-bin.js";
import { startPocketBase } from "../support/server.js";

const recordedSha256 = readMeta().pocketbase.binarySha256[hostPlatformName(process)];

describe("data API snapshot", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;

  beforeAll(async () => {
    server = await startPocketBase({ migrationsDir: fileURLToPath(new URL("../data-api/pb_migrations", import.meta.url)) });
  });
  afterAll(async () => {
    await server?.stop();
  });

  it("equals the core models of the types.d.ts the running binary generates", async () => {
    const typesFile = join(server.dataDir, "pb_data", "types.d.ts");
    const deadline = Date.now() + 30_000;
    while (!existsSync(typesFile) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));

    expect(diffItems(readJsvmSnapshot(), extractJsvm(await readFile(typesFile, "utf8")))).toEqual([]);
  });

  it.skipIf(recordedSha256 === undefined || process.env.POCKETBASE_BIN !== undefined)("records the version and SHA-256 of the pinned binary", async () => {
    expect(readMeta().pocketbase.version).toBe(pinned.version);
    expect(await sha256File(await ensurePocketBase())).toBe(recordedSha256);
  });

  it("creates every field kind and collection kind of the data API schema", async () => {
    const response = await fetch(`${server.url}/api/collections?perPage=200`, { headers: { authorization: server.superuserToken } });
    const { items } = (await response.json()) as { items: { name: string; type: string; system: boolean; fields: { type: string }[] }[] };
    const created = items.filter((collection) => !collection.system);

    expect(created.map(({ name }) => name).sort()).toEqual(
      expect.arrayContaining(["accounts", "groups", "guarded_accounts", "item_stats", "items", "labels", "profiles", "remarks", "strict_items", "vault"]),
    );
    expect([...new Set(created.map(({ type }) => type))].sort()).toEqual(["auth", "base", "view"]);
    expect([...new Set(created.flatMap(({ fields }) => fields.map(({ type }) => type)))].sort()).toEqual(
      ["autodate", "bool", "date", "editor", "email", "file", "geoPoint", "json", "number", "password", "relation", "select", "text", "url"],
    );
  });
});
