-- 003: the per-company playbook that the company-playbook skill is built from.
--
-- Stored as plain text, never as instructions: the skill renders each field as
-- quoted data under a clear heading, so a company admin cannot write text that
-- the model reads as a command. Lengths are capped here as well as in the tool
-- schema, so a row written by any path stays small.

CREATE TABLE company_playbooks (
  org_id        text PRIMARY KEY,
  -- What the company wants to see in a review, per period. Empty means unset.
  sales_targets text NOT NULL DEFAULT ''
                  CHECK (char_length(sales_targets) <= 1000),
  -- Product terms: discounts, payment terms, delivery rules.
  product_terms text NOT NULL DEFAULT ''
                  CHECK (char_length(product_terms) <= 1000),
  -- The steps an order goes through before it counts as approved.
  signoff_steps text NOT NULL DEFAULT ''
                  CHECK (char_length(signoff_steps) <= 1000),
  -- Increments on every admin write, so the skill contents change and the
  -- client asks the user to approve the skill again.
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- The new table needs the same explicit privileges the base migration gave the
-- older ones. schema_migrations is deliberately not in this list.
GRANT SELECT, INSERT, UPDATE, DELETE ON company_playbooks TO app_connector;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['company_playbooks']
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
