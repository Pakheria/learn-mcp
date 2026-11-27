import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    tools?: Array<{ name: string; annotations?: Record<string, boolean> }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    resources?: Array<{ uri: string; name: string }>;
    resourceTemplates?: Array<{ uriTemplate: string }>;
    contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
    prompts?: Array<{ name: string }>;
    messages?: Array<{ role: string; content: { type: string; text?: string } }>;
  };
  error?: { code: number; message: string };
}

async function callMcp(
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<JsonRpcResponse> {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }),
  });

  expect(response.status).toBe(200);
  const contentType = response.headers.get("content-type") ?? "";
  const raw = await response.text();

  if (contentType.includes("text/event-stream")) {
    const dataLine = raw.split("\n").find((line) => line.startsWith("data: "));
    if (!dataLine) throw new Error(`No data line in SSE response: ${raw}`);
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  }

  return JSON.parse(raw) as JsonRpcResponse;
}

function callTool(id: number, name: string, args: Record<string, unknown>) {
  return callMcp(id, "tools/call", { name, arguments: args });
}

describe("learn-mcp-step-02 notes toolset", () => {
  it("lists the notes tools with correct safety annotations", async () => {
    const res = await callMcp(1, "tools/list");
    const tools = res.result?.tools ?? [];
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    expect([...byName.keys()].sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);
    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
  });

  it("creates, reads, lists and deletes a note", async () => {
    const created = await callTool(10, "create_note", {
      text: "Called Ali at Karachi Foods, wants a price list on Friday.",
      tag: "follow-up",
    });
    expect(created.error).toBeUndefined();
    const note = created.result?.structuredContent as { id: string };
    expect(note.id).toMatch(/^[0-9a-f-]{36}$/);

    const fetched = await callTool(11, "get_note", { id: note.id });
    expect(fetched.result?.structuredContent?.["text"]).toContain("Karachi Foods");

    const listed = await callTool(12, "list_notes", { tag: "follow-up" });
    expect(listed.result?.structuredContent?.["count"]).toBe(1);

    const deleted = await callTool(13, "delete_note", { id: note.id });
    expect(deleted.result?.structuredContent).toEqual({
      id: note.id,
      deleted: true,
    });

    const gone = await callTool(14, "get_note", { id: note.id });
    expect(gone.result?.isError).toBe(true);
    expect(gone.result?.content?.[0]?.text).toContain("Call list_notes");
  });

  it("filters notes by tag and hides other tags", async () => {
    await callTool(20, "create_note", { text: "Pricing question", tag: "pricing" });
    await callTool(21, "create_note", { text: "Delivery question", tag: "delivery" });

    const pricing = await callTool(22, "list_notes", { tag: "pricing" });
    expect(pricing.result?.structuredContent?.["count"]).toBe(1);

    const all = await callTool(23, "list_notes", {});
    expect(all.result?.structuredContent?.["count"]).toBe(2);
  });

  it("rejects bad input with a clear message before it reaches the handler", async () => {
    const badTag = await callTool(30, "create_note", {
      text: "Valid text",
      tag: "Not A Tag",
    });
    expect(badTag.result?.isError).toBe(true);
    expect(badTag.result?.content?.[0]?.text).toContain("Tag must be lowercase");

    const emptyText = await callTool(31, "create_note", { text: "   " });
    expect(emptyText.result?.isError).toBe(true);

    const longText = await callTool(32, "create_note", { text: "x".repeat(4001) });
    expect(longText.result?.isError).toBe(true);
    expect(longText.result?.content?.[0]?.text).toContain("4000 characters");

    const badId = await callTool(33, "get_note", { id: "not-a-uuid" });
    expect(badId.result?.isError).toBe(true);
  });

  it("returns a recoverable error for a note that does not exist", async () => {
    const res = await callTool(40, "get_note", {
      id: "00000000-0000-4000-8000-000000000000",
    });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toContain("No note with id");
  });

  it("handles 20 concurrent creates without losing notes", async () => {
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        callTool(100 + i, "create_note", { text: `Concurrent note ${i + 1}` }),
      ),
    );

    const ids = responses.map(
      (res) => (res.result?.structuredContent as { id: string }).id,
    );
    expect(new Set(ids).size).toBe(20);

    const listed = await callTool(200, "list_notes", { limit: 20 });
    expect(listed.result?.structuredContent?.["count"]).toBe(20);
  });
});

describe("learn-mcp-step-03 resources and prompts", () => {
  it("lists each note as a note:// resource and reads its text", async () => {
    const created = await callTool(300, "create_note", {
      text: "Called Ali at Karachi Foods, wants a price list on Friday.",
      tag: "follow-up",
    });
    const id = (created.result?.structuredContent as { id: string }).id;

    const list = await callMcp(301, "resources/list");
    const resource = (list.result?.resources ?? []).find((item) =>
      item.uri.endsWith(id),
    );
    expect(resource?.uri).toBe(`note://${id}`);

    const read = await callMcp(302, "resources/read", { uri: `note://${id}` });
    expect(read.result?.contents?.[0]?.text).toContain("Karachi Foods");
    expect(read.result?.contents?.[0]?.mimeType).toBe("text/plain");
  });

  it("exposes the note://{id} resource template", async () => {
    const res = await callMcp(310, "resources/templates/list");
    const templates = (res.result?.resourceTemplates ?? []).map(
      (item) => item.uriTemplate,
    );
    expect(templates).toContain("note://{id}");
  });

  it("returns a protocol error when reading a missing note resource", async () => {
    const res = await callMcp(320, "resources/read", {
      uri: "note://00000000-0000-4000-8000-000000000000",
    });
    expect(res.error).toBeDefined();
  });

  it("lists summarize_notes and renders it with and without a tag", async () => {
    const list = await callMcp(330, "prompts/list");
    expect((list.result?.prompts ?? []).map((p) => p.name)).toContain(
      "summarize_notes",
    );

    const plain = await callMcp(331, "prompts/get", { name: "summarize_notes" });
    const plainText = plain.result?.messages?.[0]?.content?.text ?? "";
    expect(plainText).toContain("list_notes");
    expect(plainText).not.toContain("tagged");

    const tagged = await callMcp(332, "prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "pricing" },
    });
    expect(tagged.result?.messages?.[0]?.content?.text).toContain(
      "tagged 'pricing'",
    );
  });
});
