import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));

describe("D1: createDbx returns nullable scan results as JS primitives or null on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-nullable-hooks-"));
    await bundleHooks(join(hooksSource, "sql-nullable.ts"), "esbuild", join(bundleDir, "sql-nullable.js"));
    await copyFile(join(hooksSource, "sql-nullable-routes.pb.js"), join(bundleDir, "sql-nullable-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir });

    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    const create = (nickname: string) =>
      superuser.collection("members").create({ email: `${nickname}@example.test`, password: "password123", passwordConfirm: "password123", nickname });
    const withPost = await create("d1-with");
    await create("d1-without");
    await superuser.collection("posts").create({ title: "d1-json-null", author: withPost.id, score: 1 });
    await superuser.collection("posts").create({ title: "d1-json-obj", meta: { a: 1 }, score: 2.5 });
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("keeps NULL as null and returns json, LEFT JOIN, aggregate, raw and compound values as primitives inside the JSVM", async () => {
    const response = await fetch(`${server.url}/api/pb-query-test/jsvm-nullable`);
    expect(response.status).toBe(200);
    const result = (await response.json()) as { values: unknown; types: unknown; checks: Record<string, boolean> };
    expect(result.types).toEqual({
      jsonNull: "null",
      jsonValue: "string",
      joinHit: "string",
      joinMiss: "null",
      maxEmpty: "null",
      maxValue: "number",
      textNull: "null",
      textEmpty: "string",
      textX: "string",
      intNull: "null",
      intZero: "number",
      realValue: "number",
      boolNull: "null",
      boolFalse: "boolean",
      boolTrue: "boolean",
      compoundNull: "null",
      compoundValue: "string",
    });
    expect(result.values).toEqual({
      jsonNull: null,
      jsonValue: '{"a":1}',
      joinHit: "d1-json-null",
      joinMiss: null,
      maxEmpty: null,
      maxValue: 2.5,
      textNull: null,
      textEmpty: "",
      textX: "x",
      intNull: null,
      intZero: 0,
      realValue: 1.5,
      boolNull: null,
      boolFalse: false,
      boolTrue: true,
      compoundNull: null,
      compoundValue: '{"a":1}',
    });
    expect(result.checks).toEqual({
      jsonStrictEqual: true,
      jsonConcat: true,
      jsonStringify: true,
      jsonHash: true,
      joinConcat: true,
      maxStrictEqual: true,
      rawStrictEqual: true,
      rawNulls: true,
      pairwiseDistinct: true,
      falsyStaysFalsy: true,
    });
  });
});
