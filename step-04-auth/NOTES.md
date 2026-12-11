# Step 04 notes

**Live MCP URL:** https://learn-mcp-step-04.maira-mcp.workers.dev/mcp

The step 03 notes server, now behind sign-in. Every user belongs to a company (a tenant) with a role, and each user sees only their own notes.

## What I built

- **Better Auth as the OAuth server, inside the same Worker** (`src/auth.ts`). D1 database `learn-mcp-step-04-auth` (binding `DB`) holds the auth data only: users, sessions, companies, members, OAuth clients, consents, tokens and the signing keys. Notes stay in Workers KV (`learn-mcp-step-04-notes`, binding `NOTES`).
- **Plugins:** `mcp()` from `@better-auth/mcp` (the OAuth 2.1 server, with the protected resource metadata), `cimd()` from `@better-auth/cimd` (Client ID Metadata Documents, MCP 2026-07-28 profile), `jwt()` (signs access tokens; public keys at `/api/auth/jwks`) and `organization()` (companies, members, roles). Dynamic Client Registration is on only as the fallback the spec still allows.
- **Sign-in pages** (`src/pages.ts`): `/sign-in` (email and password, or create an account), `/choose-company` (shown only to someone in more than one company) and `/consent` (Allow or Deny the AI app).
- **A personal company on first sign-in**, with the new user as its `admin`. Every new sign-in session starts in the user's first company.
- **`/mcp` is protected** (`src/index.ts`) with `requireMcpAuth`: no token or a bad token gets `401` with a `WWW-Authenticate` header pointing to `/.well-known/oauth-protected-resource/mcp`, which starts the sign-in in Claude and ChatGPT.
- **Identity in tools** (`src/identity.ts`): user ID from the token's `sub`, company from the token's `org_id` claim (the company chosen when connecting, signed by our server), and the role looked up in D1's `member` table on **every** request. Someone removed from the company gets `403` on their next call, even with a token that has not expired yet.
- **Per-user notes:** every KV key is `org:<orgId>:user:<userId>:note:<noteId>`, and `list_notes` lists only that prefix. The `note://` resources use the same owner. No tool takes a user or company ID as input.
- **New admin-only tool `list_company_members`:** a member gets a clear `403 Forbidden` error.

## How a connection works (the OAuth flow)

1. Claude or ChatGPT calls `/mcp` without a token and gets `401` plus the resource metadata URL.
2. It reads `/.well-known/oauth-protected-resource/mcp`, which names our auth server (`/api/auth`), then `/.well-known/oauth-authorization-server/api/auth` for the endpoints.
3. It identifies itself: with a **Client ID Metadata Document** (its `client_id` is a URL our server fetches), or, for older clients, with **Dynamic Client Registration** (`/api/auth/oauth2/register`).
4. The browser opens `/api/auth/oauth2/authorize` (with PKCE). Not signed in, so it goes to `/sign-in`, then `/choose-company` if needed, then `/consent`.
5. The app swaps the code for an access token (a JWT bound to `https://learn-mcp-step-04.maira-mcp.workers.dev/mcp`) and sends it with every request.

**Which registration Claude and ChatGPT used:** both used **Client ID Metadata Documents (CIMD)**, the way the 2026-07-28 spec prefers. Checked in D1:

```powershell
npx wrangler d1 execute learn-mcp-step-04-auth --remote --command "SELECT clientId, name FROM oauthClient"
```

| clientId | name |
| --- | --- |
| `https://claude.ai/oauth/mcp-oauth-client-metadata` | Claude |
| `https://chatgpt.com/oauth/client.json` | ChatGPT |

Each `clientId` is a URL to the client's own description, which our server fetched (through `src/cimd-fetch.ts`). Neither used the Dynamic Client Registration fallback.

## Security review

- **Token validation:** `requireMcpAuth` checks the JWT signature against our own keys, the issuer (`/api/auth`), the audience (this server's `/mcp`, so a token for another server is refused) and the expiry. Opaque tokens are refused.
- **Who and which company:** taken only from the verified token; the role is re-read from D1 on each request.
- **Redirect URIs:** must match exactly what the client registered (or what its CIMD document lists). PKCE (`S256`) is required.
- **CIMD fetcher** (`src/cimd-fetch.ts`): HTTPS only, refuses redirects (301, 302, 303, 307, 308) and lets `304 Not Modified` through for cache revalidation. Workers' `fetch()` can't reach private networks. Tested for each status.
- **Secrets:** `BETTER_AUTH_SECRET` is set with `wrangler secret put` and kept in `.dev.vars` locally (git-ignored). Only `.dev.vars.example` is committed. The private signing keys are stored encrypted in D1.
- **CORS and pages:** only our own origin is trusted by Better Auth; the sign-in pages can't be framed by other sites (`frame-ancestors 'none'`) and are not cached.
- **Known limits for this step:** no email verification and no password reset (a real client would add them), and no invite flow yet (the tests add a member directly in D1).

## Tests

`npm test` (Vitest in the Workers runtime): 30 tests, all passing, run in a cloud environment because `workerd` can't run on my laptop's CPU. They run the real OAuth flow (register, authorize, sign up, choose company, consent, token) and then check:

- `401` with discovery info without a token or with a fake token, and the two metadata documents;
- one user can't read, list, read as a resource, or delete another user's note;
- the KV key format `org:<orgId>:user:<userId>:note:<noteId>`;
- an admin can call `list_company_members`, a member gets `403 Forbidden`, a promotion counts at once, and a removed member gets `403` on the next call;
- the CIMD fetcher refuses each redirect and lets `304` through;
- all the step 02 and 03 notes, resources and prompt tests, now signed in.

## Tested in

- **Claude (claude.ai):** added as a custom connector. Claude detected OAuth by itself and chose "Claude's OAuth client (CIMD)". Connect opened my `/sign-in` page; I created an account (`Maira`), allowed access on `/consent`, and was connected. `claude.png` shows `create_note` and then `list_notes` returning **only my one new note**: the notes I made with the step 02 and 03 servers don't appear, because they are a different server and this user's prefix is new. Tip: with the step 03 connector also on, Claude first picked it (same tool names), so I turned it off for this chat.
- **ChatGPT** (custom MCP server plugin, Authentication: OAuth): signed in with the same account and allowed access. `chatgpt.png` shows `list_notes` returning the same single note I created from Claude (same user, same company, so the same notes), and `get_note` reading it in full. Here too ChatGPT first used my older step 03 plugin until I picked "stockroom step 4" for the chat.
- **Company and role:** `list_company_members` returned one member, me, as `admin` of my personal company.

## Project defence

Recording (4 min 18 s): https://drive.google.com/file/d/1z35vGr8i53DPYOU8cli9PYcFjRVf79qi/view?usp=sharing

## Reflection

- What I learned: I learned how to implement authentication and tenant isolation in an MCP server. I also learned how to verify user identity, check company membership and roles, and protect user data.
- What was hard and how I got past it: Understanding how authentication, user identity, and company membership work together was challenging at first. I understood the flow by exploring the code files and testing the server with Claude and ChatGPT.
- What I will learn next on my own: I want to learn how to connect MCP servers with real business systems and build secure AI-powered solutions for businesses.
