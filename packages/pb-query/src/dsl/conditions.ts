import { EMPTY_NODE, inScalars, type CompareOp, type ConditionNode, type Scalar } from "../ast/nodes.js";
import { findParam, isParamNode, type ExprNode, type ParamNode, type SqlConditionNode } from "../ast/sql.js";

export type Target = "record" | "sql";

declare const TARGETS: unique symbol;
declare const TABLES: unique symbol;

/**
 * T is the target brand; S the tables (aliases) the condition references. The default string means "unknown tables",
 * which no query scope accepts; conditions that reference no table carry never.
 */
export interface Condition<T extends Target = Target, S extends string = string> {
  readonly node: ConditionNode;
  readonly [TARGETS]?: (target: T) => void;
  readonly [TABLES]?: S;
  and<U extends T = T, X extends string = never>(...others: (Condition<U, X> | undefined)[]): Condition<U, S | X>;
  or<U extends T = T, X extends string = never>(...others: (Condition<U, X> | undefined)[]): Condition<U, S | X>;
  not(): Condition<T, S>;
}

export type SharedCondition<S extends string = string> = Condition<Target, S>;
export type RecordCondition<S extends string = string> = Condition<"record", S>;
export type SqlCondition<S extends string = string> = Condition<"sql", S>;

declare const CONTEXT: unique symbol;

// Where a Record condition may run. Each target is a subtype of "record", so a plain RecordCondition runs in all of them, and
// and() and or() of two contexts give a condition for what both allow.
/** Takes @collection references: JSVM queries and rules. */
export type CollectionTarget = "record" & { readonly [CONTEXT]: { readonly collection: true } };
/** Also takes @request operands: rules. */
export type RequestTarget = "record" & { readonly [CONTEXT]: { readonly collection: true; readonly request: true } };
/** Takes what superuserFilter() marked: SDK queries. */
export type SuperuserTarget = "record" & { readonly [CONTEXT]: { readonly superuser: true } };

/**
 * A prototype whose methods are getters that bind the method to the object they are read from: building an object over
 * it allocates no closures, a method taken off the object (destructured or passed as a callback) still works, and reading
 * a method twice gives the same function, which is bound once per object on first read.
 */
export function boundMethods(base: object, methods: Record<string, (this: never, ...args: never[]) => unknown>): object {
  const proto: object = Object.create(base);
  for (const [name, method] of Object.entries(methods)) {
    const bound = new WeakMap<object, (...args: never[]) => unknown>();
    Object.defineProperty(proto, name, {
      get(this: object) {
        let fn = bound.get(this);
        if (fn === undefined) {
          fn = method.bind(this as never);
          bound.set(this, fn);
        }
        return fn;
      },
    });
  }
  return Object.freeze(proto);
}

export const CONDITION_METHODS = Object.freeze({
  and(this: Condition, ...others: (Condition | undefined)[]) {
    return and(this, ...others);
  },
  or(this: Condition, ...others: (Condition | undefined)[]) {
    return or(this, ...others);
  },
  not(this: Condition) {
    return not(this);
  },
});
const CONDITION_PROTO = boundMethods(Object.prototype, CONDITION_METHODS);

export function condition<T extends Target, S extends string = string>(node: ConditionNode): Condition<T, S> {
  const self = Object.create(CONDITION_PROTO) as { node: ConditionNode };
  self.node = Object.freeze(node);
  return Object.freeze(self) as unknown as Condition<T, S>;
}

export const EMPTY_CONDITION: SharedCondition<never> = condition(EMPTY_NODE);

export function and<T extends Target = Target, S extends string = never>(...conditions: (Condition<T, S> | undefined)[]): Condition<T, S> {
  const present = conditions.filter((c): c is Condition<T, S> => c !== undefined && c.node.kind !== "empty");
  if (present.length === 0) return EMPTY_CONDITION;
  if (present.length === 1) return present[0] as Condition<T, S>;
  return condition({ kind: "and", conditions: Object.freeze(present.map((c) => c.node)) });
}

export function or<T extends Target = Target, S extends string = never>(...conditions: (Condition<T, S> | undefined)[]): Condition<T, S> {
  const present = conditions.filter((c): c is Condition<T, S> => c !== undefined);
  if (present.length === 0) return EMPTY_CONDITION;
  if (present.some((c) => c.node.kind === "empty")) {
    // Collapsing would drop the slots of the other branches; prepareDbxExp() renders this node as the collapsed one.
    if (!present.some((c) => c.node.kind !== "empty" && findParam(c.node) !== undefined)) return EMPTY_CONDITION;
    return condition({ kind: "or", conditions: Object.freeze(present.map((c) => c.node)) });
  }
  if (present.length === 1) return present[0] as Condition<T, S>;
  return condition({ kind: "or", conditions: Object.freeze(present.map((c) => c.node)) });
}

export function not<T extends Target, S extends string = never>(c: Condition<T, S>): Condition<T, S> {
  return condition({ kind: "not", condition: c.node });
}

type Constant = Scalar | null;
type Fold = boolean | null | undefined; // SQL NULL and not statically known are different.

function constantOf(node: ExprNode | ParamNode): Constant | undefined {
  if (node.kind !== "literal" && node.kind !== "value") return undefined;
  return scalarConstant(node.value);
}

function scalarConstant(value: Scalar | null): Constant | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  return value === null || typeof value === "string" || typeof value === "boolean" || value instanceof Uint8Array ? value : undefined;
}

function constantCompare(op: CompareOp, left: ExprNode | ParamNode, right: ExprNode | ParamNode): Fold {
  return compareConstants(op, constantOf(left), constantOf(right));
}

function compareConstants(op: CompareOp, a: Constant | undefined, b: Constant | undefined): Fold {
  if (a === null || b === null) return null;
  if (a === undefined || b === undefined || typeof a !== typeof b) return undefined;
  if (a instanceof Uint8Array && b instanceof Uint8Array) return orderedComparison(op, compareBytes(a, b));
  if (op === "eq") return a === b;
  if (op === "ne") return a !== b;
  // Identical strings have the same ordering even where JS and SQLite collate other strings differently.
  if (a === b) return orderedComparison(op, 0);
  return typeof a === "number" && typeof b === "number" ? orderedComparison(op, a < b ? -1 : 1) : undefined;
}

/** SQLite compares BLOBs as unsigned bytes, then by length for equal prefixes. */
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const difference = (a[index] as number) - (b[index] as number);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

function orderedComparison(op: CompareOp, order: number): boolean {
  switch (op) {
    case "eq": return order === 0;
    case "ne": return order !== 0;
    case "lt": return order < 0;
    case "lte": return order <= 0;
    case "gt": return order > 0;
    case "gte": return order >= 0;
  }
}

function combine(values: readonly Fold[], decisive: boolean): Fold {
  if (values.includes(decisive)) return decisive;
  if (values.includes(undefined)) return undefined;
  return values.includes(null) ? null : !decisive;
}

function invert(value: Fold): Fold {
  return typeof value === "boolean" ? !value : value;
}

/** Row equality compares all positions; ordering is decided by its first unequal position. */
function rowComparison(op: CompareOp, left: readonly ExprNode[], right: readonly ExprNode[]): Fold {
  if (op === "eq" || op === "ne") {
    const value = combine(left.map((item, i) => constantCompare("eq", item, right[i] as ExprNode)), false);
    return op === "ne" ? invert(value) : value;
  }
  for (let i = 0; i < left.length; i++) {
    const l = left[i] as ExprNode;
    const r = right[i] as ExprNode;
    const equal = constantCompare("eq", l, r);
    if (equal === true) continue;
    return equal === false ? constantCompare(op, l, r) : equal;
  }
  return op === "lte" || op === "gte";
}

/** Whether a condition holds for every row however the columns are set: empty, an empty notIn list, a constant comparison. */
export function isAlwaysTrue(node: SqlConditionNode): boolean {
  return folds(node) === true;
}

/** The SQL truth value when constant, undefined when not provable. */
function folds(node: SqlConditionNode): Fold {
  switch (node.kind) {
    case "empty":
      return true;
    case "and":
      return combine(node.conditions.map(folds), false);
    case "or":
      return combine(node.conditions.map(folds), true);
    case "not":
      return invert(folds(node.condition));
    case "in":
      return inScalars(node).length === 0 ? node.negated : undefined;
    case "exprIn": {
      if (node.values.length === 0) return node.negated;
      const operand = constantOf(node.expr);
      if (operand === undefined) return undefined;
      const value = combine(node.values.map((item) =>
        compareConstants("eq", operand, isParamNode(item) ? undefined : scalarConstant(item)),
      ), true);
      return node.negated ? invert(value) : value;
    }
    case "rowIn": {
      if (node.rows.length === 0) return node.negated;
      const value = combine(node.rows.map((row) => rowComparison("eq", node.row.values, row.values)), true);
      return node.negated ? invert(value) : value;
    }
    case "exprIsNull": {
      const value = constantOf(node.expr);
      return value === undefined ? undefined : (value === null) !== node.negated;
    }
    case "compare":
      return constantCompare(node.op, node.left as ExprNode, node.right as ExprNode);
    case "exprCompare":
      return constantCompare(node.op, node.left, node.right);
    case "exprIs": {
      const a = constantOf(node.left);
      const b = constantOf(node.right);
      if (a === undefined || b === undefined) return undefined;
      const equal = a === null || b === null ? a === b : constantCompare("eq", node.left, node.right);
      return node.op === "isNot" || node.op === "isDistinctFrom" ? invert(equal) : equal;
    }
    case "between": {
      const value = combine([constantCompare("gte", node.expr, node.low), constantCompare("lte", node.expr, node.high)], false);
      return node.negated ? invert(value) : value;
    }
    case "rowCompare":
      return rowComparison(node.op, node.left.values, node.right.values);
    default:
      return undefined;
  }
}
