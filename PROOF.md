# Proof tracker and capture runbook

This file is the submission gate. A step is not done when the Worker deploys. It is done when the code is committed, both client screenshots are in the step folder, the notes link the live URL, and the `step-NN-done` tag exists.

Rubric math from `SUBMITTING.md`:

| Criterion | Points |
| --- | --- |
| Works in Claude, shown by `claude.png` | 2 |
| Works in ChatGPT, shown by `chatgpt.png` | 2 |
| Builds what the step asks | 2 |
| Design and code quality | 1 |
| Security and tenant isolation | 2 |
| `NOTES.md` | 1 |

A step passes at 7. No screenshots caps it at 6. That is a fail even if the code is perfect.

## Client availability

This changed on 29 November 2026. The free ChatGPT plan accepted the custom MCP connector: the OAuth flow completed and `list_my_companies` returned the seeded company. Step 14 has `chatgpt.png` as the first proof.

Steps 01 to 13 were recorded before that, so their rows still say "blocked by plan". They can now be recaptured with the same connector procedure, one server at a time.

## Current status

Checked on 27 November 2026.

| Step | Code | Committed | Claude SS | ChatGPT SS | Defence | Tag |
| --- | --- | --- | --- | --- | --- | --- |
| 00 readiness | done | yes | n/a | n/a | n/a | n/a |
| 01 hello world | done | yes | yes (27 Nov) | blocked by plan | n/a | no |
| 02 tool design | done | yes | yes (27 Nov) | blocked by plan | n/a | no |
| 03 resources | done | yes | yes (3 Dec, Claude Pro) | no | n/a | no |
| 04 auth | done | yes | yes (27 Nov) | blocked by plan | required, missing | no |
| 05 neon | done | yes | no | yes (30 Nov, ChatGPT Free) | n/a | no |
| 06 production | done | yes | no | yes (30 Nov, ChatGPT Free) | n/a | no |
| 07 multi-tenancy | done | yes | no | yes (30 Nov, ChatGPT Free) | n/a | no |
| 08 semantic search | done | yes | no | yes (30 Nov, ChatGPT Free, abstained on an injected doc) | required, missing | no |
| 09 generative UI | done | yes | no | yes (30 Nov, ChatGPT Free) | n/a | no |
| 10 skills over MCP | done | yes | no | yes (30 Nov, ChatGPT Free) | required, missing | no |
| 11 durable objects | done | yes | no | yes (30 Nov, ChatGPT Free) | n/a | no |
| 12 queues | done | yes | no | yes (30 Nov, ChatGPT Free) | n/a | no |
| 13 workflows | done | yes | no | yes (30 Nov, ChatGPT Free) | n/a | no |
| 14 tasks | done | yes | yes (29 Nov, ChatGPT Free) | n/a | no |
| 15 events | done | yes | no | no | required, missing | no |
| 16 security | done | yes | no | yes (30 Nov, ChatGPT Free) | n/a | no |
| 17 testing | done | yes | no | yes (30 Nov, ChatGPT Free) | n/a | no |
| 18 deploy | done | yes | no | yes (30 Nov, ChatGPT Free) | required, missing | no |
| 19 dashboard | done | yes | no | yes (30 Nov, ChatGPT Free, KPI widget) | n/a | no |
| 20 billing | done | yes | no | yes (30 Nov, ChatGPT Free) | n/a | no |
| 21 capstone | done | yes | yes (30 Nov, Claude Pro, stock widget) | yes (29 Nov, ChatGPT Free, widget rendered) | required, missing | no |

Git facts: 0 tags, 82 uncommitted paths, last commit is the upstream bootcamp commit. None of this work is in the fork yet.

## Order of work, per step

1. Commit the step folder.
2. Capture `claude.png` and `chatgpt.png` in that step folder.
3. Milestone steps: record the defence video, put the link in `NOTES.md`.
4. Commit the screenshots and notes.
5. Tag that commit `step-NN-done`.
6. Push the branch and the tag.

The tag must point at the commit that contains the screenshots. Tagging the code-only commit means the grader sees no screenshots at that tag.

## Capture rules

- File names: `claude.png`, `chatgpt.png`. More shots: `claude-2.png`, `chatgpt-2.png`.
- Crop out email addresses, account names, keys and unrelated chats. The fork is public.
- The screenshot must show the tool call, not only the final answer. In Claude, the tool-use block. In ChatGPT, the "Used ..." line and the result.
- One connector per step URL. Add it in Claude under Settings, Connectors, Add custom connector. In ChatGPT, Settings, Connectors.
- Steps 04 to 07 use OAuth. Sign in with a test email. No verification email is sent, so any address works.
- Steps 04 and 05 share one auth database. Steps 06 and 07 have their own, so the same email can be reused there.

## Live URLs

| Step | URL |
| --- | --- |
| 01 | https://learn-mcp-step-01.proximalinkpk.workers.dev/mcp |
| 02 | https://learn-mcp-step-02.proximalinkpk.workers.dev/mcp |
| 03 | https://learn-mcp-step-03.proximalinkpk.workers.dev/mcp |
| 04 | https://learn-mcp-step-04.proximalinkpk.workers.dev/mcp |
| 05 | https://learn-mcp-step-05.proximalinkpk.workers.dev/mcp |
| 06 | https://learn-mcp-step-06.proximalinkpk.workers.dev/mcp |
| 07 | https://learn-mcp-step-07.proximalinkpk.workers.dev/mcp |

## Capture cards

### Step 01

Prompt in Claude and ChatGPT:

```text
Use the greet tool to greet Faizan, then tell me the current time in Asia/Karachi.
```

The shot must show `greet` called with the name and the `get_time` result.

### Step 02

```text
Create a note: "Called Ali at Karachi Foods, wants a price list on Friday." Tag it follow-up. Then list my notes.
```

The shot must show `create_note` and `list_notes`, with the note id and preview visible.

### Step 03

```text
Attach my note about Karachi Foods as a resource, then run the summarize_notes prompt for the follow-up tag.
```

The shot must show the note resource and the prompt. If ChatGPT does not show prompts yet, capture the MCP Inspector and record that in `NOTES.md`.

### Step 04

```text
Sign in, create a note about Karachi Foods tagged follow-up, then list my notes.
```

The shot must show the signed-in account and only that user's notes. Add a second shot if the sign-in and the notes do not fit.

Defence video required. See the outline below.

### Step 05

```text
Explain the sales schema, then give me monthly revenue for 2025 and the top three products.
```

The shot must show `describe_schema` and `answer_business_question` with real numbers. A newly signed-up company is empty until it is seeded with `npm run db:seed-user -- <orgId>`.

### Step 06

```text
List my latest five orders, then create an order for customer CUS-001 with two units of PRD-001 dated 2026-06-01.
```

The shot must show the page of orders and the created order id. Seed the company first.

### Step 07

Two accounts in two companies.

```text
Account A: list my company orders and my company settings.
Account B: list my orders.
Account A: read customer CUS-LIVE-ENT (belongs to B's enterprise company).
```

The shots must show A sees only A, B sees only B, and A's cross-company read is refused. Use `claude-2.png` and `claude-3.png` if one image is not enough.

### Step 08

```text
What is our discount limit for repeat customers? Cite the rule. Then ask something the policies do not cover. Then find me something for keeping dairy cold.
```

The shots must show a cited passage with document and line, an abstention, and a product search result.

Defence video required.

### Step 09

```text
Show my orders as a table, then show my sales as a chart. Then open the order form and create an order for two units of PRD-001 for CUS-001.
```

The shots must show the widget rendering inside Claude, not only the tool result. This is the first step where a raw tool call is not enough.

### Step 10

```text
Use my monthly-sales-review skill, then show me the company playbook skill. Update my playbook as an admin and read it again.
```

The shots must show the skill list and the company playbook containing only that company's text.

Defence video required.

### Step 11

```text
Add PRD-001 and PRD-002 to my draft order for customer CUS-001, show my draft, then clear it.
```

The shots must show the draft surviving across calls and the rate-limit message if it trips.

### Step 12

```text
Import this CSV in the background: customer_email,product_name,quantity,order_date,status
bluearea@example.com,Butter 250g,2,2026-11-01,pending
Then poll the import status until it finishes.
```

The shots must show the import id, the finished status and the created order.

### Step 13

```text
Start a 2025 sales report. Poll its status until it waits for approval, approve it, then poll until it is published.
```

The shots must show the waiting_approval state, the approval, and the published summary.

### Step 14

```text
Start a 2025 sales report, show the task handle, wait for the approval request, approve it, then show the finished report. Then cancel a second task and show it stopped.
```

The shots must show the task handle, the input_required approval, and the completed report. If the client does not support Tasks yet, record the support status from the client matrix and show the step 13 tools working instead.

## Step 04 defence video outline

Five minutes, your voice, screen recording. Do not read a script. Show these in order:

1. **It works, 45 seconds.** Connect the step 04 URL, sign in, create one note, list notes.
2. **One tool end to end, 90 seconds.** Open `step-04-auth/src/index.ts` at tag `step-04-done`. Follow `create_note`: input schema, `callerFromAuthInfo`, `notePrefix`, the KV `put`, and what the model sees back.
3. **One tenant isolation decision, 75 seconds.** Explain that the company comes from the verified token (`claims.org_id`), the role is re-read from D1 on every request, and the KV key is `org:<orgId>:user:<userId>:note:<noteId>`. Point at the test "never returns another user's note" in `test/index.test.ts`.
4. **One change you made, 60 seconds.** The CSRF gap in `src/pages.ts`: a cross-origin POST could sign a victim into the attacker's account. Show the same-origin check, the regression test, and the live 403.

Upload unlisted to YouTube or share a Loom link. Put it at the top of `step-04-auth/NOTES.md`. Give the latest defence link in the submission form.

Milestones that also need a defence: 08, 10, 15, 18, 21.

## Clearing the backlog in one session

1. Commit step 00 and steps 01 to 07 as separate commits.
2. Add seven connectors in Claude, capture `claude.png` for 01 to 07.
3. ChatGPT is blocked by the plan. Record the limitation in each `NOTES.md` instead of a screenshot.
4. Keep only one Stockroom connector active while capturing. Steps 02, 03, 04, 05, 06 and 07 expose overlapping tool names, and Claude picks one arbitrarily. Remove the others from Plugins before each capture.
4. Record the step 04 defence, add the link to its notes.
5. Commit the screenshots and the notes.
6. Tag each step at its screenshot commit and push.
7. Fill the submission form with the last fully proven step.

Do not tag a step before its screenshots are committed. Do not submit a step whose live URL is down.

## Build scope

Build complete at 21. Every step is deployed and verified over MCP. Client screenshots, defence videos and tags remain.

## Deadline

Sunday 13 December 2026, 11:59 PM PKT. The form can be edited until then. Submit once the first steps are fully proven, then update as more pass.
