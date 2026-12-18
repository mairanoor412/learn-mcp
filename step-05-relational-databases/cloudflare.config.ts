import { bindings, defineConfig } from "cf/config";

/**
 * Step 05's Worker, in a typed config (converted from step 04's wrangler.jsonc
 * with `cf migrate`). Its public URL:
 *   https://learn-mcp-step-05.<your-subdomain>.workers.dev/mcp
 *
 * D1 migrations: cf reads the `migrations/` folder next to this file by
 * default, which is where the Better Auth migration already lives, so the
 * old `migrations_dir` setting needs nothing here.
 */
export default defineConfig({
	worker: {
		name: "learn-mcp-step-05",
		// The day this step was created, in UTC (the test runtime supports up to 2026-12-17). No nodejs_compat flag: Node.js compatibility
		// is on by default for dates from 2026-08-04.
		compatibilityDate: "2026-12-17",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
		env: {
			// This Worker's public URL. Better Auth uses it as the token issuer, and
			// BETTER_AUTH_URL + "/mcp" is the resource every token is bound to.
			// For `npm run dev`, .dev.vars overrides it with http://localhost:8787.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-05.maira-mcp.workers.dev"),
			// Secrets: declared here so they are typed, but their values are never in
			// this file. Deployed values are set with `npx cf workers secrets update <NAME>`
			// (run by you, in your own terminal); local values come from .dev.vars.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The Neon connection string for this step's business database (sales data).
			DATABASE_URL: bindings.secret(),
			// Auth data only: users, sessions, companies, members, OAuth clients, signing keys.
			// No `id` yet on purpose: step 05 gets its own database (learn-mcp-step-05-auth),
			// and its ID goes here once it is created, so nothing can touch step 04's.
			DB: bindings.d1({
				name: "learn-mcp-step-05-auth",
			}),
			// The KV notes from step 4. TEMPORARY: still step 04's namespace. Instruction 6
			// replaces the notes tools with sales data and removes this binding, before
			// this step is ever deployed.
			NOTES: bindings.kv({
				id: "a4774b3ed2b745e0938122714dd387d6",
			}),
		},
	},
});
