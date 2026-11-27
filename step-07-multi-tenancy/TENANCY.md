# Tenancy decision record: how Stockroom keeps companies apart

This is the decision record for step 07. It compares the three ways to keep
tenant data apart, states the model this server uses, and records the
cross-tenant test results at the end.

The customer is Stockroom: many small distributors on a shared plan and one
large retailer that insists on its own database. One deployment serves both.

## The three isolation models

| | Shared schema + RLS (pool) | Schema per tenant | Database per tenant (silo) |
| --- | --- | --- | --- |
| **Isolation** | One table per business entity; every row carries `org_id`; forced row-level security compares it with a transaction-local company id. A missing `WHERE` still sees nothing. A bug in one policy could expose rows, so the policy is the guarantee and tests try to break it. | One Postgres schema per company; the search path or a per-schema role decides what is visible. Stronger separation than shared tables, weaker than a separate database. A connector that can `SET search_path` can reach another schema, so the connection must be pinned. | Each company has its own database. No query can cross a database boundary; a leak needs a bug in the router plus a bug in the policy. Strongest isolation. |
| **Cost** | Lowest. One database, one connection pool, one set of backups. | Low. One database, but every migration and every connection setting must handle every schema. | Highest. One database per company, each with its own storage, compute floor, pooling and backup history. |
| **Migrations** | One migration run applies to everyone. A bad migration is bad for everyone at once, so it is tested against the cross-tenant suite first. | One run must loop over every schema, and a failure part-way leaves tenants on different versions. | One run per database. The same numbered files must be applied everywhere, and the runner has to know every database. |
| **Noisy neighbours** | A heavy company shares CPU, connections and locks with everyone. Limits per company and query timeouts are required. | Shared compute, so the same problem as shared tables. | The strongest answer: one company's load stays in its own database and cannot slow the pool. |
| **Backups and restore** | All companies restore together. Restoring one company means filtering a shared backup. | All schemas restore together; one company can be extracted from the dump. | Per-company restore. This is the main reason regulated customers ask for it. |
| **Compliance** | Acceptable when the policy and the tests are shown to an auditor; some contracts still forbid shared storage of their rows. | Middle ground, rarely what a contract asks for. | Easiest to accept in a procurement review: the data physically lives apart. |
| **Who it suits** | Most small and mid-size companies. | Rarely worth the operational cost on Postgres. | Customers who pay for it, or whose contract requires it. |

## Decision

- **Pool tier (default): shared schema with forced row-level security.** Every
  company in this tier lives in the `step_07` Neon database. Every business
  table carries `org_id`, has `ENABLE` and `FORCE ROW LEVEL SECURITY`, and one
  policy for the `app_connector` role comparing `org_id` with
  `current_setting('app.tenant_id', true)`. The company is set per transaction
  with `set_config(..., true)` inside `forTenantOn`, so a pooled connection
  never carries a company id into the next request.
- **Enterprise tier: a dedicated Neon database.** A company recorded as
  `enterprise` in the `tenants` table reads and writes `step_07_enterprise`
  through a second Hyperdrive config (`HYPERDRIVE_ENTERPRISE`). The same
  numbered migrations are applied to both databases, and the same
  `forTenantOn` transaction and the same RLS policy run on both sides. The
  router changes where the rows live, never whether they are checked.

The tenant router (`src/tenant-db.ts`) is the only place that knows the tier.
Tools call `withTenant(ctx, work)` and receive a `Queryable`; they cannot tell
which database answered. A company with no row in `tenants` is pooled, because
an unknown tenant must never be sent to a dedicated database.

### Why not schema per tenant

It adds a per-tenant search-path switch without removing the shared-compute
problem or giving per-tenant restore. For Postgres on Neon it is the worst of
both: more operational work than shared tables, weaker guarantees than a
database per tenant.

### Migrations across every database

`npm run db:migrate:all` runs `db/migrate.mjs` once per database:
`step_07`, `step_07_test`, `step_07_enterprise` and `step_07_enterprise_test`.
Migration 006 adds `tenants` and `company_settings` and applies the same RLS
policy to them in every database. `npm run db:setup-role:all` proves the
connector role has no `BYPASSRLS` and owns nothing in each one.

## Per-company settings and sign-in

Settings (currency, fiscal year start month, sales threshold) live in
`company_settings` in the company's own database, so an enterprise company's
settings are in its dedicated database and never in the shared one. Reads are
cached in Workers KV under `tenantKey(ctx, "settings")`, which is
`org:<orgId>:settings`; an update writes the row and deletes that key.

### Optional per-company single sign-on (documented, not built)

`@better-auth/sso` adds an identity provider record that Better Auth links to
an organization. The flow:

1. An admin of a company registers its IdP with the plugin: issuer URL, client
   id, client secret and the organization id. That row lives in D1 with the
   rest of the auth data, and only that company's admins can edit it.
2. Better Auth exposes a per-organization SSO sign-in endpoint. A user who
   arrives through that endpoint is authenticated by the company's IdP, and the
   plugin provisions or links the user and creates the membership with the
   configured role in that organization.
3. The company is therefore chosen by the sign-in route the user came through,
   not by a tool argument, which is the same rule as the OAuth path in this
   step.

This differs from a single global SSO setup: the provider is bound to one
organization, so two companies can each bring their own IdP, and a user who
belongs to two companies picks one by the sign-in route (company A's IdP, or
company B's login) and then, as here, that company is stamped into the token.
The same user can hold two memberships, but a token speaks for one company for
its whole life; to work in the other, they reconnect and sign in through the
other route. No tool switches companies.

## Where the company has to be carried

| Place | How the company is carried |
| --- | --- |
| Tool, resource and prompt handlers | `TenantContext` resolved once per request from the token, with role re-read from D1 |
| Neon rows | `org_id` on every row, forced RLS, company set per transaction |
| Dedicated database | Chosen by `withTenant` from `ctx.tier`; tools never see it |
| KV keys | `tenantKey(ctx, ...)` producing `org:<orgId>:...` |
| Durable Object names (step 11) | `tenantObjectName(ctx)` producing `org:<orgId>:user:<userId>` or `org:<orgId>` |
| Queue messages, Workflow runs, tasks, events (steps 12 to 15) | `TenantEnvelope` `{ orgId, userId, requestId }`, re-checked by the handler |
| Logs | Company-prefixed fields; never a raw user id alone |

## Cross-tenant test results

`npm test` runs `tests/tenancy/isolation.test.ts` with one pool company (A) and
one enterprise company (B), plus members C and D in A. Results from the run
recorded in `NOTES.md`:

| Attempt as company A | Result |
| --- | --- |
| `list_orders` for B's customer or product id | empty, no B marker |
| `create_order` for B's customer | recoverable not-found error, identical to a missing row |
| `get_sales_summary` and business questions | no B marker |
| `resources/read` and `prompts/get` with guessed URIs | refused, server has none registered |
| Read `org:<B>:settings` through the tools | returns A's settings only |
| `SELECT * FROM <table>` with the `WHERE` removed, A's company set on B's enterprise database | zero rows in every table |
| Token for A naming B's company | no member row for B, context resolves to null, request refused |
| `orgId` / `userId` passed as tool arguments | ignored; only A's rows returned |
| Member C calling `update_company_settings`, `invite_member`, `remove_member` | clear forbidden error naming the admin requirement |
| Member D after removal | next request refused with 403 |
| Enterprise row written only to `step_07_enterprise` | visible to B through the tool, absent from `step_07` |
| Decoy row written for B in the shared database | never visible to B, which reads only its enterprise database |
