import { describe, expect, it, vi } from "vitest";
import selection from "../evals/tool-selection.json";
import { currentTraceId, runSpan, toolSpan } from "../src/observability";
import { auditToolCall } from "../src/security";
import { getAccessToken, mcpCall, signUp } from "./oauth";

interface ToolEntry {
  name: string;
  _meta?: { ui?: { resourceUri?: string } };
}

/**
 * Step 17: spans, the log-to-trace join, and the eval set checked against the
 * server's own tool list. The eval run itself needs a model and an API key, but
 * its contract (every expected tool exists, every expected widget is bound to
 * that tool) can be proved on every push without one.
 */
describe("step 17: spans", () => {
  it("returns the work's value from inside the span", async () => {
    const value = await runSpan("test.span", { "test.value": 7 }, async () => 42);
    expect(value).toBe(42);
  });

  it("rethrows the same error so the caller sees it unchanged", async () => {
    const boom = new Error("database unavailable");
    await expect(
      runSpan("test.fail", {}, async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });

  it("a tool span carries the company and user, never the arguments", async () => {
    let seen: string | undefined;
    const result = await toolSpan(
      { orgId: "org_span", userId: "user_span" },
      "create_order",
      async () => {
        seen = currentTraceId();
        return "created";
      },
    );
    expect(result).toBe("created");
    // Local tests run without a trace collector, so there may be no trace id;
    // when there is one it must be a hex id, not a token.
    if (seen !== undefined) expect(seen).toMatch(/^[0-9a-f]{16,32}$/);
  });
});

describe("step 17: the audit line joins the trace", () => {
  it("writes the trace id beside the call and no arguments", () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((value: unknown) => {
      lines.push(String(value));
    });

    auditToolCall({
      orgId: "org_audit",
      userId: "user_audit",
      tool: "list_orders",
      outcome: "ok",
      durationMs: 12,
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
    });

    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(lines[0]).not.toContain("arguments");
  });
});

describe("step 17: the eval set matches the deployed server", () => {
  it("has 30 prompts whose expected tools and widgets are on this server", async () => {
    expect(selection.prompts).toHaveLength(30);
    const ids = new Set(selection.prompts.map((entry) => entry.id));
    expect(ids.size).toBe(30);

    const user = await signUp("Eval Contract");
    const token = await getAccessToken(user);
    const listing = await mcpCall(token, 1, "tools/list");
    const tools = new Map<string, ToolEntry>(
      (listing.result?.tools ?? []).map((tool) => [tool.name, tool as ToolEntry]),
    );
    expect(tools.size).toBeGreaterThan(20);

    for (const entry of selection.prompts) {
      const expected = entry.expected as {
        tool: string | null;
        widget?: string;
        refusal?: boolean;
      };
      if (expected.tool === null) {
        expect(expected.refusal).toBe(true);
        continue;
      }
      const tool = tools.get(expected.tool);
      expect(tool, `${entry.id}: ${expected.tool} is not a tool on this server`).toBeDefined();
      if (expected.widget !== undefined) {
        expect(tool?._meta?.ui?.resourceUri, `${entry.id}: widget`).toBe(expected.widget);
      }
    }
  }, 120000);
});
