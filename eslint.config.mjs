import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

const pocketBaseJsvmGlobals = {
  migrate: "readonly",
  Collection: "readonly",
  routerAdd: "readonly",
  $app: "readonly",
};

export default tseslint.config(
  {
    ignores: ["**/node_modules/", "**/dist/", "**/coverage/", ".agent-work/", ".claude/", ".codex/", "packages/pb-eslint/tests/fixtures/"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,mts,mjs}"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["tests/integration/pb_migrations/**/*.js", "tests/integration/pb_hooks/**/*.js"],
    languageOptions: { sourceType: "script", globals: pocketBaseJsvmGlobals },
  },
);
