import { existsSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using cloudflare.config.ts.
// The D1 migrations are read here (in Node.js) and applied in test/setup.ts.
//
// The sales tests use a REAL Postgres database, never a mock (a mock can't catch
// a wrong SQL statement). Each test run gets a database of its own, test_run_<time>,
// on the Neon branch in TEST_DATABASE_URL (your dev branch): test/global-setup.ts
// creates it and applies every migration before the tests, and drops it after.
export default defineConfig(async () => {
  if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
  const base = process.env.TEST_DATABASE_URL;
  if (!base) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Put your Neon DEV branch's connection string in .dev.vars as TEST_DATABASE_URL=... (see .dev.vars.example).",
    );
  }
  // Read once here and shared with global-setup.ts (same Node process).
  process.env.TEST_RUN_DATABASE ??= `test_run_${Date.now()}`;
  const runUrl = new URL(base);
  runUrl.pathname = `/${process.env.TEST_RUN_DATABASE}`;

  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only values; real ones come from `cf workers secrets update` and .dev.vars.
            BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
            BETTER_AUTH_URL: "http://localhost",
            DATABASE_URL: runUrl.toString(),
          },
        },
      }),
    ],
    test: {
      globalSetup: ["./test/global-setup.ts"],
      setupFiles: ["./test/setup.ts"],
      // Each test talks to Neon over the internet, so allow a little longer than the default.
      testTimeout: 30_000,
      hookTimeout: 60_000,
    },
  };
});
