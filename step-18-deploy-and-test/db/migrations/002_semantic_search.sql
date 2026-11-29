-- 002: search by meaning with pgvector, inside the same step schema and under
-- the same forced row-level security as every other business table.
--
-- The vector type comes from the extension. It is installed once per database
-- (CREATE EXTENSION IF NOT EXISTS is safe to repeat) and lives in public, which
-- is on the search_path of every tenant transaction.

CREATE EXTENSION IF NOT EXISTS vector;

-- One document per company, with a version that increments when an admin
-- replaces it. The title is kept for citations.
CREATE TABLE policy_documents (
  org_id      text NOT NULL,
  document_id text NOT NULL,
  title       text NOT NULL,
  version     integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One passage per rule. `line` is the rule number the answer cites.
CREATE TABLE policy_passages (
  org_id      text NOT NULL,
  document_id text NOT NULL,
  line        integer NOT NULL CHECK (line > 0),
  content     text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 4000),
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES policy_documents (org_id, document_id)
    ON DELETE CASCADE
);

-- Product descriptions are searchable by meaning too. A null embedding means
-- the description has not been embedded yet (npm run embed fills it in).
ALTER TABLE products ADD COLUMN description text;
ALTER TABLE products ADD COLUMN description_embedding vector(1024);

-- Cosine distance is the operator these searches use (<=>), so the indexes
-- match it. At this size Postgres may still choose a sequential scan; the
-- index matters as a company's passage count grows.
CREATE INDEX policy_passages_embedding_idx
  ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_idx
  ON products USING hnsw (description_embedding vector_cosine_ops);

-- The new tables need the same explicit privileges the base migration gave the
-- older ones. schema_migrations is deliberately not in this list.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON policy_documents, policy_passages TO app_connector;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'policy_documents',
    'policy_passages'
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
