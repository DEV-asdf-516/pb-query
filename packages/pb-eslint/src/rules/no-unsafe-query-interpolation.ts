import { AST_NODE_TYPES, ESLintUtils, type TSESTree } from "@typescript-eslint/utils";
import { constInit, identifyApiCall, queryTextArguments, unwrap } from "../api/index.js";
import { createRule } from "./create-rule.js";

/** A plain column or table.column name: nothing in it can change the surrounding statement. */
const VALIDATED_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/;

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

    // Number literal types are always safe; validated-identifier string literal types only in identifier sinks.
    const isSafeLiteralUnion = (node: TSESTree.Node, identifierSink: boolean): boolean => {
      if (services === undefined) return false;
      const type = services.getTypeAtLocation(node);
      const parts = type.isUnion() ? type.types : [type];
      return parts.every((part) => part.isNumberLiteral() || (identifierSink && part.isStringLiteral() && VALIDATED_IDENTIFIER.test(part.value)));
    };

    const isValidatedIdentifierConst = (node: TSESTree.Node): boolean => {
      let expression = node;
      for (let depth = 0; expression.type === AST_NODE_TYPES.Identifier && depth < 8; depth++) {
        const init = constInit(context, expression);
        if (init === undefined) return false;
        expression = unwrap(init);
      }
      return expression.type === AST_NODE_TYPES.Literal && typeof expression.value === "string" && VALIDATED_IDENTIFIER.test(expression.value);
    };

    const unsafeParts = (node: TSESTree.Node, identifierSink: boolean): TSESTree.Node[] => {
      const expression = unwrap(node);
      if (expression.type === AST_NODE_TYPES.Literal) return [];
      if (expression.type === AST_NODE_TYPES.TemplateLiteral) return expression.expressions.flatMap((part) => unsafeParts(part, identifierSink));
      if (expression.type === AST_NODE_TYPES.BinaryExpression && expression.operator === "+") {
        return [...unsafeParts(expression.left, identifierSink), ...unsafeParts(expression.right, identifierSink)];
      }
      if (identifierSink && expression.type === AST_NODE_TYPES.Identifier && isValidatedIdentifierConst(expression)) return [];
      return isSafeLiteralUnion(expression, identifierSink) ? [] : [expression];
    };

    return {
      CallExpression(node) {
        const call = identifyApiCall(node, context);
        if (call === undefined) return;
        for (const { node: text, target, identifier } of queryTextArguments(call)) {
          let expression = unwrap(text);
          for (let depth = 0; expression.type === AST_NODE_TYPES.Identifier && depth < 8; depth++) {
            const init = constInit(context, expression);
            if (init === undefined) break;
            expression = unwrap(init);
          }
          const assembled =
            (expression.type === AST_NODE_TYPES.TemplateLiteral && expression.expressions.length > 0) ||
            (expression.type === AST_NODE_TYPES.BinaryExpression && expression.operator === "+");
          // Identifier sinks judge every argument, a bare parameter, call result or non-identifier string included.
          const parts = assembled ? unsafeParts(expression, identifier) : identifier ? unsafeParts(text, true) : [];
          for (const part of parts) context.report({ node: part, messageId: "unsafeInterpolation", data: { target } });
        }
      },
    };
  },
});
