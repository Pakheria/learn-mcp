# CLIENT.md: Stockroom Inventory

## What this is

A stockroom and purchasing app that runs inside Claude and ChatGPT. Staff ask
what is low, what an order costs, what is on order, or to book a delivery in;
the app answers from the company's live stock ledger and opens the right screen
in the chat. It is sold per company, monthly.

Live endpoint: https://learn-mcp-step-21.proximalinkpk.workers.dev/mcp

## Discovery notes (working assumptions, not a recorded interview)

No client interview was recorded for this build. These are the assumptions the
product is built on, written so a real interview can confirm or change them:

- The stockroom is run by 2 to 10 people. One person orders; the owner approves
  large spend.
- Stock lives in a spreadsheet or a desktop system that only one person keeps
  up to date, so the count is trusted by nobody by Friday.
- The weekly reorder review takes 1 to 2 hours: walk the shelves, check the
  spreadsheet, email two or three suppliers.
- Suppliers have different lead times, payment terms, pack sizes and minimum
  order values. Those live in someone's head.
- The owner wants to approve any order above a threshold, but does not want to
  be in every small order.
- Deliveries arrive against a purchase order and someone marks them in, usually
  a day late.

What would change the build if an interview contradicted it: a company that
needs SSO, a company that buys through one central warehouse (no suppliers), or
one that needs barcode scanning at the shelf (out of scope; that is a separate
mobile build).

## Proposal (one page)

**In scope**

- Sign-in with a company and two roles: staff and manager.
- Products, suppliers and a stock ledger; on-hand is derived from movements.
- Purchase orders: create, read, receive, cancel, with cost taken from the
  catalog at order time.
- Four screens in the chat: stock table, reorder form, purchase-order card and
  an inventory scorecard.
- A weekly reorder review skill, plus a per-company playbook for reorder rules
  and approvers.
- A purchase-order draft that survives several messages.
- Manager confirmation before a stock adjustment or an order cancellation.
- Cross-company isolation, an audit line per tool call, a 15-prompt screen map,
  and 52 automated tests.

**Out of scope**

- Barcode scanning and a mobile app.
- Bulk CSV import of a supplier price list (a separate build).
- Accounts-payable, invoice matching and payment.
- Multi-warehouse transfers.
- SSO, an enterprise dedicated database, webhooks and self-serve card checkout.
- Any client that cannot speak MCP; there is no web front end.

## Price

**USD 99 per company per month**, billed monthly, 2-month minimum. Up to 10
users. Includes the workspace, the four screens, the weekly review skill,
purchase orders and email support. One-time setup and catalog loading: USD 300.

### The costs behind it

| Item | Plan | Monthly |
| --- | --- | --- |
| Cloudflare Workers Paid (Workers, D1, KV, Durable Objects, Hyperdrive) | Paid | USD 5.00 |
| Neon Postgres | Launch | USD 19.00 |
| Domain / TLS | workers.dev subdomain (or a domain already owned) | USD 0.00 |
| **Fixed cost per deployment** | | **USD 24.00** |

All companies share one Worker and one Neon database (row-level security keeps
them apart), so the fixed cost is paid once, not per client. At the included
limits, 20 companies at this usage stay inside Workers and Neon allowances:
about 100k tool calls and under 1 GB of data in total. Above that, Workers
charges USD 0.30 per million requests and Neon's Launch plan includes 10 GB
storage, so the next cost step is storage, not requests.

At 10 companies the deployment costs about USD 24 + a few dollars of usage
against USD 990 of revenue. The price is set by what the weekly review is worth
(two hours a week of a manager's time, and fewer stockouts), not by the
infrastructure bill.

## What was demonstrated

The deployed Worker was exercised over raw MCP with a real company seeded with a
12-product distributor catalog. Recorded results are in `NOTES.md`: products and
low stock from real rows, a scorecard (stock value USD 2,382.10, five products
below reorder point, one open order), a purchase order created, read back and
received (on-hand 18 to 21), another company refused the same order id, and a
stock adjustment that stopped for a typed confirmation before writing.

## Acceptance tests in the client's words

These are the five checks the owner and the stockroom lead should run. **None
has been run with a client yet**, so each is marked NOT RUN, not passed. A pass
means the result was seen in Claude or ChatGPT, not in a script.

| # | In their words | Expected | Result |
| --- | --- | --- | --- |
| 1 | "Ask it what we need to reorder this week and show me the list." | The low-stock screen opens with the products below their reorder point, their supplier and how many are short | NOT RUN |
| 2 | "Build a purchase order for Karachi Beverage Co for the suggested quantities, and show me the total before I send it." | The reorder form opens with suggested quantities and a total; nothing is ordered until Submit | NOT RUN |
| 3 | "Book in the delivery for PO-SEED-0005." | The order card shows the received status and the stock table shows the higher on-hand quantity | NOT RUN |
| 4 | "Change the stock count: we are 12 bags of chai short." | The app asks for the product id as a typed confirmation, then the stock table shows the corrected quantity | NOT RUN |
| 5 | "Ask it about another company's order number." | It says the order was not found in this company, and shows no row from another company | NOT RUN |

When the client runs them, replace NOT RUN with passed or failed, and add what
they said. That record is the point of the test, not the checkbox.

## Known limits to tell the client

- ChatGPT's support for MCP Apps widgets is still rolling out; tools and text
  answers work everywhere.
- A client that does not load skills still gets the whole review through plain
  tools.
- Stock is as good as the movements recorded. Nothing here reads a barcode or a
  shelf count automatically.
- One Worker; there is no staging environment in this deployment.
