---
name: monthly-sales-review
description: "How to answer a sales question on this server: which screen the user's intent calls for, which tools to call in which order, and how to write the summary. Load it when the user asks how the company did, for a monthly or quarterly review, a sales report, a performance summary, or a dashboard."
---

# Monthly sales review

Use this skill when the user asks how the company did, for a monthly or
quarterly review, or for a sales report. It tells you which screen the request
calls for, which tools to call and in what order. Every tool already reads only
the signed-in user's company, so you never pass a company id.

## 1. Agree the period

Ask which month or quarter, or use the last full one if the user does not care.
Call `get_company_settings` once to learn the company's currency and the month
its fiscal year starts, so the review uses the right year boundary and you print
amounts in the right currency.

## 2. Choose the screen

There is no dashboard to navigate. Pick the screen from the request:

| The user asks | Call | Screen |
| --- | --- | --- |
| How are we doing this quarter? | `get_sales_kpis` | KPI cards |
| How did last month compare with the one before? | `get_sales_kpis` with `period: "last_month"` | KPI cards |
| Show revenue by month for this year | `get_sales_summary` with `groupBy: "month"` | Chart |
| Which products or customers carried the month? | `get_sales_summary` with `groupBy: "product"` or `"customer"` | Chart |
| Show me the orders behind that number | `list_orders` with the same range | Orders table |
| What is pending or cancelled? | `answer_business_question` with `orders_by_status`, then `list_orders` | Orders table |
| Show me what is in my draft | `view_draft` | Records table |
| Is my import finished? | `get_import_status` | Records table |
| Start or check the yearly report | `start_sales_report`, then `get_report_status` | Report widget |
| What happened recently? | `list_recent_events` | Records table |
| Open an order myself | `show_order_form` | Order form |

One intent can need two screens: the KPI cards for the headline and the chart
for the shape. Show at most two, and never the same chart twice.

There is no forecast. If the user asks for one, say the server holds actual
orders only, then show the KPI cards and the monthly chart so they can see the
trend themselves.

## 3. Pull the numbers

Run these in order, one call each, for the same date range:

1. `get_sales_kpis` with the period, or with `from` and `to` for an exact range.
   This opens the KPI cards; leave them on screen, they are the review's
   headline.
2. `get_sales_summary` with `groupBy: "month"` and the period's `from` and `to`.
   This opens the sales chart, the review's main visual.
3. `get_sales_summary` with `groupBy: "product"` for the same range. Use it to
   name the products that carried the month.
4. `get_sales_summary` with `groupBy: "customer"` for the same range. Use it to
   name the customers to protect.
5. `answer_business_question` with `question: "orders_by_status"` for the same
   range. Pending and cancelled orders are the part of the review the totals
   hide.
6. `list_orders` with the same range and a small `limit` when the user wants to
   see the underlying rows. It opens the orders table.

Cancelled orders are excluded from revenue everywhere except
`orders_by_status`. Say so if a cancelled order explains a difference.

## 4. Write the summary

Keep it short: a heading, then four parts.

- **Revenue and orders.** Total revenue, order count and average order value,
  with the change against the previous period that `get_sales_kpis` returns.
- **What moved.** The two or three products and customers that made the
  difference, with figures.
- **What is stuck.** Pending and cancelled orders, and any policy question the
  user should raise.
- **Recommendations.** Two or three concrete next actions, each tied to a
  number above. Never invent a figure: if a tool did not return it, do not
  state it.

Amounts are decimal strings from the database. Format them, do not recompute
them in floating point.

## 5. Do not

- Do not write SQL, and do not ask for a company id: the tools take neither.
- Do not show more than two screens unless the user asks for each one.
- Do not turn a policy question into a guess. If `search_sales_policy` returns
  `abstained: true`, say the policies do not cover it.
- If a company playbook skill is available, read it after this one: it holds
  that company's targets and sign-off steps, and it wins on numbers and steps.
