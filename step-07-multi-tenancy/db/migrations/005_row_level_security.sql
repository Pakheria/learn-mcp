-- 005: row-level security, and a connector role that cannot go around it.
--
-- The Worker no longer connects as the Neon owner. It connects as
-- `app_connector`: it may read and write business rows, but it owns nothing,
-- cannot change the schema, cannot TRUNCATE (TRUNCATE ignores RLS), and has no
-- BYPASSRLS. The owner role keeps only the migration and seeding jobs.
--
-- Every business table gets ENABLE and FORCE row level security, and one
-- policy for app_connector. The policy compares org_id with
-- current_setting('app.tenant_id', true): when no company is set, the setting
-- is null, the comparison is null, and the query sees zero rows. No policy is
-- created for other roles, so the policy set is closed by default.

-- The role is created without a password here, because this file is tracked.
-- db/setup-role.mjs sets LOGIN and the password from .dev.vars.
-- A plain CREATE ROLE already gives NOSUPERUSER, NOCREATEDB, NOCREATEROLE,
-- NOBYPASSRLS and NOLOGIN; the data matrix asserts each one, because Neon's
-- owner role is not a superuser and may not change those attributes.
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

-- No role may create objects in these schemas; migrations are the only writer
-- of schema, and they run as the owner.
REVOKE CREATE ON SCHEMA public, staging FROM PUBLIC;
GRANT USAGE ON SCHEMA public, staging TO app_connector;

-- Explicit privileges only: never ALL, which would include TRUNCATE.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON ALL TABLES IN SCHEMA public, staging TO app_connector;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public, staging TO app_connector;

-- Migration bookkeeping is not business data and the connector has no use for it.
REVOKE ALL ON public.schema_migrations FROM app_connector;

-- A SECURITY DEFINER function runs with its owner's rights, so it is a way
-- around RLS. None may be reachable, including ones added later.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging FROM app_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- A view that is not security_invoker runs with its owner's rights too, so no
-- view may be readable by the connector or by PUBLIC.
DO $$
DECLARE
  view_row record;
BEGIN
  FOR view_row IN
    SELECT schemaname, viewname FROM pg_views
     WHERE schemaname IN ('public', 'staging')
  LOOP
    EXECUTE format(
      'REVOKE ALL ON %I.%I FROM app_connector, PUBLIC',
      view_row.schemaname, view_row.viewname
    );
  END LOOP;

  FOR view_row IN
    SELECT schemaname, matviewname AS viewname FROM pg_matviews
     WHERE schemaname IN ('public', 'staging')
  LOOP
    EXECUTE format(
      'REVOKE ALL ON %I.%I FROM app_connector, PUBLIC',
      view_row.schemaname, view_row.viewname
    );
  END LOOP;
END $$;

-- Row-level security on every table that holds business rows, the staging
-- copies included (compare_designs reads them through the same connection).
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'public.customers',
    'public.categories',
    'public.products',
    'public.orders',
    'public.order_items',
    'staging.flat_sales',
    'staging.flat_sales_1nf'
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

    -- RLS does not apply to TRUNCATE, so the privilege itself is removed from
    -- both the connector and the owner.
    EXECUTE format(
      'REVOKE TRUNCATE ON %s FROM app_connector, CURRENT_USER',
      table_name
    );
  END LOOP;
END $$;
