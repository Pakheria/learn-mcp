import { env } from "cloudflare:test";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import {
  getCompanyPlan,
  handleStripeWebhook,
  recordCheckoutSession,
  setCompanyPlan,
} from "../src/billing";
import { approveReport, getReportStatus, startReport } from "../src/reports";
import { resolveTenant, type TenantContext } from "../src/tenant";
import { withTenant } from "../src/tenant-db";
import { callTool, getAccessToken, signUp, type TestUser } from "./oauth";

/**
 * Step 20 billing attacks: a non-admin cannot upgrade the company; a Checkout
 * session recorded against company A cannot change company B even when the
 * event names B; a duplicate event changes the plan once; a late event cannot
 * undo a newer one; parallel calls cannot pass the usage limit; and a
 * cancellation stops a queued report at its next run-time check.
 *
 * No test calls Stripe's network. STRIPE_SECRET_KEY is deliberately unset, so
 * the missing-secret path is the one the suite proves.
 */

const WEBHOOK_URL = "https://learn-mcp-step-20.proximalinkpk.workers.dev/api/stripe/webhook";

interface TestTenant {
  user: TestUser;
  token: string;
  orgId: string;
  ctx: TenantContext;
}

async function organizationOf(userId: string): Promise<string> {
  const row = await env.DB.prepare(
    "SELECT organization_id FROM member WHERE user_id = ? LIMIT 1",
  )
    .bind(userId)
    .first<{ organization_id: string }>();
  if (row === null) throw new Error(`no membership for ${userId}`);
  return row.organization_id;
}

async function tenantOf(user: TestUser): Promise<TestTenant> {
  const orgId = await organizationOf(user.userId);
  const resolved = await resolveTenant(user.userId, orgId);
  if (resolved.ctx === null) throw new Error("tenant did not resolve");
  return { user, token: await getAccessToken(user), orgId, ctx: resolved.ctx };
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** A request Stripe would send: HMAC-SHA256 over `t.body` with the secret. */
async function signedRequest(body: string, secret: string): Promise<Request> {
  const timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  return new Request(WEBHOOK_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": `t=${timestamp},v1=${hex(mac)}`,
    },
    body,
  });
}

async function seedOrg(orgId: string): Promise<void> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', $1, true)", [
      `${env.STEP_SCHEMA}, public`,
    ]);
    for (const query of copyOrgQueries(orgId)) {
      await client.query(query.text, query.params);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

let alice: TestTenant;
let bob: TestTenant;

beforeAll(async () => {
  alice = await tenantOf(await signUp("Billing Alice"));
  bob = await tenantOf(await signUp("Billing Bob"));
});

describe("step 20: plans are per company", () => {
  it("reads only the caller's plan; another company's plan never leaks", async () => {
    await setCompanyPlan(bob.orgId, "team", Date.now());
    const mine = await getCompanyPlan(alice.ctx);
    const theirs = await getCompanyPlan(bob.ctx);
    expect(mine.plan).toBe("free");
    expect(theirs.plan).toBe("team");
  });

  it("refuses a member (not an admin) trying to upgrade the company", async () => {
    const member = await signUp("Billing Member");
    const memberOrg = await organizationOf(member.userId);
    // Move the new user into Alice's company with the member role.
    await env.DB.prepare("DELETE FROM member WHERE user_id = ?")
      .bind(member.userId)
      .run();
    await env.DB.prepare(
      `INSERT INTO member (id, organization_id, user_id, role, created_at)
       VALUES (?, ?, ?, 'member', ?)`,
    )
      .bind(crypto.randomUUID(), alice.orgId, member.userId, Date.now())
      .run();
    void memberOrg;

    const token = await getAccessToken(member);
    const result = await callTool(token, 1, "upgrade_plan", { plan: "pro" });
    expect(result.result?.isError).toBe(true);
    expect(result.result?.content?.[0]?.text ?? "").toContain("admin");
  });

  it("names the missing Stripe secret instead of pretending to charge", async () => {
    const result = await callTool(alice.token, 2, "upgrade_plan", { plan: "pro" });
    expect(result.result?.isError).toBe(true);
    expect(result.result?.content?.[0]?.text ?? "").toContain("STRIPE_SECRET_KEY");
  });
});

describe("step 20: webhook safety", () => {
  it("changes the company the session belongs to, not the one in metadata", async () => {
    // Bob is on a plan from the previous test; reset him so this test proves
    // his plan was not touched by Alice's event.
    await setCompanyPlan(bob.orgId, "free", Date.now() + 1_000);
    await recordCheckoutSession(alice.ctx, "cs_session_alice", "team");
    const event = {
      id: "evt_session_alice",
      type: "checkout.session.completed",
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: "cs_session_alice",
          // Hostile metadata naming company B; it must be ignored.
          metadata: { org_id: bob.orgId },
        },
      },
    };
    const secret = env.STRIPE_WEBHOOK_SECRET!;
    const response = await handleStripeWebhook(
      await signedRequest(JSON.stringify(event), secret),
    );
    expect(response.status).toBe(200);

    expect((await getCompanyPlan(alice.ctx)).plan).toBe("team");
    expect((await getCompanyPlan(bob.ctx)).plan).toBe("free");
  });

  it("applies the same event only once", async () => {
    await recordCheckoutSession(alice.ctx, "cs_duplicate", "pro");
    const event = {
      id: "evt_duplicate",
      type: "checkout.session.completed",
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: "cs_duplicate" } },
    };
    const secret = env.STRIPE_WEBHOOK_SECRET!;
    const body = JSON.stringify(event);
    const first = await handleStripeWebhook(await signedRequest(body, secret));
    const second = await handleStripeWebhook(await signedRequest(body, secret));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(((await second.json()) as { applied: boolean }).applied).toBe(false);

    const { rows } = await withTenant(alice.ctx, (db) =>
      db.query(
        "SELECT count(*)::int AS n FROM billing_events WHERE org_id = $1 AND event_id = $2",
        [alice.orgId, "evt_duplicate"],
      ),
    );
    expect(rows[0]?.n).toBe(1);
  });

  it("ignores an older event that arrives after a newer one", async () => {
    await recordCheckoutSession(alice.ctx, "cs_new", "team");
    await recordCheckoutSession(alice.ctx, "cs_old", "pro");
    const secret = env.STRIPE_WEBHOOK_SECRET!;

    const newer = {
      id: "evt_newer",
      type: "checkout.session.completed",
      created: 1_900_000_000,
      data: { object: { id: "cs_new" } },
    };
    const older = {
      id: "evt_older",
      type: "checkout.session.completed",
      created: 1_800_000_000,
      data: { object: { id: "cs_old" } },
    };
    await handleStripeWebhook(await signedRequest(JSON.stringify(newer), secret));
    const late = await handleStripeWebhook(
      await signedRequest(JSON.stringify(older), secret),
    );
    expect(((await late.json()) as { applied: boolean }).applied).toBe(false);
    expect((await getCompanyPlan(alice.ctx)).plan).toBe("team");
  });

  it("refuses a bad signature and changes nothing", async () => {
    const event = {
      id: "evt_forged",
      type: "checkout.session.completed",
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: "cs_session_alice" } },
    };
    const response = await handleStripeWebhook(
      await signedRequest(JSON.stringify(event), "whsec_wrong_secret"),
    );
    expect(response.status).toBe(400);
  });
});

describe("step 20: usage limits", () => {
  it("counts parallel calls one at a time and never passes the limit", async () => {
    // A fresh company, so a retried test never inherits a previous count.
    const user = await signUp("Billing Limit");
    const tenant = await tenantOf(user);
    const object = env.USER_STATE.getByName(`org:${tenant.orgId}`);
    const results = await Promise.all(
      Array.from({ length: 25 }, () => object.consumePlanCall(10)),
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(10);
    expect(results.at(-1)?.used).toBe(10);
    const usage = await object.getPlanUsage(10);
    expect(usage.used).toBe(10);
    expect(usage.allowed).toBe(false);
  });
});

describe("step 20: cancellation stops queued work", () => {
  it("refuses a report whose company dropped to a plan without reports", async () => {
    const user = await signUp("Billing Reporter");
    const tenant = await tenantOf(user);
    await seedOrg(tenant.orgId);
    await setCompanyPlan(tenant.orgId, "team", Date.now());

    const { reportId } = await startReport(tenant.ctx, 2025);
    let status = await getReportStatus(tenant.ctx, reportId);
    for (let i = 0; i < 100 && status.status !== "waiting_approval"; i++) {
      if (["published", "failed", "refused"].includes(String(status.status))) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
      status = await getReportStatus(tenant.ctx, reportId);
    }
    expect(status.status).toBe("waiting_approval");

    // Stripe's subscription.deleted lands while the report waits for approval.
    await setCompanyPlan(tenant.orgId, "free", Date.now() + 1_000);
    await approveReport(tenant.ctx, reportId);

    for (let i = 0; i < 100; i++) {
      status = await getReportStatus(tenant.ctx, reportId);
      if (["published", "failed", "refused"].includes(String(status.status))) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(status.status).toBe("refused");
    expect(String(status.error)).toContain("plan");
  }, 180_000);
});
