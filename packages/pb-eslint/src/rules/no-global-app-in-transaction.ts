import { AST_NODE_TYPES, ASTUtils, type TSESTree } from "@typescript-eslint/utils";
import { appOrigin, detachedExecute, identifyApiCall, isGlobalReference, PB_QUERY_RUNS, propertyName, transactionCall, transactionCallback, unwrap } from "../api/index.js";
import { createRule } from "./create-rule.js";

const LOOPS = new Set<string>([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/** Is this the `app` property, named with a dot or a static key such as e["app"]? */
const isAppProperty = (member: TSESTree.MemberExpression): boolean => propertyName(member) === "app";

/** The innermost function declaration around a node inside the callback: it is hoisted, so it can run before its position. */
function hoistedAround(node: TSESTree.Node, callback: TSESTree.Node): TSESTree.FunctionDeclaration | undefined {
  for (let at = node.parent; at !== undefined && at !== callback; at = at.parent) {
    if (at.type === AST_NODE_TYPES.FunctionDeclaration) return at;
  }
  return undefined;
}

/** Is this member an assignment target: plain, compound (`||=`) or inside a destructuring pattern? */
function isWritten(member: TSESTree.Node): boolean {
  const parent = member.parent;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentExpression:
    case AST_NODE_TYPES.AssignmentPattern:
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
      return parent.left === member;
    case AST_NODE_TYPES.Property:
      return parent.value === member && parent.parent.type === AST_NODE_TYPES.ObjectPattern;
    case AST_NODE_TYPES.ArrayPattern:
    case AST_NODE_TYPES.RestElement:
      return true;
    default:
      return false;
  }
}

/**
 * From which source positions an assignment inside the callback can take effect: its own, and the start of every loop
 * around it, because an iteration reaches code above it. Inside a nested function it can run at any later time
 * (`anytime`), for a hoisted declaration even before its position.
 */
function effectOf(assignment: TSESTree.Node, callback: TSESTree.Node): { from: number[]; anytime: boolean } {
  const from = [assignment.range[0]];
  let anytime = false;
  for (let node = assignment.parent; node !== undefined && node !== callback; node = node.parent) {
    if (node.type === AST_NODE_TYPES.FunctionDeclaration) return { from: [callback.range[0]], anytime: true };
    const nested = node.type === AST_NODE_TYPES.FunctionExpression || node.type === AST_NODE_TYPES.ArrowFunctionExpression;
    if (nested) anytime = true;
    if (nested || LOOPS.has(node.type)) from.push(node.range[0]);
  }
  return { from, anytime };
}

/** Where a `break` or `continue` goes: the statement it leaves, or the loop it continues. */
function jumpTarget(jump: TSESTree.BreakStatement | TSESTree.ContinueStatement): TSESTree.Node | undefined {
  for (let node: TSESTree.Node | undefined = jump.parent; node !== undefined; node = node.parent) {
    if (jump.label !== null) {
      if (node.type !== AST_NODE_TYPES.LabeledStatement || node.label.name !== jump.label.name) continue;
      let body: TSESTree.Node = node;
      while (jump.type === AST_NODE_TYPES.ContinueStatement && body.type === AST_NODE_TYPES.LabeledStatement) body = body.body;
      return body;
    }
    if (LOOPS.has(node.type) || (jump.type === AST_NODE_TYPES.BreakStatement && node.type === AST_NODE_TYPES.SwitchStatement)) return node;
  }
  return undefined;
}

interface Exemption {
  from: number;
  until: number;
  /** Made by a direct statement of the callback body: only these also cover nested functions. */
  direct: boolean;
}

/**
 * The source ranges the `e.app = txApp` statements of the callback's own function dominate. Each starts at the
 * assignment, or after a statement every path through which assigns, and lasts to the end of the enclosing block.
 * `replaced` holds the positions from which another value can be in effect; one inside a range ends it there.
 */
function exemptionsOf(body: TSESTree.BlockStatement, isTxAssignment: (node: TSESTree.Node) => boolean, replaced: readonly number[]) {
  const exemptions: Exemption[] = [];
  const replacedIn = (from: number, until: number) => replaced.some((position) => from < position && position <= until);
  const covers = (position: number, directOnly: boolean) =>
    exemptions.some(({ from, until, direct }) => from <= position && position < until && (direct || !directOnly) && !replacedIn(from, position));

  const jumps: (TSESTree.BreakStatement | TSESTree.ContinueStatement)[] = [];
  const assigningFinalizers = new Set<TSESTree.Node>();
  const jumpAssigns = (jump: TSESTree.Node, target: TSESTree.Node) => {
    let assigns = covers(jump.range[0], false);
    for (let node = jump; node !== target && node.parent !== undefined; node = node.parent) {
      const { parent } = node;
      if (parent.type !== AST_NODE_TYPES.TryStatement || parent.finalizer === null || parent.finalizer === node) continue;
      assigns = assigningFinalizers.has(parent.finalizer) || (assigns && !replacedIn(...parent.finalizer.range));
    }
    return assigns;
  };
  const jumpsAssign = (target: TSESTree.Node) => jumps.filter((jump) => jumpTarget(jump) === target).every((jump) => jumpAssigns(jump, target));

  // Both answer whether every path that reaches the end assigns the transaction app; one that returns, throws or jumps away does not reach it.
  const visitList = (statements: readonly TSESTree.Statement[], until: number): boolean => {
    let assigns = false;
    for (const statement of statements) {
      const known = exemptions.length;
      if (!visit(statement)) continue;
      const direct = isTxAssignment(statement);
      const from = direct ? statement.range[0] : statement.type === AST_NODE_TYPES.DoWhileStatement ? statement.body.range[1] : statement.range[1];
      if (exemptions.length > known) exemptions.push({ from, until, direct: direct && statements === body.body });
      if (!replacedIn(from, until)) assigns = true;
    }
    return assigns;
  };
  const visit = (statement: TSESTree.Statement): boolean => {
    switch (statement.type) {
      case AST_NODE_TYPES.ExpressionStatement:
        if (!isTxAssignment(statement)) return false;
        exemptions.push({ from: statement.range[0], until: statement.range[1], direct: false });
        return true;
      case AST_NODE_TYPES.ReturnStatement:
      case AST_NODE_TYPES.ThrowStatement:
        return true;
      case AST_NODE_TYPES.BreakStatement:
      case AST_NODE_TYPES.ContinueStatement:
        jumps.push(statement);
        return true;
      case AST_NODE_TYPES.BlockStatement:
        return visitList(statement.body, statement.range[1]);
      case AST_NODE_TYPES.LabeledStatement:
        return visit(statement.body) && jumpsAssign(statement);
      case AST_NODE_TYPES.IfStatement: {
        const consequent = visit(statement.consequent);
        const alternate = statement.alternate !== null && visit(statement.alternate);
        return consequent && alternate;
      }
      case AST_NODE_TYPES.SwitchStatement: {
        const clauses = statement.cases.map((clause) => visitList(clause.consequent, clause.range[1]));
        return statement.cases.some((clause) => clause.test === null) && clauses.at(-1) === true && jumpsAssign(statement);
      }
      case AST_NODE_TYPES.TryStatement: {
        const block = visit(statement.block);
        const handler = statement.handler === null || visit(statement.handler.body);
        if (statement.finalizer === null) return block && handler;
        if (visit(statement.finalizer)) {
          assigningFinalizers.add(statement.finalizer);
          return true;
        }
        return block && handler && !replacedIn(...statement.finalizer.range);
      }
      case AST_NODE_TYPES.DoWhileStatement:
        return visit(statement.body) && jumpsAssign(statement);
      case AST_NODE_TYPES.ForStatement:
      case AST_NODE_TYPES.ForInStatement:
      case AST_NODE_TYPES.ForOfStatement:
      case AST_NODE_TYPES.WhileStatement:
        visit(statement.body);
        return false;
      default:
        return false;
    }
  };
  visitList(body.body, body.range[1]);
  return covers;
}

export default createRule({
  name: "no-global-app-in-transaction",
  meta: {
    type: "problem",
    docs: { description: "Disallow $app, the outer app and pb-query adapters of it inside a runInTransaction callback; use the transaction app parameter." },
    schema: [],
    messages: {
      globalApp: "$app inside runInTransaction runs outside the transaction; use the callback's transaction app instead.",
      outerApp: "The outer app inside runInTransaction runs outside the transaction; use the callback's transaction app instead.",
      outerAdapter:
        "This pb-query context or adapter was created outside runInTransaction: it runs outside the transaction, and a write through it can hang. Create one from the callback's transaction app.",
      outerQuery:
        "This pb-query query was built outside runInTransaction: {{method}}() runs it outside the transaction, and a write can hang. Build it from the callback's transaction app; its .query can still be used as a subquery.",
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        const call = identifyApiCall(node, context);
        const run = call?.kind === "pbQuery" && call.adapter !== "sdkRecords" && PB_QUERY_RUNS.has(call.method);
        const detached = run ? undefined : detachedExecute(context, node);
        if (run || detached !== undefined) {
          const around = transactionCallback(context, node);
          const query = detached ?? (unwrap(node.callee) as TSESTree.MemberExpression).object;
          // An outer app or adapter referenced on the way is reported where it is used; report the run only when nothing else is.
          const origin = around === undefined ? undefined : appOrigin(context, query, around);
          if (origin?.app === "outer" && !origin.reported) context.report({ node, messageId: "outerQuery", data: { method: call?.method ?? "execute" } });
          return;
        }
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
        const isOuterAppMember = (node: TSESTree.Node): node is TSESTree.MemberExpression =>
          node.type === AST_NODE_TYPES.MemberExpression &&
          isAppProperty(node) &&
          node.object.type === AST_NODE_TYPES.Identifier &&
          ASTUtils.findVariable(context.sourceCode.getScope(node.object), node.object) === rootVariable;
        const txParam = callback.params[0];
        const isTxReassignment = (node: TSESTree.Node): node is TSESTree.AssignmentExpression =>
          node.type === AST_NODE_TYPES.AssignmentExpression &&
          node.operator === "=" &&
          isOuterAppMember(node.left) &&
          node.right.type === AST_NODE_TYPES.Identifier &&
          txParam?.type === AST_NODE_TYPES.Identifier &&
          ASTUtils.findVariable(context.sourceCode.getScope(node.right), node.right)?.defs[0]?.name === txParam;
        const isTxStatement = (node: TSESTree.Node) => node.type === AST_NODE_TYPES.ExpressionStatement && isTxReassignment(node.expression);
        const isInOwnFunction = (node: TSESTree.Node) => context.sourceCode.getScope(node).variableScope.block === callback;
        const replaced: number[] = [];
        // From here on a nested function may replace e.app again, so no later assignment restores the exemption.
        let voidFrom = Infinity;
        let covers: ReturnType<typeof exemptionsOf> | undefined;
        if (receiver.type === AST_NODE_TYPES.MemberExpression && callback.body.type === AST_NODE_TYPES.BlockStatement) {
          for (const { identifier } of context.sourceCode.getScope(callback).through) {
            const member = identifier.parent;
            if (member === undefined || !isOuterAppMember(member) || !isWritten(member)) continue;
            if (member.parent !== undefined && isTxReassignment(member.parent)) continue;
            const { from, anytime } = effectOf(member, callback);
            replaced.push(...from);
            if (anytime) voidFrom = Math.min(voidFrom, ...from);
          }
          covers = exemptionsOf(callback.body, isTxStatement, replaced);
        }
        const coveredAt = (node: TSESTree.Node, seen: Set<TSESTree.Node>): boolean => {
          if (covers === undefined) return false;
          // A hoisted function runs where it is called, so each use of its name must be covered instead of its position.
          const hoisted = hoistedAround(node, callback);
          if (hoisted !== undefined) {
            if (seen.has(hoisted)) return true;
            seen.add(hoisted);
            const uses = context.sourceCode.getDeclaredVariables(hoisted)[0]?.references ?? [];
            return uses.length > 0 && uses.every((use) => coveredAt(use.identifier, seen));
          }
          return node.range[0] < voidFrom && covers(node.range[0], !isInOwnFunction(node));
        };
        const isTransactionAppAt = (identifier: TSESTree.Identifier) => {
          if (covers === undefined) return false;
          const statement = identifier.parent.parent?.parent;
          if (isInOwnFunction(identifier) && statement !== undefined && isTxStatement(statement) && statement.range[0] === identifier.range[0]) return true;
          return coveredAt(identifier, new Set());
        };
        for (const reference of context.sourceCode.getScope(callback).through) {
          const identifier = reference.identifier;
          if (identifier.type !== AST_NODE_TYPES.Identifier) continue;
          if (isGlobalReference(context, identifier, "$app")) {
            context.report({ node: identifier, messageId: "globalApp" });
            continue;
          }
          if (rootVariable === null || rootVariable.defs.length === 0 || reference.resolved !== rootVariable) {
            if (reference.isWrite()) continue;
            const origin = appOrigin(context, identifier, callback);
            if (origin.app !== "outer" || origin.kind === "other") continue;
            context.report({ node: identifier, messageId: origin.kind === "adapter" ? "outerAdapter" : "outerApp" });
            continue;
          }
          // For e.app receivers only `e.app` is the outer app; other uses of `e` (e.request, ...) are fine.
          const usesApp =
            receiver.type !== AST_NODE_TYPES.MemberExpression ||
            (identifier.parent.type === AST_NODE_TYPES.MemberExpression && identifier.parent.object === identifier && isAppProperty(identifier.parent));
          if (usesApp && !isTransactionAppAt(identifier)) context.report({ node: identifier.parent.type === AST_NODE_TYPES.MemberExpression && receiver.type === AST_NODE_TYPES.MemberExpression ? identifier.parent : identifier, messageId: "outerApp" });
        }
      },
    };
  },
});
