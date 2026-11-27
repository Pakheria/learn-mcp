import { requireMcpAuth } from "@better-auth/mcp";
import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
  type AuthInfo,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
// Workers exposes bindings in module scope; the stateless MCP handler does not
// pass env to tool callbacks, and bindings are deployment-wide, not per-request.
import { env } from "cloudflare:workers";
import { isAPIError } from "better-auth/api";
import { z } from "zod";
import { getAuth } from "./auth";
import { handleConsent, handleSignIn, renderConsentPage, renderSignInPage } from "./pages";

/**
 * Notes live in Workers KV, not in the Worker's memory.
 * Cloudflare runs many copies of a Worker and recycles them at will, so
 * anything kept in a module-level variable can vanish between tool calls.
 *
 * Every key carries the company and the owner, so a user can only ever reach
 * their own prefix. The ids never come from tool arguments.
 */
const MAX_TEXT_LENGTH = 4000;
const MAX_SCAN = 1000;

/** Who is calling, resolved from the verified token and re-checked in D1. */
interface Caller {
  userId: string;
  orgId: string;
  role: string;
}

export function notePrefix({ orgId, userId }: Caller): string {
  return `org:${orgId}:user:${userId}:note:`;
}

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

async function readNote(key: string): Promise<Note | null> {
  const raw = await env.NOTES.get(key);
  if (raw === null) return null;

  const parsed = noteSchema.safeParse(JSON.parse(raw));
  // A malformed value means someone wrote to the namespace outside this server.
  return parsed.success ? parsed.data : null;
}

async function loadAllNotes(prefix: string): Promise<Note[]> {
  const listed = await env.NOTES.list({ prefix, limit: MAX_SCAN });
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

/**
 * The role in the token is only a hint: membership and role are re-read from
 * D1 on every request, so a removal or demotion takes effect on the next call.
 */
async function findMemberRole(
  userId: string,
  orgId: string,
): Promise<string | null> {
  const row = await env.DB.prepare(
    "SELECT role FROM member WHERE user_id = ? AND organization_id = ?",
  )
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

interface CompanyMember {
  userId: string;
  name: string;
  email: string;
  role: string;
  joinedAt: string;
}

async function listMembers(orgId: string): Promise<CompanyMember[]> {
  const { results } = await env.DB.prepare(
    `SELECT m.user_id AS userId, u.name AS name, u.email AS email,
            m.role AS role, m.created_at AS joinedAt
       FROM member m JOIN user u ON u.id = m.user_id
      WHERE m.organization_id = ?
      ORDER BY m.created_at ASC
      LIMIT 100`,
  )
    .bind(orgId)
    .all<Omit<CompanyMember, "joinedAt"> & { joinedAt: number }>();
  return results.map((member) => ({
    ...member,
    joinedAt: new Date(member.joinedAt).toISOString(),
  }));
}

function createServer(caller: Caller): McpServer {
  const prefix = notePrefix(caller);
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List Notes",
      description:
        "List the signed-in user's own notes, newest first, with a short preview of each. Use this when the user asks what notes exist, or needs a note id before calling get_note or delete_note. Returns summaries only; call get_note for the full text of one note.",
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
      const notes = (await loadAllNotes(prefix))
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
        "Return the full text of one of the signed-in user's notes by id. Use this when the user refers to a specific note, or after list_notes when the preview is not enough.",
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
      const note = await readNote(`${prefix}${id}`);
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
        "Save a new note for the signed-in user, such as a call summary or a follow-up. Use this when the user asks to write down, record, save or remember something about a customer. Returns the new note and its id.",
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

      await env.NOTES.put(`${prefix}${note.id}`, JSON.stringify(note));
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
        "Permanently delete one of the signed-in user's notes by id. Use this only when the user explicitly asks to remove a note; deleting cannot be undone, so confirm the note id with list_notes or get_note first.",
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
      const key = `${prefix}${id}`;
      const note = await readNote(key);
      if (note === null) return notFound(id);

      await env.NOTES.delete(key);
      mcpHandler.notify.resourcesChanged();

      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "List the members of the signed-in user's company with their role. Admin only: a member gets an error. Use this when the user asks who is on their team or who has admin rights.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        organizationId: z.string(),
        count: z.number(),
        members: z.array(
          z.object({
            userId: z.string(),
            name: z.string(),
            email: z.string(),
            role: z.string(),
            joinedAt: z.string(),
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
    async () => {
      // Role is the caller's role re-read from D1 for this request.
      if (caller.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: "Forbidden: list_company_members requires the admin role. Ask an admin of your company to run it.",
            },
          ],
        };
      }

      const members = await listMembers(caller.orgId);
      const lines = members
        .map((member) => `- ${member.name} <${member.email}>: ${member.role}`)
        .join("\n");

      return {
        content: [
          {
            type: "text",
            text: `${members.length} member(s) in company ${caller.orgId}\n${lines}`,
          },
        ],
        structuredContent: {
          organizationId: caller.orgId,
          count: members.length,
          members,
        },
      };
    },
  );

  /**
   * Resources are the second primitive: the host app or user picks them and
   * attaches them to the conversation, instead of the model choosing a tool.
   * They are scoped to the same per-user prefix as the tools.
   */
  const noteTemplate = new ResourceTemplate("note://{id}", {
    list: async () => {
      const notes = await loadAllNotes(prefix);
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
        const notes = await loadAllNotes(prefix);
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
      const note = id === undefined ? null : await readNote(`${prefix}${id}`);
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
        "Prepare a short summary of the signed-in user's Stockroom account notes, optionally limited to one tag.",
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

// Created once at module level; the factory builds a fresh McpServer per request
// and reads the caller that the auth wrapper attached to `authInfo.extra`.
const mcpHandler = createMcpHandler(
  (context) => createServer(callerFromAuthInfo(context.authInfo)),
  { route: "/mcp" },
);

function callerFromAuthInfo(authInfo: AuthInfo | undefined): Caller {
  const extra = authInfo?.extra as Partial<Caller> | undefined;
  if (
    typeof extra?.userId !== "string" ||
    typeof extra.orgId !== "string" ||
    typeof extra.role !== "string"
  ) {
    // Fail closed: an McpServer must never be built without a caller.
    throw new Error("Missing caller identity on the authenticated request");
  }
  return { userId: extra.userId, orgId: extra.orgId, role: extra.role };
}

function jsonRpcError(status: number, message: string): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32001, message },
      id: null,
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}

/**
 * Claims this server trusts after `requireMcpAuth` has verified the token.
 * `sub` is the user, `org_id` is the company stamped in at token issuance.
 */
interface AccessTokenClaims {
  sub?: unknown;
  org_id?: unknown;
  azp?: unknown;
  scope?: unknown;
}

async function handleAuthenticatedMcp(
  request: Request,
  claims: AccessTokenClaims,
): Promise<Response> {
  const userId = claims.sub;
  const orgId = claims.org_id;
  if (typeof userId !== "string" || typeof orgId !== "string") {
    return jsonRpcError(
      403,
      "The token does not name a user and a company. Reconnect the server and sign in again.",
    );
  }

  const role = await findMemberRole(userId, orgId);
  if (role === null) {
    return jsonRpcError(
      403,
      "You are no longer a member of this company. Reconnect the server and sign in again.",
    );
  }

  const authorization = request.headers.get("authorization") ?? "";
  return mcpHandler.fetch(request, {
    authInfo: {
      token: authorization.replace(/^\S+\s+/, ""),
      clientId: typeof claims.azp === "string" ? claims.azp : "",
      scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
      extra: { userId, orgId, role },
    },
  });
}

let protectedMcp: ((request: Request) => Promise<Response>) | undefined;

/**
 * The resource server side of OAuth: `requireMcpAuth` verifies the bearer
 * token against the auth instance's JWKS (signature, issuer, audience,
 * expiry) and answers a missing or invalid token with an RFC 9728
 * `WWW-Authenticate` challenge that points at the discovery document.
 */
function getProtectedMcp(): (request: Request) => Promise<Response> {
  protectedMcp ??= requireMcpAuth(getAuth(), handleAuthenticatedMcp, {
    resource: `${env.BETTER_AUTH_URL}/mcp`,
  });
  return protectedMcp;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Better Auth owns its API, the OAuth endpoints and the well-known
    // discovery documents, which must live outside the /api/auth base path.
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return getAuth().handler(request);
    }
    if (url.pathname === "/mcp") {
      return getProtectedMcp()(request);
    }

    // Minimal sign-in and consent screens: Better Auth's OAuth provider
    // redirects users here during the connector flow.
    try {
      if (url.pathname === "/sign-in") {
        if (request.method === "POST") return await handleSignIn(request);
        return renderSignInPage(url);
      }
      if (url.pathname === "/consent") {
        if (request.method === "POST") return await handleConsent(request);
        return await renderConsentPage(url);
      }
    } catch (error) {
      // Show Better Auth's own error body; a generic message would hide the cause.
      if (isAPIError(error)) {
        return new Response(JSON.stringify(error.body), {
          status: error.statusCode,
          headers: { "content-type": "application/json" },
        });
      }
      throw error;
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
