# Step 15: Events

Live MCP URL: `https://learn-mcp-step-15.proximalinkpk.workers.dev/mcp`

## What was built

- The Events extension (`io.modelcontextprotocol/events`), served ahead of the SDK like Tasks in step 14:
  - `events/list` returns `order.created` and `sales.threshold_reached` with `poll` and `webhook` delivery.
  - `events/poll` reads the caller's company log from a cursor. A `null` cursor starts from now and returns a fresh cursor, `maxEvents` caps a batch, `hasMore` and `nextPollMs` follow the spec.
  - `events/subscribe` and `events/unsubscribe` register an HTTPS webhook with a `whsec_` secret and a clamped TTL.
- A durable `events` table in the `step_15` schema under forced row-level security, plus `webhook_subscriptions`.
- `create_order` emits `order.created` with the order id, customer name and total, never the full customer record.
- `sales.threshold_reached` fires once per company month when month-to-date sales reach the threshold in company settings. The last crossing is claimed in the caller's `UserState` Durable Object, and the event id is deterministic (`threshold:<month>:<threshold>`) so a second user cannot emit it twice.
- Webhook fan-out goes through the `sales-events` Queue, so a slow callback never blocks the tool call. Deliveries are signed with Standard Webhooks HMAC-SHA256 (`webhook-id`, `webhook-timestamp`, `webhook-signature`) and retried by the Queue on a non-2xx.
- `list_recent_events` is the fallback tool for clients without the extension.

## Tenant safety

- Every event and subscription row carries `org_id`, and the extension reads and writes through the tenant transaction, so row-level security filters both.
- A poll cursor is a global sequence number, but the query filters `org_id` before the cursor, so one company's cursor can never reveal another company's rows.
- Subscriptions are keyed by a hash of company, user, event name and URL, so another company cannot unsubscribe or rotate a secret.
- The queue consumer re-reads the event and subscriptions as the tenant, and only posts to public HTTPS URLs.

## Verified live

- `server/discover` advertised tasks, events and skills.
- `events/list` returned both types with `poll+webhook`.
- A null cursor returned no events and a fresh cursor; after `create_order`, the next poll returned exactly one `order.created` with the new order id, and the poll after that returned none.
- `list_recent_events` returned the order event and the threshold event.
- The threshold check with a second order produced one `sales.threshold_reached` for the month, and a third order produced none.
- A second company polled from cursor `0` and saw no events, and its fallback tool was empty.
- Unauthenticated `/mcp` returned 401.
- Claude (Pro) connected as "Stockroom 15" and `list_recent_events` returned the four real events, including the threshold one. Screenshot in `claude.png`.
- `npm run typecheck` clean; `npm test` 94/94 in 11 files.

## Commands

```bash
npm run db:migrate:all
npm run typecheck
npm test
npm run deploy
# secret set with: wrangler secret put BETTER_AUTH_SECRET
node .scratch/setup15.mjs
npm run db:seed-user -- <orgId>
VERIFY_EMAIL=<email> node .scratch/verify15.mjs
```

## Unverified

- No ChatGPT screenshot for this step. The fallback tool was proven in Claude and over MCP with a real OAuth token.
- Webhook delivery was implemented and its signing is unit-level, but no live endpoint was called in this run. The Queue retry path is exercised only when a callback fails.

## Defence kit (3 to 4 minutes)

1. **It works (45s).** Ask: "List my recent events." Show the four events, including `sales.threshold_reached`.
2. **One tool end to end (90s).** `src/events.ts`: `events/poll` reads the company log by cursor, `insertEvent` writes with a deterministic id, the Queue fans out webhooks, and `create_order` emits `order.created` after commit.
3. **One isolation decision (60s).** Every event and subscription row carries `org_id`; the poll filters the company before the cursor, and subscriptions are keyed by a hash of company, user, name and URL. Test: the second company polling from cursor 0.
4. **One change (45s).** A failed event must not fail an order that is already committed: the tool logs and names the failure instead of throwing, and the threshold event id is deterministic so two users cannot emit the same crossing twice.
