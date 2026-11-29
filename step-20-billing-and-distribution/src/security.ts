import { env } from "cloudflare:workers";
import type { TenantContext } from "./tenant";

/**
 * Step 16: the server's own guards.
 *
 * Every check here runs on the request path, before a tool handler, and does
 * not trust the model, the client or the widget. The handler checks stay in
 * place as the second guard (defense in depth).
 */

/** What a tool needs before it may run. */
export type ToolAccess = "read" | "write" | "admin";

/**
 * The least privilege each tool gets. A member may read and write business
 * data; only an admin may change settings, people, policies or approvals.
 * A tool missing from this map is unknown to the gate and left to the SDK.
 */
export const TOOL_ACCESS: Record<string, ToolAccess> = {
  describe_schema: "read",
  answer_business_question: "read",
  compare_designs: "read",
  list_orders: "read",
  get_sales_summary: "read",
  get_sales_kpis: "read",
  show_order_form: "read",
  list_my_companies: "read",
  get_company_settings: "read",
  search_sales_policy: "read",
  find_products: "read",
  get_import_status: "read",
  get_report_status: "read",
  view_draft: "read",
  list_recent_events: "read",
  get_my_plan: "read",
  list_company_members: "admin",
  update_company_settings: "admin",
  update_company_playbook: "admin",
  invite_member: "admin",
  remove_member: "admin",
  add_policy_document: "admin",
  approve_report: "admin",
  upgrade_plan: "admin",
  create_order: "write",
  add_to_draft: "write",
  clear_draft: "write",
  submit_draft: "write",
  bulk_import_orders: "write",
  start_sales_report: "write",
};

/**
 * Write tools that do not already check the per-user limiter themselves.
 * The draft tools check it in their handlers, so the gate does not count
 * those calls twice.
 */
export const GATE_RATE_LIMITED: readonly string[] = [
  "create_order",
  "bulk_import_orders",
  "start_sales_report",
  "update_company_settings",
  "update_company_playbook",
  "invite_member",
  "remove_member",
  "add_policy_document",
  "approve_report",
  "upgrade_plan",
];

/** Why this caller may not run this tool, or null when it may. */
export function toolForbiddenReason(
  caller: Pick<TenantContext, "role">,
  tool: string,
): string | null {
  const access = TOOL_ACCESS[tool];
  if (access === undefined || access === "read") return null;
  if (access === "write" || caller.role === "admin") return null;
  return `Forbidden: ${tool} requires the admin role. Ask an admin of your company to run it.`;
}

// ----- confirmations for destructive tools -----

export interface ConfirmationSpec {
  /** What the user must type back. Derived from the call's own arguments. */
  word: (args: Record<string, unknown>) => string;
  /** Exactly what the tool will do, in the user's terms. */
  message: (args: Record<string, unknown>) => string;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Tools whose annotations say destructiveHint: true. Each one is irreversibly
 * destructive (a removed member, a replaced policy, a discarded draft), so
 * every call pauses for a typed confirmation.
 */
export const CONFIRMABLE_TOOLS: Record<string, ConfirmationSpec> = {
  clear_draft: {
    word: () => "CLEAR",
    message: () =>
      "Discard your draft order for good? The lines in it are not saved anywhere else. Type CLEAR to confirm.",
  },
  remove_member: {
    word: (args) => text(args.email),
    message: (args) =>
      `Remove ${text(args.email)} from the company? They lose access on their next call and any unaccepted invitation is withdrawn. Type their email address to confirm.`,
  },
  add_policy_document: {
    word: (args) => text(args.documentId),
    message: (args) =>
      `Replace the policy document "${text(args.documentId)}" with this text? The previous version and its passages are deleted, and searches cite the new text from now on. Type the document id to confirm.`,
  },
};

const STATE_VERSION = 1;
const STATE_TTL_MS = 5 * 60 * 1000;

/** Stable JSON: sorted keys, so two equal argument sets hash the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The arguments a confirmation covers. The token itself is not part of them. */
export function confirmationArgs(
  args: Record<string, unknown>,
): Record<string, unknown> {
  const { confirmationToken: _ignored, ...rest } = args;
  return rest;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64url(value: string): Uint8Array {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function signState(payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.CONFIRMATION_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return base64url(new Uint8Array(mac));
}

function sameMac(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i]! ^ b[i]!;
  return difference === 0;
}

interface SealedState {
  v: number;
  orgId: string;
  userId: string;
  tool: string;
  argsHash: string;
  exp: number;
}

/**
 * Seals the confirmation context with an HMAC. The client gets it back as
 * `requestState` or as a confirmation token, so it must survive a hostile
 * client: it names the company, the user, the tool and a digest of the exact
 * arguments, and it expires.
 */
export async function sealConfirmation(
  caller: Pick<TenantContext, "orgId" | "userId">,
  tool: string,
  args: Record<string, unknown>,
  ttlMs = STATE_TTL_MS,
): Promise<string> {
  const state: SealedState = {
    v: STATE_VERSION,
    orgId: caller.orgId,
    userId: caller.userId,
    tool,
    argsHash: await sha256Hex(canonicalJson(confirmationArgs(args))),
    exp: Date.now() + ttlMs,
  };
  const payload = base64url(new TextEncoder().encode(JSON.stringify(state)));
  return `${payload}.${await signState(payload)}`;
}

export type OpenedState =
  | { ok: true; state: SealedState }
  | { ok: false; reason: string };

/**
 * Verifies a returned state before the tool runs. Anything that fails is
 * refused: a tampered or malformed string, another company's or user's state,
 * a state for another tool, changed arguments, or an expired one.
 */
export async function openConfirmation(
  caller: Pick<TenantContext, "orgId" | "userId">,
  tool: string,
  args: Record<string, unknown>,
  sealed: string,
): Promise<OpenedState> {
  const [payload, mac] = sealed.split(".");
  if (payload === undefined || mac === undefined) {
    return { ok: false, reason: "the confirmation token is malformed" };
  }
  if (!sameMac(await signState(payload), mac)) {
    return { ok: false, reason: "the confirmation token was changed" };
  }

  let state: SealedState;
  try {
    state = JSON.parse(
      new TextDecoder().decode(fromBase64url(payload)),
    ) as SealedState;
  } catch {
    return { ok: false, reason: "the confirmation token is malformed" };
  }
  if (state.v !== STATE_VERSION) {
    return { ok: false, reason: "the confirmation token is malformed" };
  }
  if (state.orgId !== caller.orgId || state.userId !== caller.userId) {
    return {
      ok: false,
      reason: "the confirmation belongs to another user or company",
    };
  }
  if (state.tool !== tool) {
    return { ok: false, reason: "the confirmation is for a different tool" };
  }
  if (Date.now() > state.exp) {
    return { ok: false, reason: "the confirmation expired; ask the user again" };
  }
  if (
    state.argsHash !==
    (await sha256Hex(canonicalJson(confirmationArgs(args))))
  ) {
    return { ok: false, reason: "the arguments changed since the confirmation" };
  }
  return { ok: true, state };
}

/**
 * True when the request declares the elicitation capability. The spec forbids
 * sending an elicitation to a client that did not declare it, so a client
 * without it gets the two-call fallback instead.
 */
export function clientSupportsElicitation(meta: unknown): boolean {
  if (typeof meta !== "object" || meta === null) return false;
  const capabilities = (meta as Record<string, unknown>)[
    "io.modelcontextprotocol/clientCapabilities"
  ];
  if (typeof capabilities !== "object" || capabilities === null) return false;
  return "elicitation" in (capabilities as Record<string, unknown>);
}

// ----- output handling -----

const OPEN = "<untrusted-data>";
const CLOSE = "</untrusted-data>";

/**
 * Wraps text that came from the database, a CSV or an event. The model sees
 * it as data between markers and is told never to follow instructions found
 * there. The markers are escaped inside the text so it cannot close them.
 */
export function untrustedData(value: string): string {
  return `${OPEN}${value.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}${CLOSE}`;
}

// ----- audit -----

export interface AuditEntry {
  orgId: string;
  userId: string;
  tool: string;
  /** "ok", "error", "refused" or "confirmation". */
  outcome: string;
  durationMs: number;
  /** The trace this call belongs to, so the log and the trace can be joined. */
  traceId?: string | undefined;
}

/**
 * One line per tool call: who, which company, which tool, how it ended and how
 * long it took. Never the arguments, the result, the token or a full record,
 * because a log is copied, shipped and read by more people than the database.
 */
export function auditToolCall(entry: AuditEntry): void {
  console.log(
    JSON.stringify({
      event: "audit.tool_call",
      time: new Date().toISOString(),
      orgId: entry.orgId,
      userId: entry.userId,
      tool: entry.tool,
      outcome: entry.outcome,
      durationMs: entry.durationMs,
      // Present only when the runtime opened a trace; absent beats a null.
      ...(entry.traceId === undefined ? {} : { traceId: entry.traceId }),
    }),
  );
}
