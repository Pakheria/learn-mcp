# Step 02: Designing Good Tools — Notes

Live MCP URL: `https://learn-mcp-step-02.proximalinkpk.workers.dev/mcp`

## What Was Built

- **Notes toolset** in `src/index.ts`: `list_notes`, `get_note`, `create_note`, `delete_note`.
- **Storage:** Cloudflare Workers KV, binding `NOTES`, namespace `learn-mcp-step-02-notes` (`73074b9eda20470daf1222cb64cff87d`). Keys are `note:<uuid>`. Nothing is kept in Worker memory, because Cloudflare recycles and duplicates Worker instances.
- **Structured output:** every tool returns `structuredContent` that matches its `outputSchema`, plus one short text line for humans.
- **Annotations:** `list_notes` and `get_note` are `readOnlyHint: true`; `delete_note` is `destructiveHint: true`; `create_note` is neither read-only nor destructive.
- **Recoverable errors:** a missing note returns `isError: true` with the note id and the next step (`Call list_notes to see the ids that exist.`) instead of throwing.
- **Schema guardrails:**
  - `id` must be a UUID.
  - `text` is trimmed, 1 to 4000 characters.
  - `tag` is lowercase words joined by hyphens, max 40 characters.
  - `limit` is an integer from 1 to 50, default 20.
- **Tests:** `test/index.test.ts` covers the full create/read/list/delete loop, tag filtering, four invalid inputs, a missing note, and 20 concurrent creates. All 6 tests pass in the Workers runtime.

## Why the Tools Are Shaped This Way

- **Names are verbs with the object:** `create_note`, not `save`, so the model does not have to guess what is saved.
- **Descriptions say when to use the tool, not just what it does.** `list_notes` says to call `get_note` for full text, which keeps list responses small.
- **`list_notes` returns previews, not full bodies.** Fifty long notes would flood the model's context.
- **One tool, one job.** `get_note` and `list_notes` are separate because they are chosen at different moments.

## Before and After: `save` vs `create_note`

`src/bad-design-example.ts` holds the deliberately bad version. It is exported for comparison and never registered.

| | Bad (`save`) | Good (`create_note`) |
| --- | --- | --- |
| Name | `save` says nothing about the object | `create_note` states action and object |
| Description | none | says when to use it and what it returns |
| Input schema | `z.any()` accepts anything | typed `text` and `tag` with limits and a regex |
| Output schema | none | full note shape |
| Annotations | none | `readOnlyHint: false`, `destructiveHint: false` |

The model picks tools from names and descriptions alone. A vague name plus a loose schema means the model can call `save` with `{ "data": {...} }` and the handler has to guess what the user meant. The typed version rejects bad calls at the protocol edge with a message the model can read and correct, which is what the tests assert.

## Known Limitation

`list_notes` scans up to 1000 KV keys, sorts in memory by `createdAt`, then slices. That is correct at this step's size but does not scale to thousands of notes, and KV has no query language. Step 5 moves business data to Postgres, where ordering and pagination happen in SQL.

**Live observation (2026-11-27):** Workers KV is eventually consistent. Ten concurrent `create_note` calls returned ten unique ids, but an untagged `list_notes` issued immediately afterwards returned a stale count. A retry returned all ten. Local Workers-runtime tests do not show this because the local KV simulator is strongly consistent. This is expected KV behaviour, not a code bug, and it is why the notes store does not belong in KV once real business data arrives.

## Run Locally

```bash
cd step-02-tool-design
npm install
npm run dev
```

Endpoint: `http://localhost:8787/mcp`

```bash
npx @modelcontextprotocol/inspector http://localhost:8787/mcp
```

## Typecheck, Test, Deploy

```bash
npm run typecheck
npm test
npm run deploy
```

All three were run on 2026-11-27. Live create and list calls returned the expected note and count.
