---
name: monthly-sales-review
description: "How to prepare a monthly sales review on this server: which tools to call in which order, which widget to show, and how to write the summary. Load it when the user asks for a monthly review, a sales report, a performance summary, or how the company did last month."
---

# Monthly sales review

Use this skill when the user asks how the company did, for a monthly review, or
for a sales report. It tells you which tools to call and in what order. Every
tool already reads only the signed-in user's company, so you never pass a
company id.

## 1. Agree the period

Ask which month, or use the last full month if the user does not care. Call
`get_company_settings` once to learn the company's currency and the month its
fiscal year starts, so the review uses the right year boundary and you print
amounts in the right currency.

## 2. Pull the numbers

Run these in order, one call each, for the same date range:

1. `get_sales_summary` with `groupBy: "month"` and the period's `from` and `to`.
   This opens the sales chart widget; leave it on screen, it is the review's
   main visual.
2. `get_sales_summary` with `groupBy: "product"` for the same range. Use it to
   name the products that carried the month.
3. `get_sales_summary` with `groupBy: "customer"` for the same range. Use it to
   name the customers to protect.
4. `answer_business_question` with `question: "orders_by_status"` for the same
   range. Pending and cancelled orders are the part of the review the totals
   hide.
5. `list_orders` with the same range and a small `limit` when the user wants to
   see the underlying rows. It opens the orders table.

Cancelled orders are excluded from revenue everywhere except
`orders_by_status`. Say so if a cancelled order explains a difference.

## 3. Write the summary

Keep it short: a heading, then four parts.

- **Revenue and orders.** Total revenue, order count and average order value,
  against the same figures for the previous period when the user asked for a
  comparison.
- **What moved.** The two or three products and customers that made the
  difference, with figures.
- **What is stuck.** Pending and cancelled orders, and any policy question the
  user should raise.
- **Recommendations.** Two or three concrete next actions, each tied to a
  number above. Never invent a figure: if a tool did not return it, do not
  state it.

Amounts are decimal strings from the database. Format them, do not recompute
them in floating point.

## 4. Do not

- Do not write SQL, and do not ask for a company id: the tools take neither.
- Do not show more than the three widgets the tools open; there is no chart
  tool to call twice for the same group.
- Do not turn a policy question into a guess. If `search_sales_policy` returns
  `abstained: true`, say the policies do not cover it.
- If a company playbook skill is available, read it after this one: it holds
  that company's targets and sign-off steps, and it wins on numbers and steps.
