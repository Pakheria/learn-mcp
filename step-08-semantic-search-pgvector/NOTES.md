# Step 08 notes: search by meaning with pgvector

Live `/mcp` URL: **https://learn-mcp-step-08.proximalinkpk.workers.dev/mcp**

Discovery document:
https://learn-mcp-step-08.proximalinkpk.workers.dev/.well-known/oauth-protected-resource/mcp

## Shared schema and the free plan

Steps 08 to 21 share one set of free-plan infrastructure instead of one Neon
database, Hyperdrive config and D1 database per step:

- One shared Neon database `bootcamp` (pool) and `bootcamp_enterprise`
  (enterprise), plus `bootcamp_test` and `bootcamp_enterprise_test`. pgvector is
  enabled in all four.
- One shared D1 `learn-mcp-shared-auth` (`c1ebe221-d5e6-45da-8e7f-5fd4d1d4bd97`)
  for Better Auth.
- One Hyperdrive for pool (`02263e7f3559462e8679fdc5ae1063fc`) and one for
  enterprise (`8de5c566977d45fa83195001c8a66751`), caching disabled.

The free plan allows 10 D1 databases and 10 Hyperdrive configs. Creating a new
pair per step would exceed 10 before step 13, so **the isolation unit is now a
Postgres schema per step**: `step_08` inside each of the four databases. No Neon
branch, database, D1 or Hyperdrive was created for this step.

`STEP_SCHEMA` comes from `wrangler.jsonc` / `.dev.vars`, is validated against
`/^step_[0-9]{2}$/` in `src/schema.ts` and `db/migrate.mjs`, and never comes from
tool input. `forTenantOn` sets both values per transaction:

```sql
set_config('app.tenant_id', $1, true)
set_config('search_path', 'step_08, public', true)
```

The tenant router still chooses pool or enterprise by database, and the schema
is applied on both sides. `describe_schema` reads only `step_08`.

## Migrations

`db/migrate.mjs` creates the step schema, sets `search_path` per migration
transaction, and records every applied file in `step_08.schema_migrations`.

- `001_base_schema.sql`: the step 07 final schema consolidated and unqualified
  (flat tables, 3NF tables, demo data for `org_demo`, the deliberate
  `order_items.unit_price` copy, `tenants`, `company_settings`, indexes).
- `002_semantic_search.sql`: pgvector, `policy_documents`, `policy_passages`
  (`embedding vector(1024)`), product `description` and
  `description_embedding`, HNSW cosine indexes.

Applied to `step_08` in all four databases (prod and test):

```text
node db/migrate.mjs --env DATABASE_URL              -> 2 applied
node db/migrate.mjs --env DATABASE_URL_TEST         -> 2 applied
node db/migrate.mjs --env ENTERPRISE_DATABASE_URL   -> 2 applied
node db/migrate.mjs --env ENTERPRISE_DATABASE_URL_TEST -> 2 applied
```

Row-level security is forced on every business table, including the new ones,
with `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)`. The
connector has SELECT/INSERT/UPDATE/DELETE on tables, USAGE on the schema, no
TRUNCATE, no CREATE, and **SELECT only on `tenants`**. `schema_migrations` is
revoked from the connector.

D1 auth migrations were applied local and remote to `learn-mcp-shared-auth`.
`BETTER_AUTH_SECRET` was set with `wrangler secret put` (not printed).

## Measured retrieval

Threshold: **0.42** (`SIMILARITY_THRESHOLD` in `src/retrieval.ts`).

`npm run eval:retrieval` with the real `@cf/baai/bge-m3` model:

```text
retrieval (ai) foundInTopThree=10/10 abstentions=2/2 threshold=0.42
```

`npm test` with the deterministic test embedder (`EMBEDDER=test`) runs the same
12 questions and asserts the same baseline, so CI fails if either number drops.

Seeding uses the real model through `npm run embed` (Workers AI REST API) for
the deployed data. The deterministic embedder is selected only by `EMBEDDER=test`
in tests; production always calls `env.AI`.

## Live evidence (deployed Worker, real OAuth tokens)

Two companies, A pooled and B recorded as `enterprise` with
`db/set-tier.mjs --tier enterprise`, so this proves the schema works in both
`bootcamp` and `bootcamp_enterprise`. A's 9 passages exist only in the pool
database; B's 9 exist only in the enterprise database:

```text
db rows { poolHasA: 9, poolHasB: 0, enterpriseHasB: 9, enterpriseHasA: 0 }
```

A's policy question returned its own cited rule:

```text
A policy: sales-discounts line 2, similarity 0.7649
"Repeat customers may receive up to 15 percent discount on orders above 1000 in value."
has15=true has10=false
```

B's same question returned B's lower limit:

```text
B policy: sales-discounts line 2, similarity 0.7696
"Repeat customers may receive up to 10 percent discount on orders above 1000 in value."
has10=true has15=false
```

Off-topic question:

```text
off topic: abstained=true
"The policies do not cover this question. Tell the user the documents do not answer it,
and suggest asking their manager instead of guessing."
```

Product search by meaning:

```text
products count=5
Butter 250g, Full Cream Milk 1L, Butter Croissants 4-pack, Plain Yogurt 500g,
Cheddar Block 200g
```

Admin document replacement through the live Worker:

```text
admin add: { documentId: 'live-check', title: 'Live check policy', version: 1, passageCount: 2 }
admin doc search: citesDocument=true, content includes
"The live check secret code is LIVE-08-OK."
```

## Reproduce

```bash
npm install
npm run db:migrate:all
npm run db:setup-role:all
npm run embed -- --org <orgId> --variant standard
npm run embed -- --env ENTERPRISE_DATABASE_URL --org <orgId> --variant conservative
npm run typecheck
npm test                    # test embedder, asserts 10/10 and 2/2
npm run eval:retrieval      # real bge-m3, prints measured numbers
```

## Client proof

ChatGPT (free) connected as Stockroom 08 and `search_sales_policy` returned a cited passage at relevance 0.4372 and abstained below the threshold, naming the injected document instead of inventing a return policy. Screenshot in `chatgpt.png`.

## Defence kit (3 to 4 minutes)

1. **It works (45s).** Ask: "Search the sales policy for return rules." Show it cite a document and line, or abstain.
2. **One tool end to end (90s).** `src/index.ts` `search_sales_policy` to `src/retrieval.ts`: query embedded with bge-m3, vector search inside `withTenant`, RLS on passages, similarity threshold, cited text or `abstained`.
3. **One isolation decision (60s).** Passages carry `org_id` and the query runs in the tenant transaction, so a similar sentence in another company's policy is invisible. Test: the cross-tenant retrieval case.
4. **One change (45s).** The abstention threshold: a weak match returns "the policies do not cover this" instead of a confident wrong answer, proven by the injected-document and low-score cases.
