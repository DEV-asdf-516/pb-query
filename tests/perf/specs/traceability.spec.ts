import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { repoRoot } from "../src/harness.js";

const ITEMS = [
  ...Array.from({ length: 9 }, (_, i) => `R${i + 1}`),
  ...Array.from({ length: 6 }, (_, i) => `L${i + 1}`),
  ...Array.from({ length: 11 }, (_, i) => `D${i + 1}`),
  "E1",
  "G1",
  "G2",
  ...Array.from({ length: 6 }, (_, i) => `PERF${i + 1}`),
];

describe("docs/consumer-compat-traceability.md", () => {
  const doc = readFileSync(join(repoRoot, "docs", "consumer-compat-traceability.md"), "utf8");
  const rows = doc.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| Item") && !line.startsWith("| ---"));

  it.each(ITEMS)("has one row for %s with resolution, evidence and status", (item) => {
    const matching = rows.filter((row) => row.startsWith(`| ${item} `));
    expect(matching).toHaveLength(1);
    const cells = (matching[0] as string).split(" | ").map((cell) => cell.replace(/^\| |\s*\|$/g, "").trim());
    expect(cells).toHaveLength(4);
    for (const cell of cells) expect(cell).not.toBe("");
    expect(cells[3]).toMatch(/^(done|not adopted|open)\b/);
  });
});
