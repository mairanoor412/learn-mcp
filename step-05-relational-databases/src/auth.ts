import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch";

/**
 * Better Auth: the OAuth server for this MCP server.
 *
 * One Worker plays two roles:
 * - Authorization server (Better Auth, under /api/auth): signs people in,
 *   asks for their consent, and issues access tokens to Claude and ChatGPT.
 * - Resource server (/mcp): accepts a request only with a valid token.
 *
 * Users, sessions, companies, members, OAuth clients and signing keys live in
 * D1 (env.DB). D1 holds auth data only; the sales data lives in Neon Postgres.
 */

export type AuthConfig = {
  /** Public URL of this Worker, e.g. https://learn-mcp-step-05.<you>.workers.dev */
  baseURL: string;
  /** Long random string used to sign cookies and encrypt the signing keys. */
  secret: string;
  /** The D1 binding. The schema CLI passes its own database instead. */
  database: BetterAuthOptions["database"];
  /** Counts a user's companies (used to decide whether to show the picker). */
  countMemberships: (userId: string) => Promise<number>;
};

/** The roles a person can have in their company. Better Auth's "owner" counts as admin. */
export const COMPANY_ROLES = ["admin", "member"] as const;

export function buildAuthOptions(config: AuthConfig) {
  // The MCP endpoint's URL is the "resource" every token is bound to (its audience),
  // so a token issued for this server can't be replayed against another one.
  const resource = `${config.baseURL}/mcp`;

  return {
    baseURL: config.baseURL,
    secret: config.secret,
    database: config.database,
    // Only our own pages may call the auth API from a browser.
    trustedOrigins: [config.baseURL],

    // Sign in with email and password, so the bootcamp needs no Google or GitHub app.
    // (A client company can add its own identity provider later with the SSO plugin.)
    emailAndPassword: { enabled: true, minPasswordLength: 10 },

    // The MCP plugin docs: the session-to-JWT endpoint is not needed, access tokens
    // come from /oauth2/token instead.
    disabledPaths: ["/token"],

    databaseHooks: {
      session: {
        create: {
          // Runs when someone signs in (or signs up, which signs them in).
          // 1. A user with no company yet gets a personal company, as its admin.
          //    So every user belongs to a company (a tenant) from their first sign-in.
          // 2. The new session starts in the user's first company, so the OAuth
          //    flow always has a company to put in the token.
          // (We do this here rather than in a user.create hook because Better Auth
          // may run "after create" hooks only once the whole request has finished,
          // which would be too late for the session.)
          before: async (session, ctx) => {
            if (!ctx) return;
            const adapter = ctx.context.adapter;
            let membership = await adapter.findOne<{ organizationId: string }>({
              model: "member",
              where: [{ field: "userId", value: session.userId }],
            });
            if (!membership) {
              const user = await adapter.findOne<{ name: string; email: string }>({
                model: "user",
                where: [{ field: "id", value: session.userId }],
              });
              const now = new Date();
              const company = await adapter.create<Record<string, unknown>, { id: string }>({
                model: "organization",
                data: {
                  name: `${user?.name || user?.email || "My"}'s company`,
                  // Slugs must be unique, so add a random part.
                  slug: `personal-${crypto.randomUUID().slice(0, 8)}`,
                  createdAt: now,
                },
              });
              await adapter.create({
                model: "member",
                data: { organizationId: company.id, userId: session.userId, role: "admin", createdAt: now },
              });
              membership = { organizationId: company.id };
            }
            return { data: { ...session, activeOrganizationId: membership.organizationId } };
          },
        },
      },
    },

    plugins: [
      // Companies (tenants), members and roles. Users can't create extra companies
      // themselves in this step; the personal one is made by the session hook above.
      organization({
        allowUserToCreateOrganization: false,
        creatorRole: "admin",
      }),

      // Signs access tokens as JWTs. Their public keys are published at
      // /api/auth/jwks, and the private keys are stored encrypted in D1.
      // disableSettingJwtHeader: don't add a JWT to every normal session response.
      jwt({ disableSettingJwtHeader: true }),

      // The OAuth 2.1 server for MCP. It serves the discovery documents clients look
      // for after a 401, the authorize/token endpoints, and binds tokens to `resource`.
      mcp({
        resource,
        loginPage: "/sign-in", // where an unsigned-in user is sent
        consentPage: "/consent", // where the user allows (or denies) the AI app
        // Dynamic Client Registration (RFC 7591): deprecated in the 2026-07-28 spec but
        // still allowed as a fallback for older clients. CIMD (below) is preferred.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Work out "web" or "native" from the redirect URIs (e.g. a loopback
        // http://127.0.0.1 redirect means a desktop app), as the plugin docs suggest.
        clientRegistrationDefaultApplicationType: "infer",

        // After sign-in and before consent: which company is this connection for?
        // The answer is stored as the consent's reference and copied into the token.
        postLogin: {
          page: "/choose-company",
          // Ask only people who belong to more than one company.
          shouldRedirect: async ({ session, isContinuation }) => {
            if (isContinuation) {
              // They are back from the picker. Better Auth's set-active endpoint already
              // checked membership; we only check that a company was picked.
              return !activeCompanyOf(session);
            }
            return (await config.countMemberships(session.userId)) > 1;
          },
          consentReferenceId: ({ session }) => {
            const orgId = activeCompanyOf(session);
            if (!orgId) {
              throw new APIError("BAD_REQUEST", { message: "Choose a company before connecting." });
            }
            return orgId;
          },
        },

        // Put the chosen company in the access token. The MCP server reads it from
        // the VERIFIED token, never from a tool argument. The role is NOT put in the
        // token: it is looked up on every request, so a demotion counts at once.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
      }),

      // Client ID Metadata Documents: the client_id is a URL to the client's own
      // description. Claude and ChatGPT use this. The MCP 2026-07-28 profile pins the
      // draft that spec version requires.
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  } satisfies BetterAuthOptions;
}

function activeCompanyOf(session: Record<string, unknown>): string | undefined {
  const value = session.activeOrganizationId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function createAuth(config: AuthConfig) {
  return betterAuth(buildAuthOptions(config));
}

export type Auth = ReturnType<typeof createAuth>;
