-- Step 12: background bulk order imports through Cloudflare Queues.
-- An import is one CSV upload; its rows are processed in batches by the
-- Worker's queue consumer. Per-row state lives in import_rows so a retried
-- message never inserts the same order twice.

CREATE TABLE imports (
  org_id         text NOT NULL,
  import_id      text NOT NULL,
  user_id        text NOT NULL,
  status         text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'processing', 'done', 'refused')),
  total_rows     integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  processed_rows integer NOT NULL DEFAULT 0 CHECK (processed_rows >= 0),
  failed_rows    integer NOT NULL DEFAULT 0 CHECK (failed_rows >= 0),
  refusal_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE import_rows (
  org_id     text NOT NULL,
  import_id  text NOT NULL,
  row_no     integer NOT NULL CHECK (row_no >= 1),
  status     text NOT NULL CHECK (status IN ('done', 'failed')),
  order_id   text,
  error      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_no),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id) ON DELETE CASCADE
);

CREATE INDEX imports_org_created_idx ON imports (org_id, created_at DESC);
CREATE INDEX import_rows_import_idx ON import_rows (org_id, import_id);

-- Row-level security, identical to every other business table.
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['imports', 'import_rows']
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

-- Grants for the connector role (it owns nothing and never gets TRUNCATE).
DO $$
DECLARE
  step_schema text := current_schema();
BEGIN
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON imports, import_rows TO app_connector');
END $$;

REVOKE TRUNCATE ON imports, import_rows FROM app_connector, CURRENT_USER;
