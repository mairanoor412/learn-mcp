-- 0002_1nf.sql: first normal form (1NF).
--
-- The rule: every cell holds ONE value, and there are no repeating groups.
--
-- What breaks it in staging.flat_sales: four rows (SO-0301 to SO-0304) hold
-- several products in one cell, with their categories, prices and quantities in
-- matching lists:
--   product_name 'Basmati Rice 5kg, Cooking Oil 5L' | unit_price '1998.00, 2862.00' | quantity '4, 2'
-- You can't sum a price that is a list, or ask "who bought Cooking Oil?" without
-- searching inside text.
--
-- The fix: one row per product per order. Each list is split at its commas, and
-- the pieces are matched up by position (the 1st name goes with the 1st price and
-- the 1st quantity). Prices and quantities also get real number types now.
-- The table's key becomes the pair (order_number, product_name), with the company
-- in front of it like every key in this project.

CREATE TABLE staging.sales_1nf (
  org_id           text          NOT NULL,
  order_number     text          NOT NULL,
  order_date       date          NOT NULL,
  customer_name    text          NOT NULL,
  customer_email   text          NOT NULL,
  customer_city    text          NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  unit_price       numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity         integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_number, product_name)
);

-- unnest() with several arrays walks them side by side, so the pieces stay
-- matched by position. If one list were shorter, its missing piece would be NULL
-- and the NOT NULL constraints above would stop the migration: a bad row can't
-- slip through.
INSERT INTO staging.sales_1nf
  (org_id, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
SELECT
  f.org_id, f.order_number, f.order_date, f.customer_name, f.customer_email, f.customer_city,
  trim(x.name), trim(x.category), trim(x.price)::numeric(10,2), trim(x.qty)::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ','),
  string_to_array(f.product_category, ','),
  string_to_array(f.unit_price, ','),
  string_to_array(f.quantity, ',')
) AS x(name, category, price, qty)
ORDER BY f.line_no;
