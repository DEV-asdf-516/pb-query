import { AST_NODE_TYPES, ESLintUtils, type TSESTree } from "@typescript-eslint/utils";
import { constInit, identifyApiCall, queryTextArguments, unwrap } from "../api/index.js";
import { createRule } from "./create-rule.js";

export default createRule({
  name: "no-unsafe-query-interpolation",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow building PocketBase filter or SQL text from non-constant values; bind them as {:name} parameters instead.",
    },
    schema: [],
    messages: {
      unsafeInterpolation:
        "This value is spliced into PocketBase {{target}} text. Bind it as a {:param} (pb.filter params, $dbx.exp params or .bind()) or use a pb-query builder.",
    },
  },
  defaultOptions: [],
  create(context) {
    // Without a TypeScript program nothing can be proven constant, so non-literal values are reported.
    const services = context.sourceCode.parserServices?.program ? ESLintUtils.getParserServices(context) : undefined;

    const isNumberLiteralUnion = (node: TSESTree.Node): boolean => {
      if (services === undefined) return false;
      const type = services.getTypeAtLocation(node);
      const parts = type.isUnion() ? type.types : [type];
      return parts.every((part) => part.isNumberLiteral());
    };

    const unsafeParts = (node: TSESTree.Node): TSESTree.Node[] => {
      const expression = unwrap(node);
      if (expression.type === AST_NODE_TYPES.Literal) return [];
      if (expression.type === AST_NODE_TYPES.TemplateLiteral) return expression.expressions.flatMap(unsafeParts);
      if (expression.type === AST_NODE_TYPES.BinaryExpression && expression.operator === "+") {
        return [...unsafeParts(expression.left), ...unsafeParts(expression.right)];
      }
      return isNumberLiteralUnion(expression) ? [] : [expression];
    };

    return {
      CallExpression(node) {
        const call = identifyApiCall(node, context);
        if (call === undefined) return;
        for (const { node: text, target } of queryTextArguments(call)) {
          let expression = unwrap(text);
          for (let depth = 0; expression.type === AST_NODE_TYPES.Identifier && depth < 8; depth++) {
            const init = constInit(context, expression);
            if (init === undefined) break;
            expression = unwrap(init);
          }
          const assembled =
            (expression.type === AST_NODE_TYPES.TemplateLiteral && expression.expressions.length > 0) ||
            (expression.type === AST_NODE_TYPES.BinaryExpression && expression.operator === "+");
          if (!assembled) continue;
          for (const part of unsafeParts(expression)) context.report({ node: part, messageId: "unsafeInterpolation", data: { target } });
        }
      },
    };
  },
});
