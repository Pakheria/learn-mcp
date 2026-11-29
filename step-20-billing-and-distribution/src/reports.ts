import { env } from "cloudflare:workers";
import { WorkflowEntrypoint } from "cloudflare:workers";
import { findMemberRole, type TenantContext } from "./tenant";
import { runSpan } from "./observability";
import { withTenant, readTenantTier } from "./tenant-db";
import { getPlanByOrg, planAllowsReports } from "./billing";
import { RecoverableError } from "./orders";
import type { Queryable } from "./db";

export interface ReportParams {
  orgId: string;
  userId: string;
  requestId: string;
  reportId: string;
  year: number;
}

interface ReportSummary {
  year: number;
  orderCount: number;
  revenue: string;
  byMonth: Array<{ month: string; revenue: string; orders: number }>;
  byProduct: Array<{ product: string; revenue: string; units: number }>;
  byCustomer: Array<{ customer: string; revenue: string; orders: number }>;
}

async function tierOf(orgId: string) {
  return readTenantTier(orgId);
}

export class GenerateSalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: { payload: ReportParams }, step: any) {
    const p = event.payload;
    const orgId = p.orgId;
    const userId = p.userId;
    const reportId = p.reportId;
    const year = p.year;

    // Step 0: re-check membership and the plan before doing any work. A plan
    // that no longer includes reports stops a queued run here, before it reads
    // a single order.
    await step.do("check membership", async () => {
      const role = await findMemberRole(userId, orgId);
      if (role === null) {
        const tier = await tierOf(orgId);
        await withTenant({ orgId, tier }, async (db) => {
          await db.query(
            `UPDATE reports SET status='refused', current_step='check membership',
                    error=$3, updated_at=now()
              WHERE org_id=$1 AND report_id=$2`,
            [orgId, reportId, "Starter is no longer a member of this company."],
          );
        });
        throw new Error("refused: starter no longer a member");
      }
      const plan = await getPlanByOrg(orgId);
      if (!planAllowsReports(plan.plan)) {
        const tier = await tierOf(orgId);
        await withTenant({ orgId, tier }, async (db) => {
          await db.query(
            `UPDATE reports SET status='refused', current_step='check membership',
                    error=$3, updated_at=now()
              WHERE org_id=$1 AND report_id=$2`,
            [
              orgId,
              reportId,
              `The ${plan.plan} plan does not include durable sales reports. Upgrade the company plan and start again.`,
            ],
          );
        });
        throw new Error("refused: plan does not include reports");
      }
      const tier = await tierOf(orgId);
      await withTenant({ orgId, tier }, async (db) => {
        await db.query(
          `UPDATE reports SET status='running', current_step='check membership', updated_at=now()
            WHERE org_id=$1 AND report_id=$2`,
          [orgId, reportId],
        );
      });
      return { role };
    });

    // Step 1: read orders for the year in pages and aggregate.
    const summary = await step.do("load and aggregate", async () => {
      const tier = await tierOf(orgId);
      return withTenant({ orgId, tier }, async (db) => {
        const start = `${year}-01-01`;
        const end = `${year}-12-31`;
        const byMonth = new Map<string, { revenue: number; orders: Set<string> }>();
        const byProduct = new Map<string, { revenue: number; units: number }>();
        const byCustomer = new Map<string, { revenue: number; orders: Set<string> }>();
        let orderCount = 0;
        let totalRevenue = 0;

        // Read orders page by page.
        let cursorDate: string | null = null;
        let cursorId: string | null = null;
        const PAGE = 200;
        // We iterate; each page is a separate query but one step (idempotent re-run).
        for (;;) {
          const params: unknown[] = [orgId, start, end];
          let where = `o.org_id=$1 AND o.order_date >= $2::date AND o.order_date <= $3::date AND o.status <> 'cancelled'`;
          if (cursorDate && cursorId) {
            where += ` AND (o.order_date, o.order_id) < ($4::date, $5::text)`;
            params.push(cursorDate, cursorId);
          }
          const sql = `SELECT o.order_id, o.order_date::text AS order_date,
                              o.customer_id, cu.name AS customer_name,
                              oi.product_id, p.name AS product_name,
                              oi.quantity, oi.unit_price::text AS unit_price
                         FROM orders o
                         JOIN customers cu ON cu.org_id=o.org_id AND cu.customer_id=o.customer_id
                         JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id
                         JOIN products p ON p.org_id=oi.org_id AND p.product_id=oi.product_id
                        WHERE ${where}
                        ORDER BY o.order_date DESC, o.order_id DESC
                        LIMIT ${PAGE}`;
          const res = await db.query(sql, params);
          const rows = res.rows;
          if (rows.length === 0) break;
          for (const r of rows) {
            const orderId = String(r.order_id);
            const date = String(r.order_date);
            const month = date.slice(0, 7);
            const customer = String(r.customer_name);
            const product = String(r.product_name);
            const qty = Number(r.quantity);
            const price = Number(r.unit_price);
            const lineRev = qty * price;
            // orderCount counts distinct orders; track via set per month approximations:
            // We'll count orders separately below. For revenue totals, sum lines.
            totalRevenue += lineRev;
            const m = byMonth.get(month) ?? { revenue: 0, orders: new Set() };
            m.revenue += lineRev;
            m.orders.add(orderId);
            byMonth.set(month, m);
            const pr = byProduct.get(product) ?? { revenue: 0, units: 0 };
            pr.revenue += lineRev;
            pr.units += qty;
            byProduct.set(product, pr);
            const cu = byCustomer.get(customer) ?? { revenue: 0, orders: new Set() };
            cu.revenue += lineRev;
            cu.orders.add(orderId);
            byCustomer.set(customer, cu);
          }
          const last = rows[rows.length - 1]!;
          cursorDate = String(last.order_date);
          cursorId = String(last.order_id);
          if (rows.length < PAGE) break;
        }

        // distinct order count
        const oc = await db.query(
          `SELECT count(*)::int AS n FROM orders
            WHERE org_id=$1 AND order_date >= $2::date AND order_date <= $3::date AND status <> 'cancelled'`,
          [orgId, start, end],
        );
        orderCount = Number(oc.rows[0]?.n ?? 0);

        const summary: ReportSummary = {
          year,
          orderCount,
          revenue: totalRevenue.toFixed(2),
          byMonth: Array.from(byMonth.entries())
            .map(([month, v]) => ({ month, revenue: v.revenue.toFixed(2), orders: v.orders.size }))
            .sort((a, b) => a.month.localeCompare(b.month)),
          byProduct: Array.from(byProduct.entries())
            .map(([product, v]) => ({ product, revenue: v.revenue.toFixed(2), units: v.units }))
            .sort((a, b) => Number(b.revenue) - Number(a.revenue))
            .slice(0, 25),
          byCustomer: Array.from(byCustomer.entries())
            .map(([customer, v]) => ({ customer, revenue: v.revenue.toFixed(2), orders: v.orders.size }))
            .sort((a, b) => Number(b.revenue) - Number(a.revenue))
            .slice(0, 25),
        };
        return summary;
      });
    });

    // Step 2: save draft report.
    await step.do("save report draft", async () => {
      const tier = await tierOf(orgId);
      await withTenant({ orgId, tier }, async (db) => {
        await db.query(
          `INSERT INTO reports (org_id, report_id, user_id, year, status, current_step, summary, updated_at)
           VALUES ($1,$2,$3,$4,'waiting_approval','save report draft',$5::jsonb,now())
           ON CONFLICT (org_id, report_id) DO UPDATE
             SET status='waiting_approval', current_step='save report draft',
                 summary=EXCLUDED.summary, updated_at=now()`,
          [orgId, reportId, userId, year, JSON.stringify(summary)],
        );
      });
      return { saved: true };
    });

    // Step 3: wait for approval.
    let approval: { approvedBy?: string } | null = null;
    try {
      approval = await step.waitForEvent("wait for approval", {
        type: "approve",
        timeout: "1 hour",
      }) as { approvedBy?: string };
    } catch (e) {
      // timeout or terminated
      const tier = await tierOf(orgId);
      await withTenant({ orgId, tier }, async (db) => {
        await db.query(
          `UPDATE reports SET status='failed', current_step='wait for approval',
                  error=$3, updated_at=now()
            WHERE org_id=$1 AND report_id=$2 AND status='waiting_approval'`,
          [orgId, reportId, "Approval timed out or was not received."],
        );
      });
      return;
    }

    // Step 4: publish, re-checking authority and the plan at run time. A
    // cancellation that arrived while the report waited for approval stops it
    // here instead of publishing on a plan the company no longer has.
    await step.do("publish", async () => {
      const approverId = approval?.approvedBy ?? userId;
      const tier = await tierOf(orgId);
      const plan = await getPlanByOrg(orgId);
      if (!planAllowsReports(plan.plan)) {
        await withTenant({ orgId, tier }, async (db) => {
          await db.query(
            `UPDATE reports SET status='refused', current_step='publish',
                    error=$3, updated_at=now()
              WHERE org_id=$1 AND report_id=$2 AND status <> 'cancelled'`,
            [
              orgId,
              reportId,
              `Stopped: the company is now on the ${plan.plan} plan, which does not include durable sales reports.`,
            ],
          );
        });
        return { published: false, reason: "plan no longer includes reports" };
      }
      // Re-check starter membership and approver admin status.
      const starterRole = await findMemberRole(userId, orgId);
      const approverRole = await findMemberRole(approverId, orgId);
      if (starterRole === null) {
        await withTenant({ orgId, tier }, async (db) => {
          await db.query(
            `UPDATE reports SET status='refused', current_step='publish',
                    error=$3, updated_at=now()
              WHERE org_id=$1 AND report_id=$2 AND status <> 'cancelled'`,
            [orgId, reportId, "Starter is no longer a member; publish refused."],
          );
        });
        return { published: false, reason: "starter removed" };
      }
      if (approverRole !== "admin") {
        await withTenant({ orgId, tier }, async (db) => {
          await db.query(
            `UPDATE reports SET status='refused', current_step='publish',
                    error=$3, updated_at=now()
              WHERE org_id=$1 AND report_id=$2 AND status <> 'cancelled'`,
            [orgId, reportId, "Approver is no longer an admin; publish refused."],
          );
        });
        return { published: false, reason: "approver demoted" };
      }
      await withTenant({ orgId, tier }, async (db) => {
        await db.query(
          `UPDATE reports SET status='published', current_step='publish',
                  approved_by=$3, updated_at=now()
            WHERE org_id=$1 AND report_id=$2 AND status <> 'cancelled'`,
          [orgId, reportId, approverId],
        );
      });
      return { published: true };
    });
  }
}

// ----- tool-facing helpers -----

export async function startReport(
  caller: TenantContext,
  year: number,
): Promise<{ reportId: string; instanceId: string }> {
  const reportId = crypto.randomUUID();
  const tier = await tierOf(caller.orgId);
  await withTenant(caller, async (db) => {
    await db.query(
      `INSERT INTO reports (org_id, report_id, user_id, year, status, current_step, updated_at)
       VALUES ($1,$2,$3,$4,'queued','queued',now())`,
      [caller.orgId, reportId, caller.userId, year],
    );
  });
  const instance = await runSpan(
    "workflow.create",
    { "workflow.binding": "SALES_REPORT", "tenant.org_id": caller.orgId },
    () =>
      env.SALES_REPORT.create({
        id: reportId,
        params: {
          orgId: caller.orgId,
          userId: caller.userId,
          requestId: crypto.randomUUID(),
          reportId,
          year,
        },
      }),
  );
  return { reportId, instanceId: instance.id };
}

export async function getReportStatus(
  caller: TenantContext,
  reportId: string,
): Promise<Record<string, unknown>> {
  const tier = await tierOf(caller.orgId);
  const row = await withTenant(caller, async (db) => {
    const r = await db.query(
      `SELECT report_id, user_id, year, status, current_step, summary, error,
              approved_by, created_at, updated_at
         FROM reports WHERE org_id=$1 AND report_id=$2`,
      [caller.orgId, reportId],
    );
    return r.rows[0];
  });
  if (!row) {
    throw new RecoverableError(`Report ${reportId} was not found for this company.`);
  }
  // instance status
  let instanceStatus: unknown = null;
  try {
    const instance = await env.SALES_REPORT.get(reportId);
    const s = await instance.status();
    instanceStatus = s;
  } catch (e) {
    instanceStatus = { error: e instanceof Error ? e.message : String(e) };
  }
  return {
    reportId: row.report_id,
    userId: row.user_id,
    year: row.year,
    status: row.status,
    currentStep: row.current_step,
    error: row.error,
    approvedBy: row.approved_by,
    summary: row.summary,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    instanceStatus,
  };
}

export async function approveReport(
  caller: TenantContext,
  reportId: string,
): Promise<{ sent: boolean }> {
  if (!isAdminCheck(caller.role)) {
    throw new RecoverableError("Only an admin can approve a report.");
  }
  // ensure report exists in this company
  const row = await withTenant(caller, async (db) => {
    const r = await db.query(
      `SELECT report_id, user_id FROM reports WHERE org_id=$1 AND report_id=$2`,
      [caller.orgId, reportId],
    );
    return r.rows[0];
  });
  if (!row) {
    throw new RecoverableError(`Report ${reportId} was not found for this company.`);
  }
  const instance = await env.SALES_REPORT.get(reportId);
  await instance.sendEvent({ type: "approve", payload: { approvedBy: caller.userId } });
  return { sent: true };
}

function isAdminCheck(role: string): boolean {
  return role === "admin";
}
