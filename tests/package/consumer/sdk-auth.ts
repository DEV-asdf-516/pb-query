// REQ-004: SDK sign-in and refresh against the published declarations and the installed SDK, without casts or type arguments.
import PocketBase, { type AuthMethodsList, type OAuth2AuthConfig, type RecordOptions } from "pocketbase";
import { collection, f, table } from "pb-query";
import { createAuth, createRecords, type ReadOf, type SdkClient } from "pb-query/sdk";

const USERS = collection("users", "auth", {
  id: f.text({ required: true }),
  email: f.email({ required: true }),
  name: f.text(),
  note: f.text({ hidden: true }),
});
const POSTS = collection("posts", "base", { id: f.text({ required: true }) });
const STATS = collection("stats", "view", { id: f.text({ required: true }) });

/** The sign-in call site: provider options and the URL callback are the SDK's. */
export async function signIn(pb: PocketBase, provider: string, open: (url: string) => void): Promise<{ name: string; isNew: boolean }> {
  const { record, token, meta } = await createAuth(pb).authWithOAuth2(USERS, { provider, scopes: ["email"], createData: { name: "Ann" }, urlCallback: (url) => open(url) });
  const text: string = token;
  void text;
  return { name: record.name, isNew: meta?.isNew === true };
}

type RefreshOptions = Pick<RecordOptions, "expand" | "headers" | "requestKey">;

/**
 * The refresh call site. Options that may carry fields, such as all of RecordOptions, can cut the record, and a wider object
 * passes for a Pick, so it sends a copy of the defined ones of these only.
 */
export async function refresh(pb: PocketBase, options: RefreshOptions = {}): Promise<ReadOf<typeof USERS>> {
  const sent: RefreshOptions = {};
  if (options.expand !== undefined) sent.expand = options.expand;
  if (options.headers !== undefined) sent.headers = options.headers;
  if (options.requestKey !== undefined) sent.requestKey = options.requestKey;
  const { record } = await createAuth(pb).authRefresh(USERS, sent);
  const email: string | undefined = record.email;
  void email;
  return record;
}

/** Options typed as RecordOptions pass for those of refresh, which leaves their fields out. */
export async function refreshWide(pb: PocketBase, options: RecordOptions): Promise<string> {
  return (await refresh(pb, options)).name.toUpperCase();
}

/** A refresh whose options may carry fields: the record may lack any field. */
export async function refreshAny(pb: PocketBase, options: RecordOptions): Promise<string | undefined> {
  const { record } = await createAuth(pb).authRefresh(USERS, options);
  return record?.name;
}

export async function otherForms(pb: PocketBase, config: OAuth2AuthConfig): Promise<AuthMethodsList> {
  const auth = createAuth(pb);
  await auth.authWithOAuth2(USERS, { ...config, requestKey: null });
  await auth.authWithOAuth2(USERS, "google", "code", "verifier", "https://example.test/redirect");
  await auth.authWithOAuth2(USERS, "google", "code", "verifier", "https://example.test/redirect", { name: "Ann" }, { a: 1 }, { expand: "group" });
  await auth.authWithOAuth2Code(USERS, "google", "code", "verifier", "https://example.test/redirect", {}, { a: 1 }, { q: 2 });
  await auth.authRefresh(USERS, { a: 1 }, { q: 2 });
  const other: PocketBase = await auth.impersonate(USERS, "id", 60);
  return createAuth(other).listAuthMethods(USERS);
}

/** A client double needs only the methods that are called; a CRUD double needs none of them. */
export async function doubles(crud: SdkClient): Promise<string> {
  createRecords(crud);
  const double = { collection: () => ({ authRefresh: async () => ({ token: "t", record: { id: "u" } }) }) };
  return (await createAuth(double).authRefresh(USERS)).record.id;
}

export function refused(pb: PocketBase, query: { q: number } | undefined): void {
  const auth = createAuth(pb);
  // @ts-expect-error: a base collection
  void auth.authRefresh(POSTS);
  // @ts-expect-error: a view collection
  void auth.authWithOAuth2(STATS, { provider: "google" });
  // @ts-expect-error: an SQL table
  void auth.authRefresh(table("users", { id: f.text() }));
  // @ts-expect-error: provider is required
  void auth.authWithOAuth2(USERS, { scopes: ["email"] });
  // @ts-expect-error: without a query the SDK reads the body as options
  void auth.authRefresh(USERS, { a: 1 }, query);
  // @ts-expect-error: a hidden field can be missing
  void auth.authRefresh(USERS).then(({ record }) => record.note.length);
  const wide: RecordOptions = { fields: "token", expand: "team" };
  // @ts-expect-error: options typed as RecordOptions may carry fields, which cut the record
  void auth.authRefresh(USERS, wide).then(({ record }) => record.name.toUpperCase());
}
