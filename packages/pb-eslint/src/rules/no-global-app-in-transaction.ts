import { AST_NODE_TYPES, ASTUtils } from "@typescript-eslint/utils";
import { isGlobalReference, transactionCall, unwrap } from "../api/index.js";
import { createRule } from "./create-rule.js";

export default createRule({
  name: "no-global-app-in-transaction",
  meta: {
    type: "problem",
    docs: { description: "Disallow $app or the outer app inside a runInTransaction callback; use the transaction app parameter." },
    schema: [],
    messages: {
      globalApp: "$app inside runInTransaction runs outside the transaction; use the callback's transaction app instead.",
      outerApp: "The outer app inside runInTransaction runs outside the transaction; use the callback's transaction app instead.",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        const member = transactionCall(context, node);
        const callback = node.arguments[0];
        if (
          member === undefined ||
          (callback?.type !== AST_NODE_TYPES.ArrowFunctionExpression && callback?.type !== AST_NODE_TYPES.FunctionExpression)
        ) {
          return;
        }
        const receiver = unwrap(member.object);
        const root = receiver.type === AST_NODE_TYPES.MemberExpression ? unwrap(receiver.object) : receiver;
        const rootVariable =
          root.type === AST_NODE_TYPES.Identifier ? ASTUtils.findVariable(context.sourceCode.getScope(root), root) : null;
        for (const reference of context.sourceCode.getScope(callback).through) {
          const identifier = reference.identifier;
          if (identifier.type !== AST_NODE_TYPES.Identifier) continue;
          if (isGlobalReference(context, identifier, "$app")) {
            context.report({ node: identifier, messageId: "globalApp" });
            continue;
          }
          if (rootVariable === null || rootVariable.defs.length === 0 || reference.resolved !== rootVariable) continue;
          // For e.app receivers only `e.app` is the outer app; other uses of `e` (e.request, ...) are fine.
          const usesApp =
            receiver.type !== AST_NODE_TYPES.MemberExpression ||
            (identifier.parent.type === AST_NODE_TYPES.MemberExpression &&
              identifier.parent.object === identifier &&
              !identifier.parent.computed &&
              identifier.parent.property.type === AST_NODE_TYPES.Identifier &&
              identifier.parent.property.name === "app");
          if (usesApp) context.report({ node: identifier.parent.type === AST_NODE_TYPES.MemberExpression && receiver.type === AST_NODE_TYPES.MemberExpression ? identifier.parent : identifier, messageId: "outerApp" });
        }
      },
    };
  },
});
