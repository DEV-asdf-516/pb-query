import { PbQueryError } from "../ast/errors.js";
import type { SortNode } from "../ast/nodes.js";
import { windowNode, type ExprNode, type FrameBound, type FrameExclude, type FrameNode, type WindowNode } from "../ast/sql.js";
import { assertIdentifier } from "../schema/identifiers.js";
import { boundMethods } from "./conditions.js";
import type { Sort } from "./field.js";
import { isExprNode, withNode, type AnyExpr, type ExprOf } from "./sql-expr.js";

/**
 * windowSpec(base?): an inline window for over() or a named one for a select's window(). T: the tables its PARTITION BY and
 * ORDER BY terms reference. Based: built on a base window, which owns the partitioning, so partitionBy() is absent.
 * Every step returns a new frozen spec.
 */
export interface WindowSpec<T extends string = never, Based extends boolean = boolean> {
  readonly node: WindowNode;
  readonly tables?: T;
  readonly partitionBy: Based extends true
    ? never
    : <const G extends readonly AnyExpr[]>(...items: G) => WindowSpec<T | ExprOf<G[number]>["tables"], Based>;
  orderBy<S extends string = never>(...sorts: Sort<S, string, unknown>[]): WindowSpec<T | S, Based>;
  /** ROWS start, or ROWS BETWEEN start AND end. */
  rows(start: FrameBound, end?: FrameBound): WindowSpec<T, Based>;
  /** RANGE start, or RANGE BETWEEN start AND end; an offset needs exactly one ORDER BY term. */
  range(start: FrameBound, end?: FrameBound): WindowSpec<T, Based>;
  /** GROUPS start, or GROUPS BETWEEN start AND end: offsets count peer groups. */
  groups(start: FrameBound, end?: FrameBound): WindowSpec<T, Based>;
  /** EXCLUDE NO OTHERS / CURRENT ROW / GROUP / TIES, after rows(), range() or groups(). */
  exclude(mode: FrameExclude): WindowSpec<T, Based>;
}

const EXCLUDES: ReadonlySet<string> = new Set<FrameExclude>(["noOthers", "currentRow", "group", "ties"]);
const BOUNDS: ReadonlySet<string> = new Set<FrameBound["kind"]>(["unboundedPreceding", "preceding", "currentRow", "following", "unboundedFollowing"]);

function bound(value: FrameBound | undefined, what: string): FrameBound {
  if (typeof value !== "object" || value === null || !BOUNDS.has(value.kind)) {
    throw new PbQueryError(`${what} takes unboundedPreceding(), preceding(n), currentRow(), following(n) or unboundedFollowing()`);
  }
  return value;
}

function framed(node: WindowNode, unit: FrameNode["unit"], start: FrameBound, end: FrameBound | undefined): unknown {
  const frame: FrameNode = { unit, start: bound(start, `${unit}()`) };
  if (end !== undefined) Object.assign(frame, { end: bound(end, `${unit}()`) });
  return spec(windowNode(node.partitionBy, node.orderBy, Object.freeze(frame), node.base));
}

const WINDOW_PROTO = boundMethods(Object.prototype, {
  partitionBy(this: { readonly node: WindowNode }, ...items: unknown[]) {
    if (this.node.base !== undefined) throw new PbQueryError(`partitionBy(): a window based on ${this.node.base} takes its partitioning from ${this.node.base}`);
    const nodes = items.map((item) => {
      if (!isExprNode(item)) throw new PbQueryError("partitionBy() takes fields and expressions");
      return item.node;
    });
    return spec(windowNode([...this.node.partitionBy, ...nodes], this.node.orderBy, this.node.frame, this.node.base));
  },
  orderBy(this: { readonly node: WindowNode }, ...sorts: Sort[]) {
    const nodes: SortNode[] = sorts.map((sort) => sort.node);
    return spec(windowNode(this.node.partitionBy, [...this.node.orderBy, ...nodes], this.node.frame, this.node.base));
  },
  rows(this: { readonly node: WindowNode }, start: FrameBound, end?: FrameBound) {
    return framed(this.node, "rows", start, end);
  },
  range(this: { readonly node: WindowNode }, start: FrameBound, end?: FrameBound) {
    return framed(this.node, "range", start, end);
  },
  groups(this: { readonly node: WindowNode }, start: FrameBound, end?: FrameBound) {
    return framed(this.node, "groups", start, end);
  },
  exclude(this: { readonly node: WindowNode }, mode: FrameExclude) {
    const frame = this.node.frame;
    if (frame === undefined) throw new PbQueryError("exclude() needs a frame: call rows(), range() or groups() first");
    if (!EXCLUDES.has(mode)) throw new PbQueryError(`exclude() takes "noOthers", "currentRow", "group" or "ties", got ${String(mode)}`);
    return spec(windowNode(this.node.partitionBy, this.node.orderBy, Object.freeze(Object.assign({}, frame, { exclude: mode })), this.node.base));
  },
});

function spec(node: WindowNode): unknown {
  return withNode(WINDOW_PROTO, node);
}

/**
 * An empty window, OVER (): partitionBy, orderBy and a frame are added step by step. windowSpec(base) renders (base ...):
 * a window built on one the same select defines with window(), checked when compiled; SQLite's own rules on what the
 * base may already hold apply when the query runs.
 */
export function windowSpec(): WindowSpec;
export function windowSpec(base: string): WindowSpec<never, true>;
export function windowSpec(base?: string): WindowSpec | WindowSpec<never, true> {
  if (base !== undefined) assertIdentifier(base, "window name");
  return spec(windowNode([] as ExprNode[], [], undefined, base)) as WindowSpec;
}

function offset(n: number, what: string): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new PbQueryError(`${what} takes a non-negative integer, got ${n}`);
  return n;
}

export function unboundedPreceding(): FrameBound {
  return Object.freeze({ kind: "unboundedPreceding" });
}

/** n PRECEDING: n rows (ROWS), peer groups (GROUPS) or ORDER BY units (RANGE) before the current row. */
export function preceding(n: number): FrameBound {
  return Object.freeze({ kind: "preceding", offset: offset(n, "preceding()") });
}

export function currentRow(): FrameBound {
  return Object.freeze({ kind: "currentRow" });
}

export function following(n: number): FrameBound {
  return Object.freeze({ kind: "following", offset: offset(n, "following()") });
}

export function unboundedFollowing(): FrameBound {
  return Object.freeze({ kind: "unboundedFollowing" });
}
