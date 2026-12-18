import { env } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-my-company";
import { callTool, claimsOf, connect, rpc } from "./helpers";

/**
 * The step 5 tools against a REAL Postgres database: this test run's own
 * database (see global-setup.ts), with every migration applied, so the demo
 * company 'org_demo' holds the year of sample sales.
 *
 * Three signed-in users, each in their own company:
 *   - Amna: the demo data copied into her company (the seed script).
 *   - Bilal: the demo data too, plus one extra customer and order only he has.
 *   - Chen: no sales data at all.
 * If anything ever leaked between companies, the exact figures below would change.
 */

const DEMO_REVENUE = 6_013_780;
const BILAL_EXTRA = 50 * 1_000; // one order line: 50 units at Rs 1,000

let amna: string;
let bilal: string;
let chen: string;

async function withTestDb<T>(work: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: env.DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

beforeAll(async () => {
  amna = (await connect("amna@example.com", { name: "Amna" })).token;
  bilal = (await connect("bilal@example.com", { name: "Bilal" })).token;
  chen = (await connect("chen@example.com", { name: "Chen" })).token;
  const orgOf = (token: string) => claimsOf(token).org_id as string;

  await withTestDb(async (db) => {
    await seedCompany(db, orgOf(amna));
    await seedCompany(db, orgOf(bilal));
    // Something only Bilal's company has.
    const org = orgOf(bilal);
    await db.query(`INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Only In Bilal Store', 'only@bilal.example', 'Hunza')`, [org]);
    await db.query(
      `INSERT INTO orders (org_id, order_number, customer_id, order_date)
       SELECT $1, 'SO-9001', customer_id, DATE '2026-12-17' FROM customers WHERE org_id = $1 AND email = 'only@bilal.example'`,
      [org],
    );
    await db.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, 50, 1000
       FROM orders o, products p WHERE o.org_id = $1 AND o.order_number = 'SO-9001' AND p.org_id = $1 AND p.name = 'Black Tea 950g'`,
      [org],
    );
  });
});

const ask = (token: string, question: string, extra: Record<string, unknown> = {}) =>
  callTool(token, "answer_business_question", { question, ...extra });
const rowsOf = (result: Awaited<ReturnType<typeof ask>>) => result.structuredContent!.rows as Record<string, any>[];

describe("answer_business_question: the ten questions", () => {
  it("monthly_revenue: twelve months that add up to the year's revenue", async () => {
    const rows = rowsOf(await ask(amna, "monthly_revenue"));
    expect(rows).toHaveLength(12);
    expect(rows[0]!.month).toBe("2026-01");
    expect(rows.reduce((sum, r) => sum + r.revenue, 0)).toBeCloseTo(DEMO_REVENUE, 2);
    expect(rows.reduce((sum, r) => sum + r.orders, 0)).toBe(305);
  });

  it("top_products: sorted by revenue, limited, with units", async () => {
    const rows = rowsOf(await ask(amna, "top_products", { limit: 3 }));
    expect(rows).toHaveLength(3);
    expect(rows[0]!.revenue).toBeGreaterThanOrEqual(rows[1]!.revenue);
    expect(Object.keys(rows[0]!)).toEqual(["product", "category", "units", "revenue"]);
  });

  it("top_customers: Karachi Foods first", async () => {
    const rows = rowsOf(await ask(amna, "top_customers", { limit: 3 }));
    expect(rows[0]).toMatchObject({ customer: "Karachi Foods", city: "Karachi", revenue: 811_384 });
  });

  it("revenue_by_category: seven categories, same total", async () => {
    const rows = rowsOf(await ask(amna, "revenue_by_category"));
    expect(rows).toHaveLength(7);
    expect(rows.reduce((sum, r) => sum + r.revenue, 0)).toBeCloseTo(DEMO_REVENUE, 2);
  });

  it("revenue_by_city: Hassan Traders counts in Islamabad only, after cleaning", async () => {
    const rows = rowsOf(await ask(amna, "revenue_by_city"));
    expect(rows.map((r) => r.city)).not.toContain("Rawalpindi");
    expect(rows.find((r) => r.city === "Islamabad")!.customers).toBe(2); // Islamabad Daily Mart + Hassan Traders
  });

  it("average_order_value: one row, and a period narrows it", async () => {
    const [all] = rowsOf(await ask(amna, "average_order_value"));
    expect(all).toMatchObject({ orders: 305, revenue: DEMO_REVENUE });
    expect(all!.average_order_value).toBeCloseTo(DEMO_REVENUE / 305, 1);

    const [november] = rowsOf(await ask(amna, "average_order_value", { from: "2026-11-01", to: "2026-11-30" }));
    expect(november!.orders).toBeGreaterThan(0);
    expect(november!.orders).toBeLessThan(305);
  });

  it("largest_orders: biggest first, with order details", async () => {
    const rows = rowsOf(await ask(amna, "largest_orders", { limit: 5 }));
    expect(rows).toHaveLength(5);
    expect(rows[0]!.total).toBeGreaterThanOrEqual(rows[4]!.total);
    expect(rows[0]!.order_number).toMatch(/^SO-\d{4}$/);
  });

  it("slow_moving_products: saffron, sold once, comes first", async () => {
    const rows = rowsOf(await ask(amna, "slow_moving_products", { limit: 3 }));
    expect(rows[0]).toMatchObject({ product: "Saffron 1g", units: 5, last_sold: "2026-12-17" });
  });

  it("lapsed_customers: the customer who last ordered longest ago comes first", async () => {
    const rows = rowsOf(await ask(amna, "lapsed_customers", { limit: 13 }));
    expect(rows).toHaveLength(13);
    expect(rows[0]!.days_before_latest_order).toBeGreaterThanOrEqual(rows[12]!.days_before_latest_order);
  });

  it("price_changes: the five products that went up 8% in July", async () => {
    const rows = rowsOf(await ask(amna, "price_changes"));
    expect(rows).toHaveLength(5);
    expect(rows.find((r) => r.product === "Cooking Oil 5L")).toMatchObject({
      list_price: 2862,
      lowest_charged: 2650,
      highest_charged: 2862,
    });
  });

  it("returns text a model can read, and refuses a backwards period", async () => {
    const result = await ask(amna, "top_customers", { limit: 2 });
    expect(result.content[0]!.text).toContain("| customer | city | orders | revenue |");

    const backwards = await ask(amna, "monthly_revenue", { from: "2026-12-01", to: "2026-01-01" });
    expect(backwards.isError).toBe(true);
    expect(backwards.content[0]!.text).toContain("Swap them");
  });

  it("accepts only the named questions, never SQL", async () => {
    const sql = await ask(amna, "SELECT * FROM customers");
    expect(sql.isError).toBe(true);
    const extra = await callTool(amna, "answer_business_question", { question: "top_customers", org_id: "org_demo" });
    // Unknown fields are ignored: the company still comes from the token, so this is Amna's own data.
    expect(rowsOf(extra)[0]!.revenue).toBe(811_384);
  });
});

describe("tenant isolation", () => {
  it("a second company sees its own extra order, and the first company never does", async () => {
    const [bilalTotal] = rowsOf(await ask(bilal, "average_order_value"));
    expect(bilalTotal).toMatchObject({ orders: 306, revenue: DEMO_REVENUE + BILAL_EXTRA });

    const [amnaTotal] = rowsOf(await ask(amna, "average_order_value"));
    expect(amnaTotal).toMatchObject({ orders: 305, revenue: DEMO_REVENUE });

    const amnaCustomers = rowsOf(await ask(amna, "lapsed_customers", { limit: 20 })).map((r) => r.customer);
    expect(amnaCustomers).not.toContain("Only In Bilal Store");
    const bilalCustomers = rowsOf(await ask(bilal, "lapsed_customers", { limit: 20 })).map((r) => r.customer);
    expect(bilalCustomers).toContain("Only In Bilal Store");
  });

  it("a company with no data gets empty answers, never the demo company's", async () => {
    expect(rowsOf(await ask(chen, "top_customers"))).toEqual([]);
    const [total] = rowsOf(await ask(chen, "average_order_value"));
    expect(total).toMatchObject({ orders: 0, revenue: 0 });

    const schema = await callTool(chen, "describe_schema", {});
    const tables = schema.structuredContent!.tables as { table: string; rowsForYourCompany: number }[];
    expect(tables.every((t) => t.rowsForYourCompany === 0)).toBe(true);

    const compare = await callTool(chen, "compare_designs", { question: "total_revenue" });
    expect(compare.structuredContent!.differences).toEqual([]);
  });

  it("the database itself refuses a row that points at another company's row", async () => {
    const amnaOrg = claimsOf(amna).org_id as string;
    const bilalOrg = claimsOf(bilal).org_id as string;
    await withTestDb(async (db) => {
      const { rows } = await db.query(`SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1`, [bilalOrg]);
      await expect(
        db.query(`INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'SO-9999', $2, DATE '2026-12-18')`, [
          amnaOrg,
          rows[0].customer_id,
        ]),
      ).rejects.toThrow(/foreign key/);
    });
  });
});

describe("describe_schema", () => {
  it("lists the tables with their keys and the caller's row counts", async () => {
    const result = await callTool(amna, "describe_schema", {});
    expect(result.isError).toBeFalsy();
    const tables = result.structuredContent!.tables as any[];
    const byName = Object.fromEntries(tables.map((t) => [t.table, t]));

    expect(Object.keys(byName)).toEqual(["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"]);
    expect(byName.orders.primaryKey).toEqual(["org_id", "order_id"]);
    expect(byName.orders.uniqueKeys).toContainEqual(["org_id", "order_number"]);
    expect(byName.orders.foreignKeys).toContainEqual({
      columns: ["org_id", "customer_id"],
      references: "customers",
      referencedColumns: ["org_id", "customer_id"],
    });
    expect(byName.order_items.primaryKey).toEqual(["org_id", "order_id", "product_id"]);
    expect(byName.orders.rowsForYourCompany).toBe(305);
    expect(byName.order_items.rowsForYourCompany).toBe(760);
    expect(result.content[0]!.text).toContain("## orders (305 rows for your company)");
  });
});

describe("compare_designs", () => {
  it("customer_count: 15 records in the flat table for 13 customers", async () => {
    const result = await callTool(amna, "compare_designs", { question: "customer_count" });
    expect(result.structuredContent!.flat.rows[0]).toMatchObject({ customer_names: 13, customer_emails: 14, customer_records: 15 });
    expect(result.structuredContent!.normalized.rows[0]).toMatchObject({ customers: 13 });
  });

  it("total_revenue: the flat table misses the multi-product cells", async () => {
    const result = await callTool(amna, "compare_designs", { question: "total_revenue" });
    const { flat, normalized, differences } = result.structuredContent!;
    expect(normalized.rows[0].revenue).toBe(DEMO_REVENUE);
    expect(flat.rows[0].rows_with_several_values).toBe(4);
    expect(flat.rows[0].revenue).toBeLessThan(DEMO_REVENUE);
    expect(differences[0]).toContain("SO-0301, SO-0302, SO-0303, SO-0304");
  });

  it("revenue_by_customer: names the customers split by the update anomaly", async () => {
    const result = await callTool(amna, "compare_designs", { question: "revenue_by_customer" });
    const differences = (result.structuredContent!.differences as string[]).join("\n");
    expect(differences).toContain("Hassan Traders is split over 2 records");
    expect(differences).toContain("Karachi Foods is split over 2 records");
    expect(result.content[0]!.text).toContain("Update anomaly");
  });

  it("revenue_by_product: combined cells are not products", async () => {
    const result = await callTool(amna, "compare_designs", { question: "revenue_by_product" });
    const differences = (result.structuredContent!.differences as string[]).join("\n");
    expect(differences).toContain('"Basmati Rice 5kg, Cooking Oil 5L" as if it were one product');
  });
});

describe("the sales resource and prompt", () => {
  it("serves schema://sales with the caller's row counts", async () => {
    const listed = await rpc(amna, "resources/list");
    expect((listed.result.resources as { uri: string }[]).map((r) => r.uri)).toContain("schema://sales");

    const read = await rpc(chen, "resources/read", { uri: "schema://sales" });
    expect(read.result.contents[0].text).toContain("## orders (0 rows for your company)");
  });

  it("builds a sales_summary prompt that points at answer_business_question", async () => {
    const all = await rpc(amna, "prompts/get", { name: "sales_summary", arguments: {} });
    expect(all.result.messages[0].content.text).toContain("answer_business_question");

    const month = await rpc(amna, "prompts/get", { name: "sales_summary", arguments: { month: " 2026-02 " } });
    expect(month.result.messages[0].content.text).toContain('to "2026-02-28"');

    const bad = await rpc(amna, "prompts/get", { name: "sales_summary", arguments: { month: "February" } });
    expect(bad.error).toBeDefined();
  });
});
