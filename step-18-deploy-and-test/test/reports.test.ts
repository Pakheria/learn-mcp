import pg from "pg";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import { resolveTenant } from "../src/tenant";
import { withTenant } from "../src/tenant-db";
import { startReport, getReportStatus, approveReport } from "../src/reports";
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

describe("step 13: workflows", () => {
  it("starts a report and reaches a terminal status", async () => {
    const user = await signUp("Report Starter");
    const orgId = await organizationOf(user.userId);
    await seedOrg(orgId);
    const resolved = await resolveTenant(user.userId, orgId);
    const caller = resolved.ctx!;

    const { reportId } = await startReport(caller, 2025);
    let status: any;
    for (let i = 0; i < 50; i++) {
      status = await getReportStatus(caller, reportId);
      if (status.status === "waiting_approval" || status.status === "published" || status.status === "failed" || status.status === "refused") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(["waiting_approval", "published", "failed", "refused"]).toContain(status.status);
  }, 180000);

  it("refuses another company's report", async () => {
    const userA = await signUp("A");
    const userB = await signUp("B");
    const orgA = await organizationOf(userA.userId);
    const orgB = await organizationOf(userB.userId);
    await seedOrg(orgA);
    await seedOrg(orgB);
    const callerA = (await resolveTenant(userA.userId, orgA)).ctx!;
    const callerB = (await resolveTenant(userB.userId, orgB)).ctx!;

    const { reportId } = await startReport(callerA, 2025);
    await expect(getReportStatus(callerB, reportId)).rejects.toThrow();
  }, 180000);
});
