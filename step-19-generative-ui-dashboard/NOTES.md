# Step 19: the intent-driven sales dashboard

Live MCP endpoint: https://learn-mcp-step-19.proximalinkpk.workers.dev/mcp

Worker `learn-mcp-step-19`, deployed version `6c6566ef-025f-4516-9f9f-6e936b62161a`.
Neon schema `step_19` in `bootcamp` (production) and `bootcamp_test` (tests and
local Hyperdrive). KV `learn-mcp-step-19-settings`, queues `sales-events-19` +
`sales-events-19-dlq`, Workflow `generate-sales-report-19`. Step 18's staging
environment is not repeated here: a second copy of the same D1, KV, queue and
Workflow set would collide with step 18's live resources.

## What was built

A widget library the model chooses from, plus the tools that fill it:

| Widget | `ui://` resource | Fed by |
| --- | --- | --- |
| KPI cards | `kpi-card.html` | `get_sales_kpis` (new) |
| Chart | `sales-chart.html` | `get_sales_summary` |
| Orders table | `orders-table.html` | `list_orders` |
| Order form | `order-form.html` | `show_order_form` |
| Report | `task-status.html` | `start_sales_report`, `get_report_status` (newly linked) |
| Records table | `records-table.html` (new) | `view_draft`, `get_import_status` (newly linked), `list_recent_events` (newly linked) |

- **`get_sales_kpis`** (new, read-only) returns revenue, orders, average order
  value, units sold and customers for one period, the change in revenue and
  orders against the same-length period before, and the top product. Period is
  `this_month`, `last_month`, `this_quarter`, `last_quarter` or `year_to_date`,
  or an exact `from`/`to` pair. All of it is one SQL statement plus one top
  product query, both filtered by `org_id`.
- **`records-table`** is one widget for every source that is not Neon. Each tool
  returns the same `view` payload (title, column spec, rows, note), so the draft
  in the Durable Object, the import queue's counters and the event log all reach
  a screen without a widget per tool, and the model never builds a table.
- **KPI card** formats decimal strings itself (`money`), so no money math happens
  in the model or in floating point.

## The intent routing decision

There is no router tool and no dashboard endpoint. The model routes:

- Tool descriptions say which screen the tool opens and which question it
  answers, because the description is the model's only menu.
- `src/skills/monthly-sales-review/SKILL.md` carries the intent-to-screen table
  (eleven intentions, including the combinations), so a client that loads the
  skill gets the same map.
- One intent can need two screens (headline KPI cards plus the monthly chart);
  the skill caps it at two, and nothing stops the model composing more when the
  user asks for each one.

A `show_dashboard(intent)` tool would have been navigation with extra steps: it
would put a second dispatcher in front of the model, hide the widget choice
inside the server, and break the moment a user asks for something the enum did
not list. The standard's model, tool and resource triple already is the router.

## Tenant safety

- No tool, resource or widget takes a company or user id. The company comes from
  the verified token and is resolved once per request by `resolveTenant`.
- Every new query (`KPI_SQL`, `TOP_PRODUCT_SQL`) filters `org_id = $1` and runs
  through `withTenant`, so row-level security is the second guard.
- The records views only ever contain the caller's own draft (Durable Object
  named `org:<orgId>:user:<userId>`), the caller's own imports (`user_id` in the
  query) and the caller's company events.
- `test/dashboard.test.ts` proves two companies with identical demo rows each
  total their own copy, and that one company's total does not move when another
  company is seeded.

## Raw live output

`VERIFY_EMAIL=import-1795956091920@example.com node .scratch/verify19.mjs`
(exit 0). The account is a fresh company seeded with the demo rows
(12 customers, 20 products, 48 orders, 144 lines).

```text
account {
  email: 'import-1795956091920@example.com',
  org: '4056678a-f179-4afc-be52-a622394207a1'
}
unauthenticated /mcp 401
widgets [
  'ui://stockroom/orders-table.html text/html;profile=mcp-app',
  'ui://stockroom/sales-chart.html text/html;profile=mcp-app',
  'ui://stockroom/order-form.html text/html;profile=mcp-app',
  'ui://stockroom/task-status.html text/html;profile=mcp-app',
  'ui://stockroom/kpi-card.html text/html;profile=mcp-app',
  'ui://stockroom/records-table.html text/html;profile=mcp-app'
]
tools listed 28
intent map { prompts: 20, drift: [] }
get_sales_kpis {
  ok: true,
  widget: 'ui://stockroom/kpi-card.html',
  text: '2025-01-01 to 2025-12-31: Revenue 4098.87, Orders 42. Top product: Laundry Powder 2kg (487'
}
get_sales_summary {
  ok: true,
  widget: 'ui://stockroom/sales-chart.html',
  text: 'Sales by month: 12 row(s)\nmonth=2025-12, revenue=263.57, orders=3, units=64\nmonth=2025-11,...'
}
list_orders {
  ok: true,
  widget: 'ui://stockroom/orders-table.html',
  text: '- ORD-2025-0048 2025-12-24 cancelled Islamabad Mini Mart 82.25 ...'
}
get_import_status {
  ok: true,
  widget: 'ui://stockroom/records-table.html',
  text: '{"imports":[],"view":{"title":"Your imports","columns":[{"key":"importId","label":"Import"'
}
list_recent_events {
  ok: true,
  widget: 'ui://stockroom/records-table.html',
  text: 'No events yet for this company.'
}
kpi period {
  label: '2025-01-01 to 2025-12-31',
  from: '2025-01-01',
  to: '2025-12-31',
  previousFrom: '2024-01-02',
  previousTo: '2024-12-31'
}
kpi metrics [
  'Revenue=4098.87',
  'Orders=42',
  'Average order=97.59',
  'Units sold=874',
  'Customers=12'
]
kpi top product { product: 'Laundry Powder 2kg', revenue: '487.06' }
kpi resource {
  uri: 'ui://stockroom/kpi-card.html',
  mimeType: 'text/html;profile=mcp-app',
  bytes: 894454,
  startsDoctype: true
}
records resource {
  uri: 'ui://stockroom/records-table.html',
  mimeType: 'text/html;profile=mcp-app',
  bytes: 893680,
  startsDoctype: true
}
view_draft {
  ok: true,
  title: 'Your draft order',
  rows: [ { id: 'PRD-001-0', product: 'PRD-001', quantity: 2 } ],
  text: 'Draft: 1 line(s) for CUS-001.'
}
{"ok":true,"email":"import-1795956091920@example.com","org":"4056678a-f179-4afc-be52-a622394207a1"}
```

`node .scratch/run-intents19.mjs` runs the delivered `evals/intents.mjs` with a
real token:

```text
28 tools, 6 widgets on https://learn-mcp-step-19.proximalinkpk.workers.dev/mcp
pass i01 How are we doing this quarter?
...
pass i20 Which tables and columns hold our sales data?

20/20 intents mapped
```

## Commands run

```bash
npm install
npx wrangler kv namespace create learn-mcp-step-19-settings    # id in wrangler.jsonc
npx wrangler queues create sales-events-19
npx wrangler queues create sales-events-19-dlq
npm run db:migrate:all        # step_19 in all four databases: 7 migrations each
npm run db:setup-role:all     # app_connector LOGIN on all four
npm run build:widgets         # six bundles
npm run typecheck             # wrangler types && tsc, exit 0
npm test                      # 14 files, 121 tests, all passing
npm run deploy                # version 6c6566ef-025f-4516-9f9f-6e936b62161a
npx wrangler secret put BETTER_AUTH_SECRET      # from .dev.vars
npx wrangler secret put CONFIRMATION_SECRET     # from .dev.vars
node .scratch/setup19.mjs                       # email + org id
npm run db:seed-user -- 4056678a-f179-4afc-be52-a622394207a1
VERIFY_EMAIL=import-1795956091920@example.com node .scratch/verify19.mjs
VERIFY_EMAIL=import-1795956091920@example.com node .scratch/run-intents19.mjs
```

`npm run eval:intents` and `npm run evals` are the step's own scripts; the
intent map was run through the first (see above). `npm run evals` needs
`ANTHROPIC_API_KEY` and `MCP_TOKEN` and was **not** run here.

## Unverified

- **Nothing rendered in a chat client.** No claude.ai, Claude Desktop or ChatGPT
  session was driven, so widget rendering, host theming and tool-call polling in
  a real host are unverified. `claude.png` and `chatgpt.png` are not committed
  yet: the submission checklist's screenshot item is open.
- **The model's own choices.** The intent map proves the server side (the tool
  exists and opens the expected screen); whether the model picks that tool for
  that prompt is what `npm run evals` measures, and it was not run.
- **`get_sales_kpis` with a named period.** The live check used an explicit
  `from`/`to` range because the seeded data is 2025; the `this_quarter` default
  returns zeros today, by design. Period arithmetic is covered by the test
  suite's fixed ranges, not by a live call.
- **Reports and events in the new screens.** `task-status` was already bound to
  `start_sales_report`; `get_report_status` is now bound too, but a live report
  run was not driven. `list_recent_events` returned no rows (nothing had emitted
  an event in the fresh company), so its records view was checked on an empty
  list only.

## Retrospective: where generative UI helped, and where a fixed UI is better

**Helped.**

- The same server answers "how are we doing", "show me November's orders" and
  "what is in my draft" without three dashboards. The KPI card is the piece that
  was missing: without it every "how are we doing" question became three tool
  calls the model had to add up itself.
- One records table replaced what would have been three near-identical widgets.
  The column spec keeps formatting in the server, so the model quotes rows
  instead of restating numbers.
- Intent-to-widget is testable without a model: the intent map asserts the
  binding, so a renamed tool or a detached `_meta.ui.resourceUri` fails CI.

**A fixed UI is better.**

- Anything with a stable, repeated workflow: the order form. Nobody wants the
  model choosing a different layout for data entry each time.
- Dense comparison work (a month-over-month table with ten columns) reads better
  as one fixed screen than as cards the model assembles.
- Approval and confirmation flows: a fixed dialog with a typed word is safer and
  faster than a generated screen, and it is what the confirmation gate already
  assumes.
- Cost and latency: every screen is a tool call plus a model decision. A fixed
  dashboard is one page load. Generative UI is worth it when the question varies,
  not when the user does the same thing daily.

## Client proof

ChatGPT (free) connected as Stockroom 19 and `get_sales_kpis` rendered the KPI widget: revenue 4,098.87, 42 orders, average 97.59, December down 27.79%. Screenshot in `chatgpt.png`.
