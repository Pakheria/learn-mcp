# Distribution: getting the Stockroom server listed

This is the submission pack for the sales server in this step: the review
checklist, a privacy policy and terms draft, a test-account plan for reviewers,
and the screenshots each directory wants. It is a draft to complete with your
own company details before submitting. Nothing here claims a listing that has
not happened.

## What is being listed

- **Product:** Stockroom's sales assistant, a remote MCP server.
- **Endpoint:** `https://learn-mcp-step-20.proximalinkpk.workers.dev/mcp`
- **Transport:** Streamable HTTP, MCP spec `2026-07-28`.
- **Auth:** OAuth 2.1 through Better Auth; the user signs in and grants the
  server access to one company (tenant).
- **Tools:** read sales data, create orders, search policies, start durable
  reports, see the plan and usage, and open a Stripe Checkout link.
- **Widgets:** MCP Apps screens served from the Worker itself (`ui://stockroom/*`).

## Claude Connectors Directory checklist

Use Claude's [submission guide](https://claude.com/docs/connectors/building/submission)
and [review criteria](https://claude.com/docs/connectors/building/review-criteria)
as the source of truth; this is the working list.

- [ ] Server is deployed at a public HTTPS URL and answers `/mcp` with a 401
      challenge when no token is present.
- [ ] OAuth discovery works: `/.well-known/oauth-protected-resource` and
      `/.well-known/oauth-authorization-server` resolve.
- [ ] Every tool has a clear name, description, input schema and annotations
      (`readOnlyHint`, `destructiveHint`).
- [ ] Errors are recoverable and say what to fix; no stack traces or secrets in
      a tool result.
- [ ] Data is scoped to the signed-in company on every call, and one company's
      data cannot be read by another.
- [ ] A privacy policy is published at a public URL.
- [ ] Terms of service are published at a public URL.
- [ ] Support contact and a documentation link are available.
- [ ] A reviewer test account exists (see below) and does not need a real card.
- [ ] Screenshots show a real session in Claude, with private data cropped out.
- [ ] The directory listing names the tools and the data the server reads.
- [ ] A test-mode purchase path is documented, and production Stripe keys are
      not used for review.

## OpenAI ChatGPT plugin directory checklist

Use OpenAI's [plugin submission guide](https://developers.openai.com/plugins/deploy/submission).

- [ ] The plugin points at the same remote MCP server.
- [ ] The server works when connected as a custom MCP server in ChatGPT.
- [ ] Tool descriptions are written for the model and avoid client-specific
      behaviour; no `window.openai` calls.
- [ ] OAuth is standard, and the metadata documents resolve.
- [ ] The listing has a name, description, icon, privacy policy and support
      contact.
- [ ] Reviewer instructions cover sign-in, a sample company and one read tool
      plus one write tool.

## Privacy policy (draft)

> **Stockroom Sales Assistant: Privacy Policy**
>
> **What we collect.** When you connect the assistant, we receive your name,
> email address and the company you choose. We store the business records your
> company enters (orders, customers, products, policies) and a log of tool
> calls that records the company, the user, the tool, the outcome and the
> duration, but not the arguments or the results.
>
> **How we use it.** We use the data only to answer your requests and to keep
> the account secure. We do not sell it and we do not use it to train models.
>
> **Payments.** Payment is handled by Stripe on Stripe's own pages. We never
> receive or store card numbers. We store the plan and a Stripe customer or
> session identifier so the subscription stays in sync.
>
> **Sharing.** Each company's data is isolated with row-level security. We share
> data only with the processors needed to run the service (Cloudflare for
> hosting and Cloudflare Workers AI for embeddings, Neon for the database, and
> Stripe for payments).
>
> **Retention and deletion.** Data stays while the account is active. An admin
> can ask for deletion at [support email]. Backups expire on the provider's
> normal schedule.
>
> **Contact.** [Company name], [support email], [postal address].

## Terms of service (draft)

> **Stockroom Sales Assistant: Terms of Service**
>
> **The service.** We provide a hosted MCP server that answers questions about
> your company's sales data and can create records on your instruction.
>
> **Your account.** You must be allowed to connect the company you choose. You
> are responsible for your users' actions under your company.
>
> **Plans and payment.** Paid plans are billed monthly through Stripe. Limits
> are counted per company per calendar month and are shown in `get_my_plan`.
> A cancellation takes effect at the end of the paid period; work that needs a
> paid feature stops at its next run-time check.
>
> **Acceptable use.** Do not use the service to break the law, to attack the
> service, or to access another company's data.
>
> **Availability.** The service is provided as is, without a warranty. We aim
> for high availability but do not promise uninterrupted service.
>
> **Liability.** To the extent the law allows, our liability is limited to the
> amount you paid in the previous three months.
>
> **Contact.** [Company name], [support email].

## Reviewer test account

1. Create a company named "Stockroom Review" and a user
   `reviewer+<date>@example.com`.
2. Pre-seed the company with the demo sales rows (`npm run db:seed-user -- <orgId>`).
3. Put the company on the **Pro** plan in test mode so the reviewer sees a paid
   plan and the report feature.
4. Give the reviewer the sign-in credentials in the submission form, never in a
   public file.
5. The reviewer should be able to run `get_sales_kpis`, `list_orders`,
   `get_my_plan`, and `start_sales_report`, and should see a Stripe test-mode
   Checkout page from `upgrade_plan`.

Do not give a reviewer a production card or a live Stripe key.

## Screenshots to capture

- [ ] `claude.png`: a Claude session showing a tool result and the KPI or orders
      widget.
- [ ] `chatgpt.png`: the same server connected in ChatGPT, showing a tool result.
- [ ] A usage-limit message with the upgrade path.
- [ ] `get_my_plan` after a test-mode upgrade, showing the new plan.
- [ ] Crop out any email address, token or customer record that is not demo data.

## What is still missing before a real submission

- A published privacy policy and terms URL (the drafts above are not hosted).
- A support email and company postal address.
- A public documentation page for the connector.
- A Stripe test-mode key and webhook secret on the deployed Worker, with the
  two price ids set, so a reviewer can complete a test purchase.
- An icon and listing copy approved by the company.
- The screenshots above, taken in real clients.
- A final check of the directory-specific review criteria, which change often.
