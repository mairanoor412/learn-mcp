-- 0003_2nf.sql: second normal form (2NF).
--
-- The rule: in a table whose key has several columns, every other column must
-- depend on the WHOLE key, not on just part of it.
--
-- What breaks it in staging.sales_1nf, whose key is (order_number, product_name):
--   order_date, customer_name, customer_email, customer_city
--       depend on order_number alone: they are facts about the ORDER, so they are
--       repeated on every line of the same order.
--   product_category
--       depends on product_name alone: it is a fact about the PRODUCT, so it is
--       repeated on every line that sells that product.
--   unit_price and quantity are fine: "how many, at what price" needs BOTH the
--       order and the product. They stay on the line.
--
-- The fix: move each partial fact to a table keyed by the part it depends on.
--   orders_2nf       key (order_number)                 order facts
--   products_2nf     key (product_name)                 product facts
--   order_lines_2nf  key (order_number, product_name)   line facts
--
-- Moving the data is also a test: if one order had two different dates or
-- customers, the primary key on orders_2nf would refuse the second one and this
-- migration would fail instead of hiding the contradiction.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_number   text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_number)
);

INSERT INTO staging.orders_2nf (org_id, order_number, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT org_id, order_number, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf
ORDER BY org_id, order_number;

CREATE TABLE staging.products_2nf (
  org_id           text NOT NULL,
  product_name     text NOT NULL,
  product_category text NOT NULL,
  PRIMARY KEY (org_id, product_name)
);

INSERT INTO staging.products_2nf (org_id, product_name, product_category)
SELECT DISTINCT org_id, product_name, product_category
FROM staging.sales_1nf
ORDER BY org_id, product_name;

CREATE TABLE staging.order_lines_2nf (
  org_id       text          NOT NULL,
  order_number text          NOT NULL,
  product_name text          NOT NULL,
  unit_price   numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity     integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_number, product_name),
  FOREIGN KEY (org_id, order_number) REFERENCES staging.orders_2nf (org_id, order_number),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

INSERT INTO staging.order_lines_2nf (org_id, order_number, product_name, unit_price, quantity)
SELECT org_id, order_number, product_name, unit_price, quantity
FROM staging.sales_1nf
ORDER BY org_id, order_number, product_name;
