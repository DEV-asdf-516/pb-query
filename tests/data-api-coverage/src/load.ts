import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractSdk, type DeclaredItem } from "./extract.js";
import { scanTests, type TestCase } from "./tests-scan.js";

export const AREAS = ["filter", "rule", "query", "schema", "field", "record", "jsvm", "sdk"] as const;
export const RUNTIMES = ["filter", "jsvm", "sdk", "codegen", "lint"] as const;
export type Runtime = (typeof RUNTIMES)[number];
export const STATUSES = ["SUPPORTED_VERIFIED", "PARTIAL", "MISSING", "UNVERIFIED", "OUT_OF_SCOPE"] as const;
export type Status = (typeof STATUSES)[number];

/** The categories of the goal, section 3. */
export const CATEGORIES = {
  A: "Filter and rule DSL",
  B: "Schema, Record types and collection metadata",
  C: "JSVM data API",
  D: "JavaScript SDK data API",
  E: "pb-eslint and integration contract",
} as const;
export type Category = keyof typeof CATEGORIES;

/** The goal's explicit exclusions, verbatim; nothing else can put an entry out of scope. */
export const EXCLUSIONS = [
  "서버 운영",
  "백업·복구",
  "로그 관리",
  "설정",
  "cron",
  "메일 발송",
  "라우팅·훅 등록 프레임워크",
  "사용자 정의 realtime 채널",
  "범용 HTTP·filesystem",
  "관리자용 컬렉션 스키마 변경·마이그레이션",
  "임의 관리자 raw SQL 서비스",
  "Dart SDK 및 Go 직접 실행용 DSL",
] as const;
export type Exclusion = (typeof EXCLUSIONS)[number];

/** A grammar item no declaration lists: where the pinned sources define it, with the text of that line. */
export interface GrammarItem {
  id: string;
  native: string;
  repository: "pocketbase" | "fexpr" | "js-sdk" | "pb-query";
  path: string;
  /** Absent for pb-query itself, whose lines move. */
  line?: number;
  excerpt?: string;
}

export interface Evidence {
  /** Files whose titles carry the entry's [api:<ID>] tag; written by npm run report. */
  type: string[];
  behavior: string[];
  /** file#title of the tagged tests that compare call, statement or request counts with native; written by hand. */
  performance: string[];
}

export interface MatrixEntry {
  id: string;
  category: Category;
  /** The declared signature or the grammar item, equal to the snapshot. */
  native: string;
  basis: string;
  versions: string[];
  runtimes: Runtime[];
  /** The existing or new DSL entry, or null without one. */
  dsl: string | null;
  /** The entry runs a query or a request, so support needs a call-count test. */
  executes: boolean;
  /** The native error of a combination native refuses; support then means a negative test next to that error. */
  nativeError?: string;
  evidence: Evidence;
  /** file#title of untagged tests that cover part of the entry; they support no status. */
  relatedTests?: string[];
  status: Status;
  /** What is missing or has not run; required for PARTIAL, MISSING and UNVERIFIED. */
  reason?: string;
  /** Required for OUT_OF_SCOPE. */
  exclusion?: Exclusion;
  /** The user decision that moved a baseline entry out of scope. */
  userDecision?: string;
}

/** A decision of the user that the run recorded, with the baseline entries it moved out of or into scope. */
export interface UserDecision {
  id: string;
  recordedAt: string;
  decision: string;
  /** "in" moves the entries into scope, "out" moves them out of it. */
  scope: "in" | "out";
  entries: string[];
}

export interface Meta {
  pocketbase: { version: string; tag: string; commit: string; binarySha256: Record<string, string> };
  fexpr: { version: string; tag: string; commit: string };
  sdk: { version: string; integrity: string };
}

export interface MatrixData {
  matrix: MatrixEntry[];
  /** The committed ID list with the scope each ID had when it was recorded. */
  baseline: { id: string; outOfScope: boolean }[];
  /** The committed record of the user decisions that userDecision may name. */
  userDecisions: UserDecision[];
  meta: Meta;
  sources: { sdk: DeclaredItem[]; jsvm: DeclaredItem[]; grammar: GrammarItem[] };
  installedSdk: { version: string; integrity: string; items: DeclaredItem[] };
  tests: TestCase[];
  report: string | undefined;
}

export const workspaceRoot = fileURLToPath(new URL("..", import.meta.url));
export const matrixPath = join(workspaceRoot, "pocketbase-data-api.json");
export const reportPath = join(workspaceRoot, "REPORT.md");

const readText = (...path: string[]): string => readFileSync(join(workspaceRoot, ...path), "utf8");
const readJson = <T>(...path: string[]): T => JSON.parse(readText(...path)) as T;

export function readInstalledSdk(): MatrixData["installedSdk"] {
  const entry = createRequire(import.meta.url).resolve("pocketbase");
  const lock = readJson<{ packages: Record<string, { version: string; integrity: string }> }>("..", "..", "package-lock.json");
  const locked = lock.packages["node_modules/pocketbase"];
  if (locked === undefined) throw new Error("package-lock.json has no pocketbase package");
  return {
    version: locked.version,
    integrity: locked.integrity,
    items: extractSdk(readFileSync(join(dirname(entry), "pocketbase.es.d.ts"), "utf8")),
  };
}

export function readJsvmSnapshot(): DeclaredItem[] {
  return readJson<DeclaredItem[]>("sources", "jsvm.json");
}

export function readMeta(): Meta {
  return readJson<Meta>("sources", "meta.json");
}

export function loadMatrix(): MatrixData {
  return {
    matrix: readJson<MatrixEntry[]>("pocketbase-data-api.json"),
    baseline: readText("baseline-ids.txt")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const [id = "", scope] = line.split(" ");
        return { id, outOfScope: scope === "OUT_OF_SCOPE" };
      }),
    userDecisions: readJson<UserDecision[]>("sources", "user-decisions.json"),
    meta: readMeta(),
    sources: {
      sdk: readJson<DeclaredItem[]>("sources", "sdk.json"),
      jsvm: readJsvmSnapshot(),
      grammar: readJson<GrammarItem[]>("sources", "grammar.json"),
    },
    installedSdk: readInstalledSdk(),
    tests: scanTests(join(workspaceRoot, "..", "..")),
    report: existsSync(reportPath) ? readFileSync(reportPath, "utf8") : undefined,
  };
}
