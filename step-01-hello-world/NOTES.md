# Step 01: Hello World — Notes

Live MCP URL: `https://learn-mcp-step-01.proximalinkpk.workers.dev/mcp`

## What Was Built

- **Stateless remote MCP server** (`src/index.ts`) using Cloudflare's `createMcpHandler` (`agents/mcp/server`) and `@modelcontextprotocol/server` (`McpServer`, MCP SDK v2) served at `/mcp`.
- **Per-request server factory**: `createMcpHandler` is instantiated once at module level, while `createServer()` builds a fresh `McpServer` on every request so no request state is shared in module scope.
- **Tools**:
  - `greet`: takes a required `name` (`1..100` chars) and returns a greeting with `structuredContent`.
  - `get_time`: takes an optional IANA `timezone` (defaults to `UTC`) and returns formatted + ISO timestamps, or a recoverable `isError: true` response on invalid timezones.
- **Stateless concurrency tests** (`test/index.test.ts`): runs inside the Cloudflare Workers runtime via `@cloudflare/vitest-plugin`, including 20 concurrent `tools/call` requests to `greet` verifying zero cross-request leakage.

## Run Locally

```bash
cd step-01-hello-world
npm install
npm run dev
```

The MCP endpoint listens at `http://localhost:8787/mcp`.

To inspect with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector http://localhost:8787/mcp
```

## Typecheck & Test

```bash
cd step-01-hello-world
npm run typecheck
npm test
```

## Deploy

```bash
cd step-01-hello-world
npm run deploy
```

After deploying, update the live MCP URL at the top of this file, connect it in `claude.ai` / Claude Desktop and ChatGPT, capture `claude.png` and `chatgpt.png`, then commit and tag `step-01-done` in GitHub Desktop.
