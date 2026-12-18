import type { Client } from "pg";
import { z } from "zod";

/**
 * describe_schema: the sales tables, their columns and keys, read from Postgres'
 * own catalog (so it is always true to the migrations), plus how many rows the
 * CALLER'S company has in each. The structure is the same for every company;
 * the row counts are filtered on org_id = $1 like every other query.
 */

// What each table is for, in words the model can repeat to a user.
const TABLES = {
  customers: "The shops and businesses that buy from the company: one row per customer, with one email and one city.",
  categories: "Product categories, such as Beverages or Spices.",
  products: "The products for sale, each in one category, with today's catalog price (list_price).",
  orders: "One row per order: its order number, customer and date.",
  order_items: "The lines of each order: which product, how many, and the price actually charged (unit_price, kept on purpose so old orders keep their old prices).",
  "staging.flat_sales": "The original flat spreadsheet the data came from, kept to show why it was normalized (see compare_designs). Do not use it to answer business questions.",
} as const;

export const TableInfo = z.object({
  table: z.string(),
  description: z.string(),
  rowsForYourCompany: z.number(),
  columns: z.array(z.object({ name: z.string(), type: z.string(), required: z.boolean() })),
  primaryKey: z.array(z.string()),
  uniqueKeys: z.array(z.array(z.string())),
  foreignKeys: z.array(z.object({ columns: z.array(z.string()), references: z.string(), referencedColumns: z.array(z.string()) })),
});
export type TableInfo = z.infer<typeof TableInfo>;

export async function describeSchema(db: Client, orgId: string): Promise<TableInfo[]> {
  const names = Object.keys(TABLES);

  const columns = await db.query<{ tbl: string; name: string; type: string; required: boolean }>(
    `SELECT c.oid::regclass::text AS tbl, a.attname AS name,
            format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      WHERE c.oid = ANY ($1::regclass[]) AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY c.oid::regclass::text, a.attnum`,
    [names],
  );

  // Primary (p), unique (u) and foreign (f) keys, with their columns in key order.
  // Column names are Postgres' `name` type; ::text[] makes pg return real arrays.
  const keys = await db.query<{ tbl: string; kind: "p" | "u" | "f"; cols: string[]; ref: string | null; ref_cols: string[] | null }>(
    `SELECT con.conrelid::regclass::text AS tbl, con.contype AS kind,
            ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY AS k(num, ord)
                    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.num ORDER BY k.ord)::text[] AS cols,
            nullif(con.confrelid, 0)::regclass::text AS ref,
            ARRAY(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY AS k(num, ord)
                    JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.num ORDER BY k.ord)::text[] AS ref_cols
       FROM pg_constraint con
      WHERE con.conrelid = ANY ($1::regclass[]) AND con.contype IN ('p', 'u', 'f')
      ORDER BY con.conname`,
    [names],
  );

  const counts = await db.query<Record<string, number>>(
    `SELECT (SELECT count(*) FROM customers WHERE org_id = $1)::int AS customers,
            (SELECT count(*) FROM categories WHERE org_id = $1)::int AS categories,
            (SELECT count(*) FROM products WHERE org_id = $1)::int AS products,
            (SELECT count(*) FROM orders WHERE org_id = $1)::int AS orders,
            (SELECT count(*) FROM order_items WHERE org_id = $1)::int AS order_items,
            (SELECT count(*) FROM staging.flat_sales WHERE org_id = $1)::int AS "staging.flat_sales"`,
    [orgId],
  );

  return names.map((table) => {
    const own = keys.rows.filter((k) => k.tbl === table);
    return {
      table,
      description: TABLES[table as keyof typeof TABLES],
      rowsForYourCompany: counts.rows[0]?.[table] ?? 0,
      columns: columns.rows.filter((c) => c.tbl === table).map(({ name, type, required }) => ({ name, type, required })),
      primaryKey: own.find((k) => k.kind === "p")?.cols ?? [],
      uniqueKeys: own.filter((k) => k.kind === "u").map((k) => k.cols),
      foreignKeys: own
        .filter((k) => k.kind === "f")
        .map((k) => ({ columns: k.cols, references: k.ref ?? "", referencedColumns: k.ref_cols ?? [] })),
    };
  });
}

/** The schema as short Markdown, for the tool's text and the schema://sales resource. */
export function schemaAsMarkdown(tables: TableInfo[]): string {
  const lines = ["# Sales database schema", "", "Every table has org_id, the company: it is part of every primary and foreign key, so no row can point at another company's row.", ""];
  for (const t of tables) {
    lines.push(`## ${t.table} (${t.rowsForYourCompany} rows for your company)`, t.description, "");
    lines.push(`- Columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.required ? "" : " (optional)"}`).join(", ")}`);
    lines.push(`- Primary key: (${t.primaryKey.join(", ")})`);
    for (const u of t.uniqueKeys) lines.push(`- Unique: (${u.join(", ")})`);
    for (const f of t.foreignKeys) lines.push(`- Foreign key: (${f.columns.join(", ")}) -> ${f.references} (${f.referencedColumns.join(", ")})`);
    lines.push("");
  }
  return lines.join("\n");
}
