import type { Client } from "pg";
import { z } from "zod";
import { ResultRow } from "./sales";

/**
 * compare_designs: asks the SAME question of the old flat spreadsheet
 * (staging.flat_sales) and of the normalized tables, side by side, and explains
 * the differences. It is a teaching tool: it shows a user (and the model) what
 * the update, insert and delete anomalies do to real answers.
 *
 * The flat-table queries are written the way someone would naturally query a
 * spreadsheet: group by the text in the cells, and only add up cells that hold
 * a single number. That is exactly where the flat design goes wrong.
 * Both sides are filtered on the caller's company (org_id = $1).
 */

export const CompareQuestion = z.enum(["customer_count", "total_revenue", "revenue_by_customer", "revenue_by_product"]);
export type CompareQuestion = z.infer<typeof CompareQuestion>;

export const DesignResult = z.object({ columns: z.array(z.string()), rows: z.array(ResultRow) });
export type DesignResult = z.infer<typeof DesignResult>;

export type Comparison = {
  question: CompareQuestion;
  title: string;
  flat: DesignResult;
  normalized: DesignResult;
  differences: string[];
  anomalies: string[];
};

// A cell the flat table can add up: one plain number, not a list like '1850.00, 2650.00'.
const SINGLE = "(unit_price ~ '^[0-9]+(\\.[0-9]+)?$' AND quantity ~ '^[0-9]+$')";
// CASE (not FILTER) so the cast only ever runs on cells that hold one number.
const FLAT_REVENUE = `coalesce(sum(CASE WHEN ${SINGLE} THEN unit_price::numeric * quantity::int END), 0)::float8`;

const rupees = (n: number) => `Rs ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function rows(db: Client, sql: string, orgId: string): Promise<DesignResult> {
  const result = await db.query<ResultRow>(sql, [orgId]);
  return { columns: result.fields.map((f) => f.name), rows: result.rows };
}

export async function compareDesigns(db: Client, orgId: string, question: CompareQuestion): Promise<Comparison> {
  switch (question) {
    case "customer_count": {
      const flat = await rows(db, `
        SELECT count(DISTINCT customer_name)::int AS customer_names,
               count(DISTINCT customer_email)::int AS customer_emails,
               count(DISTINCT (customer_name, customer_email, customer_city))::int AS customer_records
        FROM staging.flat_sales WHERE org_id = $1`, orgId);
      const normalized = await rows(db, `SELECT count(*)::int AS customers FROM customers WHERE org_id = $1`, orgId);
      const f = flat.rows[0]!;
      const n = Number(normalized.rows[0]!.customers);
      const differences: string[] = [];
      if (f.customer_records !== n) {
        differences.push(
          `The flat table holds ${f.customer_records} different customer records (name + email + city) for ${f.customer_names} customer names, so "how many customers?" depends on which column you count. The normalized customers table has exactly ${n}.`,
        );
      }
      if (f.customer_emails !== f.customer_names) {
        differences.push(`Counting by email gives ${f.customer_emails}, not ${f.customer_names}: some customer has more than one email in the flat table.`);
      }
      return {
        question, title: "How many customers?", flat, normalized, differences,
        anomalies: [
          "Update anomaly: a customer's email and city are copied onto every order line, so a change typed on some rows but not others creates a second 'customer'.",
        ],
      };
    }

    case "total_revenue": {
      const flat = await rows(db, `
        SELECT count(*)::int AS rows,
               count(*) FILTER (WHERE NOT ${SINGLE})::int AS rows_with_several_values,
               ${FLAT_REVENUE} AS revenue
        FROM staging.flat_sales WHERE org_id = $1`, orgId);
      const normalized = await rows(db, `
        SELECT count(*)::int AS order_items, coalesce(sum(quantity * unit_price), 0)::float8 AS revenue
        FROM order_items WHERE org_id = $1`, orgId);
      const skipped = await db.query<{ order_number: string }>(
        `SELECT order_number FROM staging.flat_sales WHERE org_id = $1 AND NOT ${SINGLE} ORDER BY order_number`, [orgId]);
      const gap = Number(normalized.rows[0]!.revenue) - Number(flat.rows[0]!.revenue);
      const differences = gap === 0 ? [] : [
        `The flat table's total is ${rupees(gap)} lower, because ${skipped.rowCount} rows (${skipped.rows.map((r) => r.order_number).join(", ")}) hold several products, prices and quantities in one cell, which can't be multiplied or added up.`,
      ];
      return {
        question, title: "Total revenue", flat, normalized, differences,
        anomalies: ["First normal form: a cell holding a list ('1850.00, 2650.00') is text, not a number, so totals silently miss it."],
      };
    }

    case "revenue_by_customer": {
      const flat = await rows(db, `
        SELECT customer_name AS customer, customer_email AS email, customer_city AS city,
               count(DISTINCT order_number)::int AS orders, ${FLAT_REVENUE} AS revenue
        FROM staging.flat_sales WHERE org_id = $1
        GROUP BY 1, 2, 3 ORDER BY customer, email, city`, orgId);
      const normalized = await rows(db, `
        SELECT cu.name AS customer, cu.email, cu.city,
               count(DISTINCT o.order_id)::int AS orders,
               coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS revenue
        FROM customers cu
        LEFT JOIN orders o      ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
        LEFT JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
        WHERE cu.org_id = $1
        GROUP BY cu.customer_id, cu.name, cu.email, cu.city ORDER BY customer`, orgId);

      const differences: string[] = [];
      const byName = new Map<string, ResultRow[]>();
      for (const row of flat.rows) byName.set(String(row.customer), [...(byName.get(String(row.customer)) ?? []), row]);
      for (const [name, records] of byName) {
        if (records.length < 2) continue;
        const clean = normalized.rows.find((r) => r.customer === name);
        const variants = records.map((r) => `${r.email}, ${r.city} (${r.orders} orders)`).join("; ");
        differences.push(
          `${name} is split over ${records.length} records in the flat table: ${variants}. The normalized table has one: ${clean?.email}, ${clean?.city}.`,
        );
      }
      for (const clean of normalized.rows) {
        const flatTotal = (byName.get(String(clean.customer)) ?? []).reduce((sum, r) => sum + Number(r.revenue), 0);
        const gap = Number(clean.revenue) - flatTotal;
        if (Math.abs(gap) >= 0.005) {
          differences.push(`${clean.customer}: the flat table misses ${rupees(gap)} that sits in cells holding several products.`);
        }
      }
      return {
        question, title: "Revenue by customer", flat, normalized, differences,
        anomalies: [
          "Update anomaly: the customer's email and city are repeated on every row, so a move or a typo splits one customer into several.",
          "First normal form: rows with several products in one cell can't be added up.",
        ],
      };
    }

    case "revenue_by_product": {
      const flat = await rows(db, `
        SELECT product_name AS product, product_category AS category, ${FLAT_REVENUE} AS revenue,
               count(*) FILTER (WHERE NOT ${SINGLE})::int AS rows_with_several_values
        FROM staging.flat_sales WHERE org_id = $1
        GROUP BY 1, 2 ORDER BY product`, orgId);
      const normalized = await rows(db, `
        SELECT p.name AS product, c.name AS category, coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS revenue
        FROM products p
        JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
        LEFT JOIN order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
        WHERE p.org_id = $1
        GROUP BY p.product_id, p.name, c.name ORDER BY product`, orgId);

      const real = new Set(normalized.rows.map((r) => String(r.product)));
      const differences: string[] = [];
      for (const row of flat.rows) {
        if (!real.has(String(row.product))) {
          differences.push(`The flat table lists "${row.product}" as if it were one product: it is several products typed into one cell, and its revenue can't be computed.`);
        }
      }
      for (const clean of normalized.rows) {
        const flatRow = flat.rows.find((r) => r.product === clean.product);
        const gap = Number(clean.revenue) - Number(flatRow?.revenue ?? 0);
        if (Math.abs(gap) >= 0.005) {
          differences.push(`${clean.product}: ${rupees(gap)} of its sales are hidden in those combined cells in the flat table.`);
        }
      }
      return {
        question, title: "Revenue by product", flat, normalized, differences,
        anomalies: [
          "First normal form: one cell per value. 'Basmati Rice 5kg, Cooking Oil 5L' is not a product.",
          "Delete anomaly: in the flat table a product exists only while some order line mentions it; the normalized products table keeps it either way.",
        ],
      };
    }
  }
}
