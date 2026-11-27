/**
 * The five inserts that copy org_demo's sales rows into another company.
 * Kept here so the seed script and the tests use exactly the same copy.
 * Every statement is idempotent on rerun.
 */
export function copyOrgQueries(orgId) {
  return [
    // The flat table is part of the demo too, so compare_designs has both
    // designs for this company. Delete first because the table has an identity
    // primary key, so a plain insert would duplicate on rerun.
    {
      text: `DELETE FROM staging.flat_sales WHERE org_id = $1`,
      params: [orgId],
    },
    {
      text: `INSERT INTO staging.flat_sales
               (org_id, order_id, order_date, customer_name, customer_email, customer_city,
                product_name, category_name, quantity, unit_price, status)
             SELECT $1, order_id, order_date, customer_name, customer_email, customer_city,
                    product_name, category_name, quantity, unit_price, status
               FROM staging.flat_sales WHERE org_id = 'org_demo'`,
      params: [orgId],
    },
    {
      text: `DELETE FROM staging.flat_sales_1nf WHERE org_id = $1`,
      params: [orgId],
    },
    {
      text: `INSERT INTO staging.flat_sales_1nf
               (source_row_id, org_id, order_id, order_date, customer_name, customer_email,
                customer_city, product_name, category_name, quantity, unit_price, status)
             SELECT source_row_id, $1, order_id, order_date, customer_name, customer_email,
                    customer_city, product_name, category_name, quantity, unit_price, status
               FROM staging.flat_sales_1nf WHERE org_id = 'org_demo'`,
      params: [orgId],
    },
    {
      text: `INSERT INTO customers (org_id, customer_id, name, email, city)
             SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = 'org_demo'
             ON CONFLICT DO NOTHING`,
      params: [orgId],
    },
    {
      text: `INSERT INTO categories (org_id, category_id, name)
             SELECT $1, category_id, name FROM categories WHERE org_id = 'org_demo'
             ON CONFLICT DO NOTHING`,
      params: [orgId],
    },
    {
      text: `INSERT INTO products (org_id, product_id, category_id, name, price)
             SELECT $1, product_id, category_id, name, price FROM products WHERE org_id = 'org_demo'
             ON CONFLICT DO NOTHING`,
      params: [orgId],
    },
    {
      text: `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
             SELECT $1, order_id, customer_id, order_date, status FROM orders WHERE org_id = 'org_demo'
             ON CONFLICT DO NOTHING`,
      params: [orgId],
    },
    {
      text: `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
             SELECT $1, order_id, line_no, product_id, quantity, unit_price FROM order_items WHERE org_id = 'org_demo'
             ON CONFLICT DO NOTHING`,
      params: [orgId],
    },
  ];
}
