-- anomalies.sql: why the flat spreadsheet table is a bad design.
--
-- NOT a migration: these are demo queries. Paste them into the Neon console's
-- SQL Editor (on your DEV branch) and run them one block at a time. Each change
-- runs inside BEGIN ... ROLLBACK, so the table is exactly the same afterwards.

-- 0. What the table holds -----------------------------------------------------
SELECT count(*) AS rows, count(DISTINCT order_number) AS orders,
       count(DISTINCT customer_name) AS customers, min(order_date) AS first, max(order_date) AS last
FROM staging.flat_sales;

-- Facts that should be stored once are repeated on every row.
SELECT customer_name, count(*) AS rows_repeating_it
FROM staging.flat_sales
GROUP BY customer_name
ORDER BY rows_repeating_it DESC;

-- 1. UPDATE ANOMALY -------------------------------------------------------------
-- A fact repeated on many rows must be changed on ALL of them, or the table
-- contradicts itself. It has already happened twice in this data:
SELECT customer_name, array_agg(DISTINCT customer_email) AS emails, array_agg(DISTINCT customer_city) AS cities
FROM staging.flat_sales
GROUP BY customer_name
HAVING count(DISTINCT customer_email) > 1 OR count(DISTINCT customer_city) > 1;

-- And here is how it happens. Lahore Grocers sends a new email address, and
-- someone fixes it on the latest order only:
BEGIN;
UPDATE staging.flat_sales
   SET customer_email = 'purchasing@lahoregrocers.pk'
 WHERE order_number = (SELECT max(order_number) FROM staging.flat_sales WHERE customer_name = 'Lahore Grocers');
-- Now which email is right? The table holds both.
SELECT customer_email, count(*) AS rows
FROM staging.flat_sales
WHERE customer_name = 'Lahore Grocers'
GROUP BY customer_email;
ROLLBACK;

-- 2. INSERT ANOMALY -------------------------------------------------------------
-- Stockroom adds a new product, Desi Ghee 1kg, before anyone has bought it.
-- A row here IS an order line, so there is nowhere to put a product on its own:
BEGIN;
INSERT INTO staging.flat_sales (org_id, product_name, product_category, unit_price, quantity)
VALUES ('org_demo', 'Desi Ghee 1kg', 'Cooking Oil', '2100.00', '0');
-- ERROR: null value in column "order_number" violates not-null constraint.
-- The only way in is a fake order ('SO-FAKE', a made-up customer, quantity 0),
-- which then shows up in every count of orders and customers.
ROLLBACK;

-- 3. DELETE ANOMALY -------------------------------------------------------------
-- Gilgit Mountain Store has one order, and it is the only saffron ever sold.
SELECT order_number, customer_name, customer_city, product_name, product_category, unit_price
FROM staging.flat_sales
WHERE customer_name = 'Gilgit Mountain Store' OR product_name = 'Saffron 1g';

-- The order is cancelled, so its line is deleted...
BEGIN;
DELETE FROM staging.flat_sales WHERE order_number = 'SO-0305';
-- ...and with it, everything we knew about that customer AND that product:
SELECT
  (SELECT count(*) FROM staging.flat_sales WHERE customer_name = 'Gilgit Mountain Store') AS gilgit_rows_left,
  (SELECT count(*) FROM staging.flat_sales WHERE product_name = 'Saffron 1g')            AS saffron_rows_left;
ROLLBACK;
