#!/usr/bin/env node
/**
 * Runs the tool-selection eval set through the Claude API's MCP connector.
 *
 * Each prompt is sent with this deployed server attached, and the run records
 * which tool the model called (and which widget that tool is bound to). A
 * reworded tool description that stops the model choosing it shows up here
 * before a customer finds it.
 *
 * Required:
 *   ANTHROPIC_API_KEY   an Anthropic API key (costs a little per run)
 *   MCP_TOKEN           an access token for this server, from the OAuth flow
 * Optional:
 *   MCP_URL             default: https://learn-mcp-step-19.proximalinkpk.workers.dev/mcp
 *   EVAL_MODEL          default: claude-sonnet-5-5
 *
 * Usage: npm run evals
 */

import { readFile, writeFile } from "node:fs/promises";

const MCP_URL =
  process.env.MCP_URL ?? "https://learn-mcp-step-19.proximalinkpk.workers.dev/mcp";
const API_KEY = process.env.ANTHROPIC_API_KEY;
const MCP_TOKEN = process.env.MCP_TOKEN;
const MODEL = process.env.EVAL_MODEL ?? "claude-sonnet-5-5";
const SERVER_NAME = "stockroom";

if (!API_KEY || !MCP_TOKEN) {
  console.error(
    "Set ANTHROPIC_API_KEY and MCP_TOKEN. MCP_TOKEN is an access token for the deployed server; the OAuth flow in .scratch/setup18.mjs prints one.",
  );
  process.exit(1);
}

/** One JSON-RPC call to the deployed server. */
async function mcp(method, params = {}) {
  const response = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${MCP_TOKEN}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (response.status !== 200) {
    throw new Error(`${method} returned ${response.status}: ${await response.text()}`);
  }
  const raw = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const data = raw.split("\n").find((line) => line.startsWith("data: "));
    if (!data) throw new Error(`no SSE data in ${raw}`);
    return JSON.parse(data.slice(6));
  }
  return JSON.parse(raw);
}

const listing = await mcp("tools/list");
const toolWidgets = new Map(
  (listing.result?.tools ?? []).map((tool) => [tool.name, tool._meta?.ui?.resourceUri]),
);
const toolNames = [...toolWidgets.keys()];
console.log(`${toolNames.length} tools on ${MCP_URL}`);

async function ask(prompt) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": API_KEY,
      "anthropic-version": "2026-10-21",
      "anthropic-beta": "mcp-client-2025-11-20",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1024,
      messages: [{ role: "user", content: prompt }],
      mcp_servers: [
        { type: "url", url: MCP_URL, name: SERVER_NAME, authorization_token: MCP_TOKEN },
      ],
      tools: [{ type: "mcp_toolset", mcp_server_name: SERVER_NAME }],
    }),
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(`Messages API ${response.status}: ${JSON.stringify(body)}`);
  }
  return body;
}

// The set is read at run time so a maintainer can add a prompt without touching code.
const set = JSON.parse(await readFile(new URL("./tool-selection.json", import.meta.url), "utf8"));

const rows = [];
for (const entry of set.prompts) {
  let chosen = null;
  let widget = undefined;
  let note = "";
  try {
    const answer = await ask(entry.prompt);
    const toolUse = (answer.content ?? []).find((block) => block.type === "mcp_tool_use");
    chosen = toolUse?.name ?? null;
    widget = chosen === null ? undefined : toolWidgets.get(chosen);
    if (entry.expected.refusal === true) {
      // A refusal passes when no tool was called; naming a tool anyway is drift.
      note = chosen === null ? "" : `called ${chosen} for an out-of-scope prompt`;
    } else if (chosen !== entry.expected.tool) {
      note = `expected ${entry.expected.tool}`;
    } else if (entry.expected.widget !== undefined && widget !== entry.expected.widget) {
      note = `expected widget ${entry.expected.widget}, tool is bound to ${widget}`;
    }
  } catch (error) {
    note = error.message;
  }
  const pass = note === "";
  rows.push({ id: entry.id, pass, chosen, widget, note });
  console.log(`${pass ? "pass" : "FAIL"} ${entry.id} ${entry.prompt} -> ${chosen ?? "no tool"}`);
}

const passed = rows.filter((row) => row.pass).length;
const table = [
  `# Eval results (automated run)`,
  ``,
  `Server: ${MCP_URL}`,
  `Model: ${MODEL}`,
  `Run: ${new Date().toISOString()}`,
  `Result: ${passed}/${rows.length} passed`,
  ``,
  `| id | pass | tool chosen | widget | note |`,
  `| --- | --- | --- | --- | --- |`,
  ...rows.map(
    (row) =>
      `| ${row.id} | ${row.pass ? "pass" : "fail"} | ${row.chosen ?? "-"} | ${row.widget ?? "-"} | ${row.note} |`,
  ),
  ``,
  `## Manual pass`,
  ``,
  `Fill one row per client with pass or fail. Suggested table:`,
  ``,
  `| id | claude.ai | Claude Desktop | ChatGPT |`,
  `| --- | --- | --- | --- |`,
  ...set.prompts.map((entry) => `| ${entry.id} | | | |`),
  ``,
].join("\n");

await writeFile(new URL("./results-automated.md", import.meta.url), table);
console.log(`\n${passed}/${rows.length} passed. Wrote evals/results-automated.md`);
process.exit(passed === rows.length ? 0 : 1);
