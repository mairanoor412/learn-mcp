import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";

/**
 * Test helpers: a real OAuth sign-in against the Worker, then MCP calls with
 * the token. Nothing is mocked: the same Better Auth, D1 and Postgres code runs as in
 * production, inside the Workers runtime.
 */

const BASE = "http://localhost";
const REDIRECT = "http://127.0.0.1:9999/callback";

export type Session = { token: string; cookies: Map<string, string> };

// A tiny cookie jar, because the sign-in pages use a session cookie.
function cookieHeader(jar: Map<string, string>): string {
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}
function keepCookies(jar: Map<string, string>, response: Response): void {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const i = pair!.indexOf("=");
    jar.set(pair!.slice(0, i), pair!.slice(i + 1));
  }
}

async function call(jar: Map<string, string>, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await exports.default!.fetch(
    new Request(BASE + path, {
      redirect: "manual",
      ...init,
      headers: { cookie: cookieHeader(jar), origin: BASE, host: "localhost", ...(init.headers as Record<string, string>) },
    }),
  );
  keepCookies(jar, response);
  return response;
}

async function postJson(jar: Map<string, string>, path: string, body: unknown) {
  const response = await call(jar, path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as any };
}

/** The signed part of a page's query, as the sign-in page's script sends it. */
function signedQuery(pageUrl: string): string {
  const params = new URL(pageUrl, BASE).searchParams;
  const names = new Set(params.getAll("ba_param"));
  const signed = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || names.has(key)) signed.append(key, value);
  }
  return signed.toString();
}

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * Runs the whole OAuth flow an MCP client runs: register, authorize, sign up
 * (or sign in), pick a company if asked, consent, and swap the code for a token.
 */
export async function connect(
  email: string,
  options: { name?: string; signUp?: boolean; company?: string } = {},
): Promise<Session> {
  const jar = new Map<string, string>();

  // 1. Register a client (Dynamic Client Registration, the fallback path).
  const registered = await postJson(jar, "/api/auth/oauth2/register", {
    client_name: "Test client",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
  });
  expect(registered.status).toBe(201);
  const clientId = registered.data.client_id as string;

  // 2. Authorize with PKCE. Not signed in yet, so we're sent to /sign-in.
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: "openid profile email offline_access",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "test",
    resource: `${BASE}/mcp`,
  });
  const authorize = await call(jar, `/api/auth/oauth2/authorize?${query}`, { headers: { accept: "application/json" } });
  const authorizeBody = (await authorize.json()) as { url: string };
  expect(authorizeBody.url).toContain("/sign-in");

  // 3. Sign up or sign in, carrying the signed OAuth request.
  const signIn = await postJson(jar, options.signUp === false ? "/api/auth/sign-in/email" : "/api/auth/sign-up/email", {
    name: options.name ?? email.split("@")[0],
    email,
    password: "correct-horse-battery",
    oauth_query: signedQuery(authorizeBody.url),
  });
  expect(signIn.status, JSON.stringify(signIn.data)).toBe(200);
  let next = signIn.data.url as string;

  // 4. Several companies? Pick one, then continue.
  if (next.includes("/choose-company")) {
    const companies = (await (await call(jar, "/api/auth/organization/list")).json()) as { id: string; name: string }[];
    const pick = companies.find((c) => c.name === options.company) ?? companies[0]!;
    await postJson(jar, "/api/auth/organization/set-active", { organizationId: pick.id });
    next = (await postJson(jar, "/api/auth/oauth2/continue", { postLogin: true, oauth_query: signedQuery(next) })).data.url;
  }

  // 5. Consent.
  expect(next).toContain("/consent");
  const consent = await postJson(jar, "/api/auth/oauth2/consent", { accept: true, oauth_query: signedQuery(next) });
  const code = new URL(consent.data.url as string).searchParams.get("code")!;

  // 6. Code -> access token.
  const tokenResponse = await call(jar, "/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    }),
  });
  expect(tokenResponse.status).toBe(200);
  const token = ((await tokenResponse.json()) as { access_token: string }).access_token;
  return { token, cookies: jar };
}

/** Reads a claim from an access token (for tests only; the server verifies it properly). */
export function claimsOf(token: string): Record<string, unknown> {
  const part = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(part));
}

let nextId = 1;

/** One MCP request, 2026-07-28 style (protocol version and capabilities in _meta). */
export function mcpRequest(token: string | undefined, method: string, params: Record<string, unknown> = {}): Request {
  const name = (params.name ?? params.uri) as string | undefined;
  return new Request(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(name !== undefined && { "mcp-name": name }),
      ...(token !== undefined && { authorization: `Bearer ${token}` }),
      host: "localhost",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

export async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  const response = await exports.default!.fetch(mcpRequest(token, method, params));
  expect(response.status).toBe(200);
  return (await response.json()) as { result?: any; error?: { code: number; message: string } };
}

export type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, any>;
};

export async function callTool(token: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const body = await rpc(token, "tools/call", { name, arguments: args });
  if (!body.result) throw new Error(`No result: ${JSON.stringify(body)}`);
  return body.result as ToolResult;
}

/** Adds an existing user to another user's company, straight in D1 (no invite UI in this step). */
export async function addMember(memberEmail: string, companyOwnerEmail: string, role: "admin" | "member") {
  await env.DB.prepare(
    `INSERT INTO member (id, organizationId, userId, role, createdAt)
     SELECT ?, m.organizationId, (SELECT id FROM "user" WHERE email = ?), ?, ?
       FROM member m JOIN "user" u ON u.id = m.userId WHERE u.email = ? LIMIT 1`,
  )
    .bind(crypto.randomUUID(), memberEmail, role, new Date().toISOString(), companyOwnerEmail)
    .run();
}
