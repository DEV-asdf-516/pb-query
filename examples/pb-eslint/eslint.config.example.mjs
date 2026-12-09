// Copy to eslint.config.mjs in a PocketBase project.
import pb from "pb-eslint";

export default [
  // The three recommended rules, safe for every file; use pb.configs.strict to add the option-free opt-in rules.
  ...pb.configs.recommended,
  // JSVM globals ($app, routerAdd, ...) and the JSVM-only rules for hook and migration files only.
  ...pb.configs.jsvm(["pb_hooks/**/*.js", "pb_migrations/**/*.js"]),
  // migration-isolation for migration files only.
  ...pb.configs.migrations(["pb_migrations/**/*.js"]),
];
