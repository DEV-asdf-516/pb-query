import type { Ctx, Fixtures, RawDb, Scale } from "./shared.js";

const g = globalThis as unknown as Record<string, unknown>;

interface VariantModule {
  fixtures: Fixtures;
}

interface Request {
  variant: string;
  fixture: string;
  scale: Scale;
  marker?: string;
  samples?: number;
  sampleMs?: number;
  warmupMs?: number;
  singles?: number;
  i?: number;
  operations?: number;
}

type Loader = (bundle: string) => VariantModule;

const BUNDLE_NAME = /^[a-z0-9][a-z0-9.-]*$/;
const NATIVE_GLOBALS = ["DynamicModel", "arrayOf", "nullString", "nullInt", "nullFloat", "nullBool"] as const;
/** Native methods whose results are query builders; their calls are counted as JSVM-to-Go boundary calls. */
const BUILDER_METHODS = new Set([
  "db",
  "select",
  "newQuery",
  "from",
  "innerJoin",
  "leftJoin",
  "where",
  "andWhere",
  "groupBy",
  "having",
  "orderBy",
  "limit",
  "offset",
  "distinct",
  "bind",
]);

declare const DynamicModel: new (shape: Record<string, unknown>) => Record<string, unknown>;
declare const arrayOf: (model: Record<string, unknown>) => ArrayLike<Record<string, unknown>>;
declare const DateTime: new () => { time(): { unixMicro(): number } };

/** Microsecond clock: Go's time.Now() behind the JSVM DateTime. One reading costs 1-2 us. */
const nowUs = () => new DateTime().time().unixMicro();

/** A require that returns a module object this runtime has not seen yet evaluated the bundle. */
function load(loader: Loader, request: Request) {
  if (!BUNDLE_NAME.test(request.variant)) throw new Error(`invalid variant ${request.variant}`);
  const vm = (g.__pbperfVm ??= Math.random().toString(36).slice(2, 10)) as string;
  const seen = (g.__pbperfSeen ??= {}) as Record<string, { module: VariantModule; evaluations: number }>;
  const started = Date.now();
  const module = loader(request.variant);
  const requireMs = Date.now() - started;
  const previous = seen[request.variant];
  const evaluatedNow = previous?.module !== module;
  const entry = { module, evaluations: (previous?.evaluations ?? 0) + (evaluatedNow ? 1 : 0) };
  seen[request.variant] = entry;
  return { fixture: module.fixtures[request.fixture], requireMs, evaluatedNow, evaluations: entry.evaluations, vm };
}

/** Plain-JSON form of a result that keeps the difference between JS primitives and native (Go) values. */
function signature(value: unknown, key?: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    if ((key === "created" || key === "updated") && typeof value === "string" && value !== "") return "<autodate>";
    return value;
  }
  if (value === undefined) return { $undefined: true };
  if (Array.isArray(value)) return value.map((item) => signature(item));
  let plain: boolean;
  try {
    plain = Object.getPrototypeOf(value) === Object.prototype;
  } catch {
    plain = false;
  }
  if (!plain) return { $native: JSON.stringify(value) };
  const out: Record<string, unknown> = {};
  for (const name of Object.keys(value as object)) out[name] = signature((value as Record<string, unknown>)[name], name);
  return out;
}

/** Wraps a native object so each method call is counted; builder results are wrapped again, other results pass through. */
function counted(target: Record<string, unknown>, counts: Record<string, number>): unknown {
  return new Proxy(
    {},
    {
      get(_, name) {
        const member = target[name as string];
        if (typeof member !== "function") return member;
        return (...args: unknown[]) => {
          counts.boundaryCalls = (counts.boundaryCalls ?? 0) + 1;
          const result = (member as (...a: unknown[]) => unknown).apply(target, args);
          return BUILDER_METHODS.has(name as string) && result !== null && typeof result === "object"
            ? counted(result as Record<string, unknown>, counts)
            : result;
        };
      },
    },
  );
}

function withCounters<T>(ctx: Ctx, run: (ctx: Ctx) => T): { result: T; counters: Record<string, number> } {
  const counters: Record<string, number> = { boundaryCalls: 0 };
  const originals: Record<string, unknown> = {};
  for (const name of NATIVE_GLOBALS) {
    const original = g[name] as (...args: unknown[]) => unknown;
    originals[name] = original;
    counters[name] = 0;
    g[name] = function (this: unknown, ...args: unknown[]) {
      counters[name] = (counters[name] ?? 0) + 1;
      return name === "DynamicModel" ? new (original as unknown as new (...a: unknown[]) => unknown)(...args) : original(...args);
    };
  }
  try {
    const app = counted(ctx.app as Record<string, unknown>, counters);
    const dbx = counted(ctx.dbx as Record<string, unknown>, counters);
    return { result: run({ ...ctx, app, dbx }), counters };
  } finally {
    for (const name of NATIVE_GLOBALS) g[name] = originals[name];
  }
}

function marker(ctx: Ctx, text: string): void {
  (ctx.app as { db(): RawDb }).db().newQuery(`SELECT '${text.replace(/[^a-z0-9:-]/g, "")}'`).execute();
}

function check(ctx: Ctx, loader: Loader, request: Request) {
  const loaded = load(loader, request);
  const fixture = loaded.fixture;
  if (fixture === undefined) return { status: "unsupported", vm: loaded.vm };
  const state = fixture.prepare?.(ctx, 0, 1);
  marker(ctx, `pbperf-begin-${request.marker}`);
  let measured: { result: unknown; counters: Record<string, number> };
  try {
    measured = withCounters(ctx, (counting) => fixture.run(counting, 0, state));
  } finally {
    marker(ctx, `pbperf-end-${request.marker}`);
  }
  const result = fixture.verify === undefined ? signature(measured.result) : { result: signature(measured.result), written: fixture.verify(ctx, 0) };
  fixture.reset?.(ctx, 0, 1);
  return { status: "ok", result, counters: measured.counters, vm: loaded.vm };
}

function time(ctx: Ctx, loader: Loader, request: Request) {
  const loaded = load(loader, request);
  const fixture = loaded.fixture;
  const vm = { vm: loaded.vm, evaluations: loaded.evaluations, evaluatedNow: loaded.evaluatedNow, requireMs: loaded.requireMs };
  if (fixture === undefined) return { status: "unsupported", ...vm };
  const samples = request.samples ?? 200;
  const sampleMs = request.sampleMs ?? 5;
  let next = 0;
  // A fixture that writes is timed operation by operation: its reset runs between the clock readings of two operations, so
  // every operation starts from the seeded state and no reset cost is inside the interval. Other fixtures are timed as one loop.
  const batch = (size: number): { opsUs: number; resetUs: number } => {
    const from = next;
    next += size;
    const state = fixture.prepare?.(ctx, from, from + size);
    const reset = fixture.reset;
    if (reset === undefined) {
      const started = nowUs();
      for (let i = from; i < from + size; i++) fixture.run(ctx, i, state);
      return { opsUs: nowUs() - started, resetUs: 0 };
    }
    let opsUs = 0;
    let resetUs = 0;
    for (let i = from; i < from + size; i++) {
      const started = nowUs();
      fixture.run(ctx, i, state);
      const ran = nowUs();
      reset(ctx, i, i + 1);
      opsUs += ran - started;
      resetUs += nowUs() - ran;
    }
    return { opsUs, resetUs };
  };

  const coldStarted = nowUs();
  fixture.run(ctx, next, fixture.prepare?.(ctx, next, next + 1));
  const firstOpMs = (nowUs() - coldStarted) / 1000;
  fixture.reset?.(ctx, next, next + 1);
  next += 1;

  const sampleUs = sampleMs * 1000;
  let size = 1;
  let elapsed = batch(size).opsUs;
  while (elapsed < sampleUs && size < 1 << 16) {
    size *= 2;
    elapsed = batch(size).opsUs;
  }
  size = Math.max(1, Math.ceil((size * sampleUs) / Math.max(elapsed, 1)));
  const warmupEnd = Date.now() + (request.warmupMs ?? 200);
  while (Date.now() < warmupEnd) batch(size);

  const elapsedMs: number[] = [];
  const resetMs: number[] = [];
  for (let s = 0; s < samples; s++) {
    const { opsUs, resetUs } = batch(size);
    elapsedMs.push(opsUs / 1000);
    if (fixture.reset !== undefined) resetMs.push(resetUs / 1000);
  }
  // Individual executions: one clock interval per operation, so their percentiles are not percentiles of batch means.
  const singleUs: number[] = [];
  const singles = request.singles ?? 0;
  const singleFrom = next;
  const singleState = singles > 0 ? fixture.prepare?.(ctx, singleFrom, singleFrom + singles) : undefined;
  for (let i = singleFrom; i < singleFrom + singles; i++) {
    const started = nowUs();
    fixture.run(ctx, i, singleState);
    singleUs.push(nowUs() - started);
    fixture.reset?.(ctx, i, i + 1);
  }
  return { status: "ok", batch: size, elapsedMs, resetMs, singleUs, firstOpMs, ...vm };
}

function once(ctx: Ctx, loader: Loader, request: Request) {
  const loaded = load(loader, request);
  const fixture = loaded.fixture;
  if (fixture === undefined) return { status: "unsupported" };
  const i = request.i ?? 0;
  const state = fixture.prepare?.(ctx, i, i + 1);
  const started = nowUs();
  fixture.run(ctx, i, state);
  const opMs = (nowUs() - started) / 1000;
  fixture.reset?.(ctx, i, i + 1);
  return { status: "ok", opMs, requireMs: loaded.requireMs, evaluatedNow: loaded.evaluatedNow, vm: loaded.vm };
}

/** Operations between two resets of a writing fixture in the GC diagnostic. */
const RESET_EVERY = 100;

/**
 * Runs a fixed number of operations for the GC diagnostic, without clock readings. A fixture that writes is prepared and reset
 * once per RESET_EVERY operations, so its figures hold that share of both; other fixtures are prepared once.
 */
function operations(ctx: Ctx, loader: Loader, request: Request) {
  const { fixture } = load(loader, request);
  if (fixture === undefined) return { status: "unsupported" };
  const from = request.i ?? 0;
  const end = from + (request.operations ?? 0);
  const size = fixture.reset === undefined ? end - from : RESET_EVERY;
  for (let start = from; start < end; start += size) {
    const stop = Math.min(start + size, end);
    const state = fixture.prepare?.(ctx, start, stop);
    for (let i = start; i < stop; i++) fixture.run(ctx, i, state);
    fixture.reset?.(ctx, start, stop);
  }
  return { status: "ok", operations: end - from };
}

function environment(app: { db(): RawDb }) {
  const rows = arrayOf(new DynamicModel({ version: "" }));
  app.db().newQuery("SELECT sqlite_version() AS version").bind({}).all(rows);
  const steps: number[] = [];
  let last = nowUs();
  while (steps.length < 2000) {
    const now = nowUs();
    steps.push(now - last);
    last = now;
  }
  steps.sort((a, b) => a - b);
  return {
    sqlite: (rows[0] as { version: string }).version,
    timerResolutionMs: Math.max(1, steps[0] ?? 1) / 1000,
    clockReadUs: { p50: steps[999] as number, p95: steps[1899] as number },
  };
}

export function explain(app: { db(): RawDb }, sql: string): { plan: string[] } {
  const rows = arrayOf(new DynamicModel({ id: 0, parent: 0, notused: 0, detail: "" }));
  app.db().newQuery(`EXPLAIN QUERY PLAN ${sql}`).bind({}).all(rows);
  const depth: Record<number, number> = {};
  const plan: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as { id: number; parent: number; detail: string };
    depth[row.id] = (depth[row.parent] ?? -1) + 1;
    plan.push(`${"  ".repeat(depth[row.id] ?? 0)}${row.detail}`);
  }
  return { plan };
}

export function handle(app: unknown, dbx: unknown, loader: Loader, action: string, request: Request): unknown {
  const ctx: Ctx = { app, dbx, scale: request.scale };
  try {
    switch (action) {
      case "check":
        return check(ctx, loader, request);
      case "time":
        return time(ctx, loader, request);
      case "once":
        return once(ctx, loader, request);
      case "operations":
        return operations(ctx, loader, request);
      case "env":
        return environment(app as { db(): RawDb });
      default:
        return { status: "error", message: `unknown action ${action}` };
    }
  } catch (error) {
    return { status: "error", message: String((error as Error)?.message ?? error) };
  }
}
