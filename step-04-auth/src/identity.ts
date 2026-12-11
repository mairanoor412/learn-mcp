import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";

/** The verified access token's claims (signature, issuer, audience and expiry already checked). */
export type TokenClaims = Record<string, unknown>;

/**
 * Who is calling: the user, their company (tenant) and their role.
 *
 * Built once per request from the VERIFIED access token, plus a fresh lookup of
 * the membership in D1. Tools get it from here and never from their arguments,
 * so a model (or a prompt injection) can't ask for another user's data.
 */
export type Identity = {
  userId: string;
  orgId: string;
  role: "admin" | "member";
};

export type IdentityResult =
  | { ok: true; identity: Identity }
  | { ok: false; reason: string };

/**
 * Turns verified token claims into an Identity.
 *
 * - userId comes from `sub`, orgId from our `org_id` claim (the company chosen
 *   when the user connected). Both were signed by our auth server.
 * - The role is read from the member table on EVERY request, so removing or
 *   demoting someone takes effect on their next call, not when the token expires.
 */
export async function resolveIdentity(claims: TokenClaims): Promise<IdentityResult> {
  const userId = claims.sub;
  const orgId = claims.org_id;
  if (typeof userId !== "string" || typeof orgId !== "string") {
    return { ok: false, reason: "This token has no user or company. Disconnect and connect the server again." };
  }

  const row = await env.DB.prepare(
    "SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1",
  )
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) {
    return { ok: false, reason: "You are no longer a member of this company." };
  }

  return { ok: true, identity: { userId, orgId, role: toCompanyRole(row.role) } };
}

/**
 * Better Auth stores roles as text and allows a comma-separated list
 * (e.g. "member,admin"). "owner" or "admin" anywhere in it means admin.
 */
export function toCompanyRole(stored: string): Identity["role"] {
  const roles = stored.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

/** Packs the identity into the MCP SDK's AuthInfo, which reaches the server factory. */
export function toAuthInfo(token: string, claims: TokenClaims, identity: Identity): AuthInfo {
  return {
    token,
    clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    ...(typeof claims.exp === "number" && { expiresAt: claims.exp }),
    extra: { identity },
  };
}

/** Reads the identity back out of AuthInfo. Returns undefined if it is missing. */
export function identityFromAuthInfo(authInfo: AuthInfo | undefined): Identity | undefined {
  const value = authInfo?.extra?.identity as Identity | undefined;
  return value && typeof value.userId === "string" && typeof value.orgId === "string" ? value : undefined;
}

export type CompanyMember = { name: string; email: string; role: Identity["role"] };

/** Everyone in one company. The company always comes from the caller's identity. */
export async function listCompanyMembers(orgId: string): Promise<CompanyMember[]> {
  const { results } = await env.DB.prepare(
    `SELECT u.name AS name, u.email AS email, m.role AS role
       FROM member m JOIN "user" u ON u.id = m.userId
      WHERE m.organizationId = ?
      ORDER BY u.name
      LIMIT 100`,
  )
    .bind(orgId)
    .all<{ name: string; email: string; role: string }>();
  return results.map((r) => ({ name: r.name, email: r.email, role: toCompanyRole(r.role) }));
}

/** How many companies a user belongs to (decides whether to show the company picker). */
export async function countMemberships(userId: string): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM member WHERE userId = ?")
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}
