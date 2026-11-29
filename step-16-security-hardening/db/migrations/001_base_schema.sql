-- 001: the step 07 final sales schema, consolidated for one step schema.
-- The migration runner creates the step schema and sets search_path before it
-- runs this file, so every object here is unqualified and lands in that schema.

-- from 001_flat_sales.sql
-- 001: the messy spreadsheet Stockroom's customers sent us.
-- Staging means "land it as it arrived". Nothing here is normalized yet.
CREATE TABLE flat_sales (
  flat_sales_id  integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id         text NOT NULL,
  order_id       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  -- These four columns are text on purpose: some cells hold several values,
  -- which is exactly the 1NF violation the next migration fixes.
  product_name   text NOT NULL,
  category_name  text NOT NULL,
  quantity       text NOT NULL,
  unit_price     text NOT NULL,
  status         text NOT NULL
);

INSERT INTO flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city,
   product_name, category_name, quantity, unit_price, status)
VALUES
  ('org_demo', 'ORD-2025-0001', DATE '2025-01-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Karachi Chai Blend 500g', 'Beverages', '2', '4.27', 'delivered'),
  ('org_demo', 'ORD-2025-0001', DATE '2025-01-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Roasted Peanuts 500g', 'Snacks', '9', '3.10', 'delivered'),
  ('org_demo', 'ORD-2025-0001', DATE '2025-01-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Cheddar Block 200g', 'Dairy', '5', '4.95', 'delivered'),
  ('org_demo', 'ORD-2025-0002', DATE '2025-01-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Pistachio Mix 250g', 'Snacks', '5', '8.60', 'delivered'),
  ('org_demo', 'ORD-2025-0002', DATE '2025-01-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Whole Wheat Bread', 'Bakery', '12', '2.60', 'delivered'),
  ('org_demo', 'ORD-2025-0002', DATE '2025-01-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Herbal Soap 3-pack', 'Personal Care', '8', '4.30', 'delivered'),
  ('org_demo', 'ORD-2025-0003', DATE '2025-01-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Dish Soap 750ml', 'Household', '8', '3.90', 'pending'),
  ('org_demo', 'ORD-2025-0003', DATE '2025-01-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Shampoo 400ml', 'Personal Care', '4', '6.50', 'pending'),
  ('org_demo', 'ORD-2025-0003', DATE '2025-01-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Salted Chips 6-pack', 'Snacks', '11', '5.40', 'pending'),
  ('org_demo', 'ORD-2025-0004', DATE '2025-01-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Green Tea 100-pack', 'Beverages', '11', '3.75', 'delivered'),
  ('org_demo', 'ORD-2025-0004', DATE '2025-01-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Date and Oat Bars 6-pack', 'Snacks', '7', '7.20', 'delivered'),
  ('org_demo', 'ORD-2025-0004', DATE '2025-01-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Plain Yogurt 500g', 'Dairy', '3', '2.10', 'delivered'),
  ('org_demo', 'ORD-2025-0005', DATE '2025-02-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Full Cream Milk 1L', 'Dairy', '3', '1.85', 'shipped'),
  ('org_demo', 'ORD-2025-0005', DATE '2025-02-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Butter Croissants 4-pack', 'Bakery', '10', '4.10', 'shipped'),
  ('org_demo', 'ORD-2025-0005', DATE '2025-02-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Toothpaste 150g', 'Personal Care', '6', '2.95', 'shipped'),
  ('org_demo', 'ORD-2025-0006', DATE '2025-02-09', 'Islamabad Mini Mart', 'hello@isbminimart.example', 'Islamabad', 'Laundry Powder 2kg, Karachi Chai Blend 500g, Roasted Peanuts 500g', 'Household, Beverages, Snacks', '6, 2, 9', '9.80, 4.50, 2.79', 'delivered'),
  ('org_demo', 'ORD-2025-0007', DATE '2025-02-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Mango Juice 1L', 'Beverages', '9', '2.20', 'delivered'),
  ('org_demo', 'ORD-2025-0007', DATE '2025-02-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Pistachio Mix 250g', 'Snacks', '5', '7.74', 'delivered'),
  ('org_demo', 'ORD-2025-0007', DATE '2025-02-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Whole Wheat Bread', 'Bakery', '12', '2.60', 'delivered'),
  ('org_demo', 'ORD-2025-0008', DATE '2025-02-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan', 'Butter 250g', 'Dairy', '12', '3.06', 'cancelled'),
  ('org_demo', 'ORD-2025-0008', DATE '2025-02-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan', 'Dish Soap 750ml', 'Household', '8', '3.90', 'cancelled'),
  ('org_demo', 'ORD-2025-0008', DATE '2025-02-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan', 'Shampoo 400ml', 'Personal Care', '4', '6.50', 'cancelled'),
  ('org_demo', 'ORD-2025-0009', DATE '2025-03-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Paper Towels 6-roll', 'Household', '4', '7.40', 'delivered'),
  ('org_demo', 'ORD-2025-0009', DATE '2025-03-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Green Tea 100-pack', 'Beverages', '11', '3.75', 'delivered'),
  ('org_demo', 'ORD-2025-0009', DATE '2025-03-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Date and Oat Bars 6-pack', 'Snacks', '7', '7.20', 'delivered'),
  ('org_demo', 'ORD-2025-0010', DATE '2025-03-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Mineral Water 12-pack', 'Beverages', '7', '6.00', 'delivered'),
  ('org_demo', 'ORD-2025-0010', DATE '2025-03-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Full Cream Milk 1L', 'Dairy', '3', '1.85', 'delivered'),
  ('org_demo', 'ORD-2025-0010', DATE '2025-03-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Butter Croissants 4-pack', 'Bakery', '10', '3.89', 'delivered'),
  ('org_demo', 'ORD-2025-0011', DATE '2025-03-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Cheddar Block 200g', 'Dairy', '10', '4.95', 'pending'),
  ('org_demo', 'ORD-2025-0011', DATE '2025-03-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Laundry Powder 2kg', 'Household', '6', '9.31', 'pending'),
  ('org_demo', 'ORD-2025-0011', DATE '2025-03-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Karachi Chai Blend 500g', 'Beverages', '2', '4.50', 'pending'),
  ('org_demo', 'ORD-2025-0012', DATE '2025-03-24', 'Blue Area Supplies', 'bluearea@example.com', 'Islamabad', 'Herbal Soap 3-pack, Mango Juice 1L, Pistachio Mix 250g', 'Personal Care, Beverages, Snacks', '2, 9, 5', '4.09, 2.20, 8.60', 'delivered'),
  ('org_demo', 'ORD-2025-0013', DATE '2025-04-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Salted Chips 6-pack', 'Snacks', '5', '5.40', 'shipped'),
  ('org_demo', 'ORD-2025-0013', DATE '2025-04-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Butter 250g', 'Dairy', '12', '3.40', 'shipped'),
  ('org_demo', 'ORD-2025-0013', DATE '2025-04-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Dish Soap 750ml', 'Household', '8', '3.51', 'shipped'),
  ('org_demo', 'ORD-2025-0014', DATE '2025-04-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Plain Yogurt 500g', 'Dairy', '8', '2.10', 'delivered'),
  ('org_demo', 'ORD-2025-0014', DATE '2025-04-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Paper Towels 6-roll', 'Household', '4', '6.66', 'delivered'),
  ('org_demo', 'ORD-2025-0014', DATE '2025-04-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Green Tea 100-pack', 'Beverages', '11', '3.75', 'delivered'),
  ('org_demo', 'ORD-2025-0015', DATE '2025-04-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Toothpaste 150g', 'Personal Care', '11', '2.66', 'delivered'),
  ('org_demo', 'ORD-2025-0015', DATE '2025-04-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Mineral Water 12-pack', 'Beverages', '7', '6.00', 'delivered'),
  ('org_demo', 'ORD-2025-0015', DATE '2025-04-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Full Cream Milk 1L', 'Dairy', '3', '1.85', 'delivered'),
  ('org_demo', 'ORD-2025-0016', DATE '2025-04-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Roasted Peanuts 500g', 'Snacks', '3', '3.10', 'cancelled'),
  ('org_demo', 'ORD-2025-0016', DATE '2025-04-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Cheddar Block 200g', 'Dairy', '10', '4.95', 'cancelled'),
  ('org_demo', 'ORD-2025-0016', DATE '2025-04-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Laundry Powder 2kg', 'Household', '6', '9.80', 'cancelled'),
  ('org_demo', 'ORD-2025-0017', DATE '2025-05-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Whole Wheat Bread', 'Bakery', '6', '2.60', 'delivered'),
  ('org_demo', 'ORD-2025-0017', DATE '2025-05-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Herbal Soap 3-pack', 'Personal Care', '2', '4.30', 'delivered'),
  ('org_demo', 'ORD-2025-0017', DATE '2025-05-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Mango Juice 1L', 'Beverages', '9', '2.20', 'delivered'),
  ('org_demo', 'ORD-2025-0018', DATE '2025-05-09', 'Islamabad Mini Mart', 'hello@isbminimart.example', 'Islamabad', 'Shampoo 400ml, Salted Chips 6-pack, Butter 250g', 'Personal Care, Snacks, Dairy', '9, 5, 12', '6.50, 5.40, 3.40', 'delivered'),
  ('org_demo', 'ORD-2025-0019', DATE '2025-05-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Date and Oat Bars 6-pack', 'Snacks', '12', '7.20', 'pending'),
  ('org_demo', 'ORD-2025-0019', DATE '2025-05-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Plain Yogurt 500g', 'Dairy', '8', '2.10', 'pending'),
  ('org_demo', 'ORD-2025-0019', DATE '2025-05-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Paper Towels 6-roll', 'Household', '4', '7.40', 'pending'),
  ('org_demo', 'ORD-2025-0020', DATE '2025-05-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan City', 'Butter Croissants 4-pack', 'Bakery', '4', '4.10', 'delivered'),
  ('org_demo', 'ORD-2025-0020', DATE '2025-05-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan City', 'Toothpaste 150g', 'Personal Care', '11', '2.95', 'delivered'),
  ('org_demo', 'ORD-2025-0020', DATE '2025-05-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan City', 'Mineral Water 12-pack', 'Beverages', '7', '5.40', 'delivered'),
  ('org_demo', 'ORD-2025-0021', DATE '2025-06-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Karachi Chai Blend 500g', 'Beverages', '7', '4.50', 'shipped'),
  ('org_demo', 'ORD-2025-0021', DATE '2025-06-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Roasted Peanuts 500g', 'Snacks', '3', '2.79', 'shipped'),
  ('org_demo', 'ORD-2025-0021', DATE '2025-06-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Cheddar Block 200g', 'Dairy', '10', '4.70', 'shipped'),
  ('org_demo', 'ORD-2025-0022', DATE '2025-06-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Pistachio Mix 250g', 'Snacks', '10', '7.74', 'delivered'),
  ('org_demo', 'ORD-2025-0022', DATE '2025-06-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Whole Wheat Bread', 'Bakery', '6', '2.47', 'delivered'),
  ('org_demo', 'ORD-2025-0022', DATE '2025-06-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Herbal Soap 3-pack', 'Personal Care', '2', '4.30', 'delivered'),
  ('org_demo', 'ORD-2025-0023', DATE '2025-06-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Dish Soap 750ml', 'Household', '2', '3.70', 'delivered'),
  ('org_demo', 'ORD-2025-0023', DATE '2025-06-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Shampoo 400ml', 'Personal Care', '9', '6.50', 'delivered'),
  ('org_demo', 'ORD-2025-0023', DATE '2025-06-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Salted Chips 6-pack', 'Snacks', '5', '5.40', 'delivered'),
  ('org_demo', 'ORD-2025-0024', DATE '2025-06-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Green Tea 100-pack, Date and Oat Bars 6-pack, Plain Yogurt 500g', 'Beverages, Snacks, Dairy', '5, 12, 8', '3.75, 7.20, 2.10', 'cancelled'),
  ('org_demo', 'ORD-2025-0025', DATE '2025-07-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Full Cream Milk 1L', 'Dairy', '8', '1.85', 'delivered'),
  ('org_demo', 'ORD-2025-0025', DATE '2025-07-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Butter Croissants 4-pack', 'Bakery', '4', '4.10', 'delivered'),
  ('org_demo', 'ORD-2025-0025', DATE '2025-07-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Toothpaste 150g', 'Personal Care', '11', '2.95', 'delivered'),
  ('org_demo', 'ORD-2025-0026', DATE '2025-07-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Laundry Powder 2kg', 'Household', '11', '9.80', 'delivered'),
  ('org_demo', 'ORD-2025-0026', DATE '2025-07-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Karachi Chai Blend 500g', 'Beverages', '7', '4.50', 'delivered'),
  ('org_demo', 'ORD-2025-0026', DATE '2025-07-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Roasted Peanuts 500g', 'Snacks', '3', '3.10', 'delivered'),
  ('org_demo', 'ORD-2025-0027', DATE '2025-07-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Mango Juice 1L', 'Beverages', '3', '2.20', 'pending'),
  ('org_demo', 'ORD-2025-0027', DATE '2025-07-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Pistachio Mix 250g', 'Snacks', '10', '8.60', 'pending'),
  ('org_demo', 'ORD-2025-0027', DATE '2025-07-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Whole Wheat Bread', 'Bakery', '6', '2.34', 'pending'),
  ('org_demo', 'ORD-2025-0028', DATE '2025-07-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Butter 250g', 'Dairy', '6', '3.40', 'delivered'),
  ('org_demo', 'ORD-2025-0028', DATE '2025-07-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Dish Soap 750ml', 'Household', '2', '3.51', 'delivered'),
  ('org_demo', 'ORD-2025-0028', DATE '2025-07-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Shampoo 400ml', 'Personal Care', '9', '6.50', 'delivered'),
  ('org_demo', 'ORD-2025-0029', DATE '2025-08-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Paper Towels 6-roll', 'Household', '9', '6.66', 'shipped'),
  ('org_demo', 'ORD-2025-0029', DATE '2025-08-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Green Tea 100-pack', 'Beverages', '5', '3.75', 'shipped'),
  ('org_demo', 'ORD-2025-0029', DATE '2025-08-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Date and Oat Bars 6-pack', 'Snacks', '12', '7.20', 'shipped'),
  ('org_demo', 'ORD-2025-0030', DATE '2025-08-09', 'Islamabad Mini Mart', 'hello@isbminimart.example', 'Islamabad', 'Mineral Water 12-pack, Full Cream Milk 1L, Butter Croissants 4-pack', 'Beverages, Dairy, Bakery', '12, 8, 4', '6.00, 1.85, 4.10', 'delivered'),
  ('org_demo', 'ORD-2025-0031', DATE '2025-08-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Cheddar Block 200g', 'Dairy', '4', '4.95', 'delivered'),
  ('org_demo', 'ORD-2025-0031', DATE '2025-08-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Laundry Powder 2kg', 'Household', '11', '9.80', 'delivered'),
  ('org_demo', 'ORD-2025-0031', DATE '2025-08-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Karachi Chai Blend 500g', 'Beverages', '7', '4.50', 'delivered'),
  ('org_demo', 'ORD-2025-0032', DATE '2025-08-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan', 'Herbal Soap 3-pack', 'Personal Care', '7', '4.30', 'cancelled'),
  ('org_demo', 'ORD-2025-0032', DATE '2025-08-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan', 'Mango Juice 1L', 'Beverages', '3', '2.20', 'cancelled'),
  ('org_demo', 'ORD-2025-0032', DATE '2025-08-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan', 'Pistachio Mix 250g', 'Snacks', '10', '8.17', 'cancelled'),
  ('org_demo', 'ORD-2025-0033', DATE '2025-09-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Salted Chips 6-pack', 'Snacks', '10', '5.40', 'delivered'),
  ('org_demo', 'ORD-2025-0033', DATE '2025-09-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Butter 250g', 'Dairy', '6', '3.23', 'delivered'),
  ('org_demo', 'ORD-2025-0033', DATE '2025-09-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Dish Soap 750ml', 'Household', '2', '3.90', 'delivered'),
  ('org_demo', 'ORD-2025-0034', DATE '2025-09-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Plain Yogurt 500g', 'Dairy', '2', '2.00', 'delivered'),
  ('org_demo', 'ORD-2025-0034', DATE '2025-09-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Paper Towels 6-roll', 'Household', '9', '7.40', 'delivered'),
  ('org_demo', 'ORD-2025-0034', DATE '2025-09-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Green Tea 100-pack', 'Beverages', '5', '3.38', 'delivered'),
  ('org_demo', 'ORD-2025-0035', DATE '2025-09-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Toothpaste 150g', 'Personal Care', '5', '2.95', 'pending'),
  ('org_demo', 'ORD-2025-0035', DATE '2025-09-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Mineral Water 12-pack', 'Beverages', '12', '5.40', 'pending'),
  ('org_demo', 'ORD-2025-0035', DATE '2025-09-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Full Cream Milk 1L', 'Dairy', '8', '1.85', 'pending'),
  ('org_demo', 'ORD-2025-0036', DATE '2025-09-24', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Roasted Peanuts 500g, Cheddar Block 200g, Laundry Powder 2kg', 'Snacks, Dairy, Household', '8, 4, 11', '2.79, 4.95, 9.80', 'delivered'),
  ('org_demo', 'ORD-2025-0037', DATE '2025-10-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Whole Wheat Bread', 'Bakery', '11', '2.60', 'shipped'),
  ('org_demo', 'ORD-2025-0037', DATE '2025-10-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Herbal Soap 3-pack', 'Personal Care', '7', '4.30', 'shipped'),
  ('org_demo', 'ORD-2025-0037', DATE '2025-10-03', 'Faisalabad Wholesale', 'orders@faisalabadwholesale.example', 'Faisalabad', 'Mango Juice 1L', 'Beverages', '3', '2.20', 'shipped'),
  ('org_demo', 'ORD-2025-0038', DATE '2025-10-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Shampoo 400ml', 'Personal Care', '3', '6.50', 'delivered'),
  ('org_demo', 'ORD-2025-0038', DATE '2025-10-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Salted Chips 6-pack', 'Snacks', '10', '5.40', 'delivered'),
  ('org_demo', 'ORD-2025-0038', DATE '2025-10-09', 'Saddar Daily Needs', 'saddardaily@example.com', 'Karachi', 'Butter 250g', 'Dairy', '6', '3.40', 'delivered'),
  ('org_demo', 'ORD-2025-0039', DATE '2025-10-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Date and Oat Bars 6-pack', 'Snacks', '6', '7.20', 'delivered'),
  ('org_demo', 'ORD-2025-0039', DATE '2025-10-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Plain Yogurt 500g', 'Dairy', '2', '2.10', 'delivered'),
  ('org_demo', 'ORD-2025-0039', DATE '2025-10-16', 'Peshawar Family Foods', 'peshawarfamily@example.com', 'Peshawar', 'Paper Towels 6-roll', 'Household', '9', '7.40', 'delivered'),
  ('org_demo', 'ORD-2025-0040', DATE '2025-10-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Butter Croissants 4-pack', 'Bakery', '9', '4.10', 'cancelled'),
  ('org_demo', 'ORD-2025-0040', DATE '2025-10-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Toothpaste 150g', 'Personal Care', '5', '2.95', 'cancelled'),
  ('org_demo', 'ORD-2025-0040', DATE '2025-10-24', 'Shalimar Traders', 'orders@shalimartraders.example', 'Karachi', 'Mineral Water 12-pack', 'Beverages', '12', '6.00', 'cancelled'),
  ('org_demo', 'ORD-2025-0041', DATE '2025-11-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Karachi Chai Blend 500g', 'Beverages', '12', '4.50', 'delivered'),
  ('org_demo', 'ORD-2025-0041', DATE '2025-11-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Roasted Peanuts 500g', 'Snacks', '8', '3.10', 'delivered'),
  ('org_demo', 'ORD-2025-0041', DATE '2025-11-03', 'Gulberg Pantry', 'gulbergpantry@example.com', 'Lahore', 'Cheddar Block 200g', 'Dairy', '4', '4.46', 'delivered'),
  ('org_demo', 'ORD-2025-0042', DATE '2025-11-09', 'Islamabad Mini Mart', 'hello@isbminimart.example', 'Islamabad', 'Pistachio Mix 250g, Whole Wheat Bread, Herbal Soap 3-pack', 'Snacks, Bakery, Personal Care', '4, 11, 7', '8.60, 2.34, 4.30', 'delivered'),
  ('org_demo', 'ORD-2025-0043', DATE '2025-11-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Dish Soap 750ml', 'Household', '7', '3.51', 'pending'),
  ('org_demo', 'ORD-2025-0043', DATE '2025-11-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Shampoo 400ml', 'Personal Care', '3', '6.50', 'pending'),
  ('org_demo', 'ORD-2025-0043', DATE '2025-11-16', 'Canal Road Cash and Carry', 'canalroad@example.com', 'Faisalabad', 'Salted Chips 6-pack', 'Snacks', '10', '5.13', 'pending'),
  ('org_demo', 'ORD-2025-0044', DATE '2025-11-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan City', 'Green Tea 100-pack', 'Beverages', '10', '3.75', 'delivered'),
  ('org_demo', 'ORD-2025-0044', DATE '2025-11-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan City', 'Date and Oat Bars 6-pack', 'Snacks', '6', '6.84', 'delivered'),
  ('org_demo', 'ORD-2025-0044', DATE '2025-11-24', 'Multan Corner Store', 'multancorner@example.com', 'Multan City', 'Plain Yogurt 500g', 'Dairy', '2', '2.10', 'delivered'),
  ('org_demo', 'ORD-2025-0045', DATE '2025-12-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Full Cream Milk 1L', 'Dairy', '2', '1.76', 'shipped'),
  ('org_demo', 'ORD-2025-0045', DATE '2025-12-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Butter Croissants 4-pack', 'Bakery', '9', '4.10', 'shipped'),
  ('org_demo', 'ORD-2025-0045', DATE '2025-12-03', 'Model Town Kitchen', 'modeltown@example.com', 'Lahore', 'Toothpaste 150g', 'Personal Care', '5', '2.95', 'shipped'),
  ('org_demo', 'ORD-2025-0046', DATE '2025-12-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Laundry Powder 2kg', 'Household', '5', '9.80', 'delivered'),
  ('org_demo', 'ORD-2025-0046', DATE '2025-12-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Karachi Chai Blend 500g', 'Beverages', '12', '4.50', 'delivered'),
  ('org_demo', 'ORD-2025-0046', DATE '2025-12-09', 'Clifton Fresh Market', 'cliftonfresh@example.com', 'Karachi', 'Roasted Peanuts 500g', 'Snacks', '8', '3.10', 'delivered'),
  ('org_demo', 'ORD-2025-0047', DATE '2025-12-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Mango Juice 1L', 'Beverages', '8', '2.20', 'delivered'),
  ('org_demo', 'ORD-2025-0047', DATE '2025-12-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Pistachio Mix 250g', 'Snacks', '4', '8.60', 'delivered'),
  ('org_demo', 'ORD-2025-0047', DATE '2025-12-16', 'Lahore Grocers Co-op', 'buying@lahoregrocers.example', 'Lahore', 'Whole Wheat Bread', 'Bakery', '11', '2.60', 'delivered'),
  ('org_demo', 'ORD-2025-0048', DATE '2025-12-24', 'Islamabad Mini Mart', 'hello@isbminimart.example', 'Islamabad', 'Butter 250g, Dish Soap 750ml, Shampoo 400ml', 'Dairy, Household, Personal Care', '11, 7, 3', '3.40, 3.90, 5.85', 'cancelled');

-- from 002_first_normal_form.sql
-- 002: first normal form. Every cell holds one value.
--
-- The flat table breaks 1NF in four columns: product_name, category_name,
-- quantity and unit_price repeat several values separated by commas
-- (order ORD-2025-0006, for example). This migration splits those cells into
-- one row per product with unnest and string_to_array. Customer and product
-- facts are still repeated on every row, so the table is still far from 3NF.

CREATE TABLE flat_sales_1nf (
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

INSERT INTO flat_sales_1nf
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
FROM flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ', '),
  string_to_array(f.category_name, ', '),
  string_to_array(f.quantity, ', '),
  string_to_array(f.unit_price, ', ')
) AS parts(product_name, category_name, quantity, unit_price);

-- from 003_second_normal_form.sql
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
FROM flat_sales_1nf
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
FROM flat_sales_1nf;

-- from 004_third_normal_form.sql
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

-- ---------------------------------------------------------------------------
-- Tenancy control table and per-company settings.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenants (
  org_id             text PRIMARY KEY,
  tier               text NOT NULL DEFAULT 'pool'
                       CHECK (tier IN ('pool', 'enterprise')),
  -- Documentation of the binding the tier uses. The router picks the binding
  -- from tier alone, never from a value read out of a row.
  hyperdrive_binding text NOT NULL DEFAULT 'HYPERDRIVE',
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS company_settings (
  org_id              text PRIMARY KEY,
  currency            text NOT NULL DEFAULT 'USD'
                        CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start   integer NOT NULL DEFAULT 1
                        CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold     numeric(14, 2) NOT NULL DEFAULT 0
                        CHECK (sales_threshold >= 0),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- The least-privilege connector role. It owns nothing, cannot change the
-- schema, cannot TRUNCATE (TRUNCATE ignores RLS), and has no BYPASSRLS.
-- db/setup-role.mjs only turns LOGIN on and sets its password.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_connector') THEN
    CREATE ROLE app_connector;
  END IF;
END $$;

DO $$
BEGIN
  EXECUTE format(
    'GRANT CONNECT ON DATABASE %I TO app_connector',
    current_database()
  );
END $$;

-- The owner runs migrations; no other role creates objects in the step schema.
DO $$
DECLARE
  step_schema text := current_schema();
BEGIN
  EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM PUBLIC', step_schema);
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO app_connector', step_schema);
END $$;

-- Explicit privileges only: never ALL, which would include TRUNCATE.
DO $$
DECLARE
  step_schema text := current_schema();
BEGIN
  EXECUTE format(
    'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO app_connector',
    step_schema
  );
  EXECUTE format(
    'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO app_connector',
    step_schema
  );
END $$;

-- Migration bookkeeping is not business data and the connector has no use for it.
DO $$
DECLARE
  step_schema text := current_schema();
BEGIN
  EXECUTE format('REVOKE ALL ON %I.schema_migrations FROM app_connector', step_schema);
END $$;

-- The runtime reads the control table to choose the database, but it must never
-- change a company's tier. Only the owner (migrations and set-tier) may write.
REVOKE INSERT, UPDATE, DELETE ON tenants FROM app_connector;
GRANT SELECT ON tenants TO app_connector;

-- A SECURITY DEFINER function runs with its owner's rights, so it is a way
-- around RLS. None may be reachable, including ones added later.
DO $$
DECLARE
  step_schema text := current_schema();
BEGIN
  EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA %I FROM PUBLIC', step_schema);
  EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA %I FROM app_connector', step_schema);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC', step_schema);
END $$;

-- A view that is not security_invoker runs with its owner's rights too.
DO $$
DECLARE
  view_row record;
  step_schema text := current_schema();
BEGIN
  FOR view_row IN
    SELECT schemaname, viewname FROM pg_views
     WHERE schemaname = step_schema
  LOOP
    EXECUTE format(
      'REVOKE ALL ON %I.%I FROM app_connector, PUBLIC',
      view_row.schemaname, view_row.viewname
    );
  END LOOP;

  FOR view_row IN
    SELECT schemaname, matviewname AS viewname FROM pg_matviews
     WHERE schemaname = step_schema
  LOOP
    EXECUTE format(
      'REVOKE ALL ON %I.%I FROM app_connector, PUBLIC',
      view_row.schemaname, view_row.viewname
    );
  END LOOP;
END $$;

-- Row-level security on every table that holds business rows, the flat copies
-- included (compare_designs reads them through the same connection).
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'customers',
    'categories',
    'products',
    'orders',
    'order_items',
    'flat_sales',
    'flat_sales_1nf',
    'tenants',
    'company_settings'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);

    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format($policy$
      CREATE POLICY tenant_isolation ON %I
        FOR ALL
        TO app_connector
        USING (org_id = current_setting('app.tenant_id', true))
        WITH CHECK (org_id = current_setting('app.tenant_id', true))
    $policy$, table_name);

    -- RLS does not apply to TRUNCATE, so the privilege itself is removed from
    -- both the connector and the owner.
    EXECUTE format(
      'REVOKE TRUNCATE ON %I FROM app_connector, CURRENT_USER',
      table_name
    );
  END LOOP;
END $$;
