import { EMPTY_NODE, type ConditionNode } from "../ast/nodes.js";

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

export function condition<T extends Target, S extends string = string>(node: ConditionNode): Condition<T, S> {
  const self: Condition<T, S> = Object.freeze({
    node: Object.freeze(node),
    and: (...others: (Condition | undefined)[]) => and(self as unknown as Condition, ...others),
    or: (...others: (Condition | undefined)[]) => or(self as unknown as Condition, ...others),
    not: () => not(self as unknown as Condition),
  }) as unknown as Condition<T, S>;
  return self;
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
  if (present.length === 0 || present.some((c) => c.node.kind === "empty")) return EMPTY_CONDITION;
  if (present.length === 1) return present[0] as Condition<T, S>;
  return condition({ kind: "or", conditions: Object.freeze(present.map((c) => c.node)) });
}

export function not<T extends Target, S extends string = never>(c: Condition<T, S>): Condition<T, S> {
  return condition({ kind: "not", condition: c.node });
}
