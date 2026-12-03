# Step 03: Resources and Prompts — Notes

Live MCP URL: `https://learn-mcp-step-03.proximalinkpk.workers.dev/mcp`

## What Was Built

On top of the step 02 notes toolset:

- **Resource template** `note://{id}` with a `list` callback and an `id` completion callback.
- **`resources/list`** returns every note as `note://<id>` with `mimeType: text/plain`.
- **`resources/read`** returns the note text, prefixed with `[tag]` when the note has a tag.
- **Missing resource** throws `ResourceNotFoundError`, which reaches the client as a JSON-RPC error (`-32602 Resource not found`), not as a successful read.
- **Prompt `summarize_notes`** with an optional `tag` argument. It carries no data; it tells the model to use `list_notes`, `get_note` and the `note://` resources.
- **List-changed notification:** `create_note` and `delete_note` call `mcpHandler.notify.resourcesChanged()`.
- **Storage unchanged:** KV binding `NOTES`, namespace `learn-mcp-step-03-notes` (`d2bd424d19254394bcc76633f2548ac9`).

## Who Controls What

| Feature | Primitive | Who chooses it |
| --- | --- | --- |
| Find, read, create or delete a note | Tool | The model |
| Attach one note's text to the chat | Resource | The app or the user |
| Run a weekly summary | Prompt | The user |

## Why Each Feature Sits Where It Does

- **Notes stay tools** because the model decides when to search, fetch or change them.
- **A single note is also a resource** because a user may want to attach one deliberately, without asking the model to fetch it.
- **The summary is a prompt** because it is a repeated task the user starts. Step 10 will replace this with a skill served over MCP, which the model loads when needed and which works the same across clients.
- **Nothing should move to a tool that is already a resource.** A `read_note_resource` tool would duplicate `resources/read` and give the model a second path to the same data.

## Prompts Today, and How Skills Differ

MCP prompts are still in the 2026-07-28 spec, but few servers ship them and clients surface them inconsistently. A prompt is picked by the user from a menu, and its text is inserted into the conversation once.

A skill served over MCP (step 10) is a `skill://` resource plus a small description. The model decides when to load it, it can be loaded repeatedly during a task, and it can carry procedures too long for a prompt. That is why step 10 is the modern path for reusable know-how.

## Why the Notification Is Limited

`resourcesChanged()` publishes `notifications/resources/list_changed` to clients with an open `subscriptions/listen` stream **on the same stateless handler**. This Worker creates a fresh `McpServer` per request, so a notification fired during `create_note` reaches only a client already streaming from that same handler instance.

That is fine for this step: the client that created the note refreshes its list, and every other client sees the note on its next `resources/list`. Fanning a notification out across every Worker instance would need a shared bus (Durable Object or Queue), which later steps cover.

## Verification

Run on 2026-11-27:

```bash
cd step-03-resources-and-prompts
npm run typecheck   # wrangler types && tsc, 0 errors
npm test            # 10 tests passed
npm run deploy
```

Live checks (all passed):

- `tools/list` still returns the four notes tools.
- `create_note` then `resources/list` shows `note://<id>`.
- `resources/read note://<id>` returns the note text with `mimeType: text/plain`.
- `resources/templates/list` includes `note://{id}`.
- `resources/read` on an unknown id returns JSON-RPC error `-32602`.
- `prompts/list` includes `summarize_notes`.
- `prompts/get` with `tag: "pricing"` renders a message naming `list_notes` and the tag.

## Run Locally

```bash
cd step-03-resources-and-prompts
npm install
npm run dev
npx @modelcontextprotocol/inspector http://localhost:8787/mcp
```

## Client proof

Claude (Pro) connected as Stockroom 03, called `create_note` (note id 4a4ee01a-4476-4b6a-a935-ede9e97aeac7) and then `list_notes`, which returned the company's existing notes. Screenshot in `claude.png`.
