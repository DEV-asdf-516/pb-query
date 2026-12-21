import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import { checkSchemaModule, generateSchemaModule, normalizeSchema } from "../src/codegen.js";

type Json = Record<string, unknown>;
type Collection = Json & { name: string; id: string; fields: Json[] };

const fixturePath = fileURLToPath(new URL("./fixtures/pb_schema.json", import.meta.url));
const exportAPath = fileURLToPath(new URL("./fixtures/pb_schema.export-a.json", import.meta.url));
const exportBPath = fileURLToPath(new URL("./fixtures/pb_schema.export-b.json", import.meta.url));
const expected = readFileSync(new URL("./fixtures/pb_schema.generated.txt", import.meta.url), "utf8");
const srcIndex = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const tempDirs: string[] = [];

function fixture(): Collection[] {
  return JSON.parse(readFileSync(fixturePath, "utf8")) as Collection[];
}

function find(schema: Collection[], name: string): Collection {
  return schema.find((c) => c.name === name) as Collection;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pb-query-codegen-"));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

async function runCli(args: string[]): Promise<{ code: number; stderr: string }> {
  const chunks: string[] = [];
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    chunks.push(String(chunk));
    return true;
  });
  try {
    return { code: await main(args), stderr: chunks.join("") };
  } finally {
    spy.mockRestore();
  }
}

function typecheck(files: Record<string, string>): string[] {
  const dir = tempDir();
  const paths = Object.entries(files).map(([name, content]) => {
    writeFileSync(join(dir, name), content);
    return join(dir, name);
  });
  const program = ts.createProgram(paths, {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    exactOptionalPropertyTypes: true,
    noUncheckedIndexedAccess: true,
    skipLibCheck: true,
    types: [],
    paths: { "pb-query": [srcIndex] },
  });
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => `${d.file ? `${d.file.fileName.slice(dir.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1}` : ""} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
}

describe("generateSchemaModule", () => {
  it("generates the expected module from the PocketBase 0.40.6 export, byte-identical on rerun", () => {
    const first = generateSchemaModule(fixture());
    const second = generateSchemaModule(fixture());
    expect(first).toEqual({ ok: true, code: expected });
    expect(second).toEqual(first);
    expect(expected).not.toContain("PostStatsCreate");
    expect(expected).not.toContain("PostStatsUpdate");
    expect(expected).toMatch(/export type MembersCreate = \{[^}]*"tokenKey"\?: string;/);
  });

  it("sorts collections by name independently of input order", () => {
    const reversed = fixture().reverse();
    expect(generateSchemaModule(reversed)).toEqual({ ok: true, code: expected });
  });

  it("emits a module that typechecks against pb-query with the expected types", () => {
    const consumer = `
import { MEMBERS, POSTS, type MembersRecord, type PostsCreate, type PostsExpand, type PostsRecord, type PostsUpdate } from "./schema.js";
POSTS.title.eq("x");
POSTS.tags.any().eq("news");
POSTS.author.eq(MEMBERS.id);
// @ts-expect-error number field takes numbers
POSTS.score.eq("1");
// @ts-expect-error value outside the select values
POSTS.status.eq("archived");
export const create: PostsCreate = { title: "t", tags: ["news", "misc"], editors: ["a"] };
// @ts-expect-error required title is missing
export const missing: PostsCreate = {};
export const update: PostsUpdate = { score: 1 };
export const cleared: PostsUpdate = { status: "" };
export const uncategorized: PostsCreate = { title: "t", status: "" };
export const status: PostsRecord["status"] = "";
// @ts-expect-error value outside the select values
export const unlisted: PostsUpdate = { status: "archived" };
// @ts-expect-error a multiple select has no empty element
export const element: PostsUpdate = { tags: [""] };
// @ts-expect-error autodate is not writable
export const autodate: PostsUpdate = { created: "" };
export const expand: PostsExpand = { author: {} as MembersRecord, editors: [] };
export const editors: PostsRecord["editors"] = ["a"];
export const tags: PostsRecord["tags"] = ["guide"];
export const member: MembersRecord = { id: "", nickname: "", level: 0, avatar: "", created: "", updated: "", emailVisibility: false, verified: false };
// @ts-expect-error password is absent from read types
member.password;
`;
    expect(typecheck({ "schema.ts": expected, "consumer.ts": consumer })).toEqual([]);
  });

  it("adds the empty string to optional single selects only", () => {
    const schema = fixture();
    const status = find(schema, "posts").fields.find((field) => field.name === "status") as { required: boolean };
    status.required = true;
    const { code } = generateSchemaModule(schema) as { code: string };
    expect(expected.match(/^ {2}"status"\??: "draft" \| "review" \| "live" \| "";$/gm)).toHaveLength(3);
    expect(code.match(/^ {2}"status"\??: "draft" \| "review" \| "live";$/gm)).toHaveLength(3);
    expect(expected).toContain('"status": pbq.FieldDef<pbq.DefInfo<"select", "draft" | "review" | "live", false');
  });

  it("emits circular relations that typecheck and evaluate regardless of order", () => {
    const schema = fixture();
    const members = find(schema, "members");
    members.fields.push({ name: "pinned", type: "relation", collectionId: find(schema, "posts").id, maxSelect: 1, required: false, hidden: false });
    const result = generateSchemaModule(schema);
    expect(result.ok).toBe(true);
    const code = (result as { code: string }).code;
    expect(code).toContain('"pinned": pbq.f.relation<PostsRecord, "posts", { readonly collectionId: "pbc_1125843985"; readonly maxSelect: 1 }>("posts", { collectionId: "pbc_1125843985", maxSelect: 1 })');
    const consumer = `
import { MEMBERS, POSTS, type MembersExpand } from "./schema.js";
MEMBERS.pinned.eq(POSTS.id);
export const e: MembersExpand = { pinned: { title: "" } as never };
`;
    expect(typecheck({ "schema.ts": code, "consumer.ts": consumer })).toEqual([]);
  });

  it("marks relations with a single-column UNIQUE index as unique, so their back-relation expands to one record", () => {
    const schema = fixture();
    const comments = find(schema, "comments");
    comments.indexes = [
      "CREATE UNIQUE INDEX `idx_comments_post` ON `comments` (`post`)",
      "CREATE UNIQUE INDEX `idx_comments_pair` ON `comments` (`author`, `message`)",
    ];
    const result = generateSchemaModule(schema);
    expect(result.ok).toBe(true);
    const code = (result as { code: string }).code;
    expect(code).toContain('"post": pbq.f.relation<PostsRecord, "posts", { readonly required: true; readonly unique: true; readonly system: false; readonly presentable: false; readonly collectionId: "pbc_1125843985"; readonly cascadeDelete: true; readonly minSelect: 0; readonly maxSelect: 1 }>("posts", { required: true, unique: true, system: false, presentable: false, collectionId: "pbc_1125843985", cascadeDelete: true, minSelect: 0, maxSelect: 1 })');
    expect(code).toContain('"author": pbq.f.relation<MembersRecord, "members", { readonly system: false; readonly presentable: false; readonly collectionId: "pbc_2620428958"; readonly cascadeDelete: false; readonly minSelect: 0; readonly maxSelect: 1 }>');
    expect(code).toContain('pbq.DefInfo<"relation", string, false, false, true, false, "posts", PostsRecord, false, true>');
    const consumer = `
import { COMMENTS } from "./schema.js";
COMMENTS.post.eq("p1");
`;
    expect(typecheck({ "schema.ts": code, "consumer.ts": consumer })).toEqual([]);
  });

  it("copies no collection rule, secret or unknown option", () => {
    const marked = fixture().map((c) => ({
      ...c,
      ...Object.fromEntries(
        ["listRule", "viewRule", "createRule", "updateRule", "deleteRule", "authRule", "manageRule", "viewQuery", "futureOption"].map((key) => [key, `MARKER ${key}`]),
      ),
      authToken: { secret: "MARKER secret", duration: 987654321 },
      oauth2: { enabled: true, providers: [{ name: "google", clientId: "MARKER id", clientSecret: "MARKER secret" }] },
      mfa: { enabled: true, duration: 987654321, rule: "MARKER mfa" },
      verificationTemplate: { subject: "MARKER subject", body: "MARKER body" },
      fields: c.fields.map((field) => ({ ...field, id: "MARKER id", help: "MARKER help", futureOption: "MARKER field" })),
    }));
    expect(generateSchemaModule(marked)).toEqual({ ok: true, code: expected });
  });

  it("keeps a module generated by 0.6.0 compiling", () => {
    const legacy = `// Generated by pb-query. Do not edit.
import * as pbq from "pb-query";

export type MembersRecord = { "id": string; "avatar": string };
export type PostsRecord = { "id": string; "status": "draft" | "live"; "author": string; "meta": unknown };

export const MEMBERS: pbq.RecordCollection<"members", "auth", {
  readonly "id": pbq.FieldDef<pbq.DefInfo<"text", string, false, false, true, false, never, never, true>>;
  readonly "avatar": pbq.FieldDef<pbq.DefInfo<"file", string, false, false, false, false, never, never, false>>;
}> = pbq.collection("members", "auth", {
  "id": pbq.f.text({ required: true, autogenerate: true }),
  "avatar": pbq.f.file(),
});

export const POSTS: pbq.RecordCollection<"posts", "base", {
  readonly "id": pbq.FieldDef<pbq.DefInfo<"text", string, false, false, true, false, never, never, true>>;
  readonly "status": pbq.FieldDef<pbq.DefInfo<"select", "draft" | "live", false, false, false, false, never, never, false>>;
  readonly "author": pbq.FieldDef<pbq.DefInfo<"relation", string, false, false, true, false, "members", MembersRecord, false, true>>;
  readonly "meta": pbq.FieldDef<pbq.DefInfo<"json", unknown, false, true, true, false, never, never, false>>;
}> = pbq.collection("posts", "base", {
  "id": pbq.f.text({ required: true, autogenerate: true }),
  "status": pbq.f.select(["draft", "live"]),
  "author": pbq.f.relation<MembersRecord, "members", { readonly required: true; readonly unique: true }>("members", { required: true, unique: true }),
  "meta": pbq.f.json<unknown, { readonly required: true }>({ required: true }),
});
`;
    const consumer = `
import { alias, collectionIdOf, type AnyRecordCollection } from "pb-query";
import { MEMBERS, POSTS } from "./schema.js";
POSTS.author.eq(MEMBERS.id);
export const all: AnyRecordCollection[] = [MEMBERS, POSTS, alias(POSTS, "p")];
// @ts-expect-error the module carries no collection ID
export const id = () => collectionIdOf(POSTS);
`;
    expect(typecheck({ "schema.ts": legacy, "consumer.ts": consumer })).toEqual([]);
  });

  it("checkSchemaModule passes for current output and fails after a field is added or removed", () => {
    expect(checkSchemaModule(fixture(), expected)).toEqual({ ok: true, diagnostics: [] });
    const added = fixture();
    find(added, "posts").fields.push({ name: "subtitle", type: "text", required: false, hidden: false });
    expect(checkSchemaModule(added, expected).ok).toBe(false);
    const removed = fixture();
    find(removed, "posts").fields.pop();
    expect(checkSchemaModule(removed, expected).ok).toBe(false);
  });
});

describe("pb-query CLI", () => {
  it("generates, checks and reports stale output without writing", async () => {
    const dir = tempDir();
    const out = join(dir, "generated", "schema.ts");
    expect(await runCli(["generate", "--schema", fixturePath, "--out", out])).toEqual({ code: 0, stderr: "" });
    expect(readFileSync(out, "utf8")).toBe(expected);
    expect(await runCli(["check", "--schema", fixturePath, "--out", out])).toEqual({ code: 0, stderr: "" });

    const edited = fixture();
    find(edited, "posts").fields.push({ name: "subtitle", type: "text", required: false, hidden: false });
    const editedPath = join(dir, "edited.json");
    writeFileSync(editedPath, JSON.stringify(edited));
    const stale = await runCli(["check", "--schema", editedPath, "--out", out]);
    expect(stale.code).toBe(1);
    expect(stale.stderr).toContain("stale");
    expect(readFileSync(out, "utf8")).toBe(expected);
  });

  const posts = (mutate: (schema: Collection[]) => void): Collection[] => {
    const schema = fixture();
    mutate(schema);
    return schema;
  };

  it.each([
    ["unknown field type", posts((s) => find(s, "posts").fields.push({ name: "embedding", type: "vector", required: false, hidden: false })), undefined, "posts.embedding: unsupported field type"],
    ["missing relation target", posts((s) => Object.assign(find(s, "posts").fields.find((f) => f.name === "team") as Json, { collectionId: "pbc_missing" })), undefined, "posts.team: relation target collection pbc_missing not found"],
    ["colliding export names", posts((s) => s.push({ ...find(s, "teams"), id: "pbc_other", name: "Teams" })), undefined, "teams: export name TEAMS collides with collection Teams"],
    ["reserved word via rename", fixture(), { posts: "delete" }, "posts: export name delete is a reserved word"],
    ["__proto__ field", posts((s) => find(s, "posts").fields.push({ name: "__proto__", type: "text", required: false, hidden: false })), undefined, "posts.__proto__: field name __proto__ is not supported"],
    ["malformed field option", posts((s) => find(s, "posts").fields.push({ name: "flag", type: "bool", required: "yes", hidden: false })), undefined, "posts.flag: unsupported option shape"],
    ["non-array input", { collections: [] }, undefined, "<schema>: malformed input"],
  ] as const)("rejects %s with a diagnostic and writes nothing", async (_, schema, rename, message) => {
    const dir = tempDir();
    const schemaPath = join(dir, "schema.json");
    const out = join(dir, "schema.ts");
    writeFileSync(schemaPath, JSON.stringify(schema));
    const args = ["generate", "--schema", schemaPath, "--out", out];
    if (rename) {
      writeFileSync(join(dir, "rename.json"), JSON.stringify(rename));
      args.push("--rename", join(dir, "rename.json"));
    }
    const result = await runCli(args);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(existsSync(out)).toBe(false);
  });

  it("resolves an export name collision with a rename map", async () => {
    const dir = tempDir();
    const schemaPath = join(dir, "schema.json");
    const renamePath = join(dir, "rename.json");
    const out = join(dir, "schema.ts");
    writeFileSync(schemaPath, JSON.stringify(posts((s) => s.push({ ...find(s, "teams"), id: "pbc_other", name: "Teams" }))));
    writeFileSync(renamePath, JSON.stringify({ Teams: "LEGACY_TEAMS" }));
    expect(await runCli(["generate", "--schema", schemaPath, "--out", out, "--rename", renamePath])).toEqual({ code: 0, stderr: "" });
    const code = readFileSync(out, "utf8");
    expect(code).toContain('export const LEGACY_TEAMS: pbq.RecordCollection<"Teams", "base"');
    expect(code).toContain('export const TEAMS: pbq.RecordCollection<"teams", "base"');
    expect(typecheck({ "schema.ts": code })).toEqual([]);
  });

  it("normalizes two exports of one schema to byte-identical files that generate identical modules", async () => {
    const dir = tempDir();
    const [normalizedA, normalizedB, moduleA, moduleB] = ["a.json", "b.json", "a.ts", "b.ts"].map((name) => join(dir, name)) as [string, string, string, string];
    expect(await runCli(["normalize", "--schema", exportAPath, "--out", normalizedA])).toEqual({ code: 0, stderr: "" });
    expect(await runCli(["normalize", "--schema", exportBPath, "--out", normalizedB])).toEqual({ code: 0, stderr: "" });
    const normalized = readFileSync(normalizedA, "utf8");
    expect(readFileSync(normalizedB, "utf8")).toBe(normalized);
    expect(normalized).toBe(readFileSync(fixturePath, "utf8"));
    expect(normalized).not.toMatch(/"(created|updated)":/);

    expect(await runCli(["generate", "--schema", normalizedA, "--out", moduleA])).toEqual({ code: 0, stderr: "" });
    expect(await runCli(["generate", "--schema", normalizedB, "--out", moduleB])).toEqual({ code: 0, stderr: "" });
    expect(readFileSync(moduleB, "utf8")).toBe(readFileSync(moduleA, "utf8"));
    expect(readFileSync(moduleA, "utf8")).toBe(expected);
    expect(await runCli(["check", "--schema", normalizedB, "--out", moduleA])).toEqual({ code: 0, stderr: "" });
    expect(readFileSync(moduleA, "utf8")).toBe(expected);
  });

  it("keeps everything but collection-level created/updated and the collection order", () => {
    const input = [
      { name: "b", updated: "2026", fields: [{ name: "z", created: "kept" }, { name: "a" }], indexes: ["2", "1"], created: "2026", listRule: null },
      { created: "x", name: "a", id: "1" },
    ];
    expect(normalizeSchema(input)).toEqual({
      ok: true,
      json: `${JSON.stringify([{ name: "a", id: "1" }, { name: "b", fields: [{ name: "z", created: "kept" }, { name: "a" }], indexes: ["2", "1"], listRule: null }], null, 2)}\n`,
    });
  });

  it.each([
    ["non-array input", { collections: [] }, "<schema>: malformed input"],
    ["entry without a name", [{ id: "x" }], "collections[0]: malformed collection entry"],
  ] as const)("normalize rejects %s with a diagnostic and writes nothing", async (_, schema, message) => {
    const dir = tempDir();
    const schemaPath = join(dir, "export.json");
    const out = join(dir, "normalized.json");
    writeFileSync(schemaPath, JSON.stringify(schema));
    const result = await runCli(["normalize", "--schema", schemaPath, "--out", out]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(existsSync(out)).toBe(false);
  });
});
