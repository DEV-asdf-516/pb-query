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

/** Untyped linting of a CommonJS script, as PocketBase loads hook files, with the JSVM globals. */
export const scriptTester = new RuleTester({
  languageOptions: {
    ecmaVersion: "latest",
    sourceType: "script",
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

export const pbQueryFixturesDir = fileURLToPath(new URL("./fixtures/pbq/", import.meta.url));
export const pbQueryTypedFile = `${pbQueryFixturesDir}file.ts`;

/** Type-aware linting where pb-query/jsvm resolves to declarations inside a pb-query package directory. */
export const pbQueryTypedTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    parserOptions: { project: "./tsconfig.json", tsconfigRootDir: pbQueryFixturesDir },
  },
});

export const pbQuerySourceFixturesDir = fileURLToPath(new URL("./fixtures/pbq-source/", import.meta.url));
export const pbQuerySourceFile = `${pbQuerySourceFixturesDir}file.ts`;

/** Type-aware linting against the public types of the workspace pb-query package itself. */
export const pbQuerySourceTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    parserOptions: { project: "./tsconfig.json", tsconfigRootDir: pbQuerySourceFixturesDir },
  },
});

export const provenanceFixturesDir = fileURLToPath(new URL("./fixtures/provenance/", import.meta.url));
export const provenanceFile = `${provenanceFixturesDir}file.ts`;

/** Type-aware linting where local bundles under lib/ re-export pb-query factories (or same-named functions of their own). */
export const provenanceTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    parserOptions: { project: "./tsconfig.json", tsconfigRootDir: provenanceFixturesDir },
  },
});

export const asRule = (rule: unknown): Rule.RuleModule => rule as Rule.RuleModule;
