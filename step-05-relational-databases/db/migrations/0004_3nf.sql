-- 0004_3nf.sql: third normal form (3NF), and the real sales tables.
--
-- The rule: no column may depend on another NON-key column. Every fact depends on
-- "the key, the whole key, and nothing but the key".
--
-- What breaks it in the 2NF tables:
--   staging.orders_2nf: customer_email and customer_city depend on customer_name,
--       not on order_number (the key). order_number -> customer_name -> city is a
--       chain, so a customer's city is still copied onto every one of their orders.
--       That chain is why Hassan Traders shows two cities and Karachi Foods two emails.
--   staging.products_2nf: product_category is a bare name copied onto every product.
--       A category is a thing of its own (it gets renamed, it can exist with no
--       products yet), so it gets its own table and products point at it.
--
-- The fix, in the public schema: customers, categories, products, orders, order_items.
--
-- Multi-tenancy (book lesson 19.7): every table has org_id, the company from
-- step 4, and org_id is the FIRST column of every primary key and every foreign
-- key. An order's (org_id, customer_id) must match a customer row with the SAME
-- org_id, so no row can ever point at another company's row, even if a query has
-- a bug. Every tool will also filter on the signed-in user's org_id; step 6 adds
-- row-level security on top.
--
-- Cleaning the dirty data, on purpose and in one place:
--   - One customer per name. Their email and city come from their MOST RECENT
--     order: Hassan Traders is now in Islamabad (they moved in August), and Karachi
--     Foods' address is orders@karachifoods.pk (order@ was a typing slip).
--   - A product's list_price (today's catalog price) is the price on its most
--     recent sale.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

CREATE TABLE categories (
  org_id      text   NOT NULL,
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (length(trim(name)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)                    -- no two categories with one name in a company
);

CREATE TABLE products (
  org_id      text          NOT NULL,
  product_id  bigint        GENERATED ALWAYS AS IDENTITY,
  category_id bigint        NOT NULL,
  name        text          NOT NULL CHECK (length(trim(name)) > 0),
  list_price  numeric(10,2) NOT NULL CHECK (list_price > 0),  -- today's catalog price, in PKR
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE customers (
  org_id      text   NOT NULL,
  customer_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (length(trim(name)) > 0),
  email       text   NOT NULL CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  city        text   NOT NULL CHECK (length(trim(city)) > 0),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)                   -- one customer record per email address in a company
);

CREATE TABLE orders (
  org_id       text   NOT NULL,
  order_id     bigint GENERATED ALWAYS AS IDENTITY,
  order_number text   NOT NULL CHECK (order_number ~ '^SO-[0-9]{4,}$'),
  customer_id  bigint NOT NULL,
  order_date   date   NOT NULL CHECK (order_date >= DATE '2000-01-01'),
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_number),           -- the number printed on the invoice
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     text          NOT NULL,
  order_id   bigint        NOT NULL,
  product_id bigint        NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity > 0),
  -- A COPY ON PURPOSE. products.list_price already holds a price, so storing a
  -- price here repeats a fact, which 3NF would normally forbid. But it is a
  -- DIFFERENT fact: the price this customer was charged on this day. When five
  -- products went up 8% on 1 July, January's invoices must not change. Without
  -- this copy, every old order's total would jump the moment the catalog changed.
  unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),   -- a product appears once per order
  -- A line can't outlive its order, so deleting an order deletes its lines.
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Indexes for the joins and filters the tools will run (Postgres indexes primary
-- keys and UNIQUE columns by itself, but not foreign keys).
CREATE INDEX products_category_idx ON products (org_id, category_id);
CREATE INDEX orders_customer_idx   ON orders (org_id, customer_id);
CREATE INDEX orders_date_idx       ON orders (org_id, order_date);
CREATE INDEX order_items_product_idx ON order_items (org_id, product_id);

-- ---------------------------------------------------------------------------
-- Move the data from the 2NF tables
-- ---------------------------------------------------------------------------

INSERT INTO categories (org_id, name)
SELECT DISTINCT org_id, product_category
FROM staging.products_2nf
ORDER BY org_id, product_category;

INSERT INTO products (org_id, category_id, name, list_price)
SELECT p.org_id, c.category_id, p.product_name, latest.unit_price
FROM staging.products_2nf AS p
JOIN categories AS c ON c.org_id = p.org_id AND c.name = p.product_category
CROSS JOIN LATERAL (
  SELECT l.unit_price
  FROM staging.order_lines_2nf AS l
  JOIN staging.orders_2nf AS o USING (org_id, order_number)
  WHERE l.org_id = p.org_id AND l.product_name = p.product_name
  ORDER BY o.order_date DESC, o.order_number DESC
  LIMIT 1
) AS latest
ORDER BY p.org_id, p.product_name;

-- DISTINCT ON keeps the first row per customer: with this ORDER BY, their latest order.
INSERT INTO customers (org_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_name) org_id, customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY org_id, customer_name, order_date DESC, order_number DESC;

INSERT INTO orders (org_id, order_number, customer_id, order_date)
SELECT o.org_id, o.order_number, c.customer_id, o.order_date
FROM staging.orders_2nf AS o
JOIN customers AS c ON c.org_id = o.org_id AND c.name = o.customer_name
ORDER BY o.org_id, o.order_number;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT l.org_id, o.order_id, p.product_id, l.quantity, l.unit_price
FROM staging.order_lines_2nf AS l
JOIN orders   AS o ON o.org_id = l.org_id AND o.order_number = l.order_number
JOIN products AS p ON p.org_id = l.org_id AND p.name = l.product_name
ORDER BY l.org_id, o.order_id, p.product_id;
