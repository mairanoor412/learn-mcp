import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth, type Auth } from "./auth";
import { countMemberships, identityFromAuthInfo, resolveIdentity, toAuthInfo } from "./identity";
import { chooseCompanyPage, consentPage, signInPage } from "./pages";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// for each request it calls the factory below to get a fresh McpServer.
//
// The factory receives the request's AuthInfo, which we fill in only after the
// token has been verified (see protectMcp). No identity, no server.
const mcpHandler = createMcpHandler(
  ({ authInfo }) => {
    const identity = identityFromAuthInfo(authInfo);
    if (!identity) throw new Error("MCP request reached the server without a verified identity.");
    return createServer(identity, () => mcpHandler.notify.resourcesChanged());
  },
  { route: "/mcp" },
);

// The Better Auth instance and the /mcp guard are built on first use and then
// reused. They hold configuration only (URLs, the D1 binding), never request
// data: users, sessions and tokens all live in D1.
let auth: Auth | undefined;
let protectMcp: ((request: Request) => Promise<Response>) | undefined;

function getAuth(): Auth {
  auth ??= createAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB,
    countMemberships,
  });
  return auth;
}

function getProtectedMcp(): (request: Request) => Promise<Response> {
  protectMcp ??= requireMcpAuth(
    getAuth(),
    // Runs only when the token is valid: signed by our keys, issued by us, meant
    // for THIS server's /mcp (audience) and not expired. Otherwise requireMcpAuth
    // answers 401 with a WWW-Authenticate header that points the client at our
    // protected resource metadata, which starts the sign-in.
    async (request, claims) => {
      const result = await resolveIdentity(claims);
      if (!result.ok) {
        // Valid token, but no longer a member of that company: 403, not 401,
        // because signing in again with the same choice would not help.
        return Response.json(
          { jsonrpc: "2.0", error: { code: -32003, message: `Forbidden: ${result.reason}` }, id: null },
          { status: 403 },
        );
      }
      const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      return mcpHandler.fetch(request, { authInfo: toAuthInfo(token, claims, result.identity) });
    },
    { resource: `${env.BETTER_AUTH_URL}/mcp` },
  );
  return protectMcp;
}

export default {
  async fetch(request, workerEnv, ctx): Promise<Response> {
    const url = new URL(request.url);

    // The MCP endpoint. A CORS preflight (OPTIONS) carries no token by design,
    // so it goes straight to the handler, which answers it without running tools.
    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") return mcpHandler(request, workerEnv, ctx);
      return getProtectedMcp()(request);
    }

    // Better Auth: its API (/api/auth/...) and the discovery documents clients
    // read after a 401 (/.well-known/oauth-protected-resource/mcp and
    // /.well-known/oauth-authorization-server/api/auth).
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return getAuth().handler(request);
    }

    // The pages a person sees while connecting.
    if (request.method === "GET") {
      if (url.pathname === "/sign-in") return signInPage();
      if (url.pathname === "/consent") return consentPage();
      if (url.pathname === "/choose-company") return chooseCompanyPage();
    }

    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
