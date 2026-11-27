-- 006: the control table behind the tenant router, and per-company settings.
--
-- Every database gets this migration, so the shared (pool) database and any
-- dedicated (enterprise) database have the same schema. The tenants table is
-- read from the shared database only: it answers one question, which tier a
-- company is on. A company with no row is pooled, which is the safe default.
--
-- company_settings lives in whichever database the company's tier routes to,
-- so an enterprise company's settings sit in its own database and never in the
-- shared one.

CREATE TABLE IF NOT EXISTS public.tenants (
  org_id             text PRIMARY KEY,
  tier               text NOT NULL DEFAULT 'pool'
                       CHECK (tier IN ('pool', 'enterprise')),
  -- Documentation of the binding the tier uses. The router picks the binding
  -- from `tier` alone, never from a value read out of a row.
  hyperdrive_binding text NOT NULL DEFAULT 'HYPERDRIVE',
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.company_settings (
  org_id              text PRIMARY KEY,
  currency            text NOT NULL DEFAULT 'USD'
                        CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start   integer NOT NULL DEFAULT 1
                        CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold     numeric(14, 2) NOT NULL DEFAULT 0
                        CHECK (sales_threshold >= 0),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- 005 granted privileges before these tables existed.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.tenants, public.company_settings TO app_connector;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'public.tenants',
    'public.company_settings'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', table_name);

    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', table_name);
    EXECUTE format($policy$
      CREATE POLICY tenant_isolation ON %s
        FOR ALL
        TO app_connector
        USING (org_id = current_setting('app.tenant_id', true))
        WITH CHECK (org_id = current_setting('app.tenant_id', true))
    $policy$, table_name);

    EXECUTE format(
      'REVOKE TRUNCATE ON %s FROM app_connector, CURRENT_USER',
      table_name
    );
  END LOOP;
END $$;
