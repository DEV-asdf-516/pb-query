import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSchemaModule } from "../../../packages/pb-query/src/codegen.js";
import { exportCollections } from "../support/collections-export.js";
import { startPocketBase } from "../support/server.js";

const fixtureUrl = new URL("../../../packages/pb-query/tests/fixtures/pb_schema.json", import.meta.url);

function withoutViewCloneIds(collections: unknown): unknown {
  return JSON.parse(JSON.stringify(collections), (key, value: unknown) =>
    key === "id" && typeof value === "string" && value.startsWith("_clone_") ? "_clone_" : value,
  );
}

describe("collections export fixture on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;

  beforeAll(async () => {
    server = await startPocketBase();
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("equals a fresh export of the test schema and generates a module from it", async () => {
    const fresh = await exportCollections(server.url, server.superuserToken);
    const committed: unknown = JSON.parse(readFileSync(fixtureUrl, "utf8"));
    expect(withoutViewCloneIds(fresh)).toEqual(withoutViewCloneIds(committed));
    expect(generateSchemaModule(fresh)).toEqual(generateSchemaModule(committed));
  });
});
