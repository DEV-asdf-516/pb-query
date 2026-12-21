import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { anyEq, collectionRef, compileFilter, eq, like, path, superuserFilter } from "pb-query/filter";
import { createRecords } from "pb-query/sdk";
import PocketBase, { ClientResponseError } from "pocketbase";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCOUNTS, CASES, HOSTILE, ITEMS, LABELS, REFUSED, refusal, type Case } from "../hooks/filter-grammar.js";
import { bundleHooks } from "../support/bundle.js";
import { SUPERUSER, startPocketBase } from "../support/server.js";

const hooksSource = fileURLToPath(new URL("../hooks/", import.meta.url));
const migrationsDir = fileURLToPath(new URL("../data-api/pb_migrations/", import.meta.url));
const BUNDLERS = ["esbuild", "vite"] as const;

type Outcome = { rows: string[] } | { error: string };
type Results = Record<string, { native: Outcome; pbq: Outcome }>;

const text = (time: number | Date) => new Date(time).toISOString().replace("T", " ");

/** The UTC boundaries of the macros at the start of the run. */
function bounds() {
  const now = new Date();
  const [year, month, day] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
  const dayMs = 86_400_000;
  return {
    now,
    yesterday: now.getTime() - dayMs,
    tomorrow: now.getTime() + dayMs,
    todayStart: Date.UTC(year, month, day),
    todayEnd: Date.UTC(year, month, day + 1) - 1,
    monthStart: Date.UTC(year, month, 1),
    monthEnd: Date.UTC(year, month + 1, 1) - 1,
    yearStart: Date.UTC(year, 0, 1),
    yearEnd: Date.UTC(year + 1, 0, 1) - 1,
  };
}

describe("filter grammar next to the native filter text on PocketBase 0.40.6", () => {
  let server: Awaited<ReturnType<typeof startPocketBase>>;
  let bundleDir: string;
  let total: number;
  let clock: ReturnType<typeof bounds>;
  let dated: { slug: string; starts: string }[];
  /** Per runtime: both hook bundles inside PocketBase, and the SDK as a superuser. */
  const runtimes: Record<string, Results> = {};

  const outcome = async (read: () => Promise<{ slug: string }[]>): Promise<Outcome> => {
    try {
      return { rows: (await read()).map(({ slug }) => slug) };
    } catch (error) {
      if (!(error instanceof ClientResponseError)) throw error;
      return { error: `${error.status} ${JSON.stringify(error.response)}` };
    }
  };

  /** Both sides gave these rows on every runtime; returns them. */
  const rowsOf = (name: string): string[] => {
    const found = Object.entries(runtimes).map(([runtime, results]) => {
      const result = results[name];
      if (result === undefined) throw new Error(`no case ${name}`);
      expect(result.pbq, `${name} on ${runtime}`).toEqual(result.native);
      if (!("rows" in result.pbq)) throw new Error(`${name} on ${runtime}: ${result.pbq.error}`);
      return result.pbq.rows;
    });
    expect(found).toHaveLength(3);
    for (const rows of found) expect(rows, name).toEqual(found[0]);
    return found[0] as string[];
  };
  /** The case keeps some rows and drops some, so equal results mean something. */
  const selective = (name: string): string[] => {
    const rows = rowsOf(name);
    expect(rows.length, name).toBeGreaterThan(0);
    expect(rows.length, name).toBeLessThan(total);
    return rows;
  };
  const client = async (collection?: string, email = "", password = "") => {
    const pb = new PocketBase(server.url);
    pb.autoCancellation(false);
    if (collection !== undefined) await pb.collection(collection).authWithPassword(email, password);
    return pb;
  };
  const group = (prefix: string): string[] => Object.keys(CASES).filter((name) => name.startsWith(prefix));
  const signAndNegation = (...names: string[]) => {
    for (const name of names) {
      selective(name);
      selective(`not-${name}`);
    }
  };

  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), "pb-query-filter-grammar-hooks-"));
    await Promise.all(BUNDLERS.map((bundler) => bundleHooks(join(hooksSource, "filter-grammar.ts"), bundler, join(bundleDir, `filter-grammar-${bundler}.js`))));
    await copyFile(join(hooksSource, "filter-grammar-routes.pb.js"), join(bundleDir, "filter-grammar-routes.pb.js"));
    server = await startPocketBase({ hooksDir: bundleDir, migrationsDir });
    const superuser = new PocketBase(server.url);
    superuser.autoCancellation(false);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);

    const team = (await superuser.collection("groups").create({ name: "team" })).id;
    const account = async (name: string, more: Record<string, unknown> = {}) =>
      (await superuser.collection("accounts").create({ ...more, email: `user${name}@example.test`, name, password: "pb-query-test", passwordConfirm: "pb-query-test" })).id;
    const ann = await account("Ann", { group: team });
    const bob = await account("Bob", { emailVisibility: true });
    await superuser.collection("profiles").create({ account: ann, motto: "onward" });
    const unnamed = await account("");
    const label = async (title: string, weight: number) => (await superuser.collection("labels").create({ title, weight })).id;
    const [red, blue, green, a] = [await label("red", 1), await label("blue", 5), await label("green", 9), await label("a", 5)];

    const items: Record<string, unknown>[] = [
      { slug: "plain", internal: "open", title: "plain", body: "lai", contact: "a@example.test", score: 1, rank: 5, active: true, category: "news", marks: ["a"], owner: ann, labels: [red], meta: { n: 1 }, starts: "2026-01-01 00:00:00.000Z" },
      { slug: "several", title: "PLAIN text", score: 2, rank: 2, active: true, category: "guide", marks: ["a", "b"], owner: unnamed, labels: [red, blue, green], meta: 0, starts: "2026-01-02 00:00:00.000Z" },
      { slug: "one-high", title: "axb", body: "axb", score: 3, rank: 1, category: "news", marks: ["b"], labels: [blue], meta: "", starts: "2026-01-03 00:00:00.000Z" },
      { slug: "same-label", title: "a", body: "other", score: -1.5, marks: ["a", "c"], labels: [a], meta: "text" },
      { slug: "empty", title: "empty" },
      ...Object.entries(HOSTILE).map(([name, title]) => ({ slug: `hostile-${name}`, title, score: 2 })),
    ];
    clock = bounds();
    const { now } = clock;
    const hour = 3_600_000;
    const moments: Record<string, number> = { "minus-36h": now.getTime() - 36 * hour, "minus-12h": now.getTime() - 12 * hour, "plus-12h": now.getTime() + 12 * hour, "plus-36h": now.getTime() + 36 * hour };
    for (const unit of ["today", "month", "year"] as const) {
      moments[`${unit}-before`] = clock[`${unit}Start`] - 1;
      moments[`${unit}-start`] = clock[`${unit}Start`];
      moments[`${unit}-end`] = clock[`${unit}End`];
      moments[`${unit}-after`] = clock[`${unit}End`] + 1;
    }
    items.push(
      ...Object.entries(moments).map(([name, time]) => ({ slug: `time-${name}`, title: "moment", starts: text(time) })),
      {
        slug: "rich", title: "moment", score: 30, place: { lon: 23.32, lat: 42.69 }, internal: "secret", watchers: [ann],
        documents: [new File(["1"], "one.txt"), new File(["2"], "two.txt")],
        meta: {
          a: { b: "deep" }, list: [10, 20], rows: [{ name: "first" }], blank: "", yes: true, lon: 1, lat: 2, at: "2025", bound: -1, now: text(now).slice(0, 10),
          day: now.getUTCDate(), month: now.getUTCMonth() + 1, weekday: now.getUTCDay(), year: now.getUTCFullYear(),
        },
      },
      { slug: "other-values", title: "moment", place: { lon: -70.6, lat: -33.5 }, watchers: [ann, bob], documents: [new File(["3"], "three.txt")], meta: { list: [1], bound: 10_000, day: 40, month: 13, weekday: 7, year: 1 } },
      { slug: "loud-json", title: "moment", meta: "TEXT" },
    );
    const ids: Record<string, string> = {};
    const store = async (item: Record<string, unknown>) => {
      if (!items.includes(item)) items.push(item);
      ids[item.slug as string] = (await superuser.collection("items").create({ state: "live", ...item })).id;
    };
    for (const item of [...items]) await store(item);
    await store({ slug: "child-one", title: "child", parent: ids.plain, marks: ["c"], starts: "2026-03-01 00:00:00.000Z", meta: { n: 7 }, place: { lon: 23.33, lat: 42.7 } });
    await store({ slug: "child-two", title: "child", parent: ids.plain, marks: ["c", "d"], starts: "2024-03-01 00:00:00.000Z", meta: { n: 8 }, place: { lon: -70.6, lat: -33.5 } });
    await store({ slug: "child-three", title: "child", parent: ids.several, marks: ["d"], starts: "2026-04-01 00:00:00.000Z", meta: { n: 7 } });
    for (let depth = 0; depth <= 6; depth++) await store({ slug: `depth-${depth}`, title: `depth ${depth}`, parent: ids[`depth-${depth - 1}`] });
    const remark = (item: string, author: string, message: string) => superuser.collection("remarks").create({ item: ids[item], author, message });
    await remark("plain", ann, "good");
    await remark("several", bob, "good");
    await remark("several", ann, "bad");
    total = items.length;
    dated = items.map(({ slug, starts }) => ({ slug: slug as string, starts: (starts as string | undefined) ?? "" }));

    for (const bundler of BUNDLERS) {
      const response = await fetch(`${server.url}/api/pb-query-test/filter-grammar/${bundler}`);
      expect(response.status).toBe(200);
      runtimes[bundler] = (await response.json()) as Results;
    }
    const records = createRecords(superuser);
    const onSdk = async ({ native, params, condition }: Case) => ({
      native: await outcome(() => superuser.collection("items").getFullList({ filter: params === undefined ? native : superuser.filter(native, params), sort: "slug", fields: "slug" })),
      pbq: await outcome(() => records.select(ITEMS.slug).from(ITEMS).where(condition).orderBy(ITEMS.slug.asc()).fetchAll()),
    });
    runtimes.sdk = {};
    for (const [name, one] of Object.entries(CASES)) runtimes.sdk[name] = await onSdk(one);
    for (const [name, { native, build }] of Object.entries(REFUSED)) {
      runtimes.sdk[`refused-${name}`] = { native: await outcome(() => superuser.collection("items").getFullList({ filter: native, sort: "slug", fields: "slug" })), pbq: refusal(build) };
    }
  });

  afterAll(async () => {
    await server?.stop();
    if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  });

  it("compares with every sign, and not() gives the native complement [api:filter.sign.eq] [api:filter.sign.neq] [api:filter.sign.lt] [api:filter.sign.lte] [api:filter.sign.gt] [api:filter.sign.gte] [api:filter.sign.like] [api:filter.sign.not-like]", () => {
    signAndNegation("eq", "ne", "lt", "lte", "gt", "gte", "like", "not-like", "value-left", "field-field", "date");
    signAndNegation("all-eq", "all-ne", "all-lt", "all-lte", "all-gt", "all-gte", "all-like", "all-not-like", "own-all");
    expect(selective("value-left")).toEqual(["plain"]);
    for (const name of ["eq", "lt", "lte", "like"]) expect([...rowsOf(name), ...rowsOf(`not-${name}`)], name).toHaveLength(total);
  });

  it("compares with every any-of sign, where one of several values is enough [api:filter.sign.any-eq] [api:filter.sign.any-neq] [api:filter.sign.any-lt] [api:filter.sign.any-lte] [api:filter.sign.any-gt] [api:filter.sign.any-gte] [api:filter.sign.any-like] [api:filter.sign.any-not-like]", () => {
    signAndNegation("any-eq", "any-neq", "any-lt", "any-lte", "any-gt", "any-gte", "any-like", "any-not-like", "any-single", "own-any", "value-left-many", "many-many");
    expect(rowsOf("any-eq")).toEqual(["one-high", "same-label", "several"]);
    expect(rowsOf("all-eq")).toEqual(["one-high", "same-label"]);
    expect(rowsOf("own-any")).toEqual(["plain", "same-label", "several"]);
    expect(rowsOf("own-all")).toEqual(["plain"]);
    // An item without labels and marks has the empty value on both sides.
    expect(rowsOf("many-many")).toEqual(expect.arrayContaining(["same-label", "empty"]));
    expect(rowsOf("many-many")).not.toContain("plain");
  });

  it("joins, groups and keeps the native precedence [api:filter.join.and] [api:filter.join.or] [api:filter.join.precedence] [api:filter.group]", () => {
    for (const name of ["and", "or", "group", "not-group", "precedence-or-and", "precedence-and-or"]) selective(name);
    expect(rowsOf("group")).toEqual(["plain"]);
    expect(rowsOf("precedence-and-or")).toEqual(["one-high", "plain"]);
    expect([...rowsOf("group"), ...rowsOf("not-group")]).toHaveLength(total);
  });

  it("writes every kind of literal as native reads it [api:filter.literal.text-double] [api:filter.literal.text-single] [api:filter.literal.text-escape] [api:filter.literal.number] [api:filter.literal.null] [api:filter.literal.true] [api:filter.literal.false]", () => {
    for (const name of Object.keys(CASES).filter((name) => name.startsWith("literal-"))) selective(name);
    expect(rowsOf("literal-number")).toEqual(["same-label"]);
    expect(rowsOf("literal-single")).toEqual(["hostile-quotes"]);
    expect(rowsOf("literal-escapes")).toEqual(["hostile-lines"]);
    expect(rowsOf("literal-other-backslash")).toEqual(["hostile-backslash"]);
    expect(rowsOf("literal-null")).not.toContain("several");
  });

  it("binds numbers, booleans, null and hostile text as values [api:filter.parameter] [api:filter.parameter.null]", () => {
    for (const name of ["parameter-number", "parameter-boolean", "parameter-null"]) selective(name);
    for (const name of Object.keys(HOSTILE)) {
      for (const [runtime, results] of Object.entries(runtimes)) {
        // Native writes a parameter as quoted text. Both runtimes escape control characters, and the JSVM U+2028 too, in a
        // form the filter parser does not read back, so such a value matches nothing.
        const lost = name === "control" || (name === "separator" && runtime !== "sdk");
        const rows = lost ? [] : [`hostile-${name}`];
        for (const form of ["eq", "any-ne", "like", "two"]) {
          const { native, pbq } = results[`hostile-${form}-${name}`] ?? {};
          expect(pbq, `${form} ${name} on ${runtime}`).toEqual(native);
          if (form === "eq" || form === "two") expect(pbq, `${form} ${name} on ${runtime}`).toEqual({ rows });
          if (form === "any-ne") expect((pbq as { rows: string[] }).rows, `${form} ${name} on ${runtime}`).toHaveLength(total - rows.length);
        }
      }
    }
  });

  it("gives like() the native wildcards [api:filter.like.auto-wildcard] [api:filter.like.explicit-wildcard] [api:filter.like.field-pattern]", () => {
    expect(selective("like-auto")).toEqual(["hostile-underscore"]);
    expect(selective("like-single-character")).toEqual(["hostile-underscore", "one-high"]);
    expect(selective("like-prefix")).toEqual(["plain", "several"]);
    expect(selective("like-escaped")).toEqual(["hostile-percent"]);
    // Empty text on the right is in every title.
    expect(selective("like-field")).toEqual(expect.arrayContaining(["plain", "one-high", "several"]));
    expect(rowsOf("like-field")).not.toContain("same-label");
    expect(selective("like-value-left")).toEqual(["plain", "same-label", "several"]);
  });

  it("treats empty text and NULL as equal, as native does [api:filter.empty.equal] [api:filter.empty.not-equal]", () => {
    expect(selective("empty-ne")).toEqual(["plain"]);
    expect(selective("empty-eq")).toHaveLength(total - 1);
    expect(selective("empty-null-ne")).toEqual(["plain"]);
    expect(selective("empty-null-eq")).toEqual(expect.arrayContaining(["several", "empty"]));
    expect(selective("empty-null-ne-value")).toHaveLength(total - 1);
  });

  it("ignores comments, whatever they hold and wherever the condition is [api:filter.comment]", () => {
    expect(selective("comment-before")).toEqual(["plain"]);
    expect(selective("comment-parameter")).toEqual(["plain"]);
    expect(selective("comment-between")).toEqual(rowsOf("and"));
    expect(selective("comment-in-group")).toEqual(rowsOf("group"));
  });

  it("reads every macro in UTC [api:filter.macro.now] [api:filter.macro.yesterday] [api:filter.macro.tomorrow] [api:filter.macro.second] [api:filter.macro.minute] [api:filter.macro.hour] [api:filter.macro.day] [api:filter.macro.month] [api:filter.macro.weekday] [api:filter.macro.year] [api:filter.macro.todayStart] [api:filter.macro.todayEnd] [api:filter.macro.monthStart] [api:filter.macro.monthEnd] [api:filter.macro.yearStart] [api:filter.macro.yearEnd]", () => {
    const names = group("macro-");
    expect(names).toHaveLength(16);
    signAndNegation(...names);
    const after = (bound: number | Date, inclusive = false) =>
      dated.filter(({ starts }) => starts > text(bound) || (inclusive && starts === text(bound))).map(({ slug }) => slug).sort();
    for (const name of ["now", "yesterday", "tomorrow", "todayEnd", "monthEnd", "yearEnd"] as const) expect(rowsOf(`macro-${name}`), name).toEqual(after(clock[name]));
    for (const name of ["todayStart", "monthStart", "yearStart"] as const) expect(rowsOf(`macro-${name}`), name).toEqual(after(clock[name], true));
    for (const name of ["day", "month", "weekday", "year", "second", "minute", "hour"]) expect(rowsOf(`macro-${name}`), name).toEqual(["rich"]);
  });

  it("measures distances between points, numbers and JSON values [api:filter.function.geoDistance] [api:filter.path.geo-point]", () => {
    signAndNegation(...group("geo-").filter((name) => !name.startsWith("geo-many")));
    expect(rowsOf("geo-near")).toEqual(["child-one", "rich"]);
    expect(rowsOf("geo-negative")).toEqual(["child-two", "other-values"]);
    expect(rowsOf("not-geo-null")).toEqual(["rich"]);
    expect(rowsOf("geo-right")).toEqual(["rich"]);
    // One of two children of "plain" is near. The plain native sign does not ask for both.
    expect(rowsOf("geo-many")).toEqual(["plain"]);
    expect(rowsOf("geo-many-plain")).toEqual(["plain"]);
  });

  it("formats times, with the empty text for a missing one [api:filter.function.strftime.format] [api:filter.function.strftime.time-value] [api:filter.function.strftime.modifiers]", () => {
    signAndNegation(...group("strftime-"));
    expect(rowsOf("strftime-now")).toEqual(["rich"]);
    expect(rowsOf("strftime-number")).toEqual(["rich"]);
    expect(rowsOf("strftime-field")).toEqual(expect.arrayContaining(["one-high", "plain", "several"]));
    expect(rowsOf("strftime-empty")).toEqual(dated.filter(({ starts }) => starts === "").map(({ slug }) => slug).sort());
    expect(rowsOf("strftime-null")).toEqual(rowsOf("strftime-empty"));
    expect(rowsOf("strftime-modifiers")).toEqual(rowsOf("strftime-field"));
    expect(rowsOf("strftime-macro")).toEqual(expect.arrayContaining(["time-today-start", "time-today-end"]));
    expect(rowsOf("strftime-macro")).not.toContain("time-today-after");
    expect(rowsOf("strftime-many-all")).toEqual(["several"]);
    expect(rowsOf("strftime-many-any")).toEqual(["plain", "several"]);
  });

  it("applies :lower, :length and :each [api:filter.modifier.lower] [api:filter.modifier.length] [api:filter.modifier.each]", () => {
    signAndNegation(...group("lower"), ...group("length-"), ...group("each-"));
    expect(rowsOf("lower")).toEqual(["several"]);
    expect(rowsOf("lower-json")).toEqual(["loud-json", "same-label"]);
    expect(rowsOf("lower-many-all")).toEqual(["rich"]);
    expect(rowsOf("lower-many-any")).toEqual(["other-values", "rich"]);
    expect(rowsOf("length-select")).toEqual(["child-two", "same-label", "several"]);
    expect(rowsOf("length-file")).toEqual(["rich"]);
    expect(rowsOf("length-single")).toEqual(["plain", "several"]);
    expect(rowsOf("length-path")).toEqual(["child-three"]);
    expect(rowsOf("length-many-all")).toEqual(["several"]);
    expect(rowsOf("length-many-any")).toEqual(["plain", "several"]);
    expect(rowsOf("each-all")).toEqual(["plain"]);
    expect(rowsOf("each-any")).toEqual(["plain", "same-label", "several"]);
    expect(rowsOf("each-like")).toEqual(["rich"]);
    expect(rowsOf("each-path")).toEqual(["child-three"]);
  });

  it("reads inside JSON values, where a missing value is null and not empty text [api:filter.path.json-key] [api:filter.path.json-index] [api:filter.path.json-root]", () => {
    signAndNegation(...group("json-"));
    for (const name of ["json-key", "json-index", "json-index-key", "json-empty", "json-boolean", "json-array"]) expect(rowsOf(name), name).toEqual(["rich"]);
    expect(rowsOf("not-json-missing")).toEqual(["rich"]);
    expect(rowsOf("json-root")).toEqual(["same-label"]);
    expect(rowsOf("json-root-number")).toEqual(["several"]);
    expect(rowsOf("json-many-all")).toEqual(["several"]);
    expect(rowsOf("json-many-any")).toEqual(["plain", "several"]);
  });

  it("follows relations and back-relations with all-of and any-of signs [api:filter.path.relation] [api:filter.path.nested-relation] [api:filter.path.back-relation] [api:filter.match.all]", () => {
    signAndNegation(...group("path-"), ...group("match-"));
    expect(rowsOf("path-relation")).toEqual(["plain"]);
    expect(rowsOf("path-nested")).toEqual(["child-one", "child-two"]);
    expect(rowsOf("path-id")).toEqual(["child-one", "child-three", "child-two"]);
    expect(rowsOf("path-deep")).toEqual(["depth-6"]);
    expect(rowsOf("path-back-all")).toEqual(["plain"]);
    expect(rowsOf("path-back-any")).toEqual(["plain", "several"]);
    expect(rowsOf("path-back-nested")).toEqual(["plain", "several"]);
    expect(rowsOf("path-back-unique")).toEqual(["plain"]);
    expect(rowsOf("match-all")).toEqual(["one-high"]);
    expect(rowsOf("match-any")).toEqual(["one-high", "several"]);
  });

  it("takes values on the left and fields on both sides [api:filter.operand.value-left] [api:filter.operand.field-field]", () => {
    signAndNegation("value-left", "value-left-operand", "field-field", "field-left-operand");
    expect(rowsOf("value-left-operand")).toEqual(["several"]);
    expect(rowsOf("field-left-operand")).toEqual(["one-high"]);
  });

  it("refuses what native refuses [api:filter.function.geoDistance.refused-text] [api:filter.function.geoDistance.refused-count] [api:filter.function.strftime.refused-format] [api:filter.function.strftime.refused-count] [api:filter.function.refused-unknown] [api:filter.modifier.refused-unknown] [api:filter.field.refused-unknown] [api:filter.path.refused-depth]", () => {
    const errors: Record<string, string> = {
      "geo-text": "[geoDistance] argument 0 must be an identifier or number",
      "geo-count": "[geoDistance] expected 4 arguments, got 3",
      "strftime-format": "[strftime] expects the first argument to be a format string",
      "strftime-count": "[strftime] too many arguments (max allowed 10, got 11)",
      "function-unknown": `unknown function "unknown"`,
      "modifier-unknown": `unknown modifier in "title:unknown"`,
      "field-unknown": `unknown field "missing"`,
      "path-depth": `max nested relations reached for field "parent"`,
    };
    for (const [name, message] of Object.entries(errors)) {
      for (const [runtime, results] of Object.entries(runtimes)) {
        const { native, pbq } = results[`refused-${name}`] ?? {};
        // The API hides the reason from its clients.
        expect(native, `${name} on ${runtime}`).toEqual({ error: expect.stringContaining(runtime === "sdk" ? "400" : message) });
        expect(pbq, `${name} on ${runtime}`).toEqual({ error: "PbQueryError" });
      }
    }
  });

  it("refuses the modifiers native ignores", () => {
    const all = dated.map(({ slug }) => slug).sort();
    // The title itself is compared, not its length, and "a:lower" is read as another key, so even the item that has "a" matches.
    for (const [name, rows] of Object.entries({ "ignored-length": ["plain"], "ignored-each": ["plain"], "ignored-json-modifier": all })) {
      for (const [runtime, results] of Object.entries(runtimes)) {
        const { native, pbq } = results[`refused-${name}`] ?? {};
        expect(native, `${name} on ${runtime}`).toEqual({ rows });
        expect(pbq, `${name} on ${runtime}`).toEqual({ error: "PbQueryError" });
      }
    }
  });

  it("leaves hidden fields and the visibility of email to native [api:filter.field.refused-hidden] [api:filter.field.email-visibility]", async () => {
    signAndNegation("hidden");
    const guest = await client();
    const user = await client("accounts", "userAnn@example.test", "pb-query-test");
    const superuser = await client("_superusers", SUPERUSER.email, SUPERUSER.password);
    const items = async (pb: PocketBase, native: string, condition: Case["condition"]) => {
      const pbq = await outcome(() => createRecords(pb).select(ITEMS.slug).from(ITEMS).where(condition).orderBy(ITEMS.slug.asc()).fetchAll());
      expect(pbq).toEqual(await outcome(() => pb.collection("items").getFullList({ filter: native, sort: "slug", fields: "slug" })));
      return pbq;
    };
    for (const [native, condition] of [
      ["internal = 'open'", eq(ITEMS.internal, "open")],
      ["owner.private_note = ''", eq(path(ITEMS.owner, ACCOUNTS.private_note), "")],
    ] as const) {
      for (const pb of [guest, user]) expect(await items(pb, native, condition), native).toEqual({ error: expect.stringContaining("400") });
      expect(await items(superuser, native, condition), native).toEqual({ rows: expect.arrayContaining(["plain"]) });
    }

    const accounts = async (pb: PocketBase) => {
      const pbq = await createRecords(pb).select(ACCOUNTS.name).from(ACCOUNTS).where(like(ACCOUNTS.email, "user%")).orderBy(ACCOUNTS.name.asc()).fetchAll();
      const native = await pb.collection("accounts").getFullList<{ name: string }>({ filter: "email ~ 'user%'", sort: "name", fields: "name" });
      expect(pbq).toEqual(native);
      return pbq.map(({ name }) => name);
    };
    expect(await accounts(user)).toEqual(["Bob"]);
    expect(await accounts(superuser)).toEqual(["", "Ann", "Bob"]);
    // The email of an owner stays invisible behind a relation too.
    expect(await items(user, "owner.email ~ 'user%'", like(path(ITEMS.owner, ACCOUNTS.email), "user%"))).toEqual({ rows: [] });
    expect(await items(superuser, "owner.email ~ 'user%'", like(path(ITEMS.owner, ACCOUNTS.email), "user%"))).toEqual({ rows: ["plain", "several"] });
  });

  it("compares with the records of another collection [api:filter.collection.reference] [api:filter.collection.alias]", () => {
    const names = group("collection-").filter((name) => !["collection-same-record", "collection-two-aliases"].includes(name));
    expect(names).toHaveLength(10);
    signAndNegation(...names);
    expect(rowsOf("collection-any")).toEqual(["same-label"]);
    expect(rowsOf("collection-alias")).toEqual(["same-label"]);
    expect(rowsOf("collection-own-multiple")).toEqual(["same-label"]);
    expect(rowsOf("collection-back-relation")).toEqual(["plain", "several"]);
    expect(rowsOf("collection-deep")).toEqual(["depth-0"]);
    // The weights are 1, 5, 9 and 5, so every one is greater than a score below 1.
    expect(rowsOf("collection-all")).not.toContain("plain");
    expect(rowsOf("collection-all")).toContain("same-label");
    expect(rowsOf("collection-same-record")).toEqual(["several"]);
    expect(rowsOf("collection-two-aliases")).toEqual(["plain", "several"]);
  });

  it("refuses one alias for two collections, which native joins only once [api:filter.collection.refused-shared-alias]", () => {
    for (const [name, message] of [
      ["shared-alias", "no such column: __collection_alias_x."],
      ["shared-alias-case", "ambiguous column name"],
    ] as const) {
      for (const [runtime, results] of Object.entries(runtimes)) {
        const { native, pbq } = results[`refused-${name}`] ?? {};
        expect(native, `${name} on ${runtime}`).toEqual({ error: expect.stringContaining(runtime === "sdk" ? "400" : message) });
        expect(pbq, `${name} on ${runtime}`).toEqual({ error: "PbQueryError" });
      }
    }
  });

  it("sends a reference only when marked, and the server lets only superusers use it [api:filter.collection.refused-client]", async () => {
    const native = "@collection.labels.title ?= title";
    const condition = anyEq(collectionRef(LABELS)(LABELS.title), ITEMS.title);
    const answers: Outcome[] = [];
    for (const pb of [await client(), await client("accounts", "userAnn@example.test", "pb-query-test"), await client("_superusers", SUPERUSER.email, SUPERUSER.password)]) {
      let requests = 0;
      pb.beforeSend = (url, options) => {
        requests++;
        return { url, options };
      };
      const query = createRecords(pb).select(ITEMS.slug).from(ITEMS);
      expect(() => query.where(condition as never).fetchAll()).toThrow("superuserFilter()");
      expect(requests).toBe(0);
      const pbq = await outcome(() => query.where(superuserFilter(condition)).fetchAll());
      expect(requests).toBe(1);
      expect(pbq).toEqual(await outcome(() => pb.collection("items").getFullList({ filter: native, fields: "slug" })));
      answers.push(pbq);
    }
    const refused = { error: expect.stringMatching(/^403 .*Only superusers can filter by @collection\./) };
    expect(answers).toEqual([refused, refused, { rows: ["same-label"] }]);
  });

  it("leaves the limit of expressions to native [api:filter.limit.expressions]", () => {
    expect(selective("limit-200")).toEqual(["plain"]);
    for (const [runtime, results] of Object.entries(runtimes)) {
      const { native, pbq } = results["limit-201"] ?? {};
      expect(pbq, runtime).toEqual(native);
      expect(pbq, runtime).toEqual({ error: expect.stringContaining(runtime === "sdk" ? "400" : "max filter expressions limit reached") });
    }
  });

  it("leaves the limit of the filter length to native [api:filter.limit.length]", async () => {
    const superuser = new PocketBase(server.url);
    await superuser.collection("_superusers").authWithPassword(SUPERUSER.email, SUPERUSER.password);
    for (const [length, status] of [
      [3500, "rows"],
      [3501, "error"],
    ] as const) {
      const overhead = superuser.filter("title ~ {:p0}", { p0: "" }).length;
      const condition = like(ITEMS.title, "x".repeat(length - overhead));
      const { expression, params } = compileFilter(condition);
      const filter = superuser.filter(expression, params);
      expect(filter).toHaveLength(length);
      const native = await outcome(() => superuser.collection("items").getFullList({ filter }));
      const pbq = await outcome(() => createRecords(superuser).from(ITEMS).where(condition).fetchAll());
      expect(pbq).toEqual(native);
      expect(Object.keys(pbq)).toEqual([status]);
    }
  });
});
