import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/** Fixed test credentials; the provider exists only while its suite runs. */
export const OIDC_CLIENT = { clientId: "pb-query-test-client", clientSecret: "pb-query-test-client-secret" } as const;

export interface OidcUser {
  sub: string;
  email: string;
  name: string;
}

async function formOf(request: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of request) body += String(chunk);
  return new URLSearchParams(body);
}

/** An OpenID Connect provider on 127.0.0.1 that signs `user` in at once: authorization code flow with PKCE, no pages. */
export async function startOidcProvider(user: OidcUser) {
  const codes = new Map<string, { redirectURL: string; challenge: string | null }>();
  const accessTokens = new Set<string>();
  let denied = false;

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const json = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname === "/authorize") {
      const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
      redirect.searchParams.set("state", url.searchParams.get("state") ?? "");
      if (denied || url.searchParams.get("client_id") !== OIDC_CLIENT.clientId) {
        redirect.searchParams.set("error", "access_denied");
      } else {
        const code = randomUUID();
        codes.set(code, { redirectURL: url.searchParams.get("redirect_uri") ?? "", challenge: url.searchParams.get("code_challenge") });
        redirect.searchParams.set("code", code);
      }
      response.writeHead(302, { location: redirect.href }).end();
      return;
    }
    if (url.pathname === "/token") {
      const form = await formOf(request);
      const basic = Buffer.from((request.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString();
      const isClient =
        basic === `${OIDC_CLIENT.clientId}:${OIDC_CLIENT.clientSecret}` ||
        (form.get("client_id") === OIDC_CLIENT.clientId && form.get("client_secret") === OIDC_CLIENT.clientSecret);
      const code = form.get("code") ?? "";
      const issued = codes.get(code);
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (!isClient || issued === undefined || issued.redirectURL !== form.get("redirect_uri") || (issued.challenge !== null && issued.challenge !== challenge)) {
        json(400, { error: "invalid_grant" });
        return;
      }
      codes.delete(code);
      const accessToken = randomUUID();
      accessTokens.add(accessToken);
      json(200, { access_token: accessToken, token_type: "Bearer", expires_in: 300 });
      return;
    }
    if (url.pathname === "/userinfo" && accessTokens.has((request.headers.authorization ?? "").replace(/^Bearer /, ""))) {
      json(200, { ...user, email_verified: true });
      return;
    }
    json(404, { error: "not_found" });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    /** The provider entry of a collection's oauth2 options. */
    provider: { name: "oidc", displayName: "Test OIDC", ...OIDC_CLIENT, authURL: `${url}/authorize`, tokenURL: `${url}/token`, userInfoURL: `${url}/userinfo`, pkce: true },
    /** Whether the provider answers every sign-in with access_denied. */
    deny: (value: boolean) => void (denied = value),
    /** A code of a sign-in that redirects to redirectURL, without PKCE. */
    async issueCode(redirectURL: string): Promise<string> {
      const query = new URLSearchParams({ client_id: OIDC_CLIENT.clientId, redirect_uri: redirectURL, state: "test" });
      const response = await fetch(`${url}/authorize?${query}`, { redirect: "manual" });
      return new URL(response.headers.get("location") ?? "").searchParams.get("code") ?? "";
    },
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
