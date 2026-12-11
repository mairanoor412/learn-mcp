import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

// Create Better Auth's tables in the test D1 database before the tests run.
// applyD1Migrations skips migrations that were already applied.
await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }).TEST_MIGRATIONS);
