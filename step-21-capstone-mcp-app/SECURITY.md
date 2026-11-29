# Security model: Stockroom Inventory

The server holds a distributor's stock ledger and purchase orders. A leak means
a competitor sees the catalog and buying terms; a bad write means real money.
Every control below runs on the request path, before a tool handler, and is
proven by a test in `test/security.test.ts` or `test/isolation.test.ts` unless
marked otherwise.

## Threat model

| # | Risk | Control | Test |
| --- | --- | --- | --- |
| 1 | A staff member performs a manager action | `TOOL_ACCESS` map checked in the request gate, then again inside each handler; role is re-read from D1 on every request | `refuses a manager-only tool for staff before any confirmation is offered` |
| 2 | A token for one company reads another company's rows | Company comes only from the verified token; `org_id` on every row; RLS forced with `USING` and `WITH CHECK` | `data matrix: every table`, `every tool` |
| 3 | A caller writes rows for another company | RLS `WITH CHECK`; connector has no `BYPASSRLS`, owns nothing | `refuses every write for another company` |
| 4 | The connector escapes RLS with TRUNCATE, DDL, a definer function or a view | No `TRUNCATE`, no `CREATE`; definer functions and views are absent and unreachable; `tenants` is read-only | `keeps the connector from TRUNCATE, schema changes and escapes` |
| 5 | A destructive tool runs without the user's consent | Typed elicitation confirmation (`adjust_stock` names the product id, `cancel_purchase_order` names the order id, `clear_reorder_draft` asks for `CLEAR`); two-call fallback for clients without elicitation | `pauses adjust_stock...`, `gives a client without elicitation the two-call fallback token` |
| 6 | A confirmation is replayed by another user, company or tool, or after arguments changed or expiry | HMAC-sealed `requestState` over company, user, tool, argument hash and expiry | `refuses another company's copy`, `refuses a tampered confirmation`, `refuses a confirmation whose arguments changed`, `refuses an expired confirmation` |
| 7 | A supplier or order note carries prompt injection | Notes are omitted from structured content and only appear in text between `<untrusted-data>` markers, with `<` and `>` escaped inside | `marks injected supplier notes as untrusted and never acts on them`, `cannot close the untrusted markers` |
| 8 | A manager's playbook text becomes instructions to the model | Rendered under "Company-supplied data" as blockquotes, after a heading saying it is data; never changes tool choice | `test/skills.test.ts` > `quotes company text as data` |
| 9 | Two quick draft edits lose a line | Durable Object per `org:<orgId>:user:<userId>`, SQLite-backed, serialized per key | `test/inventory.test.ts` > `builds a draft over several calls` |
| 10 | A client loops writes | Per-user limiter (20 writes/minute) in the gate, inside the same Durable Object | `test/inventory.test.ts` > draft tests, gate path in `test/security.test.ts` |
| 11 | A tool error leaks a row that exists in another company | "Not found" is the same message for a missing row and another company's row | `gives the same not-found error for another company's row and a missing row` |
| 12 | Secrets or arguments end up in logs | One audit line per call: company, user, tool, outcome, duration, trace id; no arguments or results | `writes one audit line with the trace id, without arguments...` |
| 13 | A skill or settings answer is cached across companies | Skill cache hint `{ ttlMs: 0, cacheScope: "private" }`; KV keys start `org:<orgId>:` | `marks per-company skill results private`, `serves only the caller's own company playbook` |
| 14 | Tokens are accepted for the wrong audience | Access tokens are bound to `<BETTER_AUTH_URL>/mcp`; invalid tokens get 401 with the RFC 9728 challenge | `answers an invalid bearer token with 401 and a metadata challenge` |

## Least privilege

- Read: company list, settings, products, stock, suppliers, orders, KPIs, the
  reorder form and the draft view.
- Write (staff and manager): create and receive a purchase order, add to and
  clear a draft.
- Manager only: adjust stock, cancel an order, edit settings and the playbook,
  list members.

## Notes

- `quantity_delta` cannot be zero (`CHECK`), so an adjustment always means
  something.
- A purchase order records the catalog cost inside the same transaction, so no
  caller can supply a price.
- The connector password lives in `.dev.vars` and as a Wrangler secret, never in
  a tracked file. `.dev.vars` is gitignored.
- A stock adjustment and a cancellation are the only irreversible money actions;
  both are manager-only and both pause for a typed confirmation.
