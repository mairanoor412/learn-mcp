/**
 * Used ONLY by Better Auth's CLI to generate the D1 schema:
 *   npx auth generate --config auth.cli.ts --output migrations/0001_better_auth.sql
 *
 * It uses the same options as the Worker (src/auth.ts), so the tables always
 * match the plugins we enabled. No real D1 database or secret is needed to
 * generate SQL, so placeholders and an in-memory database are fine here. Never deploy this file.
 */
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./src/auth";

export const auth = betterAuth(
  buildAuthOptions({
    baseURL: "http://localhost:8787",
    secret: "cli-only-placeholder-secret-not-used-at-runtime",
    // An empty in-memory SQLite database: D1 is SQLite too, so the SQL matches.
    database: new DatabaseSync(":memory:"),
    countMemberships: async () => 0,
  }),
);
