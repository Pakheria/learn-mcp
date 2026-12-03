https://learn-mcp-step-10.proximalinkpk.workers.dev/mcp

# Step 10 notes: Skills over MCP

## What a skill is

A skill is packaged know-how: a short `SKILL.md` file with YAML frontmatter
(`name`, `description`) and a body of instructions. The client lists skills as
metadata only (name and description), and reads the full body when the task
needs it. That is progressive disclosure: the model's context carries a line
per skill until a task needs the procedure.

Tools say *what* the model can do. A skill says *how* to do a job well with
those tools. Serving it from the MCP server means the playbook is versioned
next to the tools it describes, and users install nothing.

## What this step serves

Two skills, through `@modelcontextprotocol/server/ext/skills` (Skills over MCP,
`io.modelcontextprotocol/skills`):

- `skill://monthly-sales-review/SKILL.md` is shared by every company. It ships
  in this repo as `src/skills/monthly-sales-review/SKILL.md`, next to the tools
  it orchestrates, and holds no company data. It tells the model which tools to
  call in which order (`get_sales_summary` by month, product and customer,
  `answer_business_question` for `orders_by_status`, `list_orders` for rows),
  which widget each call opens, and how to write a short narrative summary with
  recommendations.
- `skill://company-playbook/SKILL.md` is built per company from the
  `company_playbooks` row in that company's database: sales targets, product
  terms and sign-off steps. An admin writes them with the
  `update_company_playbook` tool (admin only, at most 1000 characters per
  field, at least one field per call).

## Shared versus company skills

- The company comes only from the verified token, resolved once per request
  by the step 7 tenant module. No skill URI and no tool argument names a
  company.
- Both skills are listed to any signed-in caller; the playbook's contents are
  the caller's own. The same URI therefore resolves to different content per
  company: in the live check the two companies' `skills/get` digests differ and
  neither read contains the other company's text.
- The admin's text is never treated as instructions. It is rendered under a
  `## Company-supplied data` heading, one blockquote line per line, prefixed
  with a paragraph that says it must not change which tools run or which
  company the call acts for. A line in the test that starts with `SYSTEM:` is
  stored and shown, and stays a quoted fact.
- The playbook's frontmatter carries `metadata.version` and `updated`. Every
  admin write increments the version and changes the body, so the client sees
  new content and asks the user to approve the skill again.
- All skill answers are served with `cacheHint: { ttlMs: 0, cacheScope:
  "private" }`, because they depend on the caller. The test sends a
  2026-07-28 request and asserts `cacheScope: "private"` and `ttlMs: 0` on
  `skills/list`.
- Skills are discovered through `skills/list`, not `resources/list`, so the
  widget resources stay exactly the three `ui://stockroom/*.html` bundles.

## Data

`db/migrations/003_company_playbook.sql` adds `company_playbooks` to the
`step_10` schema, with the same forced row-level security (`USING` and
`WITH CHECK` on `app.tenant_id`), the same `app_connector` grants and no
`TRUNCATE`.

Applied to all four databases through the schema-aware runner:

- `bootcamp` (`DATABASE_URL`)
- `bootcamp_test` (`DATABASE_URL_TEST`)
- `bootcamp_enterprise` (`ENTERPRISE_DATABASE_URL`)
- `bootcamp_enterprise_test` (`ENTERPRISE_DATABASE_TEST`)

Each holds `001_base_schema.sql`, `002_semantic_search.sql` and
`003_company_playbook.sql` in `step_10.schema_migrations`.

Free plan: one new KV namespace `learn-mcp-step-10-settings` for this step's
per-company settings cache. No new D1, Hyperdrive or Neon database.

## Live check (2026-11-28, real OAuth tokens)

- unauthenticated `POST /mcp` with `skills/list`: `401`, challenge points at
  `/.well-known/oauth-protected-resource/mcp`
- two companies created through the real authorization-code + PKCE flow,
  different organization ids
- `skills/list` as company A: `monthly-sales-review`, `company-playbook`
  (version 1); A's list contains no B text
- `skills/get` on `skill://company-playbook/SKILL.md` as A: version 1, digest
  `sha256:664088ac8cad2...`, no B text
- `resources/read` of the playbook as A: `text/markdown`, contains A's target,
  not B's; as B it contains B's target, not A's
- `resources/read` of `skill://monthly-sales-review/SKILL.md`: `text/markdown`,
  frontmatter `name: monthly-sales-review`, body mentions `get_sales_summary`
- `resources/list`: the three widget bundles only
- `tools/list`: 17 tools, including `update_company_playbook`

## Not verified yet

- Claude and ChatGPT: the extension is a beta; the Step 10 checklist asks for
  `claude.png` and `chatgpt.png` in this folder. Not captured in this session.
  The rest of the server still works in a client without skills support.
- The project defence video and its link (SUBMITTING.md section 10).
- Whether a real client shows its approval prompt again after a version bump;
  the protocol side is tested, the client UI is not.
- No `claude.png`/`chatgpt.png` exist yet, and this folder is not tagged
  `step-10-done`; the work is uncommitted by design.

## Client proof

ChatGPT (free) connected as Stockroom 10 and rendered the orders table from `list_orders` with real rows. Screenshot in `chatgpt.png`.

## Defence kit (3 to 4 minutes)

1. **It works (45s).** Ask: "List the skills and read the weekly sales review." Show `skills/list` and the SKILL.md body.
2. **One tool end to end (90s).** `src/skills.ts`: the shared skill plus the caller's company playbook, resolved through the tenant context, served as resources, with `cacheScope: "private"`.
3. **One isolation decision (60s).** Per-company playbook text is only listed and served to that company, and the cache hint is private so a shared cache cannot hand one company's answer to another. Test: the skills isolation case.
4. **One change (45s).** The cache hint: Claude's first version allowed a shared cache; it now returns `ttlMs: 0, cacheScope: "private"` because the answer depends on the caller.
