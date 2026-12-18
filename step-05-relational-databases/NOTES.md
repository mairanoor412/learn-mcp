# Step 05 notes: Relational databases and normal forms with Neon

**Live MCP URL:** https://learn-mcp-step-05.maira-mcp.workers.dev/mcp (deployed 2026-12-18)

## Where the data lives

- **D1** (`learn-mcp-step-05-auth`): sign-in data only, as in step 4.
- **Neon Postgres**: the business data. A `step-05` branch for the deployed server, and a `dev` branch to try designs on.
- **Migrations**: numbered SQL files in `db/migrations/`, applied once and in order by `npm run db:migrate` (`scripts/migrate.ts`). The runner records each file in `schema_migrations` with a checksum, runs each file in its own transaction, and refuses to continue if a file that already ran was edited.

## The starting point: a flat spreadsheet (0001)

`staging.flat_sales` holds a year of the demo company's sales exactly as a spreadsheet would: 755 rows, one per order line, for 305 orders and 13 customers. Every row repeats the customer's name, email and city and the product's name, category and price.

It suffers from all three anomalies (re-run them with `db/queries/anomalies.sql` in the Neon SQL Editor):

| Anomaly | What happens here |
| --- | --- |
| **Update** | A fact copied onto many rows must be changed on all of them. Hassan Traders shows two cities (Rawalpindi, Islamabad) and Karachi Foods two emails (`orders@` and `order@`). Changing Lahore Grocers' email on one order leaves 94 rows with the old one. |
| **Insert** | A new product, Desi Ghee 1kg, can't be added before someone buys it: `null value in column "order_number" violates not-null constraint`. The only way in is a fake order. |
| **Delete** | Cancelling order SO-0305 deletes the only row about Gilgit Mountain Store *and* the only row about Saffron 1g. |

The cause: each row mixes facts about four things (an order, a customer, a product and an order line). Normalizing gives each thing its own table.

## First normal form (0002_1nf.sql)

**Rule:** every cell holds one value, and there are no repeating groups.

**What breaks it:** four rows (SO-0301 to SO-0304) put several products in one cell, with matching lists in the other columns, for example `product_name = 'Basmati Rice 5kg, Cooking Oil 5L'`, `unit_price = '1998.00, 2862.00'`, `quantity = '4, 2'`. The columns `product_name`, `product_category`, `unit_price` and `quantity` are lists, and the prices and quantities are text, so they can't be summed.

**Fix:** `staging.sales_1nf`, one row per product per order. Each list is split at its commas and the pieces are matched by position (`unnest` over the four arrays side by side). Prices become `numeric(10,2)` and quantities `integer`. The key is `(org_id, order_number, product_name)`. 755 rows become 760.

## Second normal form (0003_2nf.sql)

**Rule:** in a table with a composite key, every other column depends on the *whole* key, not part of it.

**What breaks it:** the 1NF key is `(order_number, product_name)`, but
- `order_date`, `customer_name`, `customer_email` and `customer_city` depend on `order_number` alone (facts about the order);
- `product_category` depends on `product_name` alone (a fact about the product).
- `unit_price` and `quantity` need both parts of the key ("how many of this product, at what price, on this order"), so they stay.

**Fix:** `staging.orders_2nf` (305 rows, key `order_number`), `staging.products_2nf` (16 rows, key `product_name`) and `staging.order_lines_2nf` (760 rows, key `order_number, product_name`, with foreign keys to the other two). The move doubles as a check: if one order had two dates or two customers, the primary key on `orders_2nf` would have stopped the migration.

## Third normal form (0004_3nf.sql)

**Rule:** no column depends on another non-key column. Every fact depends on the key, the whole key and nothing but the key.

**What breaks it:**
- In `orders_2nf`, `customer_email` and `customer_city` depend on `customer_name`, not on `order_number`. The chain order → customer → city still copies a customer's city onto every one of their orders. That chain is exactly why Hassan Traders has two cities.
- In `products_2nf`, `product_category` is a bare name copied onto every product. A category is a thing of its own (it can be renamed, or exist before it has products), so it gets its own table.

**Fix:** the real tables, in the `public` schema:

| Table | Rows (demo) | Primary key | Holds |
| --- | --- | --- | --- |
| `categories` | 7 | `(org_id, category_id)` | category name, unique per company |
| `products` | 16 | `(org_id, product_id)` | name (unique per company), category, today's `list_price` |
| `customers` | 13 | `(org_id, customer_id)` | name, email (unique per company), city |
| `orders` | 305 | `(org_id, order_id)` | `order_number` (unique per company), customer, date |
| `order_items` | 760 | `(org_id, order_id, product_id)` | quantity, `unit_price` charged |

**Cleaning the dirty data (decided once, in the migration):** one customer per name, with the email and city from their most recent order. So Hassan Traders is in **Islamabad** (they moved in August) and Karachi Foods is **orders@karachifoods.pk** (`order@` was a typing slip). A product's `list_price` is the price on its most recent sale.

**Constraints:** `NOT NULL` on every column; `CHECK` that names aren't blank, emails look like emails, order numbers look like `SO-0001`, `quantity > 0`, `unit_price >= 0` and `list_price > 0`; `UNIQUE` on `(org_id, name)` for categories and products, `(org_id, email)` for customers and `(org_id, order_number)` for orders. Deleting an order deletes its lines (`ON DELETE CASCADE`); everything else refuses to delete a row that is still referenced.

## The copy we keep on purpose: `order_items.unit_price`

`products.list_price` already holds a price, so a price on every order line looks like a repeated fact, which 3NF forbids. It isn't the same fact: `list_price` is *today's* catalog price, and `unit_price` is *what this customer was charged on that day*. Five products went up 8% on 1 July. Cooking Oil 5L now lists at Rs 2,862, but 26 lines from January to June were charged Rs 2,650. Without the copy, every old invoice and every past month's revenue would change the moment the catalog changed. So the copy stays, and it never gets updated.

## The company in every key (book lesson 19.7)

Every row has `org_id`, the company from step 4's sign-in, and `org_id` is the first column of every primary and foreign key. So `orders (org_id, customer_id)` must match a customer with the **same** `org_id`: an order can't point at another company's customer, even through a buggy query. Tested on the dev branch: inserting an `org_other` order that points at an `org_demo` customer is rejected with `violates foreign key constraint "orders_org_id_customer_id_fkey"`. Every tool will also filter on the signed-in user's `org_id`, and step 6 adds row-level security.

## Checks run on the dev branch

- Revenue is identical in every design: flat (split) Rs 6,013,780.00 = 1NF = 3NF.
- `quantity = 0` is rejected by `order_items_quantity_check`.
- All four migrations applied cleanly to a brand-new, empty database, and a second run applied nothing (the throwaway database was dropped afterwards).
- The seed script copied the demo data into a test company (7 / 16 / 13 / 305 / 760 rows, same revenue), refused a second run, and the test company was then removed.

## Seeding my own company

The demo data belongs to the demo company, `org_demo`. To see it when I sign in, copy it into my company:

```
npm run db:seed -- <my orgId>
```

My `orgId` is my company's ID in this step's sign-in database (D1), after I sign in to the step 05 server. The script refuses to run twice and copies everything in one transaction.

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "has"
    products   ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        bigint category_id PK
        text name "UNIQUE per company"
    }
    products {
        text org_id PK, FK
        bigint product_id PK
        bigint category_id FK
        text name "UNIQUE per company"
        numeric list_price "today's price, > 0"
    }
    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "UNIQUE per company"
        text city
    }
    orders {
        text org_id PK, FK
        bigint order_id PK
        text order_number "UNIQUE per company"
        bigint customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        bigint order_id PK, FK
        bigint product_id PK, FK
        int quantity "> 0"
        numeric unit_price "price charged, a copy on purpose"
    }
```

## Reflection

- What I learned: I learned how to design relational databases using 1NF, 2NF and 3NF, connect Neon PostgreSQL with an MCP server, and build read-only tools for business questions.
- What was hard, and how I got past it: Setting up Neon, configuring database connections and Cloudflare secrets was challenging, but I completed it step by step with guidance and testing.
- What I will learn next on my own: Next, I want to learn more about SQL queries, database design, and building secure AI agents that can solve real business problems.
