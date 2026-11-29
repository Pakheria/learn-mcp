-- Step 20: per-company plans, the Checkout sessions recorded against a company,
-- and the Stripe events already applied. Every table carries org_id and runs
-- under the same row-level security policy as the rest of the step schema.

CREATE TABLE company_plans (
  org_id            text PRIMARY KEY,
  plan              text NOT NULL DEFAULT 'free'
                      CHECK (plan IN ('free', 'pro', 'team')),
  -- event.created (in milliseconds) of the newest Stripe event applied. An
  -- older event that arrives late is ignored instead of undoing a newer plan.
  plan_updated_at   bigint NOT NULL DEFAULT 0,
  stripe_customer_id text,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- A Checkout session is created on the server for the signed-in company. The
-- row is the company's own audit record; the webhook resolves the company from
-- the session id kept in KV, never from the event's metadata.
CREATE TABLE billing_checkout_sessions (
  org_id      text NOT NULL,
  session_id  text NOT NULL,
  user_id     text NOT NULL,
  plan        text NOT NULL CHECK (plan IN ('pro', 'team')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, session_id),
  UNIQUE (session_id)
);

-- One row per Stripe event already applied to a company. The primary key makes
-- a duplicate delivery a no-op; event_created keeps late events from winning.
CREATE TABLE billing_events (
  org_id        text NOT NULL,
  event_id      text NOT NULL,
  name          text NOT NULL,
  event_created bigint NOT NULL,
  applied_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id)
);

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'company_plans',
    'billing_checkout_sessions',
    'billing_events'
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
  END LOOP;
END $$;

DO $$
BEGIN
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON company_plans TO app_connector';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON billing_checkout_sessions TO app_connector';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON billing_events TO app_connector';
END $$;

REVOKE TRUNCATE ON company_plans, billing_checkout_sessions, billing_events
  FROM app_connector, CURRENT_USER;
