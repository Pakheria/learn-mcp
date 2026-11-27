-- 002: first normal form. Every cell holds one value.
--
-- The flat table breaks 1NF in four columns: product_name, category_name,
-- quantity and unit_price repeat several values separated by commas
-- (order ORD-2025-0006, for example). This migration splits those cells into
-- one row per product with unnest and string_to_array. Customer and product
-- facts are still repeated on every row, so the table is still far from 3NF.

CREATE TABLE staging.flat_sales_1nf (
  flat_sales_id  integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_row_id  integer NOT NULL,
  org_id         text NOT NULL,
  order_id       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  product_name   text NOT NULL,
  category_name  text NOT NULL,
  quantity       integer NOT NULL CHECK (quantity > 0),
  unit_price     numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  status         text NOT NULL
);

INSERT INTO staging.flat_sales_1nf
  (source_row_id, org_id, order_id, order_date, customer_name, customer_email,
   customer_city, product_name, category_name, quantity, unit_price, status)
SELECT
  f.flat_sales_id,
  f.org_id,
  f.order_id,
  f.order_date,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  trim(parts.product_name),
  trim(parts.category_name),
  trim(parts.quantity)::integer,
  trim(parts.unit_price)::numeric(10, 2),
  f.status
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ', '),
  string_to_array(f.category_name, ', '),
  string_to_array(f.quantity, ', '),
  string_to_array(f.unit_price, ', ')
) AS parts(product_name, category_name, quantity, unit_price);
