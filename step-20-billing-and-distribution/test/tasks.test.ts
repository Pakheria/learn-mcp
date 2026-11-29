import pg from "pg";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import { resolveTenant, type TenantContext } from "../src/tenant";
import { setCompanyPlan } from "../src/billing";
import { handleTasksExtension, type JsonRpcCall } from "../src/tasks";
import { signUp } from "./oauth";

const { Client } = pg;

async function organizationOf(userId: string): Promise<string> {
  const row = await env.DB.prepare(
    "SELECT organization_id FROM member WHERE user_id = ? LIMIT 1",
  )
    .bind(userId)
    .first<{ organization_id: string }>();
  if (row === null) throw new Error(`no membership for ${userId}`);
  return row.organization_id;
}

async function seedOrg(orgId: string): Promise<void> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  // Neon can close an idle socket while the test is between queries; that is
  // teardown noise, not a failed assertion.
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', $1, true)", [
      `${env.STEP_SCHEMA}, public`,
    ]);
    for (const q of copyOrgQueries(orgId)) {
      await client.query(q.text, q.params);
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

interface TaskCallBody {
  resultType?: string;
  taskId?: string;
  status?: string;
  statusMessage?: string;
  inputRequests?: Record<string, { method?: string }>;
  result?: { structuredContent?: { summary?: unknown } };
  error?: { message?: string };
}

async function callTasks(
  caller: TenantContext,
  method: string,
  params: Record<string, unknown>,
): Promise<TaskCallBody> {
  const call: JsonRpcCall = { id: 1, method, params };
  const response = await handleTasksExtension(caller, call);
  if (response === null) throw new Error(`${method} was not handled by the extension`);
  const body = (await response.json()) as {
    result?: TaskCallBody;
    error?: { message?: string };
  };
  if (body.error !== undefined) {
    return { error: body.error };
  }
  return body.result ?? {};
}

/** tools/call start_sales_report as a client that declared the extension. */
async function startTask(
  caller: TenantContext,
  year: number,
): Promise<TaskCallBody> {
  const call: JsonRpcCall = {
    id: 1,
    method: "tools/call",
    params: {
      name: "start_sales_report",
      arguments: { year },
      _meta: {
        "io.modelcontextprotocol/clientCapabilities": {
          extensions: { "io.modelcontextprotocol/tasks": {} },
        },
      },
    },
  };
  const response = await handleTasksExtension(caller, call);
  if (response === null) throw new Error("start_sales_report was not turned into a task");
  const body = (await response.json()) as { result?: TaskCallBody };
  return body.result ?? {};
}

async function waitForStatus(
  caller: TenantContext,
  taskId: string,
  wanted: string[],
): Promise<TaskCallBody> {
  let task: TaskCallBody = {};
  for (let i = 0; i < 80; i++) {
    task = await callTasks(caller, "tasks/get", { taskId });
    if (task.status !== undefined && wanted.includes(task.status)) return task;
    await new Promise((r) => setTimeout(r, 250));
  }
  return task;
}

async function reportRow(
  orgId: string,
  reportId: string,
): Promise<{ status: string; error: string | null } | undefined> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  // Neon can close an idle socket while the test is between queries; that is
  // teardown noise, not a failed assertion.
  client.on("error", () => undefined);
  await client.connect();
  try {
    // The step schema is transaction-local, so the read runs inside one.
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', $1, true)", [
      `${env.STEP_SCHEMA}, public`,
    ]);
    const result = await client.query(
      "SELECT status, error FROM reports WHERE org_id=$1 AND report_id=$2",
      [orgId, reportId],
    );
    await client.query("COMMIT");
    return result.rows[0] as { status: string; error: string | null } | undefined;
  } finally {
    await client.end();
  }
}

describe("step 14: tasks extension", () => {
  it("turns start_sales_report into a task and finishes it after approval", async () => {
    const user = await signUp("Task Starter");
    const orgId = await organizationOf(user.userId);
    await seedOrg(orgId);
    await setCompanyPlan(orgId, "team", Date.now());
    const caller = (await resolveTenant(user.userId, orgId)).ctx!;

    const started = await startTask(caller, 2025);
    expect(started.resultType).toBe("task");
    expect(typeof started.taskId).toBe("string");

    const waiting = await waitForStatus(caller, started.taskId!, ["input_required", "failed"]);
    expect(waiting.status).toBe("input_required");
    expect(waiting.inputRequests?.approval?.method).toBe("elicitation/create");

    await callTasks(caller, "tasks/update", {
      taskId: started.taskId,
      inputResponses: { approval: { action: "accept", content: { publish: true } } },
    });

    const finished = await waitForStatus(caller, started.taskId!, ["completed", "failed", "cancelled"]);
    expect(finished.status).toBe("completed");
    expect(finished.result?.structuredContent?.summary).toBeTruthy();
  }, 180000);

  it("refuses another company's task id", async () => {
    const userA = await signUp("Task A");
    const userB = await signUp("Task B");
    const orgA = await organizationOf(userA.userId);
    const orgB = await organizationOf(userB.userId);
    await seedOrg(orgA);
    await seedOrg(orgB);
    await setCompanyPlan(orgA, "team", Date.now());
    const callerA = (await resolveTenant(userA.userId, orgA)).ctx!;
    const callerB = (await resolveTenant(userB.userId, orgB)).ctx!;

    const started = await startTask(callerA, 2025);
    const probe = await callTasks(callerB, "tasks/get", { taskId: started.taskId });
    expect(probe.error?.message).toContain("was not found for this company");

    const cancel = await callTasks(callerB, "tasks/cancel", { taskId: started.taskId });
    expect(cancel.error?.message).toContain("was not found for this company");
  }, 180000);

  it("cancel terminates the Workflow run", async () => {
    const user = await signUp("Task Canceller");
    const orgId = await organizationOf(user.userId);
    await seedOrg(orgId);
    await setCompanyPlan(orgId, "team", Date.now());
    const caller = (await resolveTenant(user.userId, orgId)).ctx!;

    const started = await startTask(caller, 2025);
    await waitForStatus(caller, started.taskId!, ["input_required", "failed"]);

    const cancelled = await callTasks(caller, "tasks/cancel", { taskId: started.taskId });
    expect(cancelled.error).toBeUndefined();

    const after = await waitForStatus(caller, started.taskId!, ["cancelled", "completed", "failed"]);
    expect(after.status).toBe("cancelled");
    const row = await reportRow(orgId, started.taskId!);
    expect(row?.status).toBe("cancelled");
  }, 180000);

  it("cancels a task whose starter was removed while it waited", async () => {
    const user = await signUp("Task Removed");
    const orgId = await organizationOf(user.userId);
    await seedOrg(orgId);
    await setCompanyPlan(orgId, "team", Date.now());
    const caller = (await resolveTenant(user.userId, orgId)).ctx!;

    const started = await startTask(caller, 2025);
    await waitForStatus(caller, started.taskId!, ["input_required", "failed"]);

    await env.DB.prepare("DELETE FROM member WHERE user_id = ? AND organization_id = ?")
      .bind(user.userId, orgId)
      .run();

    const after = await callTasks(caller, "tasks/get", { taskId: started.taskId });
    expect(after.status).toBe("cancelled");
    expect(after.statusMessage).toContain("no longer a member");
    const row = await reportRow(orgId, started.taskId!);
    expect(row?.status).toBe("refused");
  }, 180000);

  it("leaves a client without the extension on the fallback tools", async () => {
    const user = await signUp("Task Fallback");
    const orgId = await organizationOf(user.userId);
    const caller = (await resolveTenant(user.userId, orgId)).ctx!;

    const call: JsonRpcCall = {
      id: 1,
      method: "tools/call",
      params: { name: "start_sales_report", arguments: { year: 2025 } },
    };
    expect(await handleTasksExtension(caller, call)).toBeNull();
  });
});
