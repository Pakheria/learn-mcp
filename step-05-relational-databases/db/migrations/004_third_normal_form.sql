-- 004: third normal form. Every fact lives once, in the table it describes.
--
-- order_items_2nf still repeats the product's name, category and catalog price
-- on every line. Those facts depend on the product, not on the line, so they
-- move to products (and category to categories). Customer identity moves to
-- customers, so an order stores only customer_id.
--
-- Deliberate exception: order_items.unit_price stays. It is the price the
-- customer actually paid, and it must not change when the catalog price does.
-- That is a copy on purpose, not a normalization mistake.

CREATE TABLE customers (
  org_id      text NOT NULL,
  customer_id text NOT NULL,
  name        text NOT NULL,
  email       text NOT NULL,
  city        text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

-- A customer with two spellings of the same city is an update anomaly the flat
-- table allowed. Keep the city from their most recent order.
INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT
  org_id,
  'CUS-' || lpad(row_number() OVER (PARTITION BY org_id ORDER BY email)::text, 3, '0'),
  name,
  email,
  city
FROM (
  SELECT DISTINCT ON (org_id, customer_email)
    org_id, customer_name AS name, customer_email AS email, customer_city AS city
  FROM orders_2nf
  ORDER BY org_id, customer_email, order_date DESC, order_id DESC
) latest;

CREATE TABLE categories (
  org_id      text NOT NULL,
  category_id text NOT NULL,
  name        text NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

INSERT INTO categories (org_id, category_id, name)
SELECT
  org_id,
  'CAT-' || lpad(row_number() OVER (PARTITION BY org_id ORDER BY category_name)::text, 3, '0'),
  category_name
FROM (
  SELECT DISTINCT org_id, category_name FROM order_items_2nf
) names;

CREATE TABLE products (
  org_id      text NOT NULL,
  product_id  text NOT NULL,
  category_id text NOT NULL,
  name        text NOT NULL,
  price       numeric(10, 2) NOT NULL CHECK (price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

-- The catalog price is the product's highest sale price; lines sold at a
-- discount keep their own lower unit_price.
INSERT INTO products (org_id, product_id, category_id, name, price)
SELECT
  p.org_id,
  'PRD-' || lpad(row_number() OVER (PARTITION BY p.org_id ORDER BY p.product_name)::text, 3, '0'),
  c.category_id,
  p.product_name,
  p.price
FROM (
  SELECT org_id, product_name, category_name, max(unit_price) AS price
  FROM order_items_2nf
  GROUP BY org_id, product_name, category_name
) p
JOIN categories c ON c.org_id = p.org_id AND c.name = p.category_name;

ALTER TABLE order_items_2nf RENAME TO order_items_stage;
ALTER TABLE orders_2nf RENAME TO orders_stage;

CREATE TABLE orders (
  org_id      text NOT NULL,
  order_id    text NOT NULL,
  customer_id text NOT NULL,
  order_date  date NOT NULL,
  status      text NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id),
  CHECK (status IN ('pending', 'shipped', 'delivered', 'cancelled'))
);

INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
SELECT o.org_id, o.order_id, c.customer_id, o.order_date, o.status
FROM orders_stage o
JOIN customers c
  ON c.org_id = o.org_id AND c.email = o.customer_email;

CREATE TABLE order_items (
  org_id     text NOT NULL,
  order_id   text NOT NULL,
  line_no    integer NOT NULL,
  product_id text NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  -- Copy on purpose: the price at the time of sale.
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

INSERT INTO order_items
  (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT s.org_id, s.order_id, s.line_no, p.product_id, s.quantity, s.unit_price
FROM order_items_stage s
JOIN products p ON p.org_id = s.org_id AND p.name = s.product_name;

DROP TABLE order_items_stage;
DROP TABLE orders_stage;

-- Every business query starts by filtering the company and a date range.
CREATE INDEX orders_org_date_idx ON orders (org_id, order_date);
