# Step 06: Production Data Tools on Neon: Hyperdrive, Writes and Row-Level Security

Live server: `https://learn-mcp-step-06.proximalinkpk.workers.dev/mcp` (OAuth protected; connect it from Claude or ChatGPT and sign in).

Verified live on 2026-11-27 with two real OAuth tokens minted through the Worker's own authorization server. The verifying user is `live-alice-1795783081609@example.com`, company `81b616b3-586b-4f84-b2f5-4b4b05325580`, seeded from `org_demo` with `node db/seed-user.mjs <orgId>` (12 customers, 6 categories, 20 products, 48 orders, 144 order items).

## What changed

- Runtime data access moved from `@neondatabase/serverless` (HTTP) to `pg` over the `HYPERDRIVE` binding, because row-level security needs a session-scoped transaction. The HTTP driver is still used by `db/migrate.mjs`, `db/setup-role.mjs` and `db/seed-user.mjs`, which run as the owner and never ship in the Worker.
- New tools: `list_orders` (date range, customer id, product id, stable cursor, pages of at most 25), `get_sales_summary` (by month, product or customer), `create_order` (strict Zod validation, order and lines in one transaction, catalog price copied into `unit_price`, `readOnlyHint: false`). The step 05 tools still work and now run through the same helper.
- Migration `005_row_level_security.sql` creates the connector role, its grants, the policies and the revokes. `db/setup-role.mjs` sets its LOGIN password from `.dev.vars`.

## Database roles

| Role | Used by | Rights |
| --- | --- | --- |
| `neondb_owner` | migrations, seed scripts, tests' seeding | owns the tables; Neon gives it BYPASSRLS; TRUNCATE revoked |
| `app_connector` | the Worker, through Hyperdrive | SELECT, INSERT, UPDATE, DELETE on public and staging tables; USAGE on sequences; no ownership, no CREATE, no TRUNCATE, no BYPASSRLS, no EXECUTE on functions |

The Neon owner keeps `BYPASSRLS` because Neon grants it at project creation and a non-superuser owner may not change it. It is never configured on the Worker (the Worker has no `DATABASE_URL` secret at all), so nothing the server can reach bypasses the policies. `FORCE ROW LEVEL SECURITY` is still set on every table, so if the owner is ever used as a connector, the policies still apply to it as far as Postgres allows.

## Row-level security

Every business table has `ENABLE` and `FORCE` row-level security and one policy:

```sql
CREATE POLICY tenant_isolation ON <table>
  FOR ALL TO app_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
```

Tables: `public.customers`, `public.categories`, `public.products`, `public.orders`, `public.order_items`, `staging.flat_sales`, `staging.flat_sales_1nf`.

`current_setting('app.tenant_id', true)` returns null when nothing is set, so a query with no company returns zero rows instead of everything. No policy exists for any other role, so the set is closed by default.

## The forTenant rule

`src/db.ts` exposes one function:

```ts
forTenant(orgId, async (db) => { ... })
```

It opens a `pg` Client on `env.HYPERDRIVE.connectionString`, runs `BEGIN`, runs `SELECT set_config('app.tenant_id', $1, true)` with the org id from the verified token, runs the callback, then `COMMIT` (or `ROLLBACK` on any error) and closes the client. The `true` makes the setting transaction-local, so a pooled connection can never carry one company's id into the next call. Every tool uses it, including `describe_schema`; tool code never gets a connection any other way.

## Data matrix and planted bugs

`test/isolation.test.ts` runs against the real Neon test database as two companies:

- every business table read through `forTenant` holds only org A rows and zero org B rows; every row's `org_id` is A's;
- with no company set, the connector sees zero rows in every table;
- every table reports `relrowsecurity` and `relforcerowsecurity` true, one policy whose `qual` and `with_check` both name `app.tenant_id`;
- cross-company INSERT is refused with `42501`; cross-company UPDATE and DELETE affect 0 rows;
- TRUNCATE, CREATE TABLE, ALTER TABLE, CREATE FUNCTION and DROP POLICY are all refused with `42501`;
- the role is not superuser, has no `bypassrls`, `createdb` or `createrole`, owns no table, and no `SECURITY DEFINER` function exists in `public` or `staging`;
- no view is readable, and any view present must carry `security_invoker=true`;
- every tool (all pages of `list_orders`, three summaries, all ten questions, three comparisons, `describe_schema`) returns no marker value from org B, while org B sees its own marker;
- `create_order` gives the same not-found message for another company's customer as for a missing one, and names no row content;
- every business read SQL string still names `org_id = $1` (a static check alongside RLS).

The three planted bugs, one at a time, each made the matrix fail (`npm test` exit 1):

1. `get_sales_summary` month query changed from `WHERE o.org_id = $1` to `WHERE $1::text IS NOT NULL`:
   `FAIL ... names its company in every read query ... expected 'SELECT to_char(date_trunc('month', …' to match /\borg_id\s*=\s*\$1\b/`.
   The runtime probes still passed, because RLS is the second lock; the static half caught the lost filter.
2. Policy on `public.customers` recreated with `WITH CHECK (true)` instead of the tenant check:
   `FAIL ... forcibly applies the policy ... expected 'true' to contain 'app.tenant_id'` and
   `FAIL ... refuses every write for another company ... promise resolved ... instead of rejecting`.
   (Dropping `WITH CHECK` on a `FOR ALL` policy does not open writes: Postgres reuses `USING` as the write check. `WITH CHECK (true)` is the shape that actually breaks the boundary, so that is what was planted.)
3. `list_orders` changed to query through a raw client outside `forTenant`:
   `FAIL ... returns only company A's rows from every sales tool ... expected +0 to be 48`.
   With no company set the policy fails closed, so the tool returned zero rows.

All three were reverted. The seeded residue from bug 2 (a `CUS-EVIL` row) was deleted. The final suite is green.

## Hyperdrive

```
id:      3c3a99c32e294e959eb53a557bb67342
origin:  ep-proud-mode-biks350j.c-5.ap-southeast-1.aws.neon.tech:5432 / step_06
user:    app_connector
caching: { "disabled": true }   # created with: wrangler hyperdrive create ... --caching-disabled
```

Caching is off because a cached response is the result of a query under a previous company's setting; the cache cannot see `app.tenant_id`, so a hit could hand one company another company's rows.

Proof requests went through Hyperdrive:

- `wrangler hyperdrive get` (above) is the deployed config, and the live Worker's only Postgres binding is `HYPERDRIVE`; it has no `DATABASE_URL` secret (`wrangler secret list` shows only `BETTER_AUTH_SECRET`), so a successful business query has no other path.
- `wrangler tail --format json` during a full live-check run: 11 requests, all `outcome: "ok"`, 0 exceptions, no log lines containing order, customer or product ids.
- Live tool results (from the deployed URL, not local): see below.

Local development and tests use Hyperdrive's local connection string: `vitest.config.ts` sets `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` to `DATABASE_URL_TEST_CONNECTOR` (connector role on `step_06_test`); `wrangler dev` reads `WRANGLER_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from `.dev.vars`. No connection string is in a tracked file.

Note: `wrangler tail` records Worker events, not individual Hyperdrive queries. Per-query Hyperdrive analytics live in the Cloudflare dashboard, so that part is not captured here.

## Live checks

```
tools: answer_business_question, compare_designs, create_order, describe_schema,
       get_sales_summary, list_company_members, list_orders

list_orders page 1 (limit 5): ORD-2025-0048@2025-12-24 ... ORD-2025-0044@2025-11-24,
       nextCursor: eyJkYXRlIjoiMjAyNS0xMS0yNCIsIm9yZGVySWQiOiJPUkQtMjAyNS0wMDQ0In0
list_orders page 2 (cursor):  ORD-2025-0043@2025-11-16 ... ORD-2025-0039@2025-10-16
       pages disjoint: true

get_sales_summary by month: 12 rows, first {month: "2025-12", revenue: "263.57",
       orders: 3, units: 64}, total 4098.87

create_order: {orderId: "ORD-20260601-F1E0D83D", orderDate: "2026-06-01",
       status: "pending", customerId: "CUS-001", total: "6.80",
       lines: [{productId: "PRD-001", quantity: 2, unitPrice: "3.40"}]}
list_orders for CUS-001 afterwards: contains ORD-20260601-F1E0D83D

org A sees org B order ORD-LIVE-SECRET? false
org B sees its own marker? true
create_order with org B's customer: isError true,
       "Customer CUS-LIVE-XT was not found. Check the id with list_orders ..."
create_order with orderDate "01-06-2026": rejected by the schema
```

## Commands run

```
node db/migrate.mjs --env DATABASE_URL_TEST   # 5 migrations
node db/migrate.mjs                            # 5 migrations on step_06
node db/setup-role.mjs --env DATABASE_URL_TEST
node db/setup-role.mjs
npx wrangler hyperdrive create learn-mcp-step-06 --connection-string=... --caching-disabled
npx wrangler d1 create learn-mcp-step-06-auth
npx wrangler d1 migrations apply learn-mcp-step-06-auth --remote
npx wrangler secret put BETTER_AUTH_SECRET --name learn-mcp-step-06
npm run typecheck                              # exit 0
npm test                                       # 35 passed, exit 0
npx wrangler deploy                            # https://learn-mcp-step-06.proximalinkpk.workers.dev
node db/seed-user.mjs 81b616b3-...
```

## Still unverified or open

- Claude and ChatGPT screenshots (`claude.png`, `chatgpt.png`) were not captured; the live checks used raw OAuth + JSON-RPC against the deployed URL.
- No local Postgres copy: tests and dev both use the real Neon test database, so `npm test` needs network access and takes about five minutes.
- Per-query Hyperdrive analytics were not exported from Cloudflare; only the config and the absence of any other database path are proven.
- The Neon owner role still has `BYPASSRLS` (Neon default, not changeable by this role). It is never given to the Worker.
- `list_orders` accepts customer and product ids, not names; callers resolve names with `answer_business_question` first.

## Independent review (after the build)

Checked directly against Neon and Cloudflare, not only through the test suite:

- `app_connector`: `rolsuper=false`, `rolbypassrls=false`, owns 0 relations, no `CREATE` on `public` or `staging`, no `TRUNCATE`, and no `SECURITY DEFINER` function exists in either schema.
- All 7 business tables report `relrowsecurity=true` and `relforcerowsecurity=true`, including the two `staging` tables.
- Each table has one `tenant_isolation` policy with both `USING` and `WITH CHECK` naming `app.tenant_id`.
- `wrangler hyperdrive get`: origin user `app_connector`, database `step_06`, `caching.disabled=true`.
- `wrangler secret list` on the Worker: `BETTER_AUTH_SECRET` only. No database URL reaches the Worker.

Live checks with a separate OAuth sign-up:

- seeded company: `list_orders` returned orders, `get_sales_summary` returned 12 months ending 2025-12.
- `create_order` returned `ORD-20260601-73150660` for total 6.80, and the next `list_orders` for `CUS-001` contained it.
- a second, fresh company on the same Worker: 0 orders and 0 summary rows.

### Test flake and its fix

The first suite runs failed with `Network connection failed: failed to lookup address information: Temporary failure in name resolution` inside workerd, not with a SQL or policy error. From Node, 30 of 30 connections to the same Neon host succeeded, so the database and role were healthy.

Fix applied:

1. `src/db.ts` now retries a failed `connect()` up to 3 times with 250/500/750 ms backoff. Query errors are never retried.
2. `test/isolation.test.ts` uses the same bounded connect retry.
3. The test harness connects to the direct Neon host instead of the pooler, matching how Hyperdrive reaches the database.
4. `vitest.config.ts` retries a failed test once. A deterministic bug still fails on the retry.

The final suite passed twice, 35/35, and Vitest reported no retries were used.

## Client proof

ChatGPT (free) connected as Stockroom 06 and rendered the orders table from `list_orders` with real seeded rows. Screenshot in `chatgpt.png`.
