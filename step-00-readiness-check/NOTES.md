# Step 00: Readiness Check Notes

## Tool Versions

- **Node.js:** `v26.7.0`
- **npm:** `12.0.2`
- **git:** `git version 2.55.0`
- **wrangler:** `4.168.0` (authenticated via `wrangler whoami`)

## Readiness Checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes | Forked `panaversity/learn-mcp` to `Pakheria/learn-mcp` and cloned locally; commits and tags handled by human in the loop. |
| 2. The terminal | Yes | Verified `node`, `npm`, `git`, and `wrangler` versions and environment variable scoping. |
| 3. Reading TypeScript | Yes | Reviewed Zod `safeParse`, `async`/`await` with `fetch`, and HTTP status handling. |
| 4. HTTP, JSON and APIs | Yes | Confirmed HTTP request/response structure, JSON payloads, and `Authorization: Bearer` headers. |
| 5. SQL basics | Yes | Verified `SELECT`, `JOIN`, `WHERE`, `GROUP BY`, primary keys, and foreign keys. |
| 6. Keeping secrets safe | Yes | Verified `.gitignore` excludes `.dev.vars` and `.env`; production secrets use `wrangler secret put`. |
| 7. Working with Claude in a Claude project | Yes | Verified `AGENTS.md`, `CLAUDE.md`, and bundled `.claude/skills/` (`build-mcp-server`, `build-mcp-app`, `build-mcpb`). |
