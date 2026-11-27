import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    tools?: Array<{ name: string }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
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
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: params ?? {},
    }),
  });

  expect(response.status).toBe(200);
  const contentType = response.headers.get("content-type") ?? "";
  const raw = await response.text();

  if (contentType.includes("text/event-stream")) {
    const dataLine = raw
      .split("\n")
      .find((line: string) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`No data line in SSE response: ${raw}`);
    }
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  }

  return JSON.parse(raw) as JsonRpcResponse;
}

describe("learn-mcp-step-01 stateless MCP server", () => {
  it("lists greet and get_time tools", async () => {
    const res = await callMcp(1, "tools/list");
    const toolNames = (res.result?.tools ?? []).map((t) => t.name);
    expect(toolNames).toContain("greet");
    expect(toolNames).toContain("get_time");
  });

  it("handles 20 concurrent greet calls without cross-request state leaks", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User-${i + 1}`);

    const responses = await Promise.all(
      names.map((name, index) =>
        callMcp(index + 100, "tools/call", {
          name: "greet",
          arguments: { name },
        }),
      ),
    );

    responses.forEach((res, index) => {
      const expectedName = names[index];
      const text = res.result?.content?.[0]?.text ?? "";
      expect(text).toContain(expectedName);
      expect(res.result?.structuredContent).toEqual({
        greeting: `Hello, ${expectedName}! Welcome to Stockroom's MCP server.`,
      });
    });
  });

  it("returns time for valid IANA timezone and recoverable error for invalid timezone", async () => {
    const ok = await callMcp(200, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Asia/Karachi" },
    });
    expect(ok.result?.isError).not.toBe(true);
    expect(ok.result?.structuredContent?.["timezone"]).toBe("Asia/Karachi");

    const bad = await callMcp(201, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Mars/Olympus" },
    });
    expect(bad.result?.isError).toBe(true);
    expect(bad.result?.content?.[0]?.text).toContain("Invalid IANA timezone");
  });

  it("returns 404 on non-/mcp routes", async () => {
    const res = await SELF.fetch("https://example.com/health");
    expect(res.status).toBe(404);
  });
});
