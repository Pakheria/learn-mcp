# Observability: where to look when something breaks

Step 17 adds three layers: a structured log line per tool call, a Workers trace per request with custom spans around the work a tool does, and the platform metrics that are on by default.

## Structured logs

Every `tools/call` writes one JSON line through `src/security.ts` (`auditToolCall`). Workers Logs stores it, and the Observability page of the Worker searches it.

```json
{"event":"audit.tool_call","time":"2026-11-29T10:40:00.000Z","orgId":"<company>","userId":"<user>","tool":"create_order","outcome":"ok","durationMs":42,"traceId":"<trace>"}
```

| Field | Meaning |
| --- | --- |
| `event` | Always `audit.tool_call`; filter on it to see tool traffic only. |
| `orgId` | The company, from the verified token. |
| `userId` | The user id, never the email, name or token. |
| `tool` | The tool name the client asked for. |
| `outcome` | `ok`, `error`, `refused` (least privilege or rate limit) or `confirmation` (paused for a typed confirmation). |
| `durationMs` | How long the call took, in milliseconds. |
| `traceId` | The trace that carries the same call; paste it in the trace view to follow it. |

The line never carries arguments, results, tokens or full personal data. A log is copied, shipped and read by more people than the database.

Try these in **Workers & Pages → your Worker → Observability → Logs**:

- `event = "audit.tool_call" AND outcome = "refused"` finds a client retrying a tool its role does not allow.
- `event = "audit.tool_call" AND tool = "create_order"` shows one tool's traffic and error rate.
- `event = "audit.tool_call" AND durationMs > 2000` finds slow database calls.

## Traces

`src/observability.ts` wraps named work in spans with the Workers `tracing` API. The spans are children of the request's root span, so the automatic platform spans (fetch, KV, D1, Hyperdrive, Queue, Workflow) sit under them.

| Span | What it covers |
| --- | --- |
| `mcp.tools/call` | One tool call, with `mcp.tool.name`, `tenant.org_id` and `user.id`. |
| `postgres.transaction` | One tenant transaction: company id set, statements, commit. |
| `queue.send` | One Queue send (orders import, event delivery). |
| `workflow.create` | One Workflow instance (the sales report). |

Tracing is enabled in `wrangler.jsonc`:

```jsonc
"observability": { "enabled": true, "traces": { "enabled": true } }
```

In **Observability → Traces**, open the trace by `traceId` from the log line, or filter on a span name. A failing tool marks its span `error` and records the exception message, without arguments or result data.

## Metrics

**Observability → Metrics** shows requests, errors, CPU time and the p50/p99 duration per Worker with no setup. Watch two numbers after a release:

- the error rate for requests to `/mcp`
- the p99 duration of `POST /mcp`, which grows if a tool starts doing too much inside one call

## Commands

```bash
npx wrangler tail learn-mcp-step-17 --format json   # live log stream in the terminal
npx wrangler deployments list                       # when the current version went out
npx wrangler versions view <version-id>             # what a deployment changed
```

`wrangler tail --format json` prints the same `audit.tool_call` lines the dashboard stores, so a failing call can be watched while a client reproduces it.

## Order to investigate

1. Find the failing call in Logs by tool name and `outcome`.
2. Take its `traceId` into Traces and find the span that took the time or failed.
3. If the failure is a database error, the span's attributes and the raw error in Logs name the statement, never the row values.
4. If the model called the wrong tool, the code is fine: run `npm run evals` and read the results table.
