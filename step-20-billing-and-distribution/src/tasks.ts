import { env } from "cloudflare:workers";
import { RecoverableError } from "./orders";
import { approveReport, startReport } from "./reports";
import { findMemberRole, type TenantContext } from "./tenant";
import { withTenant } from "./tenant-db";

/**
 * The MCP Tasks extension (`io.modelcontextprotocol/tasks`).
 *
 * The SDK at this version ships no Tasks runtime, so this module speaks the
 * extension's three methods itself: `tasks/get`, `tasks/update` and
 * `tasks/cancel`, plus the `resultType: "task"` reply to the `tools/call` that
 * starts a job. Everything it returns is plain JSON-RPC, exactly as the
 * extension specification defines it.
 *
 * One task is one report is one Workflow instance: the task id is the report
 * id, so any stateless copy of the Worker can answer for it by reading Neon.
 * The step 13 tools (`start_sales_report`, `get_report_status`,
 * `approve_report`) stay in place as the fallback for clients without Tasks.
 */

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

/** The one input request a report task can raise: approve publishing. */
const APPROVAL_KEY = "approval";

/** A run waits one hour for approval; the task handle expires with it. */
const TASK_TTL_MS = 60 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;

export interface JsonRpcCall {
  id: string | number | null;
  method: string;
  params: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A parsed JSON-RPC request, or null when the body is not one. */
export function parseJsonRpcCall(raw: unknown): JsonRpcCall | null {
  if (!isRecord(raw) || typeof raw.method !== "string") return null;
  const id =
    typeof raw.id === "string" || typeof raw.id === "number" ? raw.id : null;
  return {
    id,
    method: raw.method,
    params: isRecord(raw.params) ? raw.params : {},
  };
}

/**
 * True when this request's `_meta` carries the client's extension support.
 * The spec forbids returning a task to a client that did not declare it on
 * the request itself, so this is checked per call, never cached.
 */
function clientDeclaresTasks(call: JsonRpcCall): boolean {
  const meta = call.params._meta;
  if (!isRecord(meta)) return false;
  const capabilities = meta["io.modelcontextprotocol/clientCapabilities"];
  if (!isRecord(capabilities)) return false;
  const extensions = capabilities.extensions;
  return isRecord(extensions) && TASKS_EXTENSION in extensions;
}

interface TaskRow {
  task_id: string;
  report_id: string;
  user_id: string;
  status: string;
  status_message: string | null;
  created_at: unknown;
  updated_at: unknown;
  year: number;
  report_status: string;
  current_step: string | null;
  summary: ReportSummary | null;
  error: string | null;
}

interface ReportSummary {
  year: number;
  orderCount: number;
  revenue: string;
  byMonth: Array<{ month: string; revenue: string; orders: number }>;
  byProduct: Array<{ product: string; revenue: string; units: number }>;
  byCustomer: Array<{ customer: string; revenue: string; orders: number }>;
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function rpcResult(id: string | number | null, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, result });
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
): Response {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } });
}

/** The task shape the extension puts on the wire. */
interface TaskState {
  resultType: "task" | "complete";
  taskId: string;
  status: "working" | "input_required" | "completed" | "cancelled" | "failed";
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
  inputRequests?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
  /** Extra, non-normative fields are allowed; the widget uses this one. */
  structuredContent?: { reportId: string };
}

async function readTask(
  caller: TenantContext,
  taskId: string,
): Promise<TaskRow | undefined> {
  return withTenant(caller, async (db) => {
    const result = await db.query(
      `SELECT t.task_id, t.report_id, t.user_id, t.status, t.status_message,
              t.created_at, t.updated_at, r.year, r.status AS report_status,
              r.current_step, r.summary, r.error
         FROM tasks t
         JOIN reports r ON r.org_id = t.org_id AND r.report_id = t.report_id
        WHERE t.org_id = $1 AND t.task_id = $2`,
      [caller.orgId, taskId],
    );
    return result.rows[0] as TaskRow | undefined;
  });
}

async function setTaskState(
  caller: TenantContext,
  row: TaskRow,
  status: string,
  message: string,
): Promise<void> {
  await withTenant(caller, async (db) => {
    await db.query(
      `UPDATE tasks SET status=$3, status_message=$4, updated_at=now()
        WHERE org_id=$1 AND task_id=$2`,
      [caller.orgId, row.task_id, status, message],
    );
  });
}

/** Cancellation is cooperative: an already finished run cannot be terminated. */
async function terminateWorkflow(reportId: string): Promise<void> {
  try {
    const instance = await env.SALES_REPORT.get(reportId);
    await instance.terminate();
  } catch (error) {
    // The run may have finished between the read and the cancel. The task
    // still moves to cancelled; only the Workflow call is best effort.
    console.warn(`terminate ${reportId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function cancelReport(
  caller: TenantContext,
  row: TaskRow,
  message: string,
  reportStatus: "cancelled" | "refused",
): Promise<void> {
  await terminateWorkflow(row.report_id);
  await withTenant(caller, async (db) => {
    await db.query(
      `UPDATE reports SET status=$3, error=$4, updated_at=now()
        WHERE org_id=$1 AND report_id=$2
          AND status IN ('queued','running','waiting_approval')`,
      [caller.orgId, row.report_id, reportStatus, message],
    );
  });
  await setTaskState(caller, row, "cancelled", message);
}

function progressMessage(row: TaskRow): string {
  switch (row.report_status) {
    case "queued":
      return "Queued; the Workflow is starting.";
    case "running":
      return `Working: ${row.current_step ?? "aggregating orders"}.`;
    default:
      return `Working: ${row.current_step ?? row.report_status}.`;
  }
}

/**
 * Reads a task and maps the report's state onto the task lifecycle.
 *
 * While a report waits for approval this also re-checks that the user who
 * started it is still a member. The Workflow itself re-checks before it
 * publishes, so a removed user's report can never publish; this makes the
 * task say why immediately instead of waiting for the one hour approval
 * timeout.
 */
async function taskState(caller: TenantContext, row: TaskRow): Promise<TaskState> {
  const base = {
    taskId: row.task_id,
    createdAt: iso(row.created_at),
    lastUpdatedAt: iso(row.updated_at),
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: POLL_INTERVAL_MS,
  } as const;

  if (row.report_status === "waiting_approval") {
    const starterRole = await findMemberRole(row.user_id, caller.orgId);
    if (starterRole === null) {
      const message = "Cancelled: the user who started this task is no longer a member of the company.";
      await cancelReport(caller, row, message, "refused");
      return { ...base, resultType: "complete", status: "cancelled", statusMessage: message };
    }
    const summary = row.summary;
    const message =
      summary === null
        ? `The ${row.year} sales report is ready. Publish it?`
        : `The ${row.year} sales report is ready: ${summary.orderCount} orders, revenue ${summary.revenue}. Publish it?`;
    if (row.status !== "input_required") {
      await setTaskState(caller, row, "input_required", message);
    }
    return {
      ...base,
      resultType: "complete",
      status: "input_required",
      statusMessage: message,
      inputRequests: {
        [APPROVAL_KEY]: {
          method: "elicitation/create",
          params: {
            message,
            requestedSchema: {
              type: "object",
              properties: {
                publish: {
                  type: "boolean",
                  title: "Publish this report",
                  default: true,
                },
              },
            },
          },
        },
      },
    };
  }

  if (row.report_status === "published") {
    const summary = row.summary;
    const message =
      summary === null
        ? `Report ${row.year} is published.`
        : `Report ${row.year} is published: ${summary.orderCount} orders, revenue ${summary.revenue}.`;
    if (row.status !== "completed") {
      await setTaskState(caller, row, "completed", message);
    }
    return {
      ...base,
      resultType: "complete",
      status: "completed",
      statusMessage: message,
      result: {
        content: [{ type: "text", text: message }],
        structuredContent: {
          reportId: row.report_id,
          year: row.year,
          status: "published",
          summary,
        },
      },
    };
  }

  if (row.report_status === "failed" || row.report_status === "refused") {
    const message = row.error ?? `Report ${row.report_id} is ${row.report_status}.`;
    if (row.status !== "failed") {
      await setTaskState(caller, row, "failed", message);
    }
    return {
      ...base,
      resultType: "complete",
      status: "failed",
      statusMessage: message,
      error: { code: -32000, message },
    };
  }

  if (row.report_status === "cancelled") {
    const message = row.error ?? "Cancelled.";
    return { ...base, resultType: "complete", status: "cancelled", statusMessage: message };
  }

  const message = progressMessage(row);
  if (row.status !== "working") {
    await setTaskState(caller, row, "working", message);
  }
  return { ...base, resultType: "complete", status: "working", statusMessage: message };
}

async function startTask(caller: TenantContext, year: number): Promise<TaskState> {
  const { reportId } = await startReport(caller, year);
  const row = await withTenant(caller, async (db) => {
    const inserted = await db.query(
      `INSERT INTO tasks (org_id, task_id, report_id, user_id, status, status_message)
       VALUES ($1,$2,$3,$4,'working','Queued; the Workflow is starting.')
       RETURNING created_at, updated_at`,
      [caller.orgId, reportId, reportId, caller.userId],
    );
    return inserted.rows[0] as { created_at: unknown; updated_at: unknown };
  });
  return {
    resultType: "task",
    taskId: reportId,
    status: "working",
    statusMessage: "Queued; the Workflow is starting.",
    createdAt: iso(row.created_at),
    lastUpdatedAt: iso(row.updated_at),
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: POLL_INTERVAL_MS,
    structuredContent: { reportId },
  };
}

async function getTask(caller: TenantContext, taskId: string): Promise<TaskState> {
  const row = await readTask(caller, taskId);
  if (row === undefined) {
    throw new RecoverableError(`Task ${taskId} was not found for this company.`);
  }
  return taskState(caller, row);
}

async function updateTask(
  caller: TenantContext,
  taskId: string,
  inputResponses: Record<string, unknown>,
): Promise<void> {
  const row = await readTask(caller, taskId);
  if (row === undefined) {
    throw new RecoverableError(`Task ${taskId} was not found for this company.`);
  }
  // Unknown or already answered keys are ignored, as the spec asks.
  if (row.status !== "input_required" || !(APPROVAL_KEY in inputResponses)) return;
  if (row.user_id !== caller.userId) {
    throw new RecoverableError(
      "This task was started by another user in the company; only that user can answer it.",
    );
  }

  const response = inputResponses[APPROVAL_KEY];
  const action = isRecord(response) ? response.action : undefined;
  if (action !== "accept") {
    await cancelReport(caller, row, "Cancelled: approval was declined.", "cancelled");
    return;
  }

  // Answering is an act for a user, so re-check the authority it needs now,
  // not the role the token carried when the task started.
  const role = await findMemberRole(caller.userId, caller.orgId);
  if (role === null) {
    await cancelReport(
      caller,
      row,
      "Cancelled: the user who started this task is no longer a member of the company.",
      "refused",
    );
    return;
  }
  await approveReport(caller, row.report_id);
  await setTaskState(caller, row, "input_required", "Approval received; publishing.");
}

async function cancelTask(caller: TenantContext, taskId: string): Promise<void> {
  const row = await readTask(caller, taskId);
  if (row === undefined) {
    throw new RecoverableError(`Task ${taskId} was not found for this company.`);
  }
  if (["published", "failed", "refused", "cancelled"].includes(row.report_status)) return;
  await cancelReport(caller, row, "Cancelled by the client.", "cancelled");
}

/**
 * Serves the extension's methods, and turns a `start_sales_report` call from a
 * client that declared the extension into a task handle. Returns null for
 * every other request, which then goes to the SDK handler unchanged.
 */
export async function handleTasksExtension(
  caller: TenantContext,
  call: JsonRpcCall,
): Promise<Response | null> {
  try {
    if (call.method === "tasks/get") {
      const taskId = call.params.taskId;
      if (typeof taskId !== "string" || taskId === "") {
        return rpcError(call.id, -32602, "tasks/get needs a taskId.");
      }
      return rpcResult(call.id, await getTask(caller, taskId));
    }

    if (call.method === "tasks/update") {
      const taskId = call.params.taskId;
      if (typeof taskId !== "string" || taskId === "") {
        return rpcError(call.id, -32602, "tasks/update needs a taskId.");
      }
      const responses = call.params.inputResponses;
      if (!isRecord(responses)) {
        return rpcError(call.id, -32602, "tasks/update needs inputResponses.");
      }
      await updateTask(caller, taskId, responses);
      return rpcResult(call.id, { resultType: "complete" });
    }

    if (call.method === "tasks/cancel") {
      const taskId = call.params.taskId;
      if (typeof taskId !== "string" || taskId === "") {
        return rpcError(call.id, -32602, "tasks/cancel needs a taskId.");
      }
      await cancelTask(caller, taskId);
      return rpcResult(call.id, { resultType: "complete" });
    }

    if (
      call.method === "tools/call" &&
      call.params.name === "start_sales_report" &&
      clientDeclaresTasks(call)
    ) {
      const args = isRecord(call.params.arguments) ? call.params.arguments : {};
      const year = args.year;
      if (!Number.isInteger(year) || (year as number) < 2000 || (year as number) > 2100) {
        return rpcError(call.id, -32602, "year must be an integer between 2000 and 2100.");
      }
      return rpcResult(call.id, await startTask(caller, year as number));
    }

    return null;
  } catch (error) {
    if (error instanceof RecoverableError) {
      return rpcError(call.id, -32602, error.message);
    }
    throw error;
  }
}
