# Step 17: Testing, Evals and Observability

Live MCP endpoint: **https://learn-mcp-step-17.proximalinkpk.workers.dev/mcp**

Worker: `learn-mcp-step-17` · Deployed version id `5eccbbce-ee8d-4173-bb12-1950bf209b3c`

## What was built

A copy of the step 16 server, renamed, tested, and instrumented. Step 16 already carried the unit, integration and tenant-isolation suites; this step adds the eval set, the log-to-trace join, custom spans, the observability configuration, CI and `OBSERVABILITY.md`.

- **`evals/tool-selection.json`** (new): 30 realistic prompts from a sales manager and staff, each with the expected tool, and the expected widget where the tool renders one, plus one out-of-scope prompt that should call no tool.
- **`evals/run.mjs`** (new): runs the set through the Claude API's MCP connector (`mcp-client-2025-11-20`), checks which tool the model called, checks the widget bound to it from `tools/list`, prints a pass/fail table and writes `evals/results-automated.md` with a blank manual table for claude.ai, Claude Desktop and ChatGPT. Wired as `npm run evals`.
- **`src/observability.ts`** (new): `runSpan`, `toolSpan` and `currentTraceId`, built on the Workers `tracing` API (`tracing.enterSpan`).
- **Spans wired in**: `mcp.tools/call` around every tool dispatch (`src/index.ts`), `postgres.transaction` around every tenant transaction (`src/db.ts`), `queue.send` around event and import sends (`src/events.ts`, `src/imports.ts`), `workflow.create` around the sales report Workflow (`src/reports.ts`).
- **Log-to-trace join**: the `audit.tool_call` line now carries `traceId` beside the fields it already had, so a log line opens its trace.
- **`wrangler.jsonc`**: `observability.enabled` and `observability.traces.enabled`, so Workers Logs and traces store what the Worker emits.
- **`OBSERVABILITY.md`** (new): log fields, how to search them, the span table, metrics to watch, the commands, and the order to investigate a report.
- **`.github/workflows/ci.yml`** (new): build widgets, typecheck, the cross-tenant suite as its own step, then the full suite, against the separate Neon test branches.
- **`test/observability.test.ts`** (new, 5 tests): span returns the work's value, span rethrows the same error, no arguments in the tool span, the audit line carries the trace id, and the eval set matches the deployed server (all 30 prompts, every expected tool exists, every expected widget is the one bound to that tool).

## Decisions

- **Spans stay identifiers-only.** A span carries the tool name, company id and user id, never arguments, result rows or tokens. The span error records the exception name and message, same rule as the audit line.
- **The trace id is the join, not a second log.** Logs and traces live in different dashboards; the line carries the trace id and the trace view carries the spans.
- **The eval set is a contract the tests enforce.** Running the model costs money and needs a key, but "every expected tool and widget exists" does not, so that half runs in CI on every push. The live eval run is the other half.
- **One CI file inside the step.** The fork keeps each step self-contained, so the workflow ships in the step folder. GitHub only reads workflows from `.github/workflows` at the repository root, so it has to be copied there once to run. That root path is outside this step, so it was not created here.
- All step-16 secrets are unchanged. Every step shares one D1 auth database, so `BETTER_AUTH_SECRET` must be the same value; changing it would invalidate every issued token. `CONFIRMATION_SECRET` is also the same value as step 16.

## Tests

```text
Test Files  13 passed (13)
     Tests  113 passed (113)
```

Baseline copy before the new files: `12 passed (12), 108 passed (108)`. One earlier full run failed 2 of 108 (a `create_order` call in `events.test.ts` and one other file) while opening many short Neon connections; the same run passed in isolation and the next full run passed clean, so it is the known workerd DNS/Neon flake that `vitest.config.ts` already retries once.

Type check: `npm run typecheck` exits 0 (`tsc` after `wrangler types`).

## Live receipts

Deploy:

```text
Uploaded learn-mcp-step-17 (14.61 sec)
Deployed learn-mcp-step-17 triggers (4.82 sec)
  https://learn-mcp-step-17.proximalinkpk.workers.dev
  Producer for order-imports
  Producer for sales-events-17
  Consumer for sales-events-17
  workflow: generate-sales-report-17
Current Version ID: 5eccbbce-ee8d-4173-bb12-1950bf209b3c
```

Live check (`.scratch/verify17.mjs`, based on step 16's verify script):

```text
account {
  email: 'import-1795950320864@example.com',
  org: 'afd702c0-09a8-40d3-9591-4703f2a2d806'
}
unauthenticated /mcp 401
tools listed 27
eval set { prompts: 30, missing: [], wrongWidget: [] }
describe_schema { ok: true, hasStructured: true, text: '18 table(s)\nstep_17.categories: ...' }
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
  text: 'Sales by month: 12 row(s)\nmonth=2025-12, revenue=263.57, orders=3, ...'
}
list_recent_events { ok: true, hasStructured: true, text: 'No events yet for this company.' }
{"ok":true,"email":"import-1795950320864@example.com","org":"afd702c0-09a8-40d3-9591-4703f2a2d806"}
```

Structured log, captured with `npx wrangler tail learn-mcp-step-17 --format json` during the check (one line per call, trace id included):

```text
{"event":"audit.tool_call","time":"2026-11-29T11:05:45.279Z","orgId":"afd702c0-09a8-40d3-9591-4703f2a2d806","userId":"WQ6bPvSg48ra6FclK4M2BG8leIfa11Kv","tool":"list_my_companies","outcome":"ok","durationMs":19,"traceId":"8d8db1956f8ee5ff2171a4846a602800"}
{"event":"audit.tool_call","time":"2026-11-29T11:05:45.883Z","orgId":"afd702c0-09a8-40d3-9591-4703f2a2d806","userId":"WQ6bPvSg48ra6FclK4M2BG8leIfa11Kv","tool":"describe_schema","outcome":"ok","durationMs":84,"traceId":"8e41d7ef2b7d6aef8006b315fc12b640"}
{"event":"audit.tool_call","time":"2026-11-29T11:05:46.121Z","orgId":"afd702c0-09a8-40d3-9591-4703f2a2d806","userId":"WQ6bPvSg48ra6FclK4M2BG8leIfa11Kv","tool":"list_orders","outcome":"ok","durationMs":49,"traceId":"0b73f295d48848d288007e001c734b75"}
{"event":"audit.tool_call","time":"2026-11-29T11:05:46.356Z","orgId":"afd702c0-09a8-40d3-9591-4703f2a2d806","userId":"WQ6bPvSg48ra6FclK4M2BG8leIfa11Kv","tool":"get_sales_summary","outcome":"ok","durationMs":50,"traceId":"378b7a48e18fd47fc40c61903d7cbf2"}
```

The tail wrote 1457 lines across the check; the audit lines above are the tool calls, and the rest are the request/response invocation logs.

## Commands

```bash
npm install
npm run db:migrate:all
npm run build:widgets
npm run typecheck
npm test
npm run deploy
npx wrangler secret put BETTER_AUTH_SECRET   # same value as the other steps
npx wrangler secret put CONFIRMATION_SECRET  # same value as step 16
node .scratch/setup17.mjs
npm run db:seed-user -- <orgId>
VERIFY_EMAIL=<email> node .scratch/verify17.mjs   # with wrangler tail running beside it
ANTHROPIC_API_KEY=... MCP_TOKEN=... npm run evals
```

Infrastructure created for this step: KV namespace `learn-mcp-step-17-settings` (`2877505a82c94506b5424be20e9961cd`), queues `sales-events-17` and `sales-events-17-dlq`, Neon schema `step_17` in both shared branches (7 migrations applied to each of the four URLs) and the enterprise test branch, Workflow `generate-sales-report-17`.

## Unverified

- **The eval run itself was not run.** No `ANTHROPIC_API_KEY` was available, so `npm run evals` was not executed and `evals/results-automated.md` does not contain a live model run. The eval set's contract (30 prompts, all tools and widgets present on the deployed server) was verified live.
- **No manual pass in claude.ai, Claude Desktop or ChatGPT**, so the manual columns in the results table are blank and no `claude.png` or `chatgpt.png` is committed.
- **The trace was not opened in the Cloudflare dashboard.** The tail proved the trace id is emitted on every call; reading the trace back needs the dashboard or an API token that was not available here.
- **CI was not run.** The workflow file is in the step folder and has to be copied to the repository root's `.github/workflows/` to run on GitHub; its Node version (24) and secret names were not exercised.
- **The cross-tenant suite was not run as a separate CI step here**; it passed as part of the full local suite.
- The step-16 flake noted above appeared once and did not reproduce in two later full runs.

## Client proof

ChatGPT (free) connected as Stockroom 17 and `list_orders` returned real orders with the orders table. Screenshot in `chatgpt.png`.
