import { AST_NODE_TYPES } from "@typescript-eslint/utils";
import { identifyApiCall, unwrap } from "../api/index.js";
import { createRule } from "./create-rule.js";

type Options = [{ allowPatterns?: string[] }];

/** Statements the dbx select builder cannot express: compound selects, CTEs, FTS MATCH, PRAGMA and EXPLAIN. */
const DEFAULT_ALLOW_PATTERNS = ["\\bUNION\\b", "^\\s*WITH\\b", "\\bMATCH\\b", "^\\s*PRAGMA\\b", "^\\s*EXPLAIN\\b"];

export default createRule<Options, "preferBuilder">({
  name: "prefer-query-builder",
  meta: {
    type: "suggestion",
    docs: {
      description: "Prefer the dbx query builder (or pb-query) over raw newQuery SQL, except for statements the builder cannot express.",
    },
    schema: [
      {
        type: "object",
        properties: { allowPatterns: { type: "array", items: { type: "string" }, uniqueItems: true } },
        additionalProperties: false,
      },
    ],
    messages: {
      preferBuilder:
        "Raw SQL passed to newQuery(). Use the dbx select/insert/update/delete builder or a pb-query builder; keep raw SQL for statements they cannot express.",
    },
  },
  defaultOptions: [{ allowPatterns: DEFAULT_ALLOW_PATTERNS }],
  create(context, [{ allowPatterns = DEFAULT_ALLOW_PATTERNS }]) {
    const patterns = allowPatterns.map((pattern) => new RegExp(pattern, "i"));
    return {
      CallExpression(node) {
        const call = identifyApiCall(node, context);
        if (call?.kind !== "db" || call.method !== "newQuery") return;
        const arg = node.arguments[0] === undefined ? undefined : unwrap(node.arguments[0]);
        const text =
          arg?.type === AST_NODE_TYPES.Literal && typeof arg.value === "string"
            ? arg.value
            : arg?.type === AST_NODE_TYPES.TemplateLiteral
              ? arg.quasis.map((quasi) => quasi.value.cooked ?? "").join(" ")
              : undefined;
        if (text !== undefined && patterns.some((pattern) => pattern.test(text))) return;
        context.report({ node, messageId: "preferBuilder" });
      },
    };
  },
});
