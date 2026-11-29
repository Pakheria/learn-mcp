https://learn-mcp-step-20.proximalinkpk.workers.dev/mcp

# Step 20: Billing and distribution

Deployed Worker `learn-mcp-step-20`, version id
`783ccd74-36f0-432e-abc0-f910bf161c63`.

## What was built

- **Plans in Neon.** `company_plans` holds one row per company with the plan
  and the timestamp of the newest Stripe event applied. Three plans:
  Free, Pro, Team.
- **Per-company usage in a Durable Object.** A company-named object
  (`org:<orgId>`) counts billable tool calls for the calendar month. The
  read-check-write runs inside `blockConcurrencyWhile`, so parallel calls
  queue and cannot pass the limit.
- **A plan check before every tool call.** The request gate resolves the
  company from the verified token, reads its plan, and counts the call. At the
  limit it returns a recoverable message with the reset date and the upgrade
  path. The plan screen and the upgrade path are never metered.
- **`get_my_plan` and the plan card.** Shows plan, used/limit, reset date,
  whether reports are included, and the upgrade options. The widget has no
  checkout form.
- **`upgrade_plan`.** Admin only. A client that supports elicitation gets a
  URL-mode `input_required` request that opens Stripe Checkout, with a sealed
  `requestState`. A client without elicitation gets the same Checkout link as
  plain text. The plan changes only when Stripe's webhook confirms payment.
- **Stripe Checkout and webhook.** `POST /api/stripe/webhook` verifies the
  `stripe-signature` HMAC and a five-minute timestamp window, dedupes on the
  Stripe event id, ignores an event older than the plan already applied, and
  resolves the company from the stored Checkout session or subscription, never
  from event metadata.
- **Run-time plan check in the sales-report Workflow.** A report started on a
  paid plan is refused at its next step if the company has dropped to Free.
- **`DISTRIBUTION.md`.** Directory checklist, privacy policy and terms drafts,
  reviewer test account, screenshot list, and the gaps left before submitting.

## Plan and limit decisions

| Plan | Monthly calls | Durable reports | Price |
| --- | --- | --- | --- |
| Free | 200 | No | $0 |
| Pro | 5,000 | Yes | $49 |
| Team | 20,000 | Yes | $149 |

Calls are counted per company, not per user, because the plan protects the
server's cost and the company is the paying unit. The plan screen, the company
list and the upgrade path are exempt, so a company at its limit can still see
usage and reach an upgrade. A durable report is a paid feature, which gives
cancellation a real effect: dropping to Free stops a queued report at its next
run-time check.

## Tenant safety

- The company and user always come from the verified token; no tool accepts a
  company or user id.
- Plans live under the same row-level security policy as every other business
  table (`USING` and `WITH CHECK` on `app.tenant_id`).
- Usage lives in a Durable Object named from the company id, so one company's
  calls cannot increment another's counter.
- The webhook resolves the company from the session id recorded at checkout,
  not from the event body. A Metadata field naming another company is ignored.
- Duplicate Stripe events are a no-op; a late event cannot undo a newer plan.
- Tests prove: another company's plan is never read, a member cannot upgrade,
  a session for A cannot change B, duplicates apply once, a late event loses,
  and 25 parallel calls allow exactly 10 when the limit is 10.

## Raw live outputs

```
unauthenticated /mcp 401
widgets [ 7 resources, all text/html;profile=mcp-app ]
ui://stockroom/plan-card.html text/html;profile=mcp-app
tools listed 30
intent map { prompts: 20, drift: [] }
get_sales_kpis: Revenue 4098.87, Orders 42, top product Laundry Powder 2kg
get_sales_summary: 12 rows (2025)
list_orders: 3 orders (page)
get_my_plan widget ui://stockroom/plan-card.html
get_my_plan {
  ok: true, plan: 'Free', used: 9, limit: 200, reports: false,
  text: 'Plan Free: 9/200 tool calls used in 2026-11. Usage resets on 2026-12-01. Durable sales reports are not included. Upgrade to the Pro plan (5,000 calls per month)...'
}
upgrade_plan {
  isError: true,
  text: 'Stripe is not configured: the STRIPE_SECRET_KEY secret is missing on this Worker. Run `wrangler secret put STRIPE_SECRET_KEY` with a test-mode key, then try again. Nothing was charged.'
}
plan resource { uri: 'ui://stockroom/plan-card.html', mimeType: 'text/html;profile=mcp-app', startsDoctype: true }
{"ok":true,"email":"import-1795960432162@example.com","org":"8fc8739a-5975-407a-8333-c0e159f72449"}
```

## Commands run

```bash
rsync -a --exclude README.md --exclude NOTES.md --exclude node_modules \
  --exclude .wrangler --exclude dist --exclude .dev.vars --exclude .scratch \
  ../step-19-generative-ui-dashboard/ ./
npm install
npx wrangler kv namespace create learn-mcp-step-20-settings
npx wrangler queues create sales-events-20
npx wrangler queues create sales-events-20-dlq
npm run db:migrate:all
npm run build:widgets
npm run typecheck
npm test
npm run deploy
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put CONFIRMATION_SECRET
node .scratch/setup20.mjs
npm run db:seed-user -- 8fc8739a-5975-407a-8333-c0e159f72449
VERIFY_EMAIL=import-1795960432162@example.com node .scratch/verify20.mjs
```

Test suite: **15 files, 130 tests, all passing**.

## Stripe: what is verified and what is not

Verified without Stripe's network:

- Signature verification, bad-signature refusal, duplicate handling,
  out-of-order handling, session-to-company resolution, non-admin refusal,
  concurrent limit enforcement, and cancellation stopping a queued report.
- The missing-key path returns a clear recoverable error naming
  `STRIPE_SECRET_KEY`.

**Not verified: a real Stripe checkout, a real webhook delivery, and a real
plan change.** There is no Stripe key in this repo, and no test or live call
contacted Stripe. This is recorded as unverified on purpose.

## Missing pieces for live Stripe

Secrets and variables on the Worker:

1. `npx wrangler secret put STRIPE_SECRET_KEY` with a **test-mode** secret key.
2. `npx wrangler secret put STRIPE_WEBHOOK_SECRET` with the signing secret
   Stripe shows for the endpoint.
3. Set `STRIPE_PRICE_PRO` and `STRIPE_PRICE_TEAM` in `wrangler.jsonc` (plain
   vars) to the test-mode price ids.

Stripe dashboard steps:

1. Create products and monthly prices for Pro and Team in test mode.
2. Add a webhook endpoint at
   `https://learn-mcp-step-20.proximalinkpk.workers.dev/api/stripe/webhook`
   subscribed to `checkout.session.completed` and
   `customer.subscription.deleted`.
3. Copy the endpoint's signing secret into `STRIPE_WEBHOOK_SECRET`.
4. Run a test purchase and confirm `get_my_plan` shows the new plan after the
   webhook arrives, then cancel and confirm it returns to Free.

No client screenshots are claimed. The directory submission in
`DISTRIBUTION.md` is a draft and has not been submitted.

## Client proof

ChatGPT (free) connected as Stockroom 20 and `get_my_plan` returned the Free plan with 20,000 calls, 4.5% used, and the honest Stripe-not-configured limit. Screenshot in `chatgpt.png`.
