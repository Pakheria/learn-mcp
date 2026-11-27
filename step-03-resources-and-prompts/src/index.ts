import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
// Workers exposes bindings in module scope; the stateless MCP handler does not
// pass env to tool callbacks, and bindings are deployment-wide, not per-request.
import { env } from "cloudflare:workers";
import { z } from "zod";

/**
 * Notes live in Workers KV, not in the Worker's memory.
 * Cloudflare runs many copies of a Worker and recycles them at will, so
 * anything kept in a module-level variable can vanish between tool calls.
 */
const NOTE_PREFIX = "note:";
const MAX_TEXT_LENGTH = 4000;
const MAX_SCAN = 1000;

const noteIdSchema = z
  .uuid()
  .describe("The note's id, as returned by create_note or list_notes");

// Lowercase words joined by hyphens, so tags stay comparable and typo-free.
const tagSchema = z
  .string()
  .trim()
  .min(1, "Tag cannot be empty")
  .max(40, "Tag must be 40 characters or fewer")
  .regex(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    "Tag must be lowercase words joined by hyphens, such as 'pricing' or 'follow-up'",
  )
  .describe("Optional lowercase tag, such as 'pricing' or 'follow-up'");

const noteSchema = z.object({
  id: z.string(),
  text: z.string(),
  tag: z.string().optional(),
  createdAt: z.string(),
});

type Note = z.infer<typeof noteSchema>;

function preview(text: string): string {
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function noteUri(id: string): string {
  return `note://${id}`;
}

async function readNote(id: string): Promise<Note | null> {
  const raw = await env.NOTES.get(`${NOTE_PREFIX}${id}`);
  if (raw === null) return null;

  const parsed = noteSchema.safeParse(JSON.parse(raw));
  // A malformed value means someone wrote to the namespace outside this server.
  return parsed.success ? parsed.data : null;
}

async function loadAllNotes(): Promise<Note[]> {
  const listed = await env.NOTES.list({ prefix: NOTE_PREFIX, limit: MAX_SCAN });
  const values = await Promise.all(
    listed.keys.map((key) => env.NOTES.get(key.name)),
  );

  return values
    .map((raw) => (raw === null ? null : noteSchema.safeParse(JSON.parse(raw))))
    .filter((parsed) => parsed?.success === true)
    .map((parsed) => (parsed as { data: Note }).data)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function notFound(id: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `No note with id '${id}'. Call list_notes to see the ids that exist.`,
      },
    ],
  };
}

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "0.1.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List Notes",
      description:
        "List account notes, newest first, with a short preview of each. Use this when the user asks what notes exist, or needs a note id before calling get_note or delete_note. Returns summaries only; call get_note for the full text of one note.",
      inputSchema: z.object({
        tag: tagSchema.optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("Maximum number of notes to return (default 20, max 50)"),
      }),
      outputSchema: z.object({
        count: z.number(),
        notes: z.array(
          z.object({
            id: z.string(),
            tag: z.string().optional(),
            preview: z.string(),
            createdAt: z.string(),
          }),
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ tag, limit }) => {
      const notes = (await loadAllNotes())
        .filter((note) => tag === undefined || note.tag === tag)
        .slice(0, limit);

      const summaries = notes.map((note) => ({
        id: note.id,
        tag: note.tag,
        preview: preview(note.text),
        createdAt: note.createdAt,
      }));

      const lines =
        summaries.length === 0
          ? "No notes found."
          : summaries
              .map(
                (note) =>
                  `- ${note.id}${note.tag ? ` [${note.tag}]` : ""}: ${note.preview}`,
              )
              .join("\n");

      return {
        content: [{ type: "text", text: `${summaries.length} note(s)\n${lines}` }],
        structuredContent: { count: summaries.length, notes: summaries },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get Note",
      description:
        "Return the full text of one note by id. Use this when the user refers to a specific note, or after list_notes when the preview is not enough.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: noteSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const note = await readNote(id);
      if (note === null) return notFound(id);

      return {
        content: [{ type: "text", text: `Note ${note.id}:\n${note.text}` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create Note",
      description:
        "Save a new account note, such as a call summary or a follow-up. Use this when the user asks to write down, record, save or remember something about a customer. Returns the new note and its id.",
      inputSchema: z.object({
        text: z
          .string()
          .trim()
          .min(1, "Note text cannot be empty")
          .max(MAX_TEXT_LENGTH, `Note text must be ${MAX_TEXT_LENGTH} characters or fewer`)
          .describe("The note body, in the user's own words"),
        tag: tagSchema.optional(),
      }),
      outputSchema: noteSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ text, tag }) => {
      const note: Note = {
        id: crypto.randomUUID(),
        text,
        tag,
        createdAt: new Date().toISOString(),
      };

      await env.NOTES.put(`${NOTE_PREFIX}${note.id}`, JSON.stringify(note));
      // Only reaches clients with an open subscription stream on this handler,
      // which is exactly the client that needs to refresh its resource list.
      mcpHandler.notify.resourcesChanged();

      return {
        content: [
          {
            type: "text",
            text: `Saved note ${note.id}${tag ? ` tagged '${tag}'` : ""}.`,
          },
        ],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete Note",
      description:
        "Permanently delete one note by id. Use this only when the user explicitly asks to remove a note; deleting cannot be undone, so confirm the note id with list_notes or get_note first.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: z.object({ id: z.string(), deleted: z.boolean() }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const note = await readNote(id);
      if (note === null) return notFound(id);

      await env.NOTES.delete(`${NOTE_PREFIX}${id}`);
      mcpHandler.notify.resourcesChanged();

      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true },
      };
    },
  );

  /**
   * Resources are the second primitive: the host app or user picks them and
   * attaches them to the conversation, instead of the model choosing a tool.
   */
  const noteTemplate = new ResourceTemplate("note://{id}", {
    list: async () => {
      const notes = await loadAllNotes();
      return {
        resources: notes.map((note) => ({
          uri: noteUri(note.id),
          name: `note-${note.id}`,
          title: note.tag ? `Note [${note.tag}]` : "Note",
          mimeType: "text/plain",
        })),
      };
    },
    complete: {
      id: async (value) => {
        const notes = await loadAllNotes();
        return notes
          .map((note) => note.id)
          .filter((id) => id.startsWith(value))
          .slice(0, 20);
      },
    },
  });

  server.registerResource(
    "note",
    noteTemplate,
    {
      title: "Account Note",
      description:
        "The full text of one Stockroom account note, addressed as note://{id}.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const rawId = variables.id;
      const id = Array.isArray(rawId) ? rawId[0] : rawId;
      const note = id === undefined ? null : await readNote(id);
      if (note === null) {
        throw new ResourceNotFoundError(uri.href);
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: note.tag ? `[${note.tag}]\n${note.text}` : note.text,
          },
        ],
      };
    },
  );

  /**
   * Prompts are the third primitive: a person picks one, usually from a menu.
   * It carries no data itself; it tells the model which tools and resources
   * to use. Step 10 replaces this pattern with skills over MCP.
   */
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Notes",
      description:
        "Prepare a short summary of Stockroom account notes, optionally limited to one tag.",
      argsSchema: z.object({ tag: tagSchema.optional() }),
    },
    ({ tag }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: tag
              ? `Summarize this week's Stockroom account notes tagged '${tag}'. Use list_notes with tag '${tag}' to find them, and get_note or the note:// resources when you need the full text. Group the summary by customer and end with the follow-ups that are still open.`
              : `Summarize this week's Stockroom account notes. Use list_notes to find them, and get_note or the note:// resources when you need the full text. Group the summary by customer and end with the follow-ups that are still open.`,
          },
        },
      ],
    }),
  );

  return server;
}

// Created once at module level; the factory builds a fresh McpServer per request.
const mcpHandler = createMcpHandler(() => createServer(), {
  route: "/mcp",
});

export default {
  async fetch(request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, workerEnv, ctx);
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
