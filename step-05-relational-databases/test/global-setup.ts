import pg from "pg";
import { runMigrations } from "../scripts/migrate";

/**
 * Runs in Node, once per test run, before any test and after the last one.
 * It gives the run a Postgres database of its own, so tests never touch the
 * data you work with, and two runs never see each other's rows.
 */
function connect(database?: string): pg.Client {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  if (database) url.pathname = `/${database}`;
  const client = new pg.Client({ connectionString: url.toString() });
  client.on("error", (error) => console.error("Postgres connection error:", error.message));
  return client;
}

export async function setup(): Promise<() => Promise<void>> {
  const name = process.env.TEST_RUN_DATABASE!;
  // The name is ours (test_run_<digits>), never user input, so it is safe in SQL.
  if (!/^test_run_\d+$/.test(name)) throw new Error(`Unexpected test database name: ${name}`);

  const admin = connect();
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const db = connect(name);
  await db.connect();
  await runMigrations(db);
  await db.end();

  return async function teardown() {
    const admin = connect();
    await admin.connect();
    // WITH (FORCE) closes any connection a test left open.
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  };
}
