-- 003: second normal form. Every non-key column depends on the whole key.
--
-- flat_sales_1nf keys a line with order_id alone, so it cannot hold a line
-- number, and the four product columns repeat the product's facts on every
-- order that contains it. The natural key of a line is
-- (org_id, order_id, line_no). Customer facts depend on the order, so they
-- move to orders_2nf; product facts still sit on the line, which is a 3NF
-- problem the next migration removes.

CREATE TABLE orders_2nf (
  org_id         text NOT NULL,
  order_id       text NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  order_date     date NOT NULL,
  status         text NOT NULL,
  PRIMARY KEY (org_id, order_id),
  CHECK (status IN ('pending', 'shipped', 'delivered', 'cancelled'))
);

INSERT INTO orders_2nf
  (org_id, order_id, customer_name, customer_email, customer_city, order_date, status)
SELECT DISTINCT ON (org_id, order_id)
  org_id, order_id, customer_name, customer_email, customer_city, order_date, status
FROM staging.flat_sales_1nf
ORDER BY org_id, order_id, order_date;

CREATE TABLE order_items_2nf (
  org_id        text NOT NULL,
  order_id      text NOT NULL,
  line_no       integer NOT NULL,
  product_name  text NOT NULL,
  category_name text NOT NULL,
  quantity      integer NOT NULL CHECK (quantity > 0),
  unit_price    numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES orders_2nf (org_id, order_id)
);

INSERT INTO order_items_2nf
  (org_id, order_id, line_no, product_name, category_name, quantity, unit_price)
SELECT
  org_id,
  order_id,
  row_number() OVER (PARTITION BY org_id, order_id ORDER BY product_name)::integer,
  product_name,
  category_name,
  quantity,
  unit_price
FROM staging.flat_sales_1nf;
