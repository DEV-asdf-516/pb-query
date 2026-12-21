import { PbQueryError } from "../ast/errors.js";
import type { Condition, RequestTarget } from "../dsl/conditions.js";
import type { AliasOf } from "../dsl/record.js";
import { META, type AnyRecordCollection, type TableMeta } from "../schema/tables.js";
import { compileCondition, type FilterParams } from "./record.js";

const PUBLIC_RULE = Symbol("pb-query.publicRule");

export interface PublicRule {
  readonly [PUBLIC_RULE]: true;
}

/** The empty rule, which lets everyone in. null locks a rule for everyone but superusers. */
export const publicRule: PublicRule = /* @__PURE__ */ Object.freeze({ [PUBLIC_RULE]: true as const });

const VIEW_RULES = ["list", "view"] as const;
const BASE_RULES = [...VIEW_RULES, "create", "update", "delete"] as const;
const AUTH_RULES = [...BASE_RULES, "auth", "manage", "mfa"] as const;

/** listRule to deleteRule, the authRule and manageRule of auth collections, and their mfa.rule. */
export type RuleKind = (typeof AUTH_RULES)[number];

type KindOf<C> = C extends { readonly [META]: TableMeta<string, string, infer K> } ? K : never;
/** The rules a collection of this kind has. */
export type RuleKindOf<C> = [KindOf<C>] extends ["auth"] ? RuleKind : [KindOf<C>] extends ["base" | "auth"] ? (typeof BASE_RULES)[number] : (typeof VIEW_RULES)[number];

/** What a rule of kind K takes: PocketBase refuses an empty manage rule, and its MFA rule has no null. */
export type RuleOf<C, K> = ("mfa" extends K ? never : null) | ("manage" extends K ? never : PublicRule) | Condition<RequestTarget, AliasOf<C>>;

/** The stored value: null, "" or the text of the condition. */
export type CompiledRule<R> = R extends null ? null : R extends PublicRule ? "" : string;

/** The pinned scanner has no exponents in numbers, so the digits are written out. */
function numberText(value: number): string {
  const text = String(value);
  const parts = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (parts === null) return text;
  const [, sign = "", first = "", rest = "", exponent] = parts;
  const digits = first + rest;
  const shift = Number(exponent);
  return shift < 0 ? `${sign}0.${"0".repeat(-shift - 1)}${digits}` : `${sign}${digits.padEnd(shift + 1, "0")}`;
}

const ESCAPES: Readonly<Record<string, string>> = { "\\": "\\\\", '"': '\\"', "\n": "\\n", "\r": "\\r", "\t": "\\t" };
/** The scanner stops at NUL, and UTF-8 has no lone surrogate. */
const UNWRITABLE = /[\0\uD800-\uDFFF]/u;

/** A value as the pinned parser reads it back. */
function literalText(value: FilterParams[string]): string {
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new PbQueryError(`${value} cannot be written into a rule`);
    return numberText(value);
  }
  if (UNWRITABLE.test(value)) throw new PbQueryError("A text with NUL or a lone surrogate cannot be written into a rule: PocketBase would read another text");
  return `"${value.replace(/[\\"\n\r\t]/g, (char) => ESCAPES[char] as string)}"`;
}

function kindsOf(kind: TableMeta["kind"]): readonly string[] {
  return kind === "auth" ? AUTH_RULES : kind === "base" ? BASE_RULES : kind === "view" ? VIEW_RULES : [];
}

/**
 * The text to store as a rule of the collection: null stays null, publicRule gives "" and a condition gives its text with the
 * values written inline, because rules take no parameters. Nothing is saved, and PocketBase alone decides who passes a rule.
 *
 * A condition that is empty, such as and() without conditions, throws: its text would be the public rule.
 */
export function compileRule<C extends AnyRecordCollection, const K extends RuleKindOf<C>, R extends RuleOf<C, K>>(collection: C, kind: K, rule: R): CompiledRule<R>;
export function compileRule(collection: AnyRecordCollection, kind: string, rule: unknown): string | null {
  const meta = collection[META] as TableMeta;
  if (!kindsOf(meta.kind).includes(kind)) throw new PbQueryError(`${meta.name} is a ${meta.kind} collection, which has no ${kind} rule`);
  if (rule === null) {
    if (kind === "mfa") throw new PbQueryError("PocketBase stores null as the empty MFA rule, which asks everyone for MFA; use publicRule or a condition");
    return null;
  }
  if (rule === publicRule) {
    if (kind === "manage") throw new PbQueryError("PocketBase refuses an empty manage rule; use null or a condition");
    return "";
  }
  const root = (rule as Partial<Condition<RequestTarget>> | undefined)?.node;
  if (root === undefined) throw new PbQueryError("A rule is null, publicRule or a condition");
  if (root.kind === "empty") throw new PbQueryError("An empty condition is no rule; use publicRule to let everyone in, or null to lock the rule");
  const { expression } = compileCondition(root, { collection: meta.name, literal: literalText });
  // PocketBase puts a list rule into a group when another collection's filter reaches the collection, and reads these there as syntax.
  if (kind === "list" && /^\/\/.*['"()]/m.test(expression)) throw new PbQueryError("The comment of a list rule takes no quotes and parentheses: PocketBase fails filters over relations to the collection");
  return expression;
}
