import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

const pocketBaseJsvmGlobals = {
  migrate: "readonly",
  Collection: "readonly",
  RelationField: "readonly",
  routerAdd: "readonly",
  $app: "readonly",
};

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/",
      "**/dist/",
      "**/coverage/",
      ".agent-work/",
      ".claude/",
      ".codex/",
      "packages/pb-eslint/tests/fixtures/",
      "tests/perf/.build/",
      "tests/perf/.variants/",
      "tests/perf/.snapshots/",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,mts,mjs}"],
    languageOptions: { globals: globals.node },
  },
  {
    files: [
      "tests/integration/pb_migrations/**/*.js",
      "tests/integration/data-api/pb_migrations/**/*.js",
      "tests/integration/pb_hooks/**/*.js",
    ],
    languageOptions: { sourceType: "script", globals: pocketBaseJsvmGlobals },
  },
  {
    files: ["tests/perf/pb_migrations/**/*.js", "tests/perf/pb_hooks/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: { ...pocketBaseJsvmGlobals, $os: "readonly", $dbx: "readonly", $apis: "readonly", __hooks: "readonly", require: "readonly" },
    },
  },
);
