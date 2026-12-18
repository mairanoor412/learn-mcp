/**
 * Copies the demo company's sales data (org_id 'org_demo') into ONE other company,
 * so a signed-in user of that company sees realistic data in Claude and ChatGPT.
 *
 *   npm run db:seed -- <orgId>          (your dev branch: DATABASE_URL)
 *   npm run db:seed:step05 -- <orgId>   (the deployed step-05 branch: STEP05_DATABASE_URL)
 *
 * <orgId> is your company's ID from this step's sign-in database (D1), the same
 * value the server reads from your access token. This is an admin script you run
 * by hand: MCP tools never take a company ID as input.
 *
 * Safe to run again: if the company already has any sales data, it copies
 * nothing and says so. Everything is copied in one transaction, so a failure
 * leaves no half-copied data behind.
 *
 * Rows are matched by their natural keys (category and product names, customer
 * email, order number), so the copied rows get new IDs of their own and every
 * foreign key points inside the target company.
 */
import pg from "pg";
import { connectionVariable } from "./connection.ts";

const DEMO_ORG = "org_demo";
// Better Auth IDs are short letters/digits; this also keeps odd input out of logs.
const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Business tables first, then the flat staging table that compare_designs reads.
const TABLES = ["categories", "products", "customers", "orders", "order_items", "staging.flat_sales"] as const;

export async function seedCompany(client: pg.Client, orgId: string): Promise<Record<string, number>> {
  if (!ORG_ID.test(orgId)) throw new Error("That doesn't look like a company ID (letters, digits, _ or -).");
  if (orgId === DEMO_ORG) throw new Error("Give your own company's ID, not the demo company's.");

  await client.query("BEGIN");
  try {
    for (const table of TABLES) {
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`,
        [orgId],
      );
      if (rows[0]!.n > 0) {
        // The catch below rolls back, so nothing is copied.
        throw new Error(`Company ${orgId} already has rows in ${table}. Nothing was copied.`);
      }
    }

    const copied: Record<string, number> = {};
    const run = async (table: string, sql: string) => {
      copied[table] = (await client.query(sql, [orgId, DEMO_ORG])).rowCount ?? 0;
    };

    await run("categories", `
      INSERT INTO categories (org_id, name)
      SELECT $1, name FROM categories WHERE org_id = $2 ORDER BY category_id`);

    await run("products", `
      INSERT INTO products (org_id, category_id, name, list_price)
      SELECT $1, tc.category_id, p.name, p.list_price
      FROM products p
      JOIN categories dc ON dc.org_id = p.org_id AND dc.category_id = p.category_id
      JOIN categories tc ON tc.org_id = $1 AND tc.name = dc.name
      WHERE p.org_id = $2
      ORDER BY p.product_id`);

    await run("customers", `
      INSERT INTO customers (org_id, name, email, city)
      SELECT $1, name, email, city FROM customers WHERE org_id = $2 ORDER BY customer_id`);

    await run("orders", `
      INSERT INTO orders (org_id, order_number, customer_id, order_date)
      SELECT $1, o.order_number, tc.customer_id, o.order_date
      FROM orders o
      JOIN customers dc ON dc.org_id = o.org_id AND dc.customer_id = o.customer_id
      JOIN customers tc ON tc.org_id = $1 AND tc.email = dc.email
      WHERE o.org_id = $2
      ORDER BY o.order_id`);

    await run("order_items", `
      INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
      SELECT $1, t_o.order_id, t_p.product_id, i.quantity, i.unit_price
      FROM order_items i
      JOIN orders   d_o ON d_o.org_id = i.org_id AND d_o.order_id = i.order_id
      JOIN products d_p ON d_p.org_id = i.org_id AND d_p.product_id = i.product_id
      JOIN orders   t_o ON t_o.org_id = $1 AND t_o.order_number = d_o.order_number
      JOIN products t_p ON t_p.org_id = $1 AND t_p.name = d_p.name
      WHERE i.org_id = $2
      ORDER BY t_o.order_id, t_p.product_id`);

    await run("staging.flat_sales", `
      INSERT INTO staging.flat_sales
        (org_id, order_number, order_date, customer_name, customer_email, customer_city,
         product_name, product_category, unit_price, quantity)
      SELECT $1, order_number, order_date, customer_name, customer_email, customer_city,
             product_name, product_category, unit_price, quantity
      FROM staging.flat_sales WHERE org_id = $2 ORDER BY line_no`);

    await client.query("COMMIT");
    return copied;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const orgId = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--db");
  if (!orgId) throw new Error("Usage: npm run db:seed -- <your company's orgId>");
  const variable = connectionVariable(args);
  const url = process.env[variable];
  if (!url) throw new Error(`${variable} is not set in .dev.vars.`);

  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error("Postgres connection error:", error.message));
  await client.connect();
  try {
    const copied = await seedCompany(client, orgId);
    console.log(`Copied the demo company's data into ${orgId}:`);
    for (const [table, n] of Object.entries(copied)) console.log(`  ${table}: ${n} rows`);
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  main().catch((error: Error) => {
    console.error(`Seed failed: ${error.message}`);
    process.exitCode = 1;
  });
}
