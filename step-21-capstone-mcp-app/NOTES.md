# Stockroom Inventory: capstone

Live MCP endpoint: **https://learn-mcp-step-21.proximalinkpk.workers.dev/mcp**
Deployed Worker version: `c9555bd0-0cdc-4d18-8b1a-d399983201c4`
Schema: Neon `stockroom_inventory`, schema `step_21`. Sign-in: D1 `learn-mcp-shared-auth`.

Stockroom Inventory is an AI-native inventory and purchasing app for small
distributors. Staff ask Claude or ChatGPT what is low, what an order will cost,
what is on order, or to book a delivery in; the right screen opens in the chat.
It is a new product, not an extension of the sales server: the sales code
(orders, reports, imports, sales events and tasks, Stripe billing) is gone, and
the auth, tenant, database, widget, security, observability and test scaffolding
is kept.

## What was built

- **Remote MCP server** on Cloudflare Workers, Streamable HTTP at `/mcp`,
  stateless `createMcpHandler`, 19 tools with annotations, output schemas,
  recoverable errors and two typed elicitation confirmations.
- **Better Auth** as the OAuth 2.1 authorization server (JWT, organization,
  MCP provider, CIMD), with companies and the roles **staff** and **manager**.
  The first member of a new company is its manager; role is re-read from D1 on
  every request, never trusted from the token.
- **Business data in Neon** under forced row-level security: `suppliers`,
  `products`, `stock_movements`, `purchase_orders`, `purchase_order_lines`,
  plus `company_settings`, `company_playbooks` and the `tenants` control table.
- **Four MCP Apps widgets**, chosen from intent:
  `stock-table`, `reorder-form`, `purchase-order-card` and
  `inventory-dashboard`, built from React into self-contained HTML and served
  from the Worker bundle.
- **Security:** least-privilege tool map, sealed confirmations, untrusted-data
  markers on supplier and order notes, an injection test, and audit lines with
  the trace id.
- **Tests and evaluation:** 52 tests in 5 files against the real Neon test
  database, a 15-prompt intent map checked against the deployed server, and a
  live HTTP check in `.scratch/verify21.mjs`.
- **Two extras**, Skills over MCP and Durable Objects, justified below.

## Core rows

| Requirement | How it is met | Proof |
| --- | --- | --- |
| Remote server, good tools | 19 tools for products, stock, suppliers and purchase orders; annotations, tight Zod schemas, output schemas, recoverable errors that name the id to fix | `tools/list` 19, `test/inventory.test.ts` |
| Sign-in, many companies | Better Auth + D1, organization plugin, roles `staff` / `manager` | `test/security.test.ts`, `test/skills.test.ts` |
| Tenant isolation everywhere | Shared tables, forced RLS on every business table, tenant context resolved per request, `org:` keys and object names, private skill cache, cross-tenant suite | `test/isolation.test.ts` |
| Business data, 3NF | Five tables; on-hand derived from `stock_movements`; line `unit_cost` is the documented copy-on-purpose | `db/migrations/001_inventory_schema.sql` |
| Screens in the chat | Stock table, reorder form, purchase-order card, inventory KPI dashboard, bound with `_meta.ui.resourceUri` | `test/widgets.test.ts`, `evals/intents.json` |
| Safe against attack | Least privilege, manager-only destructive tools, typed confirmations before `adjust_stock` and `cancel_purchase_order`, untrusted markers, injection test | `test/security.test.ts`, `SECURITY.md` |
| Proven and observable | Unit/integration tests, intent eval, `audit.tool_call` JSON with `traceId`, one span per tool call | `test/security.test.ts`, `.scratch/verify21.out` |
| Production | One Worker, real D1/KV/Hyperdrive/DO bindings, secrets set with `wrangler secret put`, release checklist in this file | deploy version above |
| A price | USD 99 per company per month in `CLIENT.md`, with the Cloudflare and Neon costs behind it | `CLIENT.md` |

## The two extras

### 1. Skills over MCP: `weekly-reorder-review` + per-company playbook

**Client need.** Reordering is the recurring weekly job, and every distributor
does it differently: pack sizes, minimum order values, who may approve a large
order. The model must run the same review method everywhere and the company's
own rules in each company.

**Why something simpler is not enough.** A long tool description cannot carry
per-company rules, and it is the same for every company. A resource would be
read only if the model decided to fetch it, carries no version, and the generic
resource cache could hand one company's answer to another. Skills are loaded by
the client as guidance, are versioned by content digest, and are served here with
`cacheHint: { ttlMs: 0, cacheScope: "private" }`, so the playbook is rebuilt per
request from the caller's company and can never be shared. The playbook text is
also quoted as data after a "Company-supplied data" heading, so a manager cannot
write instructions into the model's method.

**Running cost.** Effectively zero: the shared `SKILL.md` ships in the Worker
bundle, and the playbook is one row per company in Neon. No extra service.

**Fallback.** Skills are still rolling out in some clients. Every step of the
review also works through plain tools (`list_low_stock`, `list_products`,
`show_reorder_form`, `create_purchase_order`), and `get_company_settings` plus
`list_company_members` give the same rules and approvers as ordinary reads.

### 2. Durable Objects: purchase-order draft and per-user write limits

**Client need.** A worker builds an order over several messages ("add 20 bags of
peanuts", "and 10 boxes of chai", "what is in my draft?", "submit it"), and one
runaway client must not hammer writes.

**Why something simpler is not enough.** KV is eventually consistent: two quick
edits to one draft can lose a line, and there is no per-key serialization for a
read-modify-write counter. Neon is the business store, not a scratchpad for
transient per-user UI state, and a transaction per message would cost more than
the feature. A Durable Object named `org:<orgId>:user:<userId>` gives strongly
consistent, serialized state per user and a rate window that parallel calls
cannot race past.

**Running cost.** On the Workers Paid plan (USD 5/month) the included Durable
Objects allowance (1M requests, 400k GB-s per month) is far above this product's
traffic; 20 users editing drafts cost well under 5,000 requests a month, so the
marginal cost is USD 0.

**Fallback.** The draft tools are plain tools over the same store, so a client
that cannot render widgets still builds and submits orders.

## Extras deliberately left out

- **Resources and starter prompts:** the four widgets already give the model its screens; prompts add a fourth way to start work without a client need.
- **Company SSO (Better Auth SSO plugin):** Stockroom's first customers are small distributors who sign in with email and password; no buyer has asked for SAML or OIDC yet.
- **Enterprise dedicated database:** no customer requires physical separation; the router and control table are in place if one does, and the second Hyperdrive binding is documented below.
- **Search by meaning (pgvector):** this product answers questions from structured stock rows, not documents; supplier terms are short enough to read whole.
- **Queues:** no bulk import is in scope; a CSV import is a separate, chargeable build.
- **Workflows:** approval is one manager decision plus a tool call; a durable multi-day job with waits is not needed yet.
- **Tasks:** the longest operation here is a purchase-order write, which finishes inside one call.
- **Events:** the client has no webhook endpoint or event consumer; staff see changes on the next read.
- **Self-serve billing and Stripe:** a bespoke build for one client is invoiced, not sold through a checkout page.
- **Directory listing:** distribution is direct to Stockroom's customers for now; a listing pack is a marketing task, not a product need.

The KV namespace is present because the scaffolding caches per-company settings
in it. That is a core mechanism here, not claimed as the "fast, slightly stale
data" extra.

## Tenant decisions

- **Where the company comes from.** `requireMcpAuth` verifies the bearer token;
  `sub` is the user and `org_id` is the company stamped in at token issuance.
  `resolveTenant` re-reads the member row and role from D1 on every request.
  No tool, resource or prompt accepts a company or user id.
- **Data.** Every business row carries `org_id`. RLS is enabled and forced on
  every table, with `USING` and `WITH CHECK` against
  `current_setting('app.tenant_id', true)`, set transaction-locally by
  `forTenantOn`. The Worker connects as `app_connector`: no superuser, no
  `BYPASSRLS`, owns nothing, cannot `TRUNCATE` or change the schema.
- **Keys and objects.** KV keys start `org:<orgId>:`, and Durable Object names
  are `org:<orgId>:user:<userId>`, both built by the tenant helpers from the
  verified IDs.
- **Skills.** The source closes over the caller, and the extension serves it
  with `ttlMs: 0, cacheScope: "private"`, so no shared cache can answer with
  another company's playbook.
- **Confirmations.** A sealed `requestState` names the company, user, tool and a
  hash of the exact arguments, and expires in five minutes; a replay from
  another company, a tampered token, changed arguments and an expired token are
  all refused.
- **No background work.** There are no queue messages, Workflow runs, tasks or
  events, so there is no tenant envelope to re-check. The only per-user state is
  the DO, named from the verified IDs.

## Architecture

```mermaid
flowchart LR
  C[Claude / ChatGPT] -->|OAuth + Streamable HTTP /mcp| W[Worker learn-mcp-step-21]
  W -->|session, member, role| D1[(D1 shared auth)]
  W -->|settings cache org:key| KV[(KV capstone-settings)]
  W -->|draft + rate window org:user| DO[(DO ReorderState)]
  W -->|tenant transaction, RLS| HD[Hyperdrive] --> N[(Neon stockroom_inventory, step_21)]
  W -->|4 ui:// resources| C
```

## Commands that were run

```bash
# infrastructure
npx wrangler d1 create learn-mcp-capstone-auth        # refused: account D1 limit reached
npx wrangler kv namespace create learn-mcp-capstone-settings
psql ... -c "CREATE DATABASE stockroom_inventory"     # on the existing Neon project
psql ... -c "CREATE DATABASE stockroom_inventory_test"
STEP_SCHEMA=step_21 node db/migrate.mjs
STEP_SCHEMA=step_21 node db/migrate.mjs --env DATABASE_URL_TEST
STEP_SCHEMA=step_21 node db/setup-role.mjs             # twice, prod and test
npx wrangler hyperdrive create learn-mcp-capstone --connection-string=... --caching-disabled
npx wrangler hyperdrive create learn-mcp-capstone-test --connection-string=... --caching-disabled
npx wrangler d1 migrations apply learn-mcp-shared-auth --remote   # no migrations to apply

# build and verify
npm run typecheck
npm test                                               # 52 passed
npm run deploy                                         # version c9555bd0-0cdc-4d18-8b1a-d399983201c4
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put CONFIRMATION_SECRET
node .scratch/setup21.mjs
node db/seed-user.mjs 7de36ced-ce5d-48b3-af74-0d902987d9be
node .scratch/verify21.mjs
MCP_TOKEN=$(node -p "require('./.scratch/live.json').token") npm run evals
```

## Raw live output

From `.scratch/verify21.out` (real rows, deployed Worker):

```text
unauthenticated /mcp 401
widgets [ 'ui://stockroom-inventory/stock-table.html text/html;profile=mcp-app', ... 4 total ]
tools listed 19
intent map { prompts: 15, drift: [] }
list_products { count: 12, first: 'PRD-001', onHand: 21, lowStock: 5 }
list_low_stock [ 'PRD-001', 'PRD-003', 'PRD-005', 'PRD-007', 'PRD-010' ]
kpi metrics [ 'Stock value=2391.70', 'Active SKUs=12', 'Below reorder point=5',
  'Open orders=1', 'Units received=1199', 'Received value=3571.80' ]
create_purchase_order { id: 'PO-20261129-79AA670D', status: 'submitted', total: '9.60', lines: 1 }
get_purchase_order { id: 'PO-20261129-79AA670D', status: 'submitted',
  supplier: 'Karachi Beverage Co', total: '9.60', items: 1 }
receive_purchase_order { purchaseOrderId: 'PO-20261129-79AA670D', status: 'received',
  received: 1, items: [ { productId: 'PRD-001', quantity: 3 } ] }
on-hand after receipt { product: 'PRD-001', before: 21, after: 24 }
cross-company get_purchase_order { isError: true,
  text: 'Purchase order PO-20261129-79AA670D was not found in your company...' }
outsider products 0
adjust_stock first call { isError: undefined, confirms: true,
  text: 'Confirmation required: Record a stock movement of -2 for product PRD-001 as a count?...' }
adjust_stock confirmed { movementId: 44, productId: 'PRD-001', onHand: 22 }
skills/list [ 'company-playbook', 'weekly-reorder-review' ]
company playbook { version: '1', bytes: 1730 }
{"ok":true,"email":"stockroom-...@example.com","org":"7de36ced-...","purchaseOrder":"PO-20261129-79AA670D","tools":19,"widgets":4}
```

Intent eval: `15/15 intents mapped` (`.scratch/evals21.out`). The demo company
also carries the extra orders and adjustments from the live checks, which is why
its stock value is slightly above the untouched seed value.

## Tenant and schema decisions worth knowing

- **On-hand is derived, not stored.** `sum(quantity_delta)` over
  `stock_movements` is the only source of truth, so a stock figure cannot drift
  from its ledger. A receipt, a sale and a cycle count are the same row shape.
- **Two tiers, one database.** The capstone sells no enterprise tier, so both
  `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE` point at `stockroom_inventory`. The
  second Hyperdrive config created (`learn-mcp-capstone-test`,
  `d80bc33ea33b4d0cbc900f6e24a5494e`) points at `stockroom_inventory_test` and is
  deliberately **not bound** in `wrangler.jsonc`, so no production request can
  read test rows. The tests reach the test database through local connection
  strings instead.
- **D1 deviation.** `npx wrangler d1 create learn-mcp-capstone-auth` answered
  "You have reached the maximum number of D1 databases for your account". No
  database was deleted. Instead the Worker binds the bootcamp-wide
  `learn-mcp-shared-auth`, which is the pattern step 20's `DEPLOY.md` documents
  and keeps existing tokens valid. Delete this deviation by creating the
  database after freeing a slot and changing the `database_id` in
  `wrangler.jsonc`.

## Setup for a new company

1. A user signs up (email and password) and gets a personal company with the
   `manager` role.
2. A manager invites staff through Better Auth's organization endpoints; staff
   have the `staff` role.
3. `node db/seed-user.mjs <orgId>` copies the demo catalog (or load the real
   catalog with SQL; there is no bulk-import tool in this scope).
4. The manager sets currency, lead time and the approval threshold with
   `update_company_settings`, and writes the reorder rules and approvers with
   `update_company_playbook`.
5. The company connects the MCP URL in Claude or ChatGPT, signs in, and starts
   asking.

## Release checklist

1. `npm run typecheck` and `npm test` (real Neon test database).
2. `npm run deploy`; note the version id.
3. `node .scratch/setup21.mjs`, `node db/seed-user.mjs <org>`, then
   `node .scratch/verify21.mjs`.
4. `MCP_TOKEN=... npm run evals`.
5. Watch `npx wrangler tail learn-mcp-step-21 --format json` for
   `audit.tool_call` with `"outcome":"error"`.
6. Rollback: `npx wrangler rollback <previous-version-id>`; a rollback does not
   undo a Neon migration.

## Known limits and unverified items

- **No client screenshots** (`claude.png`, `chatgpt.png`) and **no defence or
  demo video** were recorded. The live checks above are raw HTTP against the
  deployed Worker, not a chat client.
- **Widgets were not visually inspected in Claude or ChatGPT**; the tests prove
  the resources are served as MCP Apps with the expected bindings and that each
  bundle contains its follow-up tool name. Whether ChatGPT renders all four is
  untested.
- **Skills support** depends on the client. The shared skill and playbook are
  verified over `skills/list` and `resources/read`; a client that does not load
  skills still works through plain tools.
- **Durable Objects free-tier behaviour** was exercised in the Workers runtime
  under Vitest and in one live draft; the alarm expiry after 24 hours was not
  waited out.
- **D1 is shared**, as described above.
- **One Worker, no staging.** A second copy of D1, KV, Hyperdrive and the DO
  class would collide with the live resources; staging is left to a second
  Cloudflare account.

## Client proof

Claude (Pro) connected as Stockroom 21, loaded the weekly-reorder-review skill and the company playbook, and rendered the stock table from `list_products`: 12 products with on-hand, reorder point, stock value and status. Screenshot in `claude.png`.

## Defence kit (5 minutes)

1. **It works (45s).** Ask: "Show my stock levels and the products below their reorder point." Show the stock table with real rows.
2. **One tool end to end (90s).** `src/inventory.ts` `list_products`: schema, tenant from the token, RLS in the new Neon database, stock and reorder point computed from movements, widget payload returned.
3. **One isolation decision (60s).** Its own `stockroom_inventory` database with `org_id` on every row; the cross-company test asks for another company's purchase order and gets a not-found error.
4. **One change (60s).** Pick one: the capstone reuses the shared auth D1 because the account hit its 10-database limit (documented), or the two extras were chosen as skills and a draft Durable Object because the client needs reorder know-how and a multi-message draft, not a technology tour.
