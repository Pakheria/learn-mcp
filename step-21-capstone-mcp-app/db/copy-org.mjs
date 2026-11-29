/**
 * Copies the org_demo inventory rows into another company. Safe to rerun: every
 * insert skips a row that already exists, and the movement ledger is copied
 * only when the target company has none.
 *
 * Unqualified table names: the caller sets the transaction-local search_path.
 */
export function copyOrgQueries(orgId) {
  return [
    {
      text: `INSERT INTO suppliers
               (org_id, supplier_id, name, email, phone, lead_time_days, payment_terms, notes)
             SELECT $1, supplier_id, name, email, phone, lead_time_days, payment_terms, notes
               FROM suppliers WHERE org_id = 'org_demo'
             ON CONFLICT (org_id, supplier_id) DO NOTHING`,
      params: [orgId],
    },
    {
      text: `INSERT INTO products
               (org_id, product_id, sku, name, category, unit, supplier_id,
                unit_cost, reorder_point, reorder_qty, active)
             SELECT $1, product_id, sku, name, category, unit, supplier_id,
                    unit_cost, reorder_point, reorder_qty, active
               FROM products WHERE org_id = 'org_demo'
             ON CONFLICT (org_id, product_id) DO NOTHING`,
      params: [orgId],
    },
    {
      text: `INSERT INTO purchase_orders
               (org_id, po_id, supplier_id, status, ordered_at, expected_at,
                received_at, notes, created_by, created_at, updated_at)
             SELECT $1, po_id, supplier_id, status, ordered_at, expected_at,
                    received_at, notes, created_by, created_at, updated_at
               FROM purchase_orders WHERE org_id = 'org_demo'
             ON CONFLICT (org_id, po_id) DO NOTHING`,
      params: [orgId],
    },
    {
      text: `INSERT INTO purchase_order_lines
               (org_id, po_id, line_no, product_id, quantity, unit_cost)
             SELECT $1, po_id, line_no, product_id, quantity, unit_cost
               FROM purchase_order_lines WHERE org_id = 'org_demo'
             ON CONFLICT (org_id, po_id, line_no) DO NOTHING`,
      params: [orgId],
    },
    {
      text: `INSERT INTO stock_movements
               (org_id, product_id, quantity_delta, reason, reference, note,
                created_by, moved_at)
             SELECT $1, product_id, quantity_delta, reason, reference, note,
                    created_by, moved_at
               FROM stock_movements
              WHERE org_id = 'org_demo'
                AND NOT EXISTS (
                  SELECT 1 FROM stock_movements existing WHERE existing.org_id = $1
                )
              ORDER BY movement_id`,
      params: [orgId],
    },
    {
      text: `INSERT INTO company_settings
               (org_id, currency, default_lead_time_days, require_approval_over)
             SELECT $1, currency, default_lead_time_days, require_approval_over
               FROM company_settings WHERE org_id = 'org_demo'
             ON CONFLICT (org_id) DO NOTHING`,
      params: [orgId],
    },
    {
      text: `INSERT INTO company_playbooks
               (org_id, reorder_rules, approvers, version)
             SELECT $1, reorder_rules, approvers, version
               FROM company_playbooks WHERE org_id = 'org_demo'
             ON CONFLICT (org_id) DO NOTHING`,
      params: [orgId],
    },
  ];
}
