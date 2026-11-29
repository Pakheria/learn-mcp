# Running step 19 in production

The production Worker is `learn-mcp-step-19`, served at
`https://learn-mcp-step-19.proximalinkpk.workers.dev/mcp`.

## Environment

| | Production | Local |
| --- | --- | --- |
| Worker | `learn-mcp-step-19` | `wrangler dev` |
| URL | `https://learn-mcp-step-19.proximalinkpk.workers.dev` | `http://localhost:8787` |
| Auth D1 | `learn-mcp-shared-auth` (shared by every step, so issued tokens stay valid) | local D1 seeded from `migrations/` |
| Business data | Neon `bootcamp`, schema `step_19` | Neon `bootcamp_test` |
| Settings KV | `learn-mcp-step-19-settings` | local KV |
| Events queue | `sales-events-19` + `sales-events-19-dlq` | local queue |
| Workflow | `generate-sales-report-19` | local |

Step 18 tested a staging environment. This step does not repeat it: a second
copy of the same D1, KV, queue and Workflow set would collide with step 18's
live resources. There is one Worker and one `wrangler.jsonc` block.

## Secrets

Secrets are set per environment and never live in the repo. The local values
are in `.dev.vars`, which is gitignored; `.dev.vars.example` lists the names.

```bash
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put CONFIRMATION_SECRET
```

`BETTER_AUTH_SECRET` is the same value in every step because they share one
auth D1. Changing it signs out every user of every step at once.
`CONFIRMATION_SECRET` is the key that seals elicitation confirmations: rotate
it to invalidate every outstanding confirmation.

`BETTER_AUTH_URL`, `STEP_SCHEMA` and `EMBEDDER` are plain vars in
`wrangler.jsonc`, not secrets, so they are reviewed in the diff.

## Deploy

```bash
npm run deploy          # build widgets, then wrangler deploy
```

The auth D1 is shared with every step and already migrated. The Neon schema is
created and migrated with `npm run db:migrate:all`, and the connector role's
grants with `npm run db:setup-role:all`.

## Release checklist

Run this for every release, in order. Stop at the first failure.

1. **Version.** Pick the next version (`package.json` `version`). The Worker
   version id Cloudflare prints after deploy is the release id; note it in
   `NOTES.md`.
2. **Changelog.** Write one line per user-visible change (new tool, changed
   input schema, changed error). Tool descriptions are prompts, so a reworded
   description is a release note.
3. **Green build.** `npm run build:widgets && npm run typecheck && npm test`
   locally, including `test/isolation.test.ts`.
4. **Intent map.** `MCP_TOKEN=... npm run eval:intents` checks that every tool
   still opens the widget the skill says it opens.
5. **Eval gate.** `npm run evals` sends the prompts to a model and exits
   non-zero if any prompt picks a different tool or widget.
6. **Approval.** Approve the `production` environment in GitHub. That is the
   manual gate; nothing deploys to production before it.
7. **Deploy.** CI runs `npm run deploy` and prints the production version id.
8. **Watch, for 15 minutes.** `npx wrangler tail learn-mcp-step-19 --format json`
   for `audit.tool_call` lines with `"outcome":"error"`, Workers metrics for
   error rate and p95, and the traces for slow `postgres.transaction` or
   `workflow.create` spans (see `OBSERVABILITY.md`). To roll back, jump to
   **Rollback**.
9. **Record.** Version id, eval pass count and any client difference go in
   `NOTES.md`.

## Rollback

Code rolls back in one step; data does not.

```bash
npx wrangler deployments list                              # find the last good version
npx wrangler rollback <version-id>
```

A rollback swaps the Worker code. It does **not** undo a D1 or Neon migration,
and it does not restore rows. If a release included a migration, roll forward
with a new migration instead of rolling back, and keep the old code shape
compatible (add columns before code reads them).

Practice the rollback once before you need it: deploy a trivial change, note
the version ids from `wrangler deployments list`, run `wrangler rollback
<previous-id>`, confirm the old version id is live with `wrangler deployments
list`, then deploy the change again.

Gradual rollout: in the Cloudflare dashboard open the Worker's **Deployments**
tab and split traffic between two versions, raising the percentage in steps
and watching errors between them. The CLI equivalent (`wrangler versions
upload`, then `wrangler versions deploy`) takes a percentage prompt; check
`npx wrangler versions deploy --help` on your installed Wrangler before relying
on the flags.

## Custom domain

This step ships on the `workers.dev` hostname
`learn-mcp-step-19.proximalinkpk.workers.dev`. No custom domain is configured
here; buying one and changing DNS are account actions, not code. The exact
steps when you want one:

1. Add the zone to the same Cloudflare account as the Worker and let it become
   active.
2. Attach the hostname to the Worker: dashboard → Worker → **Settings** →
   **Domains & Routes** → **Add** → **Custom domain**, or add a custom-domain
   route to `wrangler.jsonc`:
   `"routes": [{ "pattern": "mcp.example.com", "custom_domain": true }]`.
3. Set `BETTER_AUTH_URL` to `https://mcp.example.com` in the production vars
   and redeploy. Tokens are audience-bound to `<BETTER_AUTH_URL>/mcp`, so the
   old tokens stop working and every client has to reconnect. Do this in a
   maintenance window, or run both hostnames until clients have moved.
4. `npx wrangler secret put` is unchanged; secrets follow the Worker, not the
   hostname.
5. Add the hostname to the health check and to the cross-client test plan.

A custom domain does not change the port, path or auth flow: the MCP endpoint
is still `/mcp` on the new host.

## Cross-client test plan

Connect each client to the production URL and walk the list. Record the result
per client. A widget that renders in Claude but not ChatGPT is normal while
ChatGPT's MCP Apps support rolls out; a tool that returns an error is not.

Prerequisites: a company (organization) exists and the signed-in user is a
member; `.dev.vars` is not on the test machine; the test account is a
bootcamp-only account.

### Connect

- **claude.ai:** Settings → Connectors → **Add custom connector**, paste
  `https://learn-mcp-step-19.proximalinkpk.workers.dev/mcp`, complete the OAuth
  consent screen, then enable the connector in a chat.
- **Claude Desktop:** Settings → Connectors → **Add custom connector**, same
  URL and consent flow. Approve the tool permission prompt on first use.
- **ChatGPT:** Settings → **Connectors** (Plugins/developer mode) → **Create**
  → paste the same URL. ChatGPT uses dynamic client registration; approve the
  consent screen.

### Tools (28)

Read-only and schema:

- [ ] `list_my_companies` returns the companies this user belongs to, with the
      current one marked.
- [ ] `describe_schema` lists the `step_19` tables only.
- [ ] `answer_business_question` answers a question about sales and cites rows.
- [ ] `compare_designs` explains a design tradeoff (no data written).
- [ ] `list_company_members` lists members and roles for the current company.

Orders and the orders widget:

- [ ] `show_order_form` opens the **order form widget**; submitting it calls
      `create_order`.
- [ ] `create_order` validates bad input (negative quantity, unknown product)
      with a recoverable error, then creates a real order.
- [ ] `list_orders` returns rows and renders the **orders table widget** with
      the same rows.
- [ ] `get_sales_summary` (group by month and by product) renders the **sales
      chart widget**.
- [ ] `get_sales_kpis` renders the **KPI card widget**: revenue, orders, average
      order value, units and customers for the period.

Draft (Durable Object, per user):

- [ ] `add_to_draft`, `view_draft`, `clear_draft` keep state across two
      separate messages in the same chat; `view_draft` renders the **records
      table widget** with the draft's lines.
- [ ] `submit_draft` turns the draft into a real order.

Company settings, members and skills:

- [ ] `get_company_settings` / `update_company_settings` round-trip a setting.
- [ ] `update_company_playbook` stores text, and the company skill reads it
      back (`skills/list`, then read the skill).
- [ ] `invite_member` / `remove_member` change membership; removal takes
      effect on the removed user's next call.
- [ ] `search_sales_policy` returns cited passages, or abstains when nothing
      matches.
- [ ] `find_products` returns matching products from the catalog.
- [ ] `add_policy_document` adds a passage and it becomes searchable.

Background work:

- [ ] `bulk_import_orders` returns a job id; `get_import_status` renders the
      **records table widget** and reaches `complete`, and the imported orders
      appear in `list_orders`.
- [ ] `start_sales_report` starts the Workflow; the **task status widget**
      renders; `get_report_status` reaches `complete`.
- [ ] `approve_report` confirms through elicitation before it writes (test the
      cancel path too: cancel must write nothing).
- [ ] `list_recent_events` shows the events the above actions emitted, in the
      **records table widget**.

Cross-client specifics:

- [ ] Widgets: the six `ui://stockroom/*` widgets render from the tool result,
      not as a text-only card, in each supporting client.
- [ ] Elicitation: destructive tools (`approve_report`, `remove_member`) show a
      confirmation form in Claude and ChatGPT, and a client without elicitation
      falls back to the two-call confirmation.
- [ ] Errors: an invalid argument returns the same recoverable message in every
      client, and the HTTP status is unchanged (200 for tool errors, 401
      unauthenticated).
- [ ] Auth: disconnect and reconnect; the token is bound to the deployed
      `BETTER_AUTH_URL`, so a token from another step is rejected.

Screenshots for the submission: `claude.png` and `chatgpt.png` in this folder,
cropped to remove anything private.

Production uses schema `step_19` in Neon `bootcamp`; the test suite uses `step_19` in `bootcamp_test`. Each step keeps its own schema, so a later migration never breaks a step that is still being graded.
