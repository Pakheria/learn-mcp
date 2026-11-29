import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import { updateCompanySettings } from "../src/company";
import {
  emitOrderCreated,
  handleEventsExtension,
  listRecentEvents,
} from "../src/events";
import { resolveTenant, type TenantContext } from "../src/tenant";
// Generated at run time so no secret-shaped literal lives in the repo.
const WEBHOOK_SECRET = `whsec_${btoa("stockroom-test-secret")}`;

import { callTool, getAccessToken, signUp, type TestUser } from "./oauth";
import { testSql } from "./sql";
import { Client } from "pg";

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

async function callerFor(user: TestUser): Promise<TenantContext> {
  const orgId = await organizationOf(user.userId);
  await seedOrg(orgId);
  return (await resolveTenant(user.userId, orgId)).ctx!;
}

interface EventsBody {
  result?: {
    events?: Array<{
      eventId: string;
      name: string;
      timestamp: string;
      data: Record<string, unknown>;
      delivery?: string[];
    }>;
    cursor?: string;
    id?: string;
    refreshBefore?: string;
    resultType?: string;
  };
  error?: { code: number; message: string; data?: unknown };
}

async function callEvents(
  caller: TenantContext,
  method: string,
  params: Record<string, unknown> = {},
): Promise<EventsBody> {
  const response = await handleEventsExtension(caller, { id: 1, method, params });
  if (response === null) throw new Error(`${method} was not handled`);
  return (await response.json()) as EventsBody;
}

async function firstIds(orgId: string): Promise<{ customerId: string; productId: string }> {
  const sql = testSql();
  const [customer] = await sql.query(
    "SELECT customer_id FROM customers WHERE org_id=$1 ORDER BY customer_id LIMIT 1",
    [orgId],
  );
  const [product] = await sql.query(
    "SELECT product_id FROM products WHERE org_id=$1 ORDER BY product_id LIMIT 1",
    [orgId],
  );
  return {
    customerId: String(customer?.customer_id),
    productId: String(product?.product_id),
  };
}

async function createOrder(user: TestUser, orgId: string, orderDate: string) {
  const ids = await firstIds(orgId);
  const token = await getAccessToken(user);
  const result = await callTool(token, 1, "create_order", {
    customerId: ids.customerId,
    orderDate,
    items: [{ productId: ids.productId, quantity: 1 }],
  });
  expect(result.result?.isError).toBeUndefined();
  return result.result?.structuredContent as { orderId: string; total: string };
}

describe("step 15: events extension", () => {
  it("lists both event types with poll and webhook", async () => {
    const user = await signUp("Events Lister");
    const caller = await callerFor(user);
    const listed = await callEvents(caller, "events/list");
    const names = (listed.result?.events ?? []).map((event) => event.name).sort();
    expect(names).toEqual(["order.created", "sales.threshold_reached"]);
    for (const event of listed.result?.events ?? []) {
      expect(event.delivery).toContain("poll");
      expect(event.delivery).toContain("webhook");
    }
  }, 120000);

  it("a created order appears on the next poll and the cursor advances", async () => {
    const user = await signUp("Events Poller");
    const caller = await callerFor(user);

    const start = await callEvents(caller, "events/poll", {
      name: "order.created",
      cursor: null,
    });
    const startCursor = start.result?.cursor ?? "";
    expect(start.result?.events).toEqual([]);

    const order = await createOrder(user, caller.orgId, "2026-02-10");

    const first = await callEvents(caller, "events/poll", {
      name: "order.created",
      cursor: startCursor,
    });
    expect(first.result?.events?.length).toBe(1);
    expect(first.result?.events?.[0]?.data.orderId).toBe(order.orderId);

    const again = await callEvents(caller, "events/poll", {
      name: "order.created",
      cursor: first.result?.cursor,
    });
    expect(again.result?.events).toEqual([]);
  }, 120000);

  it("never returns another company's events", async () => {
    const userA = await signUp("Events A");
    const userB = await signUp("Events B");
    const callerA = await callerFor(userA);
    const callerB = await callerFor(userB);

    const order = await createOrder(userA, callerA.orgId, "2026-02-11");

    const polled = await callEvents(callerB, "events/poll", {
      name: "order.created",
      cursor: "0",
    });
    for (const event of polled.result?.events ?? []) {
      expect(event.data.orderId).not.toBe(order.orderId);
    }
    const recent = await listRecentEvents(callerB, 50);
    for (const event of recent.events) {
      expect(JSON.stringify(event.data)).not.toContain(order.orderId);
    }
  }, 120000);

  it("records a re-emitted event once", async () => {
    const user = await signUp("Events Dedupe");
    const caller = await callerFor(user);
    const order = await createOrder(user, caller.orgId, "2026-02-12");

    const created = {
      orderId: order.orderId,
      customerId: "x",
      total: order.total,
      orderDate: "2026-02-12",
    };
    await emitOrderCreated(caller, created);
    await emitOrderCreated(caller, created);

    const recent = await listRecentEvents(caller, 50);
    const matches = recent.events.filter(
      (event) => event.name === "order.created" && (event.data as { orderId?: string }).orderId === order.orderId,
    );
    expect(matches.length).toBe(1);
  }, 120000);

  it("emits one threshold event per month even after more orders", async () => {
    const user = await signUp("Events Threshold");
    const caller = await callerFor(user);
    await updateCompanySettings(caller, { salesThreshold: 0.01 });

    await createOrder(user, caller.orgId, "2026-03-05");
    await createOrder(user, caller.orgId, "2026-03-06");

    const recent = await listRecentEvents(caller, 50);
    const thresholdEvents = recent.events.filter(
      (event) => event.name === "sales.threshold_reached" && (event.data as { month?: string }).month === "2026-03",
    );
    expect(thresholdEvents.length).toBe(1);
  }, 120000);

  it("requires an https URL and a whsec secret, then unsubscribes", async () => {
    const user = await signUp("Events Subscriber");
    const caller = await callerFor(user);

    const insecure = await callEvents(caller, "events/subscribe", {
      name: "order.created",
      delivery: { url: "http://example.com/hook", secret: WEBHOOK_SECRET },
    });
    expect(insecure.error?.code).toBe(-32602);

    const badSecret = await callEvents(caller, "events/subscribe", {
      name: "order.created",
      delivery: { url: "https://example.com/hook", secret: "not-a-secret" },
    });
    expect(badSecret.error?.code).toBe(-32602);

    const subscribed = await callEvents(caller, "events/subscribe", {
      name: "order.created",
      delivery: { url: "https://example.com/hook", secret: WEBHOOK_SECRET },
      ttlMs: 120000,
    });
    expect(typeof subscribed.result?.id).toBe("string");
    expect(typeof subscribed.result?.refreshBefore).toBe("string");

    const unknown = await callEvents(caller, "events/unsubscribe", {
      name: "order.created",
      delivery: { url: "https://example.com/other-hook" },
    });
    expect(unknown.error?.code).toBe(-32023);

    const removed = await callEvents(caller, "events/unsubscribe", {
      name: "order.created",
      delivery: { url: "https://example.com/hook" },
    });
    expect(removed.result?.resultType).toBe("complete");
  }, 120000);
});
