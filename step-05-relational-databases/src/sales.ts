import type { Client } from "pg";
import { z } from "zod";

/**
 * The ten business questions behind answer_business_question.
 *
 * The model picks a question by NAME; it never sends SQL. Each name maps to one
 * fixed query written and reviewed here, and every query takes the same four
 * parameters, passed separately from the SQL text (so nothing can be injected):
 *
 *   $1  the caller's company (org_id), always from the verified identity
 *   $2  the first day to include, or NULL for "from the beginning"
 *   $3  the last day to include, or NULL for "up to today"
 *   $4  the most rows to return
 *
 * Every query filters on org_id = $1, so a company only ever sees its own rows.
 * Money is in Pakistani rupees (PKR). Amounts are cast to float8 so they arrive
 * as plain numbers, not strings.
 */

export const BusinessQuestion = z.enum([
  "monthly_revenue",
  "top_products",
  "top_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "largest_orders",
  "slow_moving_products",
  "lapsed_customers",
  "price_changes",
]);
export type BusinessQuestion = z.infer<typeof BusinessQuestion>;

/** One cell of a result row: text, a number, or nothing. */
export const Cell = z.union([z.string(), z.number(), z.null()]);
export const ResultRow = z.record(z.string(), Cell);
export type ResultRow = z.infer<typeof ResultRow>;

// The same two date conditions, used by every query on orders `o`.
const IN_PERIOD = "($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date <= $3::date)";

// Joins every query on order lines needs. Each join matches org_id too, so a
// line can only ever meet rows of its own company.
const LINES = `
  FROM order_items i
  JOIN orders o     ON o.org_id = i.org_id AND o.order_id = i.order_id
  JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
  JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
  JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
  WHERE i.org_id = $1 AND ${IN_PERIOD}`;

type QuestionDefinition = {
  title: string;
  /** One line for the model: what the question answers. */
  answers: string;
  /** Questions whose rows are periods or groups ignore `limit` and use this many at most. */
  fixedLimit?: number;
  sql: string;
};

export const QUESTIONS: Record<BusinessQuestion, QuestionDefinition> = {
  monthly_revenue: {
    title: "Revenue by month",
    answers: "orders and revenue for each month, oldest first",
    fixedLimit: 60,
    sql: `
      SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
             count(DISTINCT o.order_id)::int AS orders,
             sum(i.quantity * i.unit_price)::float8 AS revenue
      ${LINES}
      GROUP BY 1 ORDER BY 1 LIMIT $4`,
  },
  top_products: {
    title: "Top products by revenue",
    answers: "the products that brought in the most money, with units sold",
    sql: `
      SELECT p.name AS product, c.name AS category,
             sum(i.quantity)::int AS units,
             sum(i.quantity * i.unit_price)::float8 AS revenue
      ${LINES}
      GROUP BY p.name, c.name ORDER BY revenue DESC, product LIMIT $4`,
  },
  top_customers: {
    title: "Top customers by revenue",
    answers: "the customers who spent the most, with their city and number of orders",
    sql: `
      SELECT cu.name AS customer, cu.city,
             count(DISTINCT o.order_id)::int AS orders,
             sum(i.quantity * i.unit_price)::float8 AS revenue
      ${LINES}
      GROUP BY cu.customer_id, cu.name, cu.city ORDER BY revenue DESC, customer LIMIT $4`,
  },
  revenue_by_category: {
    title: "Revenue by product category",
    answers: "units and revenue for each product category",
    fixedLimit: 60,
    sql: `
      SELECT c.name AS category,
             sum(i.quantity)::int AS units,
             sum(i.quantity * i.unit_price)::float8 AS revenue
      ${LINES}
      GROUP BY c.name ORDER BY revenue DESC, category LIMIT $4`,
  },
  revenue_by_city: {
    title: "Revenue by customer city",
    answers: "customers, orders and revenue for each city the customers are in",
    fixedLimit: 60,
    sql: `
      SELECT cu.city,
             count(DISTINCT cu.customer_id)::int AS customers,
             count(DISTINCT o.order_id)::int AS orders,
             sum(i.quantity * i.unit_price)::float8 AS revenue
      ${LINES}
      GROUP BY cu.city ORDER BY revenue DESC, city LIMIT $4`,
  },
  average_order_value: {
    title: "Average order value",
    answers: "the number of orders, total revenue and the average order's value (one row)",
    fixedLimit: 1,
    sql: `
      SELECT count(*)::int AS orders,
             coalesce(sum(t.total), 0)::float8 AS revenue,
             coalesce(round(avg(t.total), 2), 0)::float8 AS average_order_value
      FROM (
        SELECT o.order_id, sum(i.quantity * i.unit_price) AS total
        ${LINES}
        GROUP BY o.order_id
      ) AS t
      LIMIT $4`,
  },
  largest_orders: {
    title: "Largest orders",
    answers: "the biggest single orders by value, with date, customer and number of lines",
    sql: `
      SELECT o.order_number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, cu.name AS customer,
             count(*)::int AS lines,
             sum(i.quantity * i.unit_price)::float8 AS total
      ${LINES}
      GROUP BY o.order_id, o.order_number, o.order_date, cu.name
      ORDER BY total DESC, o.order_number LIMIT $4`,
  },
  slow_moving_products: {
    title: "Slow-moving products",
    answers: "the products that sold the fewest units, including ones that never sold, with the last sale date",
    sql: `
      SELECT p.name AS product, c.name AS category,
             coalesce(sum(s.quantity), 0)::int AS units,
             to_char(max(s.order_date), 'YYYY-MM-DD') AS last_sold
      FROM products p
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      LEFT JOIN (
        SELECT i.product_id, i.quantity, o.order_date
        FROM order_items i
        JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
        WHERE i.org_id = $1 AND ${IN_PERIOD}
      ) AS s ON s.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.product_id, p.name, c.name
      ORDER BY units, product LIMIT $4`,
  },
  lapsed_customers: {
    title: "Customers who stopped ordering",
    answers: "customers ordered by how long ago they last ordered (longest first), counted in days before the company's latest order",
    sql: `
      SELECT cu.name AS customer, cu.city,
             count(o.order_id)::int AS orders,
             to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order,
             ((SELECT max(order_date) FROM orders WHERE org_id = $1) - max(o.order_date))::int AS days_before_latest_order
      FROM customers cu
      LEFT JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id AND ${IN_PERIOD}
      WHERE cu.org_id = $1
      GROUP BY cu.customer_id, cu.name, cu.city
      ORDER BY max(o.order_date) NULLS FIRST, customer LIMIT $4`,
  },
  price_changes: {
    title: "Products sold at more than one price",
    answers: "products whose price changed: today's list price next to the lowest and highest prices actually charged",
    sql: `
      SELECT p.name AS product, p.list_price::float8 AS list_price,
             min(i.unit_price)::float8 AS lowest_charged,
             max(i.unit_price)::float8 AS highest_charged,
             count(DISTINCT i.unit_price)::int AS prices_charged
      ${LINES}
      GROUP BY p.product_id, p.name, p.list_price
      HAVING count(DISTINCT i.unit_price) > 1
      ORDER BY product LIMIT $4`,
  },
};

export type Period = { from?: string; to?: string };

export type Answer = {
  question: BusinessQuestion;
  title: string;
  period: { from: string | null; to: string | null };
  columns: string[];
  rows: ResultRow[];
};

/** Runs one named question for one company. `orgId` must come from the verified identity. */
export async function answerQuestion(
  db: Client,
  orgId: string,
  question: BusinessQuestion,
  period: Period,
  limit: number,
): Promise<Answer> {
  const definition = QUESTIONS[question];
  const result = await db.query<ResultRow>(definition.sql, [
    orgId,
    period.from ?? null,
    period.to ?? null,
    definition.fixedLimit ?? limit,
  ]);
  return {
    question,
    title: definition.title,
    period: { from: period.from ?? null, to: period.to ?? null },
    columns: result.fields.map((f) => f.name),
    rows: result.rows,
  };
}

/** A small Markdown table, so the text result is readable on its own. */
export function markdownTable(columns: string[], rows: ResultRow[]): string {
  if (rows.length === 0) return "(no rows)";
  const format = (v: unknown) =>
    typeof v === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : v === null ? "" : String(v);
  return [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${columns.map((c) => format(row[c])).join(" | ")} |`),
  ].join("\n");
}
