import { EMPTY_NODE, type ConditionNode } from "../ast/nodes.js";
import { findParam } from "../ast/sql.js";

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
