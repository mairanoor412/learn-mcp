/**
 * Applies the numbered SQL files in db/migrations/ to a Neon Postgres database,
 * once each and in order, and records which ones ran.
 *
 *   npm run db:migrate          (your dev branch: DATABASE_URL in .dev.vars)
 *   npm run db:migrate:step05   (the deployed step-05 branch: STEP05_DATABASE_URL)
 *
 * Point DATABASE_URL at the branch you mean: your dev branch while you try a
 * design, the step-05 branch before you deploy. Every branch that runs the
 * same files ends up with the same tables (book lesson 19.6).
 *
 * Rules it enforces:
 * - Files are named NNNN_short_name.sql and run in number order.
 * - Each file runs inside its own transaction: it applies completely or not at all.
 * - A file that already ran is skipped (it is listed in schema_migrations).
 * - A file that already ran must never be edited: if its checksum changed, the
 *   runner stops. Fix a mistake with a NEW migration instead.
 *
 * It runs in Node (Node 26 runs TypeScript directly), not in the Worker, and
 * uses the same pg driver as the Worker. It never prints the connection string.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { connectionVariable } from "./connection.ts";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "db", "migrations");
const FILE_NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

// Any fixed number works: it stops two runners from migrating the same database at once.
const LOCK_ID = 5_050_505;

export type MigrationResult = { applied: string[]; skipped: string[] };

/** The migration files, in the order they must run. */
export function listMigrationFiles(dir: string = MIGRATIONS_DIR): string[] {
  if (!existsSync(dir)) return [];
  const all = readdirSync(dir).filter((name) => name.endsWith(".sql"));
  const badName = all.find((name) => !FILE_NAME.test(name));
  if (badName) {
    throw new Error(`${badName}: migration files must be named like 0001_create_customers.sql`);
  }
  return all.sort(); // the 4-digit prefix makes text order the same as number order
}

function checksum(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}

/** Applies every migration that has not run yet on the database `client` is connected to. */
export async function runMigrations(client: pg.Client, dir: string = MIGRATIONS_DIR): Promise<MigrationResult> {
  const result: MigrationResult = { applied: [], skipped: [] };

  await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
  try {
    // The runner's own table: one row per migration file that has run.
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   text        PRIMARY KEY,
        checksum   text        NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);

    const { rows } = await client.query<{ filename: string; checksum: string }>(
      "SELECT filename, checksum FROM schema_migrations",
    );
    const alreadyRan = new Map(rows.map((row) => [row.filename, row.checksum]));

    for (const file of listMigrationFiles(dir)) {
      const sql = readFileSync(join(dir, file), "utf8");
      const sum = checksum(sql);

      const recorded = alreadyRan.get(file);
      if (recorded !== undefined) {
        if (recorded !== sum) {
          throw new Error(
            `${file} was edited after it ran on this database. Never change a migration that has run: ` +
              "undo the edit and write a new numbered migration instead.",
          );
        }
        result.skipped.push(file);
        continue;
      }

      // All or nothing: the file's changes and its record are committed together.
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)", [file, sum]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${file} failed and was rolled back: ${(error as Error).message}`);
      }
      result.applied.push(file);
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
  }
  return result;
}

async function main(): Promise<void> {
  const variable = connectionVariable(process.argv.slice(2));
  const url = process.env[variable];
  if (!url) {
    throw new Error(`${variable} is not set. Paste the Neon branch's connection string into .dev.vars as ${variable}=...`);
  }

  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error("Postgres connection error:", error.message));
  await client.connect();
  try {
    const { database } = (await client.query<{ database: string }>("SELECT current_database() AS database")).rows[0]!;
    console.log(`Migrating database "${database}" from db/migrations/`);
    const { applied, skipped } = await runMigrations(client);
    for (const file of skipped) console.log(`  skip    ${file} (already ran)`);
    for (const file of applied) console.log(`  applied ${file}`);
    console.log(
      applied.length === 0 && skipped.length === 0
        ? "No migration files yet."
        : `Done: ${applied.length} applied, ${skipped.length} already ran.`,
    );
  } finally {
    await client.end();
  }
}

// Run only when called as a script (npm run db:migrate), not when a test imports it.
if (import.meta.main) {
  main().catch((error: Error) => {
    console.error(`Migration failed: ${error.message}`);
    process.exitCode = 1;
  });
}
