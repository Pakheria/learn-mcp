# Step 07 notes: multi-tenant MCP server and databases

Live `/mcp` URL: **https://learn-mcp-step-07.proximalinkpk.workers.dev/mcp**

Discovery document:
https://learn-mcp-step-07.proximalinkpk.workers.dev/.well-known/oauth-protected-resource/mcp

## Isolation model decision

- **Pool tier (default): shared schema with forced row-level security** in the
  `step_07` Neon database. Every business row carries `org_id`; every table has
  `ENABLE` and `FORCE ROW LEVEL SECURITY` with one `app_connector` policy on
  `current_setting('app.tenant_id', true)`. The company is set per transaction
  by `forTenantOn`, so a pooled connection never carries it into the next call.
- **Enterprise tier: a dedicated Neon database**, `step_07_enterprise`, behind
  the `HYPERDRIVE_ENTERPRISE` Hyperdrive config. The same numbered migrations
  and the same `forTenantOn` transaction run there, so RLS is enforced on both
  sides. `src/tenant-db.ts` is the only code that knows the tier.

Full comparison and the test matrix are in [TENANCY.md](./TENANCY.md).

## Tenant module and helpers

- `src/tenant.ts` resolves `{ orgId, userId, role, tier }` once per request.
  `orgId` and `userId` come only from the verified token; `role` is re-read
  from D1 `member` on every request; `tier` is read from `tenants` in the
  shared database, defaulting to `pool`. Every tool handler closes over that
  context. No tool, resource or prompt takes a company or user id as input.
- `tenantKey(ctx, ...parts)` returns `org:<orgId>:<parts>`. Used now for the
  settings cache (`org:<orgId>:settings`) and available to every later step for
  KV keys and cache entries.
- `tenantObjectName(ctx)` returns `org:<orgId>:user:<userId>` for per-user
  state, or `org:<orgId>` for company-wide state. Used from step 11 for
  Durable Objects.
- `TenantEnvelope` (`{ orgId, userId, requestId }`) is exported for queue
  messages, Workflow params, tasks and events from step 12 on.
- `withTenant(ctx, work)` is the tenant router. It opens the connection for the
  context's tier and sets the company inside one transaction.
- `npm run db:set-tier -- --org <orgId> --tier enterprise` records a company's
  tier. This is an operator action, not an MCP tool.

## Infrastructure created for this step

- D1 `learn-mcp-step-07-auth` (`b075ce63-d5bc-4577-a763-84cc3add6798`), auth
  migrations applied. This step no longer shares step 06's D1.
- KV `learn-mcp-step-07-settings` for the per-company settings cache.
- Hyperdrive `learn-mcp-step-07` (`107a135427db4e4a9f92ece2288d061d`) to
  `step_07` as `app_connector`, caching disabled.
- Hyperdrive `learn-mcp-step-07-enterprise`
  (`f491923767b34fe1b1b05ff3c78415f6`) to `step_07_enterprise` as
  `app_connector`, caching disabled.
- Migrations 001 to 006 applied to `step_07`, `step_07_test`,
  `step_07_enterprise` and `step_07_enterprise_test`. Each reports 6 applied
  migrations and forced RLS on `tenants` and `company_settings`.
  `app_connector` has `bypassrls=false` and owns 0 tables in all four.

## Live evidence (deployed Worker, real OAuth tokens)

Run with `.scratch/step-07/live-check.mjs` against
`https://learn-mcp-step-07.proximalinkpk.workers.dev`. Two companies: A on the
pool tier, B recorded as `enterprise`; C is a plain member of A. Marker row
`ORD-LIVE-ENT-<stamp>` was written only to `step_07_enterprise`.

```text
companies { orgA: '0aa0ec82...', orgB: 'acec7ef1...' }
A pool orders { count: 5, seesEnterpriseRow: false }
B enterprise orders { count: 25, seesEnterpriseRow: true }
A companies [ { name: "Live Pool Admin's company", role: 'admin', current: true } ]
B companies [ { name: "Live Enterprise Admin's company", role: 'admin', current: true } ]
A default settings { currency: 'USD', fiscalYearStart: 1, salesThreshold: '0.00', updatedAt: null }
A update settings false { currency: 'PKR', fiscalYearStart: 7, salesThreshold: '250000.00' }
A reread settings { currency: 'PKR', fiscalYearStart: 7, salesThreshold: '250000.00' }
B update settings false { currency: 'EUR', fiscalYearStart: 1, salesThreshold: '1.00' }
member update refused { isError: true, text: 'Forbidden: update_company_settings requires the admin role...' }
A guessed B customer 0
A guessed B product 0
A writes for B customer { isError: true, text: 'Customer CUS-LIVE-ENT was not found...' }
A guessed resource URI { error: 'Method not found' }
enterprise row in shared db 0
enterprise row in enterprise db 1
B settings in shared db 0
B settings in enterprise db EUR
remove member { isError: false, text: 'Removed pool-member-... (member)...' }
removed member next call { status: 403, body: '{"jsonrpc":"2.0","error":{"code":-32001,"message":"You are no longer a member of this company..."}}' }
```

The marker row is in `step_07_enterprise` only, and B reads it through
`list_orders` while A never sees it. B's settings row is in the enterprise
database only. A removed member's existing token is refused with 403 on the
next request, because membership is re-read from D1 per request.

## Tests

`npm test`: 53 tests in 4 files, all passing.

- `test/index.test.ts`: auth, discovery, the sales tools, roles and settings
  admin checks (27).
- `test/isolation.test.ts`: the step 06 data matrix, kept green with the new
  router (8).
- `test/tenant.test.ts`: `tenantKey`, `tenantObjectName`, `TenantEnvelope` (7).
- `tests/tenancy/isolation.test.ts`: the cross-tenant suite with one pool and
  one enterprise company (11): guessed ids, resource and prompt URIs, KV keys,
  a query with its WHERE clause removed, a forged `orgId` argument, member
  refusals, a real invitation, and access after removal.

`npm run typecheck` (`wrangler types && tsc`) passes. The repo has no ESLint or
Biome config in this step, so no linter was run.

## Unverified items and known gaps

- The manual pass in claude.ai, Claude Desktop and ChatGPT (custom MCP server)
  and the `claude.png` / `chatgpt.png` screenshots were not done in this
  environment. The deployed server answers discovery and bearer-token requests
  and was exercised with real OAuth tokens over HTTP.
- Per-company SSO is documented in TENANCY.md, not built (it is optional in the
  step). No identity-provider integration exists.
- `invite_member` creates a real Better Auth invitation row, but no invitation
  email is sent, because no email provider is configured. The admin has to
  pass the invitation on.
- Noisy-neighbour controls (per-company rate limits and quotas) are not
  implemented yet; they belong to the Durable Objects and billing steps.
- Hyperdrive query caching is disabled on both configs. If a future step
  enables it, the per-transaction company id is not part of the cache key.

## Client proof

ChatGPT (free) connected as Stockroom 07 and rendered the orders table for its own company only. Screenshot in `chatgpt.png`.
