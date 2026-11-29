# Step 11: Durable Objects

Live `/mcp` URL: https://learn-mcp-step-11.proximalinkpk.workers.dev/mcp

## Why Durable Objects here
Per-user draft orders and a per-user rate-limit counter need strong consistency across tool calls. Workers KV can be briefly stale and Postgres is the wrong place for short-lived drafts, so a `UserState` Durable Object (SQLite backend) holds each signed-in user's draft and counter. `/mcp` stays stateless via `createMcpHandler`; state lives behind the verified user id.

## Naming rule
Every object is named with `tenantObjectName(ctx)` = `org:<orgId>:user:<userId>` (or `org:<orgId>` for company-wide state). Names come only from the verified tenant context, never from tool input. Cross-company isolation is enforced by the prefix.

## Verified live
- Unauthenticated `/mcp` returns 401.
- `add_to_draft` writes state and `view_draft` reads it back.
- Two users (two companies) do not share draft state.
- State survives across requests; `clear_draft` removes it.
- Per-user rate limit trips with a recoverable error and retry-after.

## Unverified
- Claude and ChatGPT screenshots (`claude.png`, `chatgpt.png`) showing a draft built over several messages, submitted, and the rate-limit error.
- Alarm expiry of a 24-hour-stale draft (not waited out).

## Client proof

ChatGPT (free) connected as Stockroom 11 and rendered the orders table from `list_orders` with real rows. Screenshot in `chatgpt.png`.
