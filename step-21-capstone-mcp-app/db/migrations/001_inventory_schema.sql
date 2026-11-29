-- 001: Stockroom Inventory's schema, normalized to third normal form, with
-- forced row-level security and a least-privilege connector role.
--
-- The migration runner creates the step schema and sets search_path before it
-- runs this file, so every object here is unqualified and lands in that schema.
--
-- Third normal form means each fact lives once, in the table it describes:
-- supplier facts in suppliers, product facts in products, order facts in
-- purchase_orders, line facts in purchase_order_lines. On-hand quantity is not
-- stored at all: it is derived from stock_movements, so stock can never
-- disagree with its own history. A line's unit_cost is a deliberate copy: it is
-- the cost at the time of order and must not move when the catalog changes.

CREATE TABLE suppliers (
  org_id         text NOT NULL,
  supplier_id    text NOT NULL,
  name           text NOT NULL,
  email          text,
  phone          text,
  lead_time_days integer NOT NULL DEFAULT 7
                   CHECK (lead_time_days BETWEEN 0 AND 365),
  payment_terms  text NOT NULL DEFAULT 'net 30',
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, supplier_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id        text NOT NULL,
  product_id    text NOT NULL,
  sku           text NOT NULL,
  name          text NOT NULL,
  category      text NOT NULL DEFAULT 'General',
  unit          text NOT NULL DEFAULT 'unit',
  supplier_id   text NOT NULL,
  unit_cost     numeric(12, 2) NOT NULL CHECK (unit_cost >= 0),
  reorder_point integer NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  reorder_qty   integer NOT NULL DEFAULT 1 CHECK (reorder_qty > 0),
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id)
);

CREATE TABLE stock_movements (
  movement_id    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id         text NOT NULL,
  product_id     text NOT NULL,
  -- Signed: positive is stock in, negative is stock out. Zero is meaningless.
  quantity_delta integer NOT NULL CHECK (quantity_delta <> 0),
  reason         text NOT NULL
                   CHECK (reason IN ('received', 'sold', 'adjustment', 'count', 'return')),
  reference      text,
  note           text,
  created_by     text NOT NULL,
  moved_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

CREATE INDEX stock_movements_org_product_idx
  ON stock_movements (org_id, product_id, moved_at);

CREATE TABLE purchase_orders (
  org_id      text NOT NULL,
  po_id       text NOT NULL,
  supplier_id text NOT NULL,
  status      text NOT NULL DEFAULT 'submitted'
                CHECK (status IN ('draft', 'submitted', 'received', 'cancelled')),
  ordered_at  date NOT NULL,
  expected_at date,
  received_at timestamptz,
  notes       text,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, po_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id)
);

CREATE INDEX purchase_orders_org_status_idx
  ON purchase_orders (org_id, status, ordered_at);

CREATE TABLE purchase_order_lines (
  org_id     text NOT NULL,
  po_id      text NOT NULL,
  line_no    integer NOT NULL CHECK (line_no > 0),
  product_id text NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  -- Copy on purpose: the cost at the time of order.
  unit_cost  numeric(12, 2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_id, line_no),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, po_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

CREATE TABLE tenants (
  org_id             text PRIMARY KEY,
  tier               text NOT NULL DEFAULT 'pool'
                       CHECK (tier IN ('pool', 'enterprise')),
  hyperdrive_binding text NOT NULL DEFAULT 'HYPERDRIVE',
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE company_settings (
  org_id                  text PRIMARY KEY,
  currency                text NOT NULL DEFAULT 'USD'
                            CHECK (currency ~ '^[A-Z]{3}$'),
  default_lead_time_days  integer NOT NULL DEFAULT 7
                            CHECK (default_lead_time_days BETWEEN 1 AND 120),
  require_approval_over   numeric(14, 2) NOT NULL DEFAULT 500
                            CHECK (require_approval_over >= 0),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE company_playbooks (
  org_id        text PRIMARY KEY,
  reorder_rules text NOT NULL DEFAULT '',
  approvers     text NOT NULL DEFAULT '',
  version       integer NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Demo rows for org_demo. db/seed-user.mjs copies them into a real company.
-- ---------------------------------------------------------------------------

INSERT INTO suppliers
  (org_id, supplier_id, name, email, phone, lead_time_days, payment_terms, notes)
VALUES
  ('org_demo', 'SUP-001', 'Karachi Beverage Co', 'orders@karachibeverage.example', '+92 21 555 0101', 5, 'net 30',
   'Delivers Tuesday and Friday. Accepts returns within 14 days.'),
  ('org_demo', 'SUP-002', 'Punjab Dry Goods', 'sales@punjabdrygoods.example', '+92 42 555 0102', 7, 'net 15',
   'Price list changes on the first of the month.'),
  ('org_demo', 'SUP-003', 'Lahore Dairy Supply', 'dispatch@lahoredairy.example', '+92 42 555 0103', 2, 'net 7',
   'Cold chain: delivery before 10am only.'),
  ('org_demo', 'SUP-004', 'Indus Household', 'hello@indushousehold.example', '+92 21 555 0104', 10, 'net 45',
   'Minimum order 20,000. Pallet discounts on request.');

INSERT INTO products
  (org_id, product_id, sku, name, category, unit, supplier_id, unit_cost,
   reorder_point, reorder_qty)
VALUES
  ('org_demo', 'PRD-001', 'BEV-001', 'Karachi Chai Blend 500g', 'Beverages', 'bag', 'SUP-001', 3.20, 40, 120),
  ('org_demo', 'PRD-002', 'BEV-002', 'Green Tea 100-pack', 'Beverages', 'box', 'SUP-001', 2.60, 30, 90),
  ('org_demo', 'PRD-003', 'BEV-003', 'Mineral Water 12-pack', 'Beverages', 'case', 'SUP-001', 4.10, 25, 60),
  ('org_demo', 'PRD-004', 'DRY-001', 'Roasted Peanuts 500g', 'Snacks', 'bag', 'SUP-002', 2.10, 50, 150),
  ('org_demo', 'PRD-005', 'DRY-002', 'Pistachio Mix 250g', 'Snacks', 'bag', 'SUP-002', 6.40, 20, 40),
  ('org_demo', 'PRD-006', 'DRY-003', 'Date and Oat Bars 6-pack', 'Snacks', 'box', 'SUP-002', 5.20, 35, 70),
  ('org_demo', 'PRD-007', 'DRY-004', 'Full Cream Milk 1L', 'Dairy', 'carton', 'SUP-003', 1.35, 60, 240),
  ('org_demo', 'PRD-008', 'DRY-005', 'Cheddar Block 200g', 'Dairy', 'piece', 'SUP-003', 3.60, 30, 80),
  ('org_demo', 'PRD-009', 'DRY-006', 'Plain Yogurt 500g', 'Dairy', 'tub', 'SUP-003', 1.55, 40, 120),
  ('org_demo', 'PRD-010', 'HOU-001', 'Dish Soap 750ml', 'Household', 'bottle', 'SUP-004', 2.85, 45, 100),
  ('org_demo', 'PRD-011', 'HOU-002', 'Laundry Powder 2kg', 'Household', 'bag', 'SUP-004', 7.20, 25, 50),
  ('org_demo', 'PRD-012', 'HOU-003', 'Paper Towels 6-roll', 'Household', 'pack', 'SUP-004', 5.40, 30, 60);

-- Historical receipts. Five products land below their reorder point, which
-- gives the low-stock screen, the dashboard and the review skill real rows.
INSERT INTO purchase_orders
  (org_id, po_id, supplier_id, status, ordered_at, expected_at, received_at, created_by)
VALUES
  ('org_demo', 'PO-SEED-0001', 'SUP-001', 'received',
   CURRENT_DATE - 12, CURRENT_DATE - 6, now() - interval '6 days', 'seed'),
  ('org_demo', 'PO-SEED-0002', 'SUP-002', 'received',
   CURRENT_DATE - 10, CURRENT_DATE - 4, now() - interval '4 days', 'seed'),
  ('org_demo', 'PO-SEED-0003', 'SUP-003', 'received',
   CURRENT_DATE - 8, CURRENT_DATE - 2, now() - interval '2 days', 'seed'),
  ('org_demo', 'PO-SEED-0004', 'SUP-004', 'received',
   CURRENT_DATE - 15, CURRENT_DATE - 5, now() - interval '5 days', 'seed'),
  ('org_demo', 'PO-SEED-0005', 'SUP-002', 'submitted',
   CURRENT_DATE - 1, CURRENT_DATE + 6, NULL, 'seed');

INSERT INTO purchase_order_lines
  (org_id, po_id, line_no, product_id, quantity, unit_cost)
VALUES
  ('org_demo', 'PO-SEED-0001', 1, 'PRD-001', 80, 3.20),
  ('org_demo', 'PO-SEED-0001', 2, 'PRD-002', 90, 2.60),
  ('org_demo', 'PO-SEED-0001', 3, 'PRD-003', 60, 4.10),
  ('org_demo', 'PO-SEED-0002', 1, 'PRD-004', 200, 2.10),
  ('org_demo', 'PO-SEED-0002', 2, 'PRD-005', 40, 6.40),
  ('org_demo', 'PO-SEED-0002', 3, 'PRD-006', 70, 5.20),
  ('org_demo', 'PO-SEED-0003', 1, 'PRD-007', 240, 1.35),
  ('org_demo', 'PO-SEED-0003', 2, 'PRD-008', 80, 3.60),
  ('org_demo', 'PO-SEED-0003', 3, 'PRD-009', 120, 1.55),
  ('org_demo', 'PO-SEED-0004', 1, 'PRD-010', 100, 2.85),
  ('org_demo', 'PO-SEED-0004', 2, 'PRD-011', 50, 7.20),
  ('org_demo', 'PO-SEED-0004', 3, 'PRD-012', 60, 5.40),
  ('org_demo', 'PO-SEED-0005', 1, 'PRD-004', 150, 2.10),
  ('org_demo', 'PO-SEED-0005', 2, 'PRD-005', 40, 6.40);

-- The receipts above create the opening on-hand quantity. A few sales bring
-- the low-stock products under their reorder points.
INSERT INTO stock_movements
  (org_id, product_id, quantity_delta, reason, reference, note, created_by, moved_at)
VALUES
  ('org_demo', 'PRD-001', 80, 'received', 'PO-SEED-0001', NULL, 'seed', now() - interval '6 days'),
  ('org_demo', 'PRD-002', 90, 'received', 'PO-SEED-0001', NULL, 'seed', now() - interval '6 days'),
  ('org_demo', 'PRD-003', 60, 'received', 'PO-SEED-0001', NULL, 'seed', now() - interval '6 days'),
  ('org_demo', 'PRD-004', 200, 'received', 'PO-SEED-0002', NULL, 'seed', now() - interval '4 days'),
  ('org_demo', 'PRD-005', 40, 'received', 'PO-SEED-0002', NULL, 'seed', now() - interval '4 days'),
  ('org_demo', 'PRD-006', 70, 'received', 'PO-SEED-0002', NULL, 'seed', now() - interval '4 days'),
  ('org_demo', 'PRD-007', 240, 'received', 'PO-SEED-0003', NULL, 'seed', now() - interval '2 days'),
  ('org_demo', 'PRD-008', 80, 'received', 'PO-SEED-0003', NULL, 'seed', now() - interval '2 days'),
  ('org_demo', 'PRD-009', 120, 'received', 'PO-SEED-0003', NULL, 'seed', now() - interval '2 days'),
  ('org_demo', 'PRD-010', 100, 'received', 'PO-SEED-0004', NULL, 'seed', now() - interval '5 days'),
  ('org_demo', 'PRD-011', 50, 'received', 'PO-SEED-0004', NULL, 'seed', now() - interval '5 days'),
  ('org_demo', 'PRD-012', 60, 'received', 'PO-SEED-0004', NULL, 'seed', now() - interval '5 days'),
  ('org_demo', 'PRD-001', -62, 'sold', NULL, 'Weekly store issues', 'seed', now() - interval '3 days'),
  ('org_demo', 'PRD-003', -48, 'sold', NULL, 'Weekly store issues', 'seed', now() - interval '3 days'),
  ('org_demo', 'PRD-005', -31, 'sold', NULL, 'Weekly store issues', 'seed', now() - interval '3 days'),
  ('org_demo', 'PRD-007', -196, 'sold', NULL, 'Weekly store issues', 'seed', now() - interval '1 day'),
  ('org_demo', 'PRD-010', -62, 'sold', NULL, 'Weekly store issues', 'seed', now() - interval '2 days'),
  ('org_demo', 'PRD-004', -60, 'sold', NULL, 'Weekly store issues', 'seed', now() - interval '2 days');

INSERT INTO company_settings
  (org_id, currency, default_lead_time_days, require_approval_over)
VALUES ('org_demo', 'USD', 7, 750.00);

INSERT INTO company_playbooks (org_id, reorder_rules, approvers, version)
VALUES ('org_demo',
        'Order to two weeks of cover, rounded up to the supplier pack size. Never order less than 20,000 in total value; combine suppliers instead.',
        'Orders over 750 need the manager''s approval. Beverages over 400 need it too. The manager is the approver named in the team list.',
        1);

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

-- Row-level security on every table that holds business rows, forced so even
-- the table owner is checked. Every policy compares the row's org_id with the
-- transaction-local company id, and the connector cannot TRUNCATE (RLS does
-- not apply to TRUNCATE, so the privilege itself is removed).
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'suppliers',
    'products',
    'stock_movements',
    'purchase_orders',
    'purchase_order_lines',
    'tenants',
    'company_settings',
    'company_playbooks'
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

    EXECUTE format(
      'REVOKE TRUNCATE ON %I FROM app_connector, CURRENT_USER',
      table_name
    );
  END LOOP;
END $$;
