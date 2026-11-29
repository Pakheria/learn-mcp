import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Teaching example only. This tool is never registered in src/index.ts.
 *
 * Every choice here is wrong on purpose:
 * - "save" says nothing about what is saved, so the model has to guess.
 * - No description means the model must infer purpose from the name alone.
 * - z.any() accepts numbers, arrays and objects, so bad calls reach our code.
 * - No output schema means the model cannot rely on the result's shape.
 * - No annotations means the host cannot warn the user that data will change.
 */
export function registerBadExample(server: McpServer): void {
  server.registerTool(
    "save",
    {
      inputSchema: z.object({ data: z.any() }),
    },
    async ({ data }) => ({
      content: [{ type: "text", text: JSON.stringify(data) }],
    }),
  );
}
