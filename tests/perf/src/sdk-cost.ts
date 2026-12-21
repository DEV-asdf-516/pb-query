// npm run sdk-cost -w tests/perf -- --name <run>
// Measures in Node what pb-query/sdk adds to the calls of the JavaScript SDK client: each case runs a factory method on a stub
// client whose methods return settled promises, next to the same client calls written by hand. No request, server or SDK code is
// inside a timed call. It is separate from the JSVM harness (perf.ts): it has its own cases, protocol and result files.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus, loadavg, release, type } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { git, perfRoot, repoRoot } from "./harness.js";
import { hashFiles } from "./identity.js";
import { percentile } from "./results.js";

const execFileAsync = promisify(execFile);
type Values = Record<string, unknown>;

/** The entry points of the packed package a case uses. */
export interface PbQuery {
  core: typeof import("pb-query");
  filter: typeof import("pb-query/filter");
  sdk: typeof import("pb-query/sdk");
}

/** Builds and packs packages/pb-query and loads the packed files, as a consumer installs them. */
export async function loadPacked(): Promise<{ api: PbQuery; version: string; packageSha256: string }> {
  // npm run passes workspace settings through npm_* variables, which would change what npm packs.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toLowerCase().startsWith("npm_")));
  const packageDir = join(repoRoot, "packages", "pb-query");
  await execFileAsync("npm", ["run", "build"], { cwd: packageDir, env });
  const out = join(perfRoot, ".build", "sdk-cost");
  await mkdir(out, { recursive: true });
  const { stdout } = await execFileAsync("npm", ["pack", "--json", "--pack-destination", out], { cwd: packageDir, env });
  const [{ filename }] = JSON.parse(stdout) as [{ filename: string }];
  const tarball = join(out, filename);
  // One directory per content, so files of an earlier package never mix with those of this one.
  const dir = join(out, createHash("sha256").update(await readFile(tarball)).digest("hex").slice(0, 16));
  const root = join(dir, "package");
  await access(join(root, "package.json")).catch(async () => {
    await mkdir(dir, { recursive: true });
    await execFileAsync("tar", ["-xzf", tarball, "-C", dir]);
  });
  const load = (entry: string) => import(pathToFileURL(join(root, "dist", `${entry}.js`)).href);
  const [core, filter, sdk] = await Promise.all([load("index"), load("filter"), load("sdk")]);
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { version: string };
  return { api: { core, filter, sdk } as PbQuery, version, packageSha256: await hashFiles(root, ["."]) };
}

export type ClientCall = [method: string, ...args: unknown[]];

const POST = { id: "p1", collectionId: "pbc_posts", collectionName: "posts", title: "title 1", score: 1, author: "u1", cover: "cover.png" };
const USER = { id: "u1", collectionId: "pbc_users", collectionName: "users", name: "Ann" };
const RULES = { listRule: "", viewRule: null, createRule: "author = @request.auth.id", updateRule: null, deleteRule: null };
const COLLECTION = { id: "pbc_posts", name: "posts", type: "base", system: false, ...RULES, fields: [{ id: "text1", name: "title", type: "text", required: true, system: false, hidden: false, presentable: false }] };
const listOf = (items: unknown[]) => ({ page: 1, perPage: 20, totalItems: -1, totalPages: -1, items });
const AUTH = { token: "token", record: USER };

/** What every service method answers, by the name the log gives it. */
const ANSWERS = {
  "records.getList": listOf(Array.from({ length: 20 }, () => POST)),
  "records.getFullList": Array.from({ length: 20 }, () => POST),
  "records.getOne": POST,
  "records.getFirstListItem": POST,
  "records.create": POST,
  "records.update": POST,
  "records.delete": true,
  "records.authWithPassword": AUTH,
  "records.authRefresh": AUTH,
  "records.requestPasswordReset": true,
  "records.subscribe": () => Promise.resolve(),
  "records.unsubscribe": undefined,
  "collections.getOne": COLLECTION,
  "collections.getList": listOf([COLLECTION]),
  "collections.getFullList": [COLLECTION],
  "collections.getFirstListItem": COLLECTION,
  "files.getToken": "token",
  "batch.send": [{ status: 200, body: POST }],
} as const;

type ServiceMethod<P extends string> = keyof typeof ANSWERS extends infer K ? (K extends `${P}.${infer M}` ? M : never) : never;
type Service<P extends string> = Record<ServiceMethod<P>, (...args: unknown[]) => Promise<never>>;

/** A client with the methods the cases call. With a log every call is listed with its arguments; a timed client has none. */
export function stubClient(log?: ClientCall[]) {
  const logged = <T>(method: string, run: (...args: never[]) => T) =>
    log === undefined
      ? (run as (...args: unknown[]) => T)
      : (...args: unknown[]): T => {
          log.push([method, ...args]);
          return (run as (...args: unknown[]) => T)(...args);
        };
  const service = <P extends string>(prefix: P): Service<P> =>
    Object.fromEntries(
      Object.entries(ANSWERS)
        .filter(([name]) => name.startsWith(`${prefix}.`))
        .map(([name, answer]) => {
          const settled = Promise.resolve(answer);
          return [name.slice(prefix.length + 1), logged(name, () => settled)];
        }),
    ) as Service<P>;
  const records = service("records");
  const item = Object.fromEntries(["create", "update", "upsert", "delete"].map((name) => [name, logged(`batch.${name}`, () => undefined)])) as Record<"create" | "update" | "upsert" | "delete", (...args: unknown[]) => void>;
  const batch = { ...service("batch"), collection: logged("batch.collection", () => item) };
  return {
    /** Writes the parameters into the text as pb.filter() does, without its cases for dates and objects. */
    filter: logged("filter", (raw: string, params: Values = {}) =>
      Object.keys(params).reduce((text, key) => {
        const value = params[key];
        return text.replaceAll(`{:${key}}`, typeof value === "string" ? `'${value.replace(/'/g, "\\'")}'` : String(value));
      }, raw),
    ) as (raw: string, params?: Values) => string,
    collection: logged("collection", () => records) as (name: string) => typeof records,
    collections: service("collections"),
    files: { ...service("files"), getURL: logged("files.getURL", ({ id, collectionId }: typeof POST, name: string) => `/api/files/${collectionId}/${id}/${name}`) as (record: object, name: string, options: object) => string },
    createBatch: logged("createBatch", () => batch) as () => typeof batch,
  };
}
export type StubClient = ReturnType<typeof stubClient>;

export interface SdkCase {
  id: string;
  factory: "createRecords" | "createAuth" | "createBatch" | "createFiles" | "createRealtime" | "createCollections";
  description: string;
  /** The method answers without a promise. */
  sync?: true;
  /** Both take a client once, outside the timed interval, and return the operation. */
  dsl(pb: StubClient): () => unknown;
  direct(pb: StubClient): () => unknown;
}

const onEvent = () => undefined;

/** Every SDK adapter-cost case with its hand-written counterpart: the same client calls with the same arguments and the same result. */
export function sdkCases({ core, filter, sdk }: PbQuery): SdkCase[] {
  const { collection, f } = core;
  const { recordQuery } = filter;
  const USERS = collection("users", "auth", { id: f.text({ required: true }), name: f.text() }, { id: "pbc_users" });
  const POSTS = collection(
    "posts",
    "base",
    { id: f.text({ required: true }), title: f.text({ required: true }), score: f.number(), author: f.relation<{ id: string; name: string }, "users">("users"), cover: f.file({ thumbs: ["100x100"] }) },
    { id: "pbc_posts" },
  );
  const metadata = ({ id, name, type: kind, system, fields }: typeof COLLECTION) => ({ id, name, kind, system, fields: fields.map(({ type: fieldKind, ...settings }) => ({ ...settings, kind: fieldKind })) });
  const rules = ({ listRule, viewRule, createRule, updateRule, deleteRule }: typeof COLLECTION) => ({ listRule, viewRule, createRule, updateRule, deleteRule });
  const listed = (response: typeof COLLECTION) => ({ ...metadata(response), rules: rules(response) });
  const returning = () => recordQuery().select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author, { select: [USERS.name] });
  const BATCH_SIZE = 20;

  return [
    {
      id: "records-fetch-page",
      factory: "createRecords",
      description: "fetchPage with a filter of two comparisons and a sort",
      dsl: (pb) => {
        const records = sdk.createRecords(pb);
        return () => records.from(POSTS).where(POSTS.title.eq("a").and(POSTS.score.gt(1))).orderBy(POSTS.score.desc()).fetchPage(1, 20);
      },
      direct: (pb) => () => {
        const filter = pb.filter("title = {:p0} && score > {:p1}", { p0: "a", p1: 1 });
        return pb.collection("posts").getList(1, 20, { filter, sort: "-score" });
      },
    },
    {
      id: "records-fetch-first",
      factory: "createRecords",
      description: "fetchFirst with a filter",
      dsl: (pb) => {
        const records = sdk.createRecords(pb);
        return () => records.from(POSTS).where(POSTS.title.eq("a")).fetchFirst();
      },
      direct: (pb) => async () => {
        const filter = pb.filter("title = {:p0}", { p0: "a" });
        const { items } = (await pb.collection("posts").getList(1, 1, { skipTotal: true, filter })) as { items: unknown[] };
        return items[0] ?? null;
      },
    },
    {
      id: "records-fetch-all-expand",
      factory: "createRecords",
      description: "fetchAll with selected fields, an expanded relation with one field and a sort",
      dsl: (pb) => {
        const records = sdk.createRecords(pb);
        return () => records.select(POSTS.id, POSTS.title).from(POSTS).expand(POSTS.author, { select: [USERS.name] }).orderBy(POSTS.title.asc()).fetchAll();
      },
      direct: (pb) => () => pb.collection("posts").getFullList({ sort: "title", fields: "id,title,expand.author.name", expand: "author" }),
    },
    {
      id: "records-get-one",
      factory: "createRecords",
      description: "getOne with an expanded relation",
      dsl: (pb) => {
        const records = sdk.createRecords(pb);
        return () => records.from(POSTS).expand(POSTS.author).getOne("p1");
      },
      direct: (pb) => () => pb.collection("posts").getOne("p1", { expand: "author" }),
    },
    {
      id: "records-create",
      factory: "createRecords",
      description: "create with three fields",
      dsl: (pb) => {
        const records = sdk.createRecords(pb);
        return () => records.create(POSTS, { title: "a", score: 1, author: "u1" });
      },
      direct: (pb) => () => pb.collection("posts").create({ title: "a", score: 1, author: "u1" }),
    },
    {
      id: "records-update",
      factory: "createRecords",
      description: "update with a field modifier and a request option",
      dsl: (pb) => {
        const records = sdk.createRecords(pb);
        return () => records.update(POSTS, "p1", { "score+": 1 }, { requestKey: "k" } as never);
      },
      direct: (pb) => () => pb.collection("posts").update("p1", { "score+": 1 }, { requestKey: "k" }),
    },
    {
      id: "records-delete",
      factory: "createRecords",
      description: "delete",
      dsl: (pb) => {
        const records = sdk.createRecords(pb);
        return () => records.delete(POSTS, "p1");
      },
      direct: (pb) => async () => {
        await pb.collection("posts").delete("p1");
      },
    },
    {
      id: "auth-with-password",
      factory: "createAuth",
      description: "authWithPassword",
      dsl: (pb) => {
        const auth = sdk.createAuth(pb);
        return () => auth.authWithPassword(USERS, "ann@example.test", "password");
      },
      direct: (pb) => () => pb.collection("users").authWithPassword("ann@example.test", "password"),
    },
    {
      id: "auth-refresh",
      factory: "createAuth",
      description: "authRefresh",
      dsl: (pb) => {
        const auth = sdk.createAuth(pb);
        return () => auth.authRefresh(USERS);
      },
      direct: (pb) => () => pb.collection("users").authRefresh(),
    },
    {
      id: "auth-request-password-reset",
      factory: "createAuth",
      description: "requestPasswordReset",
      dsl: (pb) => {
        const auth = sdk.createAuth(pb);
        return () => auth.requestPasswordReset(USERS, "ann@example.test");
      },
      direct: (pb) => () => pb.collection("users").requestPasswordReset("ann@example.test"),
    },
    {
      id: "batch-each-method",
      factory: "createBatch",
      description: "one create with returning, one update, one upsert and one delete in one send",
      dsl: (pb) => () =>
        sdk.createBatch(pb).create(POSTS, { title: "a" }, { returning: returning() }).update(POSTS, "p1", { score: 2 }).upsert(POSTS, { id: "p2", title: "b" }).delete(POSTS, "p3").send(),
      direct: (pb) => () => {
        const batch = pb.createBatch();
        batch.collection("posts").create({ title: "a" }, { query: {}, fields: "id,title,expand.author.name", expand: "author" });
        batch.collection("posts").update("p1", { score: 2 }, { query: {} });
        batch.collection("posts").upsert({ id: "p2", title: "b" }, { query: {} });
        batch.collection("posts").delete("p3", { query: {} });
        return batch.send({ query: {} });
      },
    },
    {
      id: "batch-create-20",
      factory: "createBatch",
      description: "20 creates in one send",
      dsl: (pb) => () => {
        let batch = sdk.createBatch(pb) as ReturnType<typeof sdk.createBatch> as never as import("pb-query/sdk").SdkBatch<never[]>;
        for (let i = 0; i < BATCH_SIZE; i++) batch = batch.create(POSTS, { title: `t${i}` }) as never;
        return batch.send();
      },
      direct: (pb) => () => {
        const batch = pb.createBatch();
        for (let i = 0; i < BATCH_SIZE; i++) batch.collection("posts").create({ title: `t${i}` }, { query: {} });
        return batch.send({ query: {} });
      },
    },
    {
      id: "files-url",
      factory: "createFiles",
      description: "url of a thumb from a response",
      sync: true,
      dsl: (pb) => {
        const files = sdk.createFiles(pb);
        return () => files.url(POSTS, POST, POSTS.cover, POST.cover, { thumb: "100x100" });
      },
      direct: (pb) => () => pb.files.getURL({ id: POST.id, collectionId: POST.collectionId }, POST.cover, { thumb: "100x100" }),
    },
    {
      id: "files-token",
      factory: "createFiles",
      description: "token",
      dsl: (pb) => {
        const files = sdk.createFiles(pb);
        return () => files.token();
      },
      direct: (pb) => () => pb.files.getToken({}),
    },
    {
      id: "realtime-subscribe",
      factory: "createRealtime",
      description: "subscribe with a condition, selected fields and an expanded relation",
      dsl: (pb) => {
        const realtime = sdk.createRealtime(pb);
        return () => realtime.subscribe(POSTS, "*", onEvent, { returning: returning().where(POSTS.score.gt(1)) });
      },
      direct: (pb) => () => {
        const filter = pb.filter("score > {:p0}", { p0: 1 });
        return pb.collection("posts").subscribe("*", onEvent, { filter, fields: "id,title,expand.author.name", expand: "author" });
      },
    },
    {
      id: "realtime-unsubscribe",
      factory: "createRealtime",
      description: "unsubscribe from one topic",
      dsl: (pb) => {
        const realtime = sdk.createRealtime(pb);
        return () => realtime.unsubscribe(POSTS, "p1");
      },
      direct: (pb) => () => pb.collection("posts").unsubscribe("p1"),
    },
    {
      id: "collections-get",
      factory: "createCollections",
      description: "get: the metadata picked from the response",
      dsl: (pb) => {
        const collections = sdk.createCollections(pb);
        return () => collections.get(POSTS);
      },
      direct: (pb) => async () => metadata(await pb.collections.getOne("posts", {})),
    },
    {
      id: "collections-rules",
      factory: "createCollections",
      description: "rules: the rules picked from the response",
      dsl: (pb) => {
        const collections = sdk.createCollections(pb);
        return () => collections.rules(POSTS);
      },
      direct: (pb) => async () => rules(await pb.collections.getOne("posts", {})),
    },
    {
      id: "collections-fetch-page",
      factory: "createCollections",
      description: "fetchPage: metadata and rules of every collection of the page",
      dsl: (pb) => {
        const collections = sdk.createCollections(pb);
        return () => collections.fetchPage(1, 20);
      },
      direct: (pb) => async () => {
        const page = (await pb.collections.getList(1, 20, {})) as { items: (typeof COLLECTION)[] };
        return { ...page, items: page.items.map(listed) };
      },
    },
  ];
}

type SideName = "dsl" | "direct";
interface SideTrial {
  /** Milliseconds of each sample of batch operations, as measured. */
  elapsedMs: number[];
  p50Us: number;
  p95Us: number;
}
interface Figures {
  p50Us: number;
  p95Us: number;
}
export interface SdkCostReport {
  schemaVersion: 1;
  kind: "sdk-cost";
  name: string;
  createdAt: string;
  environment: Record<"treeCommit" | "treeHash" | "pbQuery" | "sourceSha256" | "packageSha256" | "programSha256" | "node" | "v8" | "os" | "cpu", string> & { treeDirty: boolean; load: { start: number; end: number } };
  protocol: { trials: number; samplesPerTrial: number; sampleTargetMs: number; warmupMs: number; order: string };
  cases: (Pick<SdkCase, "id" | "factory" | "description"> & {
    /** Operations per sample, the same on both sides. */
    batch: number;
    trials: ({ first: SideName } & Record<SideName, SideTrial>)[];
    /** Medians over the trials; overhead is the median of the paired differences dsl - direct. */
    dsl: Figures;
    direct: Figures;
    overhead: Figures;
  })[];
}

const MIN_TRIALS = 5;
let sink: unknown;

async function timed(run: () => unknown, batch: number, sync: boolean): Promise<number> {
  const started = performance.now();
  if (sync) for (let i = 0; i < batch; i++) sink = run();
  else for (let i = 0; i < batch; i++) sink = await run();
  return performance.now() - started;
}

const median = (values: number[]) => percentile(values, 0.5);

async function measure({ id, factory, description, sync: answers, ...sides }: SdkCase, protocol: SdkCostReport["protocol"]): Promise<SdkCostReport["cases"][number]> {
  const sync = answers === true;
  const pb = stubClient();
  const run = { dsl: sides.dsl(pb), direct: sides.direct(pb) };
  let batch = 1;
  while (batch < 1 << 20 && (await timed(run.direct, batch, sync)) < protocol.sampleTargetMs) batch *= 2;
  const warmupEnd = performance.now() + protocol.warmupMs;
  do for (const side of ["dsl", "direct"] as const) await timed(run[side], batch, sync);
  while (performance.now() < warmupEnd);

  const trials: SdkCostReport["cases"][number]["trials"] = [];
  for (let t = 0; t < protocol.trials; t++) {
    const order: SideName[] = t % 2 === 0 ? ["dsl", "direct"] : ["direct", "dsl"];
    const elapsed: Record<SideName, number[]> = { dsl: [], direct: [] };
    for (let s = 0; s < protocol.samplesPerTrial; s++) {
      for (const side of s % 2 === 0 ? order : [...order].reverse()) elapsed[side].push(await timed(run[side], batch, sync));
    }
    const trialOf = (elapsedMs: number[]): SideTrial => {
      const perOperation = elapsedMs.map((ms) => (ms * 1000) / batch);
      return { elapsedMs, p50Us: percentile(perOperation, 0.5), p95Us: percentile(perOperation, 0.95) };
    };
    trials.push({ first: order[0] as SideName, dsl: trialOf(elapsed.dsl), direct: trialOf(elapsed.direct) });
  }
  const figures = (of: (trial: (typeof trials)[number], metric: "p50Us" | "p95Us") => number): Figures => ({ p50Us: median(trials.map((trial) => of(trial, "p50Us"))), p95Us: median(trials.map((trial) => of(trial, "p95Us"))) });
  return {
    id,
    factory,
    description,
    batch,
    trials,
    dsl: figures((trial, metric) => trial.dsl[metric]),
    direct: figures((trial, metric) => trial.direct[metric]),
    overhead: figures((trial, metric) => trial.dsl[metric] - trial.direct[metric]),
  };
}

async function main(): Promise<void> {
  const { values: args } = parseArgs({
    options: {
      name: { type: "string" },
      trials: { type: "string", default: String(MIN_TRIALS) },
      samples: { type: "string", default: "200" },
      "sample-ms": { type: "string", default: "5" },
      "warmup-ms": { type: "string", default: "200" },
      out: { type: "string" },
    },
  });
  if (args.name === undefined || !/^[a-z0-9][a-z0-9.-]*$/.test(args.name)) throw new Error("--name <run> is required ([a-z0-9.-])");
  const protocol = {
    trials: Number(args.trials),
    samplesPerTrial: Number(args.samples),
    sampleTargetMs: Number(args["sample-ms"]),
    warmupMs: Number(args["warmup-ms"]),
    order: "per case: the side that starts alternates by trial and by sample",
  };
  if (!Number.isSafeInteger(protocol.trials) || protocol.trials < MIN_TRIALS) throw new Error(`--trials must be at least ${MIN_TRIALS}`);
  if (!Number.isSafeInteger(protocol.samplesPerTrial) || protocol.samplesPerTrial < 1) throw new Error("--samples must be a whole number above 0");
  if (!(protocol.sampleTargetMs > 0) || !(protocol.warmupMs >= 0)) throw new Error("--sample-ms must be above 0 and --warmup-ms at least 0");

  const { api, version, packageSha256 } = await loadPacked();
  const start = loadavg()[0] as number;
  const cases: SdkCostReport["cases"] = [];
  for (const sdkCase of sdkCases(api)) cases.push(await measure(sdkCase, protocol));
  const report: SdkCostReport = {
    schemaVersion: 1,
    kind: "sdk-cost",
    name: args.name,
    createdAt: new Date().toISOString(),
    environment: {
      treeCommit: await git("rev-parse", "HEAD"),
      treeHash: await git("rev-parse", "HEAD^{tree}"),
      treeDirty: (await git("status", "--porcelain")) !== "",
      pbQuery: version,
      sourceSha256: await hashFiles(join(repoRoot, "packages", "pb-query", "src"), ["."]),
      packageSha256,
      programSha256: await hashFiles(perfRoot, ["src/sdk-cost.ts"]),
      node: process.version,
      v8: process.versions.v8,
      os: `${type()} ${release()}`,
      cpu: cpus()[0]?.model ?? "",
      load: { start, end: loadavg()[0] as number },
    },
    protocol,
    cases,
  };
  const target = args.out === undefined ? join(perfRoot, "sdk-results", `${args.name}.json`) : resolve(args.out);
  await mkdir(join(target, ".."), { recursive: true });
  const json = JSON.stringify(report, null, 1).replace(/\[\s*(-?[\d.e-]+(?:,\s*-?[\d.e-]+)*)\s*\]/g, (_, body: string) => `[${body.replace(/\s+/g, "")}]`);
  await writeFile(target, `${json}\n`);
  const us = (value: number) => value.toFixed(3);
  console.log(["case | dsl p50 us | direct p50 us | overhead p50 us | overhead p95 us", ...cases.map(({ id, dsl, direct, overhead }) => [id, us(dsl.p50Us), us(direct.p50Us), us(overhead.p50Us), us(overhead.p95Us)].join(" | "))].join("\n"));
  console.log(`wrote ${target}`);
  void sink;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) await main();
