import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/** What a test file can prove; the directory and file name decide it. */
export type TestKind = "type" | "unit" | "lint" | "runtime" | "performance";

export interface TestCase {
  /** Repository-relative path. */
  file: string;
  kind: TestKind;
  /** The title without its [..:..] tags. */
  title: string;
  /** The IDs of the title's [api:<ID>] tags. */
  ids: string[];
}

const DIRECTORIES: { dir: string; suffix: string; kind: (file: string) => TestKind }[] = [
  { dir: "packages/pb-query/tests", suffix: ".test.ts", kind: (file) => (/(^|-)types\.test\.ts$/.test(file) ? "type" : "unit") },
  { dir: "packages/pb-eslint/tests", suffix: ".test.ts", kind: () => "lint" },
  { dir: "tests/integration/specs", suffix: ".spec.ts", kind: () => "runtime" },
  { dir: "tests/perf/specs", suffix: ".spec.ts", kind: () => "performance" },
];

const TAG = /\[api:([^\]\s]+)\]/g;

export const stripTags = (title: string): string => title.replace(/\s*\[(?:api|cov):[^\]]*\]/g, "").trim();

/** it.skip.each -> ["it", "skip", "each"], through the calls in between, or [] when the callee is not a plain chain. */
function calleeChain(callee: ts.Expression): string[] {
  if (ts.isIdentifier(callee)) return [callee.text];
  if (ts.isPropertyAccessExpression(callee)) {
    const base = calleeChain(callee.expression);
    return base.length === 0 ? [] : [...base, callee.name.text];
  }
  return ts.isCallExpression(callee) ? calleeChain(callee.expression) : [];
}

/** Modifiers under which a case may not run, or runs to fail: skipped, todo, conditional and expected-to-fail cases prove nothing. */
const UNPROVEN = new Set(["skip", "todo", "skipIf", "runIf", "fails"]);
const UNPROVEN_OPTIONS = new Set(["skip", "todo", "fails"]);

const isCallback = (argument: ts.Expression): boolean => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument);

/** The name of an option property, or undefined when it is computed from something other than a literal. */
function optionName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
  return undefined;
}

/** it(title, { skip: true }, fn): options whose skip, todo or fails may be set, or that may hold them through a spread or a computed key. */
function unprovenOptions(options: ts.Expression): boolean {
  if (!ts.isObjectLiteralExpression(options)) return !(isCallback(options) || ts.isNumericLiteral(options));
  return options.properties.some((property) => {
    if (ts.isSpreadAssignment(property) || property.name === undefined) return true;
    const name = optionName(property.name);
    if (name === undefined) return true;
    if (!UNPROVEN_OPTIONS.has(name)) return false;
    return !(ts.isPropertyAssignment(property) && property.initializer.kind === ts.SyntaxKind.FalseKeyword);
  });
}

/**
 * Whether a case callback may skip itself through its test context: it binds skip from the context, or uses the context other
 * than to read a member that is not skip, such as ctx.skip(), ctx["skip"] or passing ctx on.
 */
function maySkipItself(callback: ts.ArrowFunction | ts.FunctionExpression, at: number): boolean {
  const context = callback.parameters[at]?.name;
  if (context === undefined) return false;
  if (!ts.isIdentifier(context)) {
    return context.elements.some((element) => {
      if (ts.isOmittedExpression(element) || element.dotDotDotToken !== undefined) return true;
      const key = element.propertyName ?? element.name;
      return !(ts.isIdentifier(key) || ts.isStringLiteralLike(key)) || key.text === "skip";
    });
  }
  let skips = false;
  const visit = (node: ts.Node): void => {
    if (skips) return;
    if (ts.isIdentifier(node) && node.text === context.text && node !== context) {
      const parent = node.parent;
      const member = ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text !== "skip";
      if (!member) skips = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(callback.body);
  return skips;
}

/** The it/test cases of one source with a literal title; cases, and suites, that may not run are left out. */
export function scanSource(file: string, kind: TestKind, text: string): TestCase[] {
  const cases: TestCase[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const [root, ...modifiers] = calleeChain(node.expression);
      const suite = root === "it" || root === "test" || root === "describe" || root === "suite";
      if (suite && modifiers.some((modifier) => UNPROVEN.has(modifier))) return;
      if (suite && node.arguments.slice(1).some(unprovenOptions)) return;
      const title = node.arguments[0];
      // Vitest reports a case without a callback as todo; a case that may call its context's skip() proves nothing either.
      const callbacks = node.arguments.slice(1).filter((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument));
      // each() passes only the row; for() passes the row, then the context.
      const contextAt = modifiers.includes("each") ? undefined : modifiers.includes("for") ? 1 : 0;
      if ((root === "it" || root === "test") && contextAt !== undefined && callbacks.some((callback) => maySkipItself(callback, contextAt))) return;
      const runs = callbacks.length > 0;
      if ((root === "it" || root === "test") && runs && title !== undefined && (ts.isStringLiteralLike(title) || ts.isTemplateExpression(title))) {
        const raw = ts.isStringLiteralLike(title) ? title.text : title.getText().slice(1, -1);
        cases.push({ file, kind, title: stripTags(raw), ids: [...raw.matchAll(TAG)].map((match) => match[1] ?? "") });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true));
  return cases;
}

export function scanTests(repoRoot: string): TestCase[] {
  return DIRECTORIES.flatMap(({ dir, suffix, kind }) => {
    const path = join(repoRoot, dir);
    if (!existsSync(path)) return [];
    return readdirSync(path)
      .filter((file) => file.endsWith(suffix))
      .sort()
      .flatMap((file) => scanSource(`${dir}/${file}`, kind(file), readFileSync(join(path, file), "utf8")));
  });
}

export const testRef = (test: TestCase): string => `${test.file}#${test.title}`;
