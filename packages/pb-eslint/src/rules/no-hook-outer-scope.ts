import type { TSESLint } from "@typescript-eslint/utils";
import { handlerFunctions } from "../api/index.js";
import { createRule } from "./create-rule.js";

function isTypeOnly(reference: TSESLint.Scope.Reference): boolean {
  return "isTypeReference" in reference && reference.isTypeReference === true && reference.isValueReference !== true;
}

export default createRule({
  name: "no-hook-outer-scope",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow references from routerAdd/routerUse/cronAdd/on* handlers to bindings declared outside the handler; PocketBase runs handlers in isolation.",
    },
    schema: [],
    messages: {
      outerReference:
        "'{{name}}' is declared outside this PocketBase handler, which runs in an isolated VM; declare it or require() it inside the handler.",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        for (const handler of handlerFunctions(context, node)) {
          const reported = new Set<TSESLint.Scope.Variable>();
          for (const reference of context.sourceCode.getScope(handler).through) {
            const variable = reference.resolved;
            if (variable === null || variable.defs.length === 0 || isTypeOnly(reference) || reported.has(variable)) continue;
            reported.add(variable);
            context.report({ node: reference.identifier, messageId: "outerReference", data: { name: variable.name } });
          }
        }
      },
    };
  },
});
