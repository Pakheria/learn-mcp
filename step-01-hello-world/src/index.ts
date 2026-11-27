import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

/**
 * Build a fresh stateless McpServer per request so no request state
 * can ever leak across concurrent callers.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet User",
      description:
        "Return a friendly greeting for a Stockroom user by name.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1, "Name cannot be empty")
          .max(100, "Name must be 100 characters or fewer")
          .describe("The person's name to greet"),
      }),
      outputSchema: z.object({
        greeting: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time, optionally formatted for an IANA timezone such as 'Asia/Karachi' or 'America/New_York'. Defaults to UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Optional IANA timezone name (e.g. 'Asia/Karachi', 'UTC')"),
      }),
      outputSchema: z.object({
        timezone: z.string(),
        iso: z.string(),
        formatted: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();

      try {
        const formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);

        const output = {
          timezone: tz,
          iso: now.toISOString(),
          formatted,
        };

        return {
          content: [{ type: "text", text: `${formatted} (${tz})` }],
          structuredContent: output,
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone '${tz}'. Try a standard identifier such as 'UTC', 'Asia/Karachi', or 'America/New_York'.`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Created once at module level; the factory builds a fresh McpServer per request.
const mcpHandler = createMcpHandler(() => createServer(), {
  route: "/mcp",
});

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
