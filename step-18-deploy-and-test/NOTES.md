# Step 18: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

Live MCP endpoint: **https://learn-mcp-step-18.proximalinkpk.workers.dev/mcp**

Worker `learn-mcp-step-18`. Deploy version id `8d591e76-d4db-4590-aa8d-ddad70bc342f`;
the live version is `6a3b639a-9ae2-46f1-8a85-8ce6eee18a3f` because each secret
write creates a new version (`wrangler deployments list`). Staging Worker
`learn-mcp-step-18-staging` is configured but not deployed (see **Unverified**).

## What was built

A copy of the step 17 server, renamed and deployed, plus the production
configuration the step asks for:

- **Production Worker** `learn-mcp-step-18` with its own KV namespace
  (`learn-mcp-step-18-settings`), event queue (`sales-events-18` plus
  `sales-events-18-dlq`) and Workflow (`generate-sales-report-18`). The
  `order-imports` producer is unchanged; all steps share that queue.
- **Staging environment** in `wrangler.jsonc` (`env.staging`) with its own auth
  D1, KV namespace, queues, Workflow and Hyperdrive configs, pointed at the
  Neon test branches. Wrangler does not inherit these bindings per
  environment, so the block repeats them; the top-level block stays production,
  so `npm run deploy` cannot ship staging by accident.
- **`npm run deploy:staging`** and **`npm run d1:migrate:staging`** scripts.
- **CI/CD** in `.github/workflows/ci.yml`: tests on every push, staging deploy
  on `main`, then the eval gate against staging and a production deploy behind
  the `production` GitHub environment's required reviewer.
- **`DEPLOY.md`**: release checklist, rollback (including the practice
  rollback), gradual rollout, custom-domain steps, and the cross-client test
  plan covering all 27 tools and the four widgets.
- **Queue routing fix**: the consumer picks the events handler by queue-name
  prefix (`sales-events-`), so staging's `sales-events-18-staging` takes the
  same path as production. Step 17's exact-name check would have sent staging
  events to the import handler.
- No custom domain was bought or configured. The Worker uses
  `learn-mcp-step-18.proximalinkpk.workers.dev`; `DEPLOY.md` lists the exact
  custom-domain steps and the `BETTER_AUTH_URL` token invalidation that comes
  with them.

Secrets are byte-identical to step 17 except for the two renamed settings.
`diff` of this step's `.dev.vars` against step 17's shows exactly two changed
lines: `BETTER_AUTH_URL` and `STEP_SCHEMA`. `BETTER_AUTH_SECRET` and
`CONFIRMATION_SECRET` are unchanged, because every step shares one auth D1 and
rotating the auth secret would sign out users of every step.

## Deploy facts

Production bindings from `npm run deploy`:

```text
env.USER_STATE (UserState)                                                  Durable Object
env.SALES_REPORT (GenerateSalesReportWorkflow)                              Workflow
env.SETTINGS_KV (28f2d2d850da4d81b82f800a9a36d316)                          KV Namespace
env.ORDER_IMPORTS (order-imports)                                           Queue
env.EVENT_DELIVERY (sales-events-18)                                        Queue
env.DB (learn-mcp-shared-auth)                                              D1 Database
env.HYPERDRIVE (02263e7f3559462e8679fdc5ae1063fc)                           Hyperdrive Config
env.HYPERDRIVE_ENTERPRISE (8de5c566977d45fa83195001c8a66751)                Hyperdrive Config
env.AI                                                                      AI
env.BETTER_AUTH_URL ("https://learn-mcp-step-18.proximalink...")            Environment Variable
env.STEP_SCHEMA ("step_18")                                                 Environment Variable
env.EMBEDDER ("ai")                                                         Environment Variable

Uploaded learn-mcp-step-18 (19.84 sec)
Deployed learn-mcp-step-18 triggers (6.10 sec)
  https://learn-mcp-step-18.proximalinkpk.workers.dev
  Producer for order-imports
  Producer for sales-events-18
  Consumer for sales-events-18
  workflow: generate-sales-report-18
Current Version ID: 8d591e76-d4db-4590-aa8d-ddad70bc342f
```

The two `wrangler secret put` calls then created versions `02a7d23a-0a92-4aba-a4fb-3d7ef36ee66b`
and `6a3b639a-9ae2-46f1-8a85-8ce6eee18a3f`, the latter now serving 100% of
traffic. All three run the same code; the later two differ only in secret
bindings.

Infrastructure created for this step:

| Resource | Name | Id |
| --- | --- | --- |
| KV (production) | `learn-mcp-step-18-settings` | `28f2d2d850da4d81b82f800a9a36d316` |
| Queue | `sales-events-18` | `2427b0efa0bd4fc0952dcbe36a4716cf` |
| Queue (DLQ) | `sales-events-18-dlq` | created |
| Workflow | `generate-sales-report-18` | created by deploy |
| KV (staging) | `learn-mcp-step-18-staging-settings` | `b6191ed946024ea89bd9efb4a849b15a` |
| D1 (staging auth) | `learn-mcp-step-18-staging-auth` | `eb6a6d37-6d5d-4b61-891d-c225b7de8c91` |
| Queue (staging) | `sales-events-18-staging` / `-dlq` | created |
| Hyperdrive (staging) | `learn-mcp-step-18-staging` | `4bcfddadb48d4c5e8c87ccede7c4e43a` |
| Hyperdrive (staging enterprise) | `learn-mcp-step-18-staging-enterprise` | `69138fa19def4be8bd55bfd3719ab4c8` |

Neon: schema `step_18` at 7 migrations in all four connections
(`DATABASE_URL`, `DATABASE_URL_TEST`, `ENTERPRISE_DATABASE_URL`,
`ENTERPRISE_DATABASE_URL_TEST`). The enterprise test branch applied all 7 in
this run; the shared branches already had them.

Staging config check (`npx wrangler deploy --env staging --dry-run`):

```text
Total Upload: 7815.51 KiB / gzip: 1641.54 KiB
Your Worker has access to the following bindings:
env.USER_STATE (UserState)                                                  Durable Object
env.SALES_REPORT (GenerateSalesReportWorkflow)                              Workflow
env.SETTINGS_KV (b6191ed946024ea89bd9efb4a849b15a)                          KV Namespace
env.ORDER_IMPORTS (order-imports)                                           Queue
env.EVENT_DELIVERY (sales-events-18-staging)                                Queue
env.DB (learn-mcp-step-18-staging-auth)                                     D1 Database
env.HYPERDRIVE (4bcfddadb48d4c5e8c87ccede7c4e43a)                           Hyperdrive Config
env.HYPERDRIVE_ENTERPRISE (69138fa19def4be8bd55bfd3719ab4c8)                Hyperdrive Config
env.AI                                                                      AI
env.BETTER_AUTH_URL ("https://learn-mcp-step-18-staging.pro...")            Environment Variable
env.STEP_SCHEMA ("step_18")                                                 Environment Variable
env.EMBEDDER ("ai")                                                         Environment Variable
--dry-run: exiting now.
```

## Tests

```text
 Test Files  13 passed (13)
      Tests  113 passed (113)
EXIT=0
```

Type check: `npx tsc` exits 0 after `wrangler types` regenerated
`worker-configuration.d.ts`.

The first full run failed 2 of 113 in `test/isolation.test.ts` with
`Connection terminated unexpectedly` while opening many short Neon
connections. `test/isolation.test.ts` alone then passed 9/9. The final full run,
after every source and config edit, was green: the figures above are from that
run (`EXIT=0`). This is the same workerd/Neon DNS flake step 17 documented;
`vitest.config.ts` already retries once.

## Live receipts

`node .scratch/setup18.mjs` (real OAuth sign-up, PKCE, consent, token, one
real tool call):

```text
{"email":"import-1795952412554@example.com","org":"b539b358-6ec8-4fd4-b0df-d05fd308966d"}
```

`npm run db:seed-user -- b539b358-6ec8-4fd4-b0df-d05fd308966d`:

```text
seeded b539b358-6ec8-4fd4-b0df-d05fd308966d from org_demo in step_18 (DATABASE_URL)
  customers: 12
  categories: 6
  products: 20
  orders: 48
  order_items: 144
```

`VERIFY_EMAIL=import-1795952412554@example.com node .scratch/verify18.mjs`:

```text
account { email: 'import-1795952412554@example.com', org: 'b539b358-6ec8-4fd4-b0df-d05fd308966d' }
unauthenticated /mcp 401
tools listed 27
eval set { prompts: 30, missing: [], wrongWidget: [] }
describe_schema {
  ok: true,
  hasStructured: true,
  text: '18 table(s)\nstep_18.categories: 3 column(s), 5 constraint(s)\nstep_18.c'
}
list_orders {
  ok: true,
  widget: 'ui://stockroom/orders-table.html',
  hasStructured: true,
  text: '5 order(s)\n- ORD-2025-0048 2025-12-24 cancelled Islamabad Mini Mart 82'
}
get_sales_summary {
  ok: true,
  widget: 'ui://stockroom/sales-chart.html',
  hasStructured: true,
  text: 'Sales by month: 12 row(s)\nmonth=2025-12, revenue=263.57, orders=3, uni'
}
list_recent_events { ok: true, hasStructured: true, text: 'No events yet for this company.' }
{"ok":true,"email":"import-1795952412554@example.com","org":"b539b358-6ec8-4fd4-b0df-d05fd308966d"}
```

The unauthenticated `POST /mcp` returned **401** as required.

`audit.tool_call` lines from `npx wrangler tail learn-mcp-step-18 --format json`
run beside the check (1384 tail lines total; four audit lines captured):

```text
{"event":"audit.tool_call","time":"2026-11-29T11:40:34.033Z","orgId":"b539b358-6ec8-4fd4-b0df-d05fd308966d","userId":"5yibqQO1p5ggOPDkZIOZTWmqtGvA14dB","tool":"list_my_companies","outcome":"ok","durationMs":16,"traceId":"e39156d638b56b81d45a57ad42841bd1"}
{"event":"audit.tool_call","time":"2026-11-29T11:40:34.650Z","orgId":"b539b358-6ec8-4fd4-b0df-d05fd308966d","userId":"5yibqQO1p5ggOPDkZIOZTWmqtGvA14dB","tool":"describe_schema","outcome":"ok","durationMs":50,"traceId":"89157a15e042aa055ed8c7cc7555bef8"}
{"event":"audit.tool_call","time":"2026-11-29T11:40:34.866Z","orgId":"b539b358-6ec8-4fd4-b0df-d05fd308966d","userId":"5yibqQO1p5ggOPDkZIOZTWmqtGvA14dB","tool":"list_orders","outcome":"ok","durationMs":32,"traceId":"c037f69e3b9d3eb8954a2e0def850be9"}
{"event":"audit.tool_call","time":"2026-11-29T11:40:35.039Z","orgId":"b539b358-6ec8-4fd4-b0df-d05fd308966d","userId":"5yibqQO1p5ggOPDkZIOZTWmqtGvA14dB","tool":"get_sales_summary","outcome":"ok","durationMs":34,"traceId":"90f1d65868d26a7ee27e477d14728056"}
```

The log-to-trace join works: every line carries `traceId`, and the ids match
the spans `src/observability.ts` emits.

## Manual cross-client test plan

The full checklist (all 27 tools, four widgets, elicitation, errors, auth) is
in `DEPLOY.md`. This is the short version a person runs against
https://learn-mcp-step-18.proximalinkpk.workers.dev/mcp:

**Claude (claude.ai and Claude Desktop)**

1. Settings → **Connectors** → **Add custom connector**, paste the URL.
2. Complete the OAuth consent screen, then enable the connector in a new chat.
3. Ask "what is my company?" → `list_my_companies` returns the seeded company.
4. Ask "show me my orders" → `list_orders` returns five rows **and the orders
   table widget renders**.
5. Ask "sales by month" → `get_sales_summary` returns twelve rows **and the
   sales chart widget renders**.
6. Ask "describe the schema" → `describe_schema` lists `step_18` tables only.
7. Ask "add 2 boxes of A4 paper to my draft" → `add_to_draft`, then "show my
   draft" → `view_draft` keeps the state in the same chat.
8. Ask "start a sales report" → `start_sales_report`, then `get_report_status`
   until complete; the **task status widget** renders.
9. Ask "remove <member>" → a confirmation form appears (elicitation); cancel
   once and confirm nothing changed, then confirm.
10. Disconnect and reconnect: the old connection stops, and a token minted for
    another step's host is rejected.

**ChatGPT (custom MCP server)**

1. Settings → **Connectors** (Plugins/developer mode) → **Create**, paste the
   same URL and approve consent.
2. Repeat steps 3 to 10 above. Note which widgets ChatGPT renders; MCP Apps
   support is still rolling out there, so a widget may appear as a text result.
   A tool error is a failure; a text-only card is not.
3. Confirm an invalid argument (for example `list_orders` with `limit: -1`)
   returns the same recoverable message as in Claude.

Record a screenshot per client as `claude.png` and `chatgpt.png` in this folder
once run (crop out anything private).

## Commands

```bash
cp ../step-17-testing-and-observability/.dev.vars .dev.vars   # then change 2 lines
npm install
npm run db:migrate:all
npm run build:widgets
npm run typecheck
npm test
npm run deploy
npx wrangler secret put BETTER_AUTH_SECRET        # value from .dev.vars
npx wrangler secret put CONFIRMATION_SECRET       # value from .dev.vars
node .scratch/setup18.mjs                         # prints email + org id
npm run db:seed-user -- <orgId>
VERIFY_EMAIL=<email> node .scratch/verify18.mjs   # with wrangler tail beside it
npm run deploy:staging                            # staging, after its secrets are set
npm run d1:migrate:staging
```

## Unverified

- **No manual pass in claude.ai, Claude Desktop or ChatGPT.** This session had
  no client session available, so the plan above was not executed, and **no
  `claude.png` or `chatgpt.png` exists**.
- **No project defence video** was recorded, and no link is in this file. The
  submission checklist items for client screenshots and the defence video are
  therefore open.
- **CI was not run.** The workflow is in this step folder; GitHub only reads
  workflows from `.github/workflows/` at the repository root, so it must be
  copied there once. Its Node 24 setup, secret names (`STAGING_MCP_TOKEN`,
  `ANTHROPIC_API_KEY`, `CLOUDFLARE_API_TOKEN`) and GitHub environment gates were
  not exercised.
- **The eval run was not executed** against staging or production: no
  `ANTHROPIC_API_KEY` and no staging OAuth token were available. The eval set's
  structural contract was verified live on production (30 prompts, all 27
  tools present, every expected widget bound to its tool).
- **Staging was not deployed.** Its resources exist and its config passes
  `wrangler deploy --env staging --dry-run`, but no staging secrets were
  uploaded and no staging request was made.
- **No practice rollback was performed**, because rolling production back
  would temporarily serve the step 17 build. `DEPLOY.md` has the steps.
- **No custom domain.** The Worker is on `workers.dev`; no DNS or certificate
  was touched.
- **Traces were not opened in the Cloudflare dashboard.** The tail proves the
  trace ids are emitted; reading the spans back needs the dashboard or an API
  token that was not available here.
- The one full-suite flake noted under **Tests** did not reproduce.

## Staging data isolation

The staging Neon binding points at the test Neon databases, because a Neon branch needs the Neon CLI login this account does not have. To keep staging out of the suite's data, staging uses its own schema, `step_18_staging`, in both test databases, created with `STEP_SCHEMA=step_18_staging node db/migrate.mjs --env DATABASE_URL_TEST` and `--env ENTERPRISE_DATABASE_URL_TEST`. `db/migrate.mjs` accepts the `_staging` suffix for exactly this case. Staging can never read or write the production schema `step_18`.

## Client proof

ChatGPT (free) connected as Stockroom 18 and `list_orders` returned real orders with the orders table. Screenshot in `chatgpt.png`.

## Defence kit (3 to 4 minutes)

1. **It works (45s).** Show the live `/mcp` URL and a real tool call in Claude or ChatGPT.
2. **One piece end to end (90s).** `wrangler.jsonc`: default and `env.staging`, separate D1, KV, queues, Workflow and secrets; `DEPLOY.md` release checklist and rollback.
3. **One isolation decision (60s).** Staging uses `step_18_staging` in the test Neon databases, never `step_18` in `bootcamp`, so a staging write cannot touch production rows. The CI workflow gates production on tests plus the eval set.
4. **One change (45s).** The events consumer now matches the `sales-events-` prefix; step 17's exact-name check would have sent staging messages to the production handler.
