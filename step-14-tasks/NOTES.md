# Step 14: Long-running work with Tasks

Live MCP URL: `https://learn-mcp-step-14.proximalinkpk.workers.dev/mcp`

## What was built

- The Tasks extension (`io.modelcontextprotocol/tasks`) around the step 13 report Workflow:
  - `tasks/get`, `tasks/update` and `tasks/cancel`, served ahead of the SDK in `handleAuthenticatedMcp`.
  - `start_sales_report` returns `resultType: "task"` to a client that declares the extension in its request `_meta`; every other client keeps the step 13 `CallToolResult` with a `reportId`.
  - A `tasks` table in the `step_14` schema, under forced row-level security, mapping a task to its report and Workflow instance.
- The approval wait becomes `input_required`: `tasks/get` carries an `inputRequests` elicitation that states the year, order count and revenue, and `tasks/update` with `action: "accept"` sends the Workflow's approval event.
- `tasks/cancel` terminates the Workflow instance and moves the report and the task to `cancelled`.
- A `TaskStatus` widget (`ui://stockroom/task-status.html`) bound to `start_sales_report`, polling `get_report_status` and showing a progress bar, the current step, and the finished monthly summary.
- `server/discover` advertises `io.modelcontextprotocol/tasks` through `registerCapabilities`.

## Why the extension is implemented here

`@modelcontextprotocol/server` 2.4.0 ships the Tasks types but no runtime: its own types mark the task methods as 2025-11-25 wire vocabulary with no SDK runtime, and the 2026-07-28 codec deletes `execution.taskSupport` and `capabilities.tasks`. So this step speaks the extension's JSON-RPC itself, in `src/tasks.ts`. The step 13 tools stay as the fallback, which is what the README asks for.

The deployed Worker needs the 2026-07-28 revision on the wire: requests must send `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method`, and the per-request `_meta` envelope (`io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities`). Without the header the server answers in the 2025 era, where `server/discover` does not exist.

## Tenant safety

- A task id is checked with `org_id` and `task_id` together. Another company gets "Task ... was not found for this company" from both `tasks/get` and `tasks/cancel`.
- Only the user who started the task can answer its `input_required` request.
- Answering re-checks membership and the admin role at that moment, and the Workflow re-checks again before publishing.
- `tasks/get` on a waiting task re-checks the starter's membership. A removed starter's task is cancelled with a clear reason and the report is marked `refused` instead of waiting out the one hour approval timeout.
- The Workflow's timeout and publish updates now carry status guards, so a cancel cannot be overwritten by a late `failed` or `published`.

## Verified live

- `server/discover` advertised `{"io.modelcontextprotocol/tasks":{},"io.modelcontextprotocol/skills":{}}`.
- `start_sales_report` with the extension returned `resultType: "task"`, a task id and `pollIntervalMs: 2000`.
- The task reached `input_required` with one `approval` elicitation: "The 2025 sales report is ready: 42 orders, revenue 4098.87. Publish it?".
- `tasks/update` accepted the answer; the task reached `completed` with the summary in `result.structuredContent`.
- A second company got "not found for this company" from `tasks/get` and from `tasks/cancel`.
- A second task was cancelled while it waited: `tasks/cancel` acked and `tasks/get` returned `cancelled`.
- A client without the extension got the step 13 result: `resultType: "complete"` and a `reportId`.
- Unauthenticated `/mcp` returned 401.
- ChatGPT (Free plan) connected as a custom MCP server after signing in through this server's OAuth pages. `list_my_companies` returned the seeded company with its id and the admin role. Screenshot in `chatgpt.png`.
- `npm run typecheck` clean; `npm test` 88/88 in 10 files.

## Commands

```bash
npm run db:migrate:all
npm run typecheck
npm test
npm run deploy
# secret set with: wrangler secret put BETTER_AUTH_SECRET
node .scratch/setup14.mjs
npm run db:seed-user -- <orgId>
VERIFY_EMAIL=<email> node .scratch/verify14.mjs
```

## Unverified

- Tasks itself inside a client UI. ChatGPT exposed the plain tools; the task handle path was proven over MCP with a real OAuth token. The step 13 tools remain the client-facing fallback.
- Claude screenshot. The server was proven in ChatGPT, not yet in Claude for this step.
- The removed-user case is covered by `test/tasks.test.ts` against the real database, not by a live probe.
