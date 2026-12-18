-- 0001_flat_sales.sql
--
-- The messy starting point: a year of Stockroom's demo customer's sales, exactly
-- as it arrives from a spreadsheet. One row per order line, and every row repeats
-- the customer's name, email and city and the product's name, category and price.
--
-- This table is deliberately NOT normalized. Instructions 4 and 5 use it to show
-- what goes wrong (update, insert and delete anomalies), and then to build the
-- normalized tables (1NF, 2NF, 3NF) from it. It lives in its own `staging` schema,
-- so it is never mistaken for the real tables.
--
-- The data is generated with fixed formulas (no random()), so every Neon branch
-- that runs this migration gets exactly the same rows.

CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
  -- The spreadsheet's row number: the only thing that identifies a row here.
  line_no          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The company (tenant) this spreadsheet belongs to. Every business row carries
  -- one. 'org_demo' is the demo company; instruction 5 copies its data into yours.
  org_id           text NOT NULL,
  order_number     text NOT NULL,
  order_date       date NOT NULL,
  customer_name    text NOT NULL,
  customer_email   text NOT NULL,
  customer_city    text NOT NULL,
  -- Product cells are text, as typed into the spreadsheet. Most hold one value,
  -- but a few rows hold several ("Basmati Rice 5kg, Cooking Oil 5L"), which is
  -- exactly what first normal form (1NF) forbids.
  product_name     text NOT NULL,
  product_category text NOT NULL,
  unit_price       text NOT NULL,  -- rupees (PKR), e.g. '1850.00', or '1850.00, 2650.00'
  quantity         text NOT NULL   -- e.g. '4', or '4, 2'
);

COMMENT ON TABLE staging.flat_sales IS
  'Flat spreadsheet import of a year of sales (one row per order line). Not normalized on purpose: see 0002 to 0004.';

-- ---------------------------------------------------------------------------
-- 300 orders from 2 January to 13 December 2026, each with 1 to 4 lines.
-- ---------------------------------------------------------------------------
WITH customers (cust_no, name, email, city) AS (
  VALUES
    (0,  'Karachi Foods',           'orders@karachifoods.pk',      'Karachi'),
    (1,  'Lahore Grocers',          'buying@lahoregrocers.pk',     'Lahore'),
    (2,  'Hassan Traders',          'hassan@hassantraders.pk',     'Rawalpindi'),
    (3,  'Faisalabad Fresh Mart',   'info@faisalabadfresh.pk',     'Faisalabad'),
    (4,  'Multan Corner Store',     'owner@multancorner.pk',       'Multan'),
    (5,  'Peshawar Wholesale',      'sales@peshawarwholesale.pk',  'Peshawar'),
    (6,  'Quetta Kiryana House',    'quettakiryana@gmail.com',     'Quetta'),
    (7,  'Hyderabad General Store', 'hgs.orders@gmail.com',        'Hyderabad'),
    (8,  'Sialkot Superstore',      'purchasing@sialkotsuper.pk',  'Sialkot'),
    (9,  'Gujranwala Cash & Carry', 'accounts@gujranwalacc.pk',    'Gujranwala'),
    (10, 'Sukkur Supplies',         'sukkursupplies@yahoo.com',    'Sukkur'),
    (11, 'Islamabad Daily Mart',    'orders@isbdailymart.pk',      'Islamabad')
),
products (prod_no, name, category, price) AS (
  VALUES
    (0,  'Basmati Rice 5kg',              'Grains & Flour', 1850.00),
    (1,  'Chakki Atta 10kg',              'Grains & Flour', 1450.00),
    (2,  'White Sugar 5kg',               'Grains & Flour',  780.00),
    (3,  'Cooking Oil 5L',                'Cooking Oil',    2650.00),
    (4,  'Banaspati Ghee 1kg',            'Cooking Oil',     560.00),
    (5,  'Black Tea 950g',                'Beverages',      1690.00),
    (6,  'Mango Juice 1L (12 pack)',      'Beverages',      2280.00),
    (7,  'Mineral Water 1.5L (6 pack)',   'Beverages',       540.00),
    (8,  'Red Chilli Powder 200g',        'Spices',          310.00),
    (9,  'Biryani Masala 50g (12 pack)',  'Spices',         1020.00),
    (10, 'Iodised Salt 800g',             'Spices',           75.00),
    (11, 'Laundry Powder 2kg',            'Cleaning',        890.00),
    (12, 'Dishwash Bar (6 pack)',         'Cleaning',        420.00),
    (13, 'Salted Crisps (24 pack)',       'Snacks',         1150.00),
    (14, 'Full Cream Milk 1L (12 pack)',  'Dairy',          3240.00)
),
orders AS (
  SELECT
    n,
    'SO-' || lpad(n::text, 4, '0') AS order_number,
    -- Spread evenly over the year: order 1 on 2 January, order 300 on 13 December.
    DATE '2026-01-02' + ((n - 1) * 345 / 299) AS order_date,
    -- Customers 0 to 4 come up twice as often as the rest, like real regulars.
    CASE WHEN (n * 37) % 17 >= 12 THEN (n * 37) % 17 - 12 ELSE (n * 37) % 17 END AS cust_no,
    1 + (n * 13) % 4 AS line_count
  FROM generate_series(1, 300) AS n
),
lines AS (
  SELECT
    o.*,
    k AS line,
    (o.n * 11 + k * 7) % 15 AS prod_no,   -- 7 and 15 share no factor, so no product repeats within an order
    1 + (o.n * 3 + k * 5) % 12 AS qty      -- 1 to 12 cartons
  FROM orders AS o
  CROSS JOIN LATERAL generate_series(1, o.line_count) AS k
)
INSERT INTO staging.flat_sales
  (org_id, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
SELECT
  'org_demo',
  l.order_number,
  l.order_date,
  c.name,
  -- A typing slip: some of Karachi Foods' rows say order@ instead of orders@.
  CASE WHEN c.cust_no = 0 AND l.n % 9 = 0 THEN 'order@karachifoods.pk' ELSE c.email END,
  -- Hassan Traders moved to Islamabad in August, but only the new rows say so.
  CASE WHEN c.cust_no = 2 AND l.order_date >= DATE '2026-08-01' THEN 'Islamabad' ELSE c.city END,
  p.name,
  p.category,
  -- Every third product went up 8% on 1 July: the price at the time of sale.
  to_char(
    CASE WHEN p.prod_no % 3 = 0 AND l.order_date >= DATE '2026-07-01' THEN round(p.price * 1.08) ELSE p.price END,
    'FM999990.00'),
  l.qty::text
FROM lines AS l
JOIN customers AS c USING (cust_no)
JOIN products AS p USING (prod_no)
ORDER BY l.n, l.line;

-- ---------------------------------------------------------------------------
-- The last week's orders, typed in a hurry.
-- ---------------------------------------------------------------------------
INSERT INTO staging.flat_sales
  (org_id, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
VALUES
  -- Several products in one cell (breaks 1NF): the cells must be split by position.
  ('org_demo', 'SO-0301', DATE '2026-12-14', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore',
   'Basmati Rice 5kg, Cooking Oil 5L', 'Grains & Flour, Cooking Oil', '1998.00, 2862.00', '4, 2'),
  ('org_demo', 'SO-0302', DATE '2026-12-15', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi',
   'Black Tea 950g, White Sugar 5kg, Salted Crisps (24 pack)', 'Beverages, Grains & Flour, Snacks',
   '1690.00, 780.00, 1150.00', '6, 10, 3'),
  ('org_demo', 'SO-0303', DATE '2026-12-16', 'Sukkur Supplies', 'sukkursupplies@yahoo.com', 'Sukkur',
   'Laundry Powder 2kg, Dishwash Bar (6 pack)', 'Cleaning, Cleaning', '890.00, 454.00', '5, 8'),
  ('org_demo', 'SO-0304', DATE '2026-12-17', 'Multan Corner Store', 'owner@multancorner.pk', 'Multan',
   'Red Chilli Powder 200g, Iodised Salt 800g', 'Spices, Spices', '310.00, 75.00', '12, 24'),
  -- A new customer's only order, for the only saffron ever sold: delete this row
  -- and both facts vanish (the delete anomaly).
  ('org_demo', 'SO-0305', DATE '2026-12-17', 'Gilgit Mountain Store', 'gilgitmountain@gmail.com', 'Gilgit',
   'Saffron 1g', 'Spices', '950.00', '5');
