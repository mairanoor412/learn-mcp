import { env } from "cloudflare:workers";
import { Client } from "pg";

/**
 * The one way this Worker talks to Neon Postgres (the business database).
 *
 * Why a new Client for every call, and no pool kept at module level:
 * a Worker must keep nothing in memory between requests (book lesson 17.4).
 * Cloudflare may run the next request on another copy, or stop this one, so a
 * pooled connection could be dead or belong to someone else's request.
 * Opening a connection per call is the simple, safe choice for now; step 6
 * puts Hyperdrive in front, which keeps the warm connections for us.
 *
 * Why node-postgres (pg): it is the driver Neon recommends with Hyperdrive,
 * it speaks real Postgres over TCP (Workers' connect() sockets, with TLS),
 * so transactions work, and the same package runs the migrations in Node.
 *
 * Usage, always with fixed SQL and $1-style parameters, never SQL from the model:
 *   const rows = await withDb((db) => db.query("SELECT ... WHERE org_id = $1", [orgId]));
 */
export async function withDb<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.DATABASE_URL });

  // Without a listener, a connection that drops while idle emits an "error"
  // event nobody handles, which surfaces as an unhandled error and fails the
  // whole request. With it, the problem is logged and the query that was
  // running rejects normally, so the tool can return a clear, recoverable error.
  // Only the message is logged: never the connection string.
  let closing = false;
  client.on("error", (error) => {
    // Closing the socket ourselves can also raise "socket has been closed": not a problem.
    if (closing) return;
    console.error("Postgres connection error", { message: error.message });
  });

  await client.connect();
  try {
    return await work(client);
  } finally {
    // Always close, even when the work failed, so connections never pile up.
    closing = true;
    await client.end().catch((error: Error) => {
      console.error("Postgres close error", { message: error.message });
    });
  }
}
