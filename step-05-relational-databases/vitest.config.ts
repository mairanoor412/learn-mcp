import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using cloudflare.config.ts.
// The D1 migrations are read here (in Node.js) and applied in test/setup.ts.
export default defineConfig(async () => {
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
            // No test talks to Neon yet. The database tests (with instruction 4 on)
            // give each test run its own database and pass its URL in here.
            DATABASE_URL: "postgres://not-used-yet.invalid/none",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
