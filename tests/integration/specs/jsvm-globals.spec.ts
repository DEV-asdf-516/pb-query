import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { JSVM_GLOBALS } from "../../../packages/pb-eslint/src/configs/jsvm-globals.js";
import { startPocketBase } from "../support/server.js";

const RUNTIME_ONLY = ["console", "require"];

describe("pb-eslint JSVM globals", () => {
  it("equal the top-level declarations of the generated types.d.ts plus require and console", async () => {
    const server = await startPocketBase();
    try {
      const typesFile = join(server.dataDir, "pb_data", "types.d.ts");
      const deadline = Date.now() + 30_000;
      while (!existsSync(typesFile) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      const source = await readFile(typesFile, "utf8");
      const declared = [...source.matchAll(/^(?:\/\*\*.*?\*\/)?declare (?:function|var|let|const|class|namespace) ([\w$]+)/gm)].map(
        (match) => match[1],
      );

      expect(declared).toContain("onRecordAuthWithOAuth2Request");
      expect(RUNTIME_ONLY.filter((name) => declared.includes(name))).toEqual([]);
      expect([...new Set(JSVM_GLOBALS)].sort()).toEqual([...new Set([...declared, ...RUNTIME_ONLY])].sort());
      expect(JSVM_GLOBALS).toHaveLength(new Set(JSVM_GLOBALS).size);
    } finally {
      await server.stop();
    }
  });
});
