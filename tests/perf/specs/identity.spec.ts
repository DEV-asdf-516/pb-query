import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { goRuntime, hashFiles, identityDifferences, requireResumable, requireSameOrReason, type MeasuredIdentity } from "../src/identity.js";

describe("hashFiles", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "pbperf-identity-"));
    await mkdir(join(directory, "nested"));
    await writeFile(join(directory, "a.ts"), "a");
    await writeFile(join(directory, "nested", "b.ts"), "b");
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  it("changes with a file's content, its name and the salt, and only then", async () => {
    const original = await hashFiles(directory, ["."]);
    expect(await hashFiles(directory, ["."])).toBe(original);
    expect(await hashFiles(directory, ["."], "salt")).not.toBe(original);
    await writeFile(join(directory, "nested", "b.ts"), "c");
    expect(await hashFiles(directory, ["."])).not.toBe(original);
    await writeFile(join(directory, "nested", "b.ts"), "b");
    expect(await hashFiles(directory, ["."])).toBe(original);
    await rename(join(directory, "a.ts"), join(directory, "z.ts"));
    expect(await hashFiles(directory, ["."])).not.toBe(original);
  });
});

describe("hashFiles on selected files", () => {
  it("covers single files next to directories", async () => {
    const root = await mkdtemp(join(tmpdir(), "pbperf-identity-"));
    try {
      await mkdir(join(root, "hooks"));
      await writeFile(join(root, "hooks", "a.ts"), "a");
      await writeFile(join(root, "harness.ts"), "items: 1_000");
      await writeFile(join(root, "unrelated.ts"), "x");
      const original = await hashFiles(root, ["hooks", "harness.ts"]);
      await writeFile(join(root, "unrelated.ts"), "y");
      expect(await hashFiles(root, ["hooks", "harness.ts"])).toBe(original);
      await writeFile(join(root, "harness.ts"), "items: 2_000");
      expect(await hashFiles(root, ["hooks", "harness.ts"])).not.toBe(original);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("goRuntime", () => {
  it("names the settings the PocketBase process inherits", () => {
    expect(goRuntime({})).toBe("GOGC=100 GOMEMLIMIT=unset GOMAXPROCS=unset");
    expect(goRuntime({ GOGC: "400", GOMEMLIMIT: "1GiB", GOMAXPROCS: "2" })).toBe("GOGC=400 GOMEMLIMIT=1GiB GOMAXPROCS=2");
  });
});

describe("the identity of a measurement", () => {
  const identity = (sourceSha256: string | undefined, rest: Partial<MeasuredIdentity> = {}): MeasuredIdentity => ({
    variants: [
      { name: "worktree", kind: "pb-query", source: "worktree", commit: "c", ...(sourceSha256 === undefined ? {} : { sourceSha256 }), bundleBytes: 1 },
      { name: "vanilla-plain", kind: "vanilla", source: "vanilla", commit: "c", bundleBytes: 1 },
    ],
    harnessSha256: "h",
    pocketbase: "0.40.6",
    node: "v24",
    os: "os",
    cpu: "cpu",
    goRuntime: "GOGC=100",
    ...rest,
  });

  it("is the same for equal hashes, whatever the commit", () => {
    const committed = identity("a");
    committed.variants = committed.variants.map((variant) => ({ ...variant, commit: "d", source: "git:d" }));
    expect(identityDifferences(identity("a"), committed)).toEqual([]);
    expect(() => requireResumable(identity("a"), committed)).not.toThrow();
  });

  it("names changed sources, harness and environment, and treats a missing hash as a difference", () => {
    expect(identityDifferences(identity("a"), identity("b", { harnessSha256: "i", node: "v25" }))).toEqual(["worktree package source: a -> b", "harness source: h -> i", "node: v24 -> v25"]);
    expect(identityDifferences(identity(undefined, { harnessSha256: undefined }), identity("b"))).toEqual(["worktree package source: not recorded -> b", "harness source: not recorded -> h"]);
  });

  it("stops a resume with other sources or without recorded hashes", () => {
    expect(() => requireResumable(identity("a"), identity("b"))).toThrow(/worktree package source: a -> b/);
    expect(() => requireResumable(undefined, identity("a"))).toThrow(/no source hashes/);
  });

  it("lets --into differ only with a reason", () => {
    expect(() => requireSameOrReason("x.json", [], undefined)).not.toThrow();
    expect(() => requireSameOrReason("x.json", ["node: a -> b"], undefined)).toThrow(/--re-measure/);
    expect(() => requireSameOrReason("x.json", ["node: a -> b"], "new Node")).not.toThrow();
  });
});
