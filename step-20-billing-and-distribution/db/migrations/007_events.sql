-- Step 15: the Events extension's durable log and webhook subscriptions.
-- Events are the company's own record, so every row carries org_id and every
-- read is filtered by it. The sequence is the opaque cursor clients pass back.

CREATE TABLE events (
  seq        bigserial PRIMARY KEY,
  org_id     text NOT NULL,
  event_id   text NOT NULL,
  name       text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  payload    jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Delivering the same upstream event twice is a no-op, not a second event.
  UNIQUE (org_id, event_id)
);

CREATE INDEX events_org_seq_idx ON events (org_id, seq);
CREATE INDEX events_org_created_idx ON events (org_id, created_at DESC);

CREATE TABLE webhook_subscriptions (
  org_id          text NOT NULL,
  subscription_id text NOT NULL,
  user_id         text NOT NULL,
  name            text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  url             text NOT NULL,
  secret          text NOT NULL,
  expires_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, subscription_id)
);

CREATE INDEX webhook_subscriptions_org_name_idx ON webhook_subscriptions (org_id, name);

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['events', 'webhook_subscriptions']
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
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON events TO app_connector';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON webhook_subscriptions TO app_connector';
  -- The connector may draw the next cursor value but never set one.
  EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE events_seq_seq TO app_connector';
END $$;

REVOKE TRUNCATE ON events, webhook_subscriptions FROM app_connector, CURRENT_USER;
