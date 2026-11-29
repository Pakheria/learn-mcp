# Step 12 notes

Live URL: https://learn-mcp-step-12.proximalinkpk.workers.dev/mcp

## At-least-once design

`bulk_import_orders` validates the CSV, writes an `imports` row, splits rows into batches of 50 and sends each batch to the `order-imports` queue, then returns the import id. The consumer (`queue()` handler) processes each batch inside one tenant transaction. Idempotency is enforced with deterministic order ids (`IMP-<importId>-R<rowNo>`) and `ON CONFLICT DO NOTHING` on `orders`, `order_items` and `import_rows`, so a retried or duplicate message never creates a duplicate order. Failed rows are recorded in `import_rows` with a reason and counts are recomputed from that table. Retries are configured (max 3) with `order-imports-dlq` as the dead-letter queue.

## Tenant re-check

Every message carries the tenant envelope `{ orgId, userId, requestId }`. The consumer resolves the tier from the control table, opens the tenant transaction for `orgId`, confirms the import belongs to that company, then re-checks `findMemberRole(userId, orgId)` in D1 before any write. A removed or demoted user is refused: the import is marked `refused` with a reason and no orders are written. Cross-company messages find no matching import and return without writing.

## Unverified

- Claude/ChatGPT screenshots (`claude.png`, `chatgpt.png`) not captured.
- Live queue verification succeeded for a processing import (2 rows failed due to missing customers in a fresh company; 1 row succeeded in a seeded company). Duplicate delivery was verified in the Workers runtime test suite, not against the live queue.

## Client proof

ChatGPT (free) connected as Stockroom 12 and rendered the orders table from `list_orders` with real imported rows. Screenshot in `chatgpt.png`.
