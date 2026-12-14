import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { FIXTURES } from "../src/fixtures.js";
import { buildVariants, parseVariants } from "../src/harness.js";

const SQLITE_SYNTAX = FIXTURES.filter((fixture) => fixture.id.startsWith("sx-")).map((fixture) => fixture.id);
/** Builders that exist only in sources with the native SQLite syntax. */
const NATIVE_BUILDERS = ["function collate(", "function unaryPlus(", "function glob(", "function match("];

describe("perf bundles of the sx-* fixtures (esbuild only, no PocketBase)", () => {
  const bundles: Record<string, string> = {};

  beforeAll(async () => {
    const { hooksDir } = await buildVariants(parseVariants("baseline=git:c823afc,worktree"));
    for (const name of ["baseline", "worktree"]) bundles[name] = await readFile(join(hooksDir, "pbperf", `${name}.js`), "utf8");
  });

  it("catalogues the ten sx-* fixtures as needing an API after 0.1.0", () => {
    expect(SQLITE_SYNTAX).toHaveLength(10);
    for (const id of SQLITE_SYNTAX) expect(FIXTURES.find((fixture) => fixture.id === id)?.since, id).toBe("next");
  });

  it.each(["baseline", "worktree"])("builds the %s bundle with every sx-* fixture id", (name) => {
    for (const id of SQLITE_SYNTAX) expect(bundles[name], `${name} ${id}`).toContain(`"${id}"`);
  });

  it("bundles the native builders only for the source that exports them; 0.4.0 keeps the sql`` versions", () => {
    for (const builder of NATIVE_BUILDERS) {
      expect(bundles.worktree, builder).toContain(builder);
      expect(bundles.baseline, builder).not.toContain(builder);
    }
    expect(bundles.baseline).toContain("COLLATE NOCASE BETWEEN");
  });
});
