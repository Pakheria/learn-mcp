#!/usr/bin/env node
/**
 * Checks the intent-to-screen map against the deployed server, without a model.
 *
 * For every prompt in intents.json this asks the live server for its tools and
 * widgets and asserts that:
 *   - each expected tool exists,
 *   - each expected widget is served as an MCP Apps resource,
 *   - the tool is bound to the widget it is supposed to open.
 *
 * That catches the failure that matters most here: a tool that no longer opens
 * the screen the descriptions promise. The LLM side (does the model choose that
 * tool?) is a manual pass in Claude and ChatGPT, recorded in NOTES.md.
 *
 * Required:
 *   MCP_TOKEN   an access token for the deployed server, from .scratch/setup21.mjs
 * Optional:
 *   MCP_URL     default: https://learn-mcp-step-21.proximalinkpk.workers.dev/mcp
 *
 * Usage: MCP_TOKEN=... npm run evals
 */

import { readFile } from "node:fs/promises";

const MCP_URL =
  process.env.MCP_URL ?? "https://learn-mcp-step-21.proximalinkpk.workers.dev/mcp";
const MCP_TOKEN = process.env.MCP_TOKEN;

if (!MCP_TOKEN) {
  console.error(
    "Set MCP_TOKEN to an access token for the deployed server. .scratch/setup21.mjs prints one.",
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

const tools = new Map(
  ((await mcp("tools/list")).result?.tools ?? []).map((tool) => [
    tool.name,
    tool._meta?.ui?.resourceUri,
  ]),
);
const widgets = new Map(
  ((await mcp("resources/list")).result?.resources ?? []).map((resource) => [
    resource.uri,
    resource.mimeType,
  ]),
);
console.log(`${tools.size} tools, ${widgets.size} widgets on ${MCP_URL}`);

const set = JSON.parse(
  await readFile(new URL("./intents.json", import.meta.url), "utf8"),
);

const rows = [];
for (const entry of set.prompts) {
  const notes = [];
  for (const name of entry.expected.tools) {
    if (!tools.has(name)) notes.push(`missing tool ${name}`);
  }
  for (const uri of entry.expected.widgets) {
    if (!widgets.has(uri)) notes.push(`missing widget ${uri}`);
    else if (widgets.get(uri) !== "text/html;profile=mcp-app") {
      notes.push(`${uri} served as ${widgets.get(uri)}`);
    }
  }
  // A tool that opens a screen must name the screen the intent expects.
  const expectedScreen = entry.expected.widgets[0];
  const firstTool = entry.expected.tools[0];
  if (expectedScreen !== undefined && tools.has(firstTool)) {
    const bound = tools.get(firstTool);
    if (bound !== expectedScreen) {
      notes.push(`${firstTool} opens ${bound ?? "no widget"}, expected ${expectedScreen}`);
    }
  }
  const pass = notes.length === 0;
  rows.push({ id: entry.id, pass, notes });
  console.log(`${pass ? "pass" : "FAIL"} ${entry.id} ${entry.prompt}`);
}

const passed = rows.filter((row) => row.pass).length;
console.log(`\n${passed}/${rows.length} intents mapped`);
if (passed !== rows.length) {
  for (const row of rows.filter((item) => !item.pass)) {
    console.log(`FAIL ${row.id}: ${row.notes.join("; ")}`);
  }
}
process.exit(passed === rows.length ? 0 : 1);
