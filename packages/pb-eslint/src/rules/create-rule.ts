import { ESLintUtils } from "@typescript-eslint/utils";

/** Rule docs ship with the package under docs/rules/<rule>.md. */
export const createRule = ESLintUtils.RuleCreator((name) => `docs/rules/${name}.md`);
