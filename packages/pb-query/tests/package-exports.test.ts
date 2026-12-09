import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  exports: Record<string, { types: string; import: string }>;
  bin: Record<string, string>;
  dependencies: Record<string, string>;
};

describe("pb-query package manifest", () => {
  it("exposes exactly the public entries", () => {
    expect(Object.keys(manifest.exports)).toEqual([".", "./filter", "./sql", "./sdk", "./jsvm", "./codegen"]);
  });

  it("maps every entry to dist ESM with declarations", () => {
    for (const [entry, target] of Object.entries(manifest.exports)) {
      const base = entry === "." ? "index" : entry.slice(2);
      expect(target).toEqual({ types: `./dist/${base}.d.ts`, import: `./dist/${base}.js` });
    }
  });

  it("declares the pb-query bin and no runtime dependencies", () => {
    expect(manifest.bin).toEqual({ "pb-query": "./dist/cli.js" });
    expect(manifest.dependencies).toEqual({});
  });
});
