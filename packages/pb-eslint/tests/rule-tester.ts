import { fileURLToPath } from "node:url";
import tsParser from "@typescript-eslint/parser";
import { RuleTester, type Rule } from "eslint";
import { describe, it } from "vitest";
import { JSVM_GLOBALS } from "../src/configs/jsvm-globals.js";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

export const fixturesDir = fileURLToPath(new URL("./fixtures/", import.meta.url));
export const typedFile = `${fixturesDir}file.ts`;

/** Untyped linting with espree; JSVM globals configured as with configs.jsvm(). */
export const jsvmTester = new RuleTester({
  languageOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
    globals: Object.fromEntries(JSVM_GLOBALS.map((name) => [name, "readonly" as const])),
  },
});

/** Untyped linting with no globals configured (globals are implicit). */
export const plainTester = new RuleTester({ languageOptions: { ecmaVersion: "latest", sourceType: "module" } });

/** Type-aware linting through @typescript-eslint/parser with a real program. */
export const typedTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    parserOptions: { project: "./tsconfig.json", tsconfigRootDir: fixturesDir },
  },
});

export const asRule = (rule: unknown): Rule.RuleModule => rule as Rule.RuleModule;
