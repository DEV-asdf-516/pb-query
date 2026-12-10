import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { constInit, identifyApiCall, isGlobalReference, unwrap, type RuleContext } from "../api/index.js";
import { createRule } from "./create-rule.js";

type Problem = "emptyCondition" | "dynamicCondition";

/** Constant text of a string or expression-free template literal, followed through const bindings. */
function staticText(context: RuleContext, node: TSESTree.Node | undefined, depth = 0): string | undefined {
  const expression = node === undefined ? undefined : unwrap(node);
  if (expression?.type === AST_NODE_TYPES.Literal && typeof expression.value === "string") return expression.value;
  if (expression?.type === AST_NODE_TYPES.TemplateLiteral && expression.expressions.length === 0) return expression.quasis[0]?.value.cooked ?? undefined;
  if (expression?.type === AST_NODE_TYPES.Identifier && depth < 8) return staticText(context, constInit(context, expression), depth + 1);
  return undefined;
}

function sqlCode(text: string): string {
  return text.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*'?|"(?:[^"]|"")*"?|`[^`]*`?|\[[^\]]*\]?/g, " ");
}

/** SQL code with every parenthesized group blanked out, leaving only the top level of each statement. */
function topLevel(code: string): string {
  let depth = 0;
  let top = "";
  for (const char of code) {
    if (char === "(") depth++;
    top += depth === 0 ? char : " ";
    if (char === ")" && depth > 0) depth--;
  }
  return top;
}

/** The verb of the first UPDATE or DELETE statement (after any WITH clause) that has no top-level WHERE. */
function unrestrictedWrite(code: string): string | undefined {
  for (const statement of topLevel(code).split(";")) {
    const verb = /^\s*(?:WITH\b[\s\S]*?)?\b(UPDATE|DELETE|INSERT|REPLACE|SELECT|VALUES)\b/i.exec(statement)?.[1]?.toUpperCase();
    if ((verb === "UPDATE" || verb === "DELETE") && !/\bWHERE\b/i.test(statement)) return verb;
  }
  return undefined;
}

/** Why a dbx update/delete condition does not restrict the affected rows, or undefined when it does (or cannot be judged). */
function conditionProblem(context: RuleContext, node: TSESTree.Node | undefined, depth = 0): Problem | undefined {
  if (node === undefined) return "emptyCondition";
  const expression = unwrap(node);
  if (depth > 8) return undefined;
  if (expression.type === AST_NODE_TYPES.Literal && expression.value === null) return "emptyCondition";
  if (expression.type === AST_NODE_TYPES.Identifier) {
    if (isGlobalReference(context, expression, "undefined")) return "emptyCondition";
    const init = constInit(context, expression);
    return init === undefined ? undefined : conditionProblem(context, init, depth + 1);
  }
  if (expression.type === AST_NODE_TYPES.ObjectExpression) return expression.properties.length === 0 ? "emptyCondition" : undefined;
  if (expression.type !== AST_NODE_TYPES.CallExpression) return undefined;
  const call = identifyApiCall(expression, context);
  if (call?.kind !== "dbx") return undefined;
  const [first] = expression.arguments;
  if (call.method === "hashExp") {
    if (first === undefined) return "emptyCondition";
    const value = unwrap(first);
    return value.type === AST_NODE_TYPES.ObjectExpression && value.properties.length === 0 ? "emptyCondition" : undefined;
  }
  if (call.method === "exp") {
    const text = staticText(context, first);
    if (text === undefined) return "dynamicCondition";
    return text.trim() === "" ? "emptyCondition" : undefined;
  }
  return undefined;
}

export default createRule({
  name: "no-unsafe-bulk-write",
  meta: {
    type: "problem",
    docs: { description: "Disallow dbx and raw SQL UPDATE/DELETE statements whose condition does not restrict the affected rows." },
    schema: [],
    messages: {
      emptyCondition: "This {{method}} has an empty condition and affects every row of the table.",
      dynamicCondition: "This {{method}} condition is built from non-constant SQL text, so which rows it affects cannot be checked. Use a constant $dbx.exp text with bound {:params} or a pb-query update/delete builder.",
      missingWhere: "This raw {{method}} statement has no WHERE clause and affects every row of the table.",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        const call = identifyApiCall(node, context);
        if (call?.kind !== "db") return;
        if (call.method === "update" || call.method === "delete") {
          const problem = conditionProblem(context, node.arguments[call.method === "update" ? 2 : 1]);
          if (problem !== undefined) context.report({ node, messageId: problem, data: { method: call.method } });
          return;
        }
        if (call.method !== "newQuery") return;
        const arg = node.arguments[0] === undefined ? undefined : unwrap(node.arguments[0]);
        const text =
          arg?.type === AST_NODE_TYPES.TemplateLiteral ? arg.quasis.map((quasi) => quasi.value.cooked ?? "").join(" ") : staticText(context, arg);
        const statement = text === undefined ? undefined : unrestrictedWrite(sqlCode(text));
        if (statement === undefined) return;
        context.report({ node, messageId: "missingWhere", data: { method: statement } });
      },
    };
  },
});
