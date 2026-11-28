-- Step 13: durable sales-report jobs through Cloudflare Workflows.
-- A report row is owned by the user who started it and scoped to the company.

CREATE TABLE reports (
  org_id      text NOT NULL,
  report_id   text NOT NULL,
  user_id     text NOT NULL,
  year        integer NOT NULL CHECK (year >= 2000 AND year <= 2100),
  status      text NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'running', 'waiting_approval', 'published', 'refused', 'failed')),
  current_step text,
  summary     jsonb,
  error       text,
  approved_by text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id)
);

CREATE INDEX reports_org_user_created_idx ON reports (org_id, user_id, created_at DESC);

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['reports']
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
  END LOOP;
END $$;

DO $$
BEGIN
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON reports TO app_connector';
END $$;

REVOKE TRUNCATE ON reports FROM app_connector, CURRENT_USER;
