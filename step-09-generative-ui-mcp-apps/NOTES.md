# Step 09: Generative UI with MCP Apps

Live MCP URL: `https://learn-mcp-step-09.proximalinkpk.workers.dev/mcp`

## What was built

- Three MCP Apps widgets, each bundled into one self-contained `ui://` resource with React 19 and the apps SDK inline, so the sandbox needs no network:
  - `ui://stockroom/orders-table.html` for `list_orders`
  - `ui://stockroom/sales-chart.html` for `get_sales_summary`
  - `ui://stockroom/order-form.html` for `show_order_form`
- Every tool points at its widget through `_meta.ui.resourceUri`, and the order form calls `create_order` back through the host, so a person can enter an order without the model composing it from chat.
- Widgets use host CSS variables, fonts and color scheme, so they follow Claude's or ChatGPT's theme instead of imposing their own.

## Tenant safety

- A widget never talks to the network. It only calls tools through the host, and every one of those calls carries the same authenticated company; the Worker re-checks membership on each request.
- The form lists only the caller's own customers and products. Company A's order was visible to A and not to B in the live check.

## Verified live

- `resources/list` returned three `ui://` resources with `text/html;profile=mcp-app`.
- `resources/read` returned each bundle: a doctype, a `#root` node, no `<script src>`, over 100 KB of bundled code.
- The order form's bundle contains the `create_order` call.
- A widget-path `create_order` wrote `ORD-20261128-B4FC4839` for 241.00.
- Company B could not see company A's order.
- Unauthenticated `/mcp` returned 401 with a `resource_metadata` challenge.
- 64 tests in this step's suite; 11 of 12 tables under forced row-level security.

## Commands

```bash
npm run db:migrate:all
npm run typecheck
npm test
npm run deploy
```

## Unverified

- No host session: the iframe sandbox, host theming and a real button click inside Claude were not exercised, because there is no captured client screenshot for this step.
- 214 KiB gzipped per widget is above the bootcamp's guidance to keep widget payloads small. It works, but it is the known cost of bundling React into each resource.

## Client proof

ChatGPT (free) connected as Stockroom 09 and rendered the orders table from `list_orders`: three real orders with customer, status and total. Screenshot in `chatgpt.png`.
