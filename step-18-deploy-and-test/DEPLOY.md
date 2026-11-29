# Running step 18 in production

The production Worker is `learn-mcp-step-18`, served at
`https://learn-mcp-step-18.proximalinkpk.workers.dev/mcp`. Staging is a second
Worker, `learn-mcp-step-18-staging`, with its own bindings and database targets.

## Environments

| | Production | Staging | Local |
| --- | --- | --- | --- |
| Worker | `learn-mcp-step-18` | `learn-mcp-step-18-staging` | `wrangler dev` |
| URL | `https://learn-mcp-step-18.proximalinkpk.workers.dev` | `https://learn-mcp-step-18-staging.proximalinkpk.workers.dev` | `http://localhost:8787` |
| Auth D1 | `learn-mcp-shared-auth` (shared by every step, so issued tokens stay valid) | `learn-mcp-step-18-staging-auth` | local D1 seeded from `migrations/` |
| Business data | Neon `bootcamp`, schema `step_18` | Neon `bootcamp_test`, schema `step_18` | Neon `bootcamp_test` |
| Settings KV | `learn-mcp-step-18-settings` | `learn-mcp-step-18-staging-settings` | local KV |
| Events queue | `sales-events-18` + `sales-events-18-dlq` | `sales-events-18-staging` + `sales-events-18-staging-dlq` | local queue |
| Workflow | `generate-sales-report-18` | `generate-sales-report-18-staging` | local |
| Worker name in config | top level | `env.staging` | same file |

Wrangler does not inherit KV, D1, Queue or Hyperdrive bindings into an
environment, so `wrangler.jsonc` repeats them under `env.staging`. The
top-level block is production, which is why `npm run deploy` can never ship a
staging build by accident.

Staging Hyperdrive configs point at the Neon test branches: the shared config
`4bcfddadb48d4c5e8c87ccede7c4e43a` and the enterprise config
`69138fa19def4be8bd55bfd3719ab4c8`. Both use the least-privilege
`app_connector` role.

## Secrets

Secrets are set per environment and never live in the repo. The local values
are in `.dev.vars`, which is gitignored; `.dev.vars.example` lists the names.

```bash
npx wrangler secret put BETTER_AUTH_SECRET              # production
npx wrangler secret put CONFIRMATION_SECRET             # production
npx wrangler secret put BETTER_AUTH_SECRET --env staging
npx wrangler secret put CONFIRMATION_SECRET --env staging
```

`BETTER_AUTH_SECRET` is the same value in every step because they share one
auth D1. Changing it signs out every user of every step at once.
`CONFIRMATION_SECRET` is the key that seals elicitation confirmations: rotate
it to invalidate every outstanding confirmation.

`BETTER_AUTH_URL`, `STEP_SCHEMA` and `EMBEDDER` are plain vars in
`wrangler.jsonc`, not secrets, so they are reviewed in the diff.

## Deploy

```bash
npm run deploy          # production: build widgets, then wrangler deploy
npm run deploy:staging  # staging: build widgets, then wrangler deploy --env staging
```

Staging needs its auth database migrated once, and again after a new D1
migration lands:

```bash
npm run d1:migrate:staging
```

The Neon schema is migrated for every branch with `npm run db:migrate:all`.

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
4. **Staging.** Push to `main` (or run the deploy job by hand); CI runs the
   suite, then `npm run deploy:staging`.
5. **Eval gate.** Run `npm run evals` against staging with `MCP_URL` set to
   the staging `/mcp`. The script exits non-zero if any prompt picks a different
   tool or widget. CI runs this before the production approval.
6. **Cross-client smoke test on staging.** Walk the plan below in Claude and
   ChatGPT against the staging URL. A client difference found here is not a
   customer incident.
7. **Approval.** Approve the `production` environment in GitHub. That is the
   manual gate; nothing deploys to production before it.
8. **Deploy.** CI runs `npm run deploy` and prints the production version id.
9. **Watch, for 15 minutes.** `npx wrangler tail learn-mcp-step-18 --format json`
   for `audit.tool_call` lines with `"outcome":"error"`, Workers metrics for
   error rate and p95, and the traces for slow `postgres.transaction` or
   `workflow.create` spans (see `OBSERVABILITY.md`). To roll back, jump to
   **Rollback**.
10. **Record.** Version id, eval pass count and any client difference go in
    `NOTES.md`.

## Rollback

Code rolls back in one step; data does not.

```bash
npx wrangler deployments list                              # find the last good version
npx wrangler rollback <version-id>                         # production
npx wrangler rollback <version-id> --env staging           # staging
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
`learn-mcp-step-18.proximalinkpk.workers.dev`. No custom domain is configured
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
  `https://learn-mcp-step-18.proximalinkpk.workers.dev/mcp`, complete the OAuth
  consent screen, then enable the connector in a chat.
- **Claude Desktop:** Settings → Connectors → **Add custom connector**, same
  URL and consent flow. Approve the tool permission prompt on first use.
- **ChatGPT:** Settings → **Connectors** (Plugins/developer mode) → **Create**
  → paste the same URL. ChatGPT uses dynamic client registration; approve the
  consent screen.

### Tools (27)

Read-only and schema:

- [ ] `list_my_companies` returns the companies this user belongs to, with the
      current one marked.
- [ ] `describe_schema` lists the `step_18` tables only.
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

Draft (Durable Object, per user):

- [ ] `add_to_draft`, `view_draft`, `clear_draft` keep state across two
      separate messages in the same chat.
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

- [ ] `bulk_import_orders` returns a job id; `get_import_status` reaches
      `complete` and the imported orders appear in `list_orders`.
- [ ] `start_sales_report` starts the Workflow; the **task status widget**
      renders; `get_report_status` reaches `complete`.
- [ ] `approve_report` confirms through elicitation before it writes (test the
      cancel path too: cancel must write nothing).
- [ ] `list_recent_events` shows the events the above actions emitted.

Cross-client specifics:

- [ ] Widgets: the four `ui://stockroom/*` widgets render from the tool result,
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

Staging runs in its own schema, `step_18_staging`, inside the test Neon databases; production uses `step_18` in `bootcamp`. The two never share a table.
