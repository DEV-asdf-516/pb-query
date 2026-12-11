import type { TSESLint } from "@typescript-eslint/utils";
import { JSVM_GLOBALS } from "./configs/jsvm-globals.js";
import layerBoundaries from "./rules/layer-boundaries.js";
import migrationIsolation from "./rules/migration-isolation.js";
import noFilterInSql from "./rules/no-filter-in-sql.js";
import noGlobalAppInTransaction from "./rules/no-global-app-in-transaction.js";
import noHookOuterScope from "./rules/no-hook-outer-scope.js";
import noNodeInJsvm from "./rules/no-node-in-jsvm.js";
import noQueryInLoop from "./rules/no-query-in-loop.js";
import noUnboundedQuery from "./rules/no-unbounded-query.js";
import noUnsafeBulkWrite from "./rules/no-unsafe-bulk-write.js";
import noUnsafeQueryInterpolation from "./rules/no-unsafe-query-interpolation.js";
import preferQueryBuilder from "./rules/prefer-query-builder.js";
import preferTypedFields from "./rules/prefer-typed-fields.js";

export type FlatConfig = TSESLint.FlatConfig.Config;

export const rules = {
  "no-node-in-jsvm": noNodeInJsvm,
  "no-hook-outer-scope": noHookOuterScope,
  "no-unsafe-query-interpolation": noUnsafeQueryInterpolation,
  "no-filter-in-sql": noFilterInSql,
  "no-global-app-in-transaction": noGlobalAppInTransaction,
  "migration-isolation": migrationIsolation,
  "prefer-typed-fields": preferTypedFields,
  "prefer-query-builder": preferQueryBuilder,
  "no-query-in-loop": noQueryInLoop,
  "no-unbounded-query": noUnboundedQuery,
  "no-unsafe-bulk-write": noUnsafeBulkWrite,
  "layer-boundaries": layerBoundaries,
};

const RECOMMENDED: readonly (keyof typeof rules)[] = [
  "no-unsafe-query-interpolation",
  "no-filter-in-sql",
  "no-global-app-in-transaction",
];

const JSVM: readonly (keyof typeof rules)[] = ["no-node-in-jsvm", "no-hook-outer-scope"];

/** Opt-in rules that need no options and hold in any file; migration-isolation and layer-boundaries need a file scope or options. */
const STRICT: readonly (keyof typeof rules)[] = [
  ...RECOMMENDED,
  "prefer-typed-fields",
  "prefer-query-builder",
  "no-query-in-loop",
  "no-unbounded-query",
  "no-unsafe-bulk-write",
];

export interface PbEslintPlugin {
  meta: { name: string; version: string };
  rules: typeof rules;
  configs: {
    recommended: FlatConfig[];
    strict: FlatConfig[];
    jsvm(files: string[], options?: { sourceType?: "script" | "module" }): FlatConfig[];
    migrations(files: string[], options?: { sourceType?: "script" | "module" }): FlatConfig[];
  };
}

const enable = (names: readonly string[]): NonNullable<FlatConfig["rules"]> => Object.fromEntries(names.map((name) => [`pb/${name}`, "error" as const]));

const plugin: PbEslintPlugin = {
  meta: { name: "pb-eslint", version: "0.3.0" },
  rules,
  configs: {
    recommended: [],
    strict: [],
    jsvm: (files, options) => [
      {
        name: "pb/jsvm",
        files,
        plugins: { pb: plugin as unknown as TSESLint.FlatConfig.Plugin },
        languageOptions: {
          sourceType: options?.sourceType ?? "script",
          globals: Object.fromEntries(JSVM_GLOBALS.map((name) => [name, "readonly" as const])),
        },
        rules: enable(JSVM),
      },
    ],
    migrations: (files, options) => [
      {
        name: "pb/migrations",
        files,
        languageOptions: { sourceType: options?.sourceType ?? "script" },
        plugins: { pb: plugin as unknown as TSESLint.FlatConfig.Plugin },
        rules: enable(["migration-isolation"]),
      },
    ],
  },
};

plugin.configs.recommended.push({ name: "pb/recommended", plugins: { pb: plugin as unknown as TSESLint.FlatConfig.Plugin }, rules: enable(RECOMMENDED) });
plugin.configs.strict.push({ name: "pb/strict", plugins: { pb: plugin as unknown as TSESLint.FlatConfig.Plugin }, rules: enable(STRICT) });

export default plugin;
