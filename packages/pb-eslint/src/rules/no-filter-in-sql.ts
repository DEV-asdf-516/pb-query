import { AST_NODE_TYPES, ASTUtils, type TSESTree } from "@typescript-eslint/utils";
import { constInit, identifyApiCall, isSdkFilterCall, queryTextArguments, unwrap, type RuleContext } from "../api/index.js";
import { createRule } from "./create-rule.js";

/** Syntax that only PocketBase filters understand (request/collection macros, any-of operators, field modifiers, &&). */
const FILTER_SYNTAX = /@request\.|@collection\.|\?(?:!=|>=|<=|!~|=|>|<|~)|(?<!\{):(?:each|length|isset|lower|changed)\b|&&/;

function isFilterText(text: string): boolean {
  return FILTER_SYNTAX.test(text);
}

function isFilterValue(context: RuleContext, node: TSESTree.Node, sinkScope: unknown, depth = 0): boolean {
  const expression = unwrap(node);
  if (depth > 8) return false;
  if (isSdkFilterCall(context, expression)) return true;
  if (expression.type === AST_NODE_TYPES.Literal) return typeof expression.value === "string" && isFilterText(expression.value);
  if (expression.type === AST_NODE_TYPES.TemplateLiteral) return isFilterText(expression.quasis.map((q) => q.value.cooked ?? "").join(""));
  if (expression.type !== AST_NODE_TYPES.Identifier) return false;
  const variable = ASTUtils.findVariable(context.sourceCode.getScope(expression), expression);
  if (variable === null || variable.scope.variableScope !== sinkScope) return false;
  const init = constInit(context, expression);
  return init !== undefined && isFilterValue(context, init, sinkScope, depth + 1);
}

export default createRule({
  name: "no-filter-in-sql",
  meta: {
    type: "problem",
    docs: { description: "Disallow passing PocketBase filter expressions (or pb.filter() results) to dbx/SQL." },
    schema: [],
    messages: {
      filterInSql: "This is a PocketBase filter expression, but it is passed as SQL. Filter syntax is not SQL; build a dbx expression instead.",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        const call = identifyApiCall(node, context);
        if (call === undefined) return;
        const sinkScope = context.sourceCode.getScope(node).variableScope;
        for (const { node: text, target } of queryTextArguments(call)) {
          if (target === "sql" && isFilterValue(context, text, sinkScope)) context.report({ node: text, messageId: "filterInSql" });
        }
      },
    };
  },
});
