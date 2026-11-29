import { env } from "cloudflare:test";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../../db/copy-org.mjs";
import { resolveTenant } from "../../src/tenant";
import {
  callTool,
  confirmedCallTool,
  getAccessToken,
  mcpCall,
  mcpFetch,
  signUp,
  type TestUser,
} from "../../test/oauth";

/**
 * The step 07 cross-tenant suite: act as two companies, one on the pool tier
 * and one on the dedicated enterprise tier, and try every way across the line.
 * Every attempt must fail.
 *
 * Company A is pooled in step_07_test. Company B is marked `enterprise` in the
 * tenants control table and its business rows live in step_07_enterprise_test.
 * The test also writes a decoy row for B into the shared database, so B seeing
 * only its enterprise data proves the router chose the right database rather
 * than the row simply being absent everywhere.
 */

const MARKERS = {
  enterprise: "ORD-ENT-SECRET",
  enterpriseProduct: "PRODUCT-ENT-SECRET",
  decoy: "ORD-SHARED-DECOY",
  decoyCustomer: "CUSTOMER-SHARED-DECOY",
} as const;

interface Tenant {
  user: TestUser;
  token: string;
  orgId: string;
}

let adminA: Tenant;
let adminB: Tenant;
let memberC: Tenant;
let removedD: Tenant;

/** A direct connection, with the same teardown-noise guard the Worker uses. */
async function connect(url: string): Promise<Client> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const client = new Client({
      connectionString: url,
      connectionTimeoutMillis: 15_000,
    });
    client.on("error", () => undefined);
    try {
      await client.connect();
      return client;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function onOwner<T>(
  url: string,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = await connect(url);
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', $1, true)", [
      `${env.STEP_SCHEMA}, public`,
    ]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

/** Copies the org_demo demo rows into a company in a given database. */
function seedOrg(url: string, orgId: string): Promise<void> {
  return onOwner(url, async (client) => {
    for (const query of copyOrgQueries(orgId)) {
      await client.query(query.text, query.params);
    }
  });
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

async function tenantOf(user: TestUser): Promise<Tenant> {
  return {
    user,
    token: await getAccessToken(user),
    orgId: await organizationOf(user.userId),
  };
}

/** One row in every business table that only the enterprise database holds. */
async function seedEnterpriseMarkers(orgId: string): Promise<void> {
  await onOwner(env.ENTERPRISE_DATABASE_URL, async (client) => {
    await client.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       VALUES ($1, 'CUS-ENT', 'ENTERPRISE-ONLY-CUSTOMER', 'ent-only@example.com', 'Zurich')
       ON CONFLICT DO NOTHING`,
      [orgId],
    );
    await client.query(
      `INSERT INTO categories (org_id, category_id, name)
       VALUES ($1, 'CAT-ENT', 'ENTERPRISE-ONLY-CATEGORY')
       ON CONFLICT DO NOTHING`,
      [orgId],
    );
    await client.query(
      `INSERT INTO products (org_id, product_id, category_id, name, price)
       VALUES ($1, 'PRD-ENT', 'CAT-ENT', $2, 1234.00)
       ON CONFLICT DO NOTHING`,
      [orgId, MARKERS.enterpriseProduct],
    );
    await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
       VALUES ($1, $2, 'CUS-ENT', DATE '2026-01-15', 'delivered')
       ON CONFLICT DO NOTHING`,
      [orgId, MARKERS.enterprise],
    );
    await client.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       VALUES ($1, $2, 1, 'PRD-ENT', 1, 1234.00)
       ON CONFLICT DO NOTHING`,
      [orgId, MARKERS.enterprise],
    );
  });
}

/** A decoy for B in the shared database: B must never see it. */
async function seedSharedDecoy(orgId: string): Promise<void> {
  await onOwner(env.DATABASE_URL, async (client) => {
    await client.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       VALUES ($1, 'CUS-DECOY', $2, 'decoy@example.com', 'Nowhere')
       ON CONFLICT DO NOTHING`,
      [orgId, MARKERS.decoyCustomer],
    );
    await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
       VALUES ($1, $2, 'CUS-DECOY', DATE '2026-01-16', 'delivered')
       ON CONFLICT DO NOTHING`,
      [orgId, MARKERS.decoy],
    );
  });
}

/** Runs a query as the connector with one company set, as the Worker does. */
async function asTenant(
  url: string,
  orgId: string,
  work: (client: Client) => Promise<void>,
): Promise<void> {
  const client = await connect(url);
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("SELECT set_config('search_path', $1, true)", [
      `${env.STEP_SCHEMA}, public`,
    ]);
    await work(client);
    await client.query("ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

function expectNoMarker(value: unknown, marker: string): void {
  expect(JSON.stringify(value)).not.toContain(marker);
}

async function listOrdersPage(token: string, id: number, args = {}) {
  const result = await callTool(token, id, "list_orders", { limit: 25, ...args });
  expect(result.result?.isError).toBeUndefined();
  return result;
}

beforeAll(async () => {
  const a = await signUp("Pool Admin A");
  const b = await signUp("Enterprise Admin B");
  const c = await signUp("Pool Member C");
  const d = await signUp("Pool Leaver D");
  adminA = await tenantOf(a);
  adminB = await tenantOf(b);

  // Put C and D in A's company as plain members.
  for (const user of [c, d]) {
    await env.DB.prepare(
      "UPDATE member SET organization_id = ?, role = 'member' WHERE user_id = ?",
    )
      .bind(adminA.orgId, user.userId)
      .run();
  }
  memberC = await tenantOf(c);
  removedD = await tenantOf(d);

  // A is pooled. B is enterprise, recorded in the shared control table.
  await seedOrg(env.DATABASE_URL, adminA.orgId);
  await seedOrg(env.ENTERPRISE_DATABASE_URL, adminB.orgId);
  await onOwner(env.DATABASE_URL, (client) =>
    client.query(
      `INSERT INTO tenants (org_id, tier, hyperdrive_binding)
            VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
       ON CONFLICT (org_id)
         DO UPDATE SET tier = EXCLUDED.tier,
                       hyperdrive_binding = EXCLUDED.hyperdrive_binding`,
      [adminB.orgId],
    ),
  );
  await seedEnterpriseMarkers(adminB.orgId);
  await seedSharedDecoy(adminB.orgId);
});

describe("step 07 tenancy: the router picks the right database", () => {
  it("serves each company from its own tier and never the other's rows", async () => {
    const a = await listOrdersPage(adminA.token, 1);
    const aText = JSON.stringify(a.result?.structuredContent);
    expect(aText).toContain("ORD-");
    expectNoMarker(a, MARKERS.enterprise);
    expectNoMarker(a, MARKERS.enterpriseProduct);

    const b = await listOrdersPage(adminB.token, 2);
    // B reads its enterprise row and not the decoy in the shared database.
    expect(JSON.stringify(b.result?.structuredContent)).toContain(
      MARKERS.enterprise,
    );
    expectNoMarker(b, MARKERS.decoy);

    // The enterprise row exists only in the enterprise database.
    const shared = await onOwner(env.DATABASE_URL, (client) =>
      client.query(
        "SELECT count(*)::int AS n FROM orders WHERE order_id = $1 AND org_id = $2",
        [MARKERS.enterprise, adminB.orgId],
      ),
    );
    expect(shared.rows[0]?.n).toBe(0);

    const enterprise = await onOwner(env.ENTERPRISE_DATABASE_URL, (client) =>
      client.query(
        "SELECT count(*)::int AS n FROM orders WHERE order_id = $1 AND org_id = $2",
        [MARKERS.enterprise, adminB.orgId],
      ),
    );
    expect(enterprise.rows[0]?.n).toBe(1);

    // And the decoy is only in the shared database.
    const decoyEnterprise = await onOwner(
      env.ENTERPRISE_DATABASE_URL,
      (client) =>
        client.query(
          "SELECT count(*)::int AS n FROM orders WHERE order_id = $1 AND org_id = $2",
          [MARKERS.decoy, adminB.orgId],
        ),
    );
    expect(decoyEnterprise.rows[0]?.n).toBe(0);
  });

  it("keeps each company's settings row in its own database", async () => {
    const a = await callTool(adminA.token, 10, "update_company_settings", {
      currency: "PKR",
      fiscalYearStart: 7,
      salesThreshold: 250000,
    });
    expect(a.result?.isError).toBeUndefined();
    expect(a.result?.structuredContent?.["currency"]).toBe("PKR");

    const b = await callTool(adminB.token, 11, "update_company_settings", {
      currency: "EUR",
      salesThreshold: 1,
    });
    expect(b.result?.isError).toBeUndefined();
    expect(b.result?.structuredContent?.["currency"]).toBe("EUR");

    const sharedForB = await onOwner(env.DATABASE_URL, (client) =>
      client.query(
        "SELECT count(*)::int AS n FROM company_settings WHERE org_id = $1",
        [adminB.orgId],
      ),
    );
    expect(sharedForB.rows[0]?.n).toBe(0);
    const enterpriseForB = await onOwner(
      env.ENTERPRISE_DATABASE_URL,
      (client) =>
        client.query(
          "SELECT currency FROM company_settings WHERE org_id = $1",
          [adminB.orgId],
        ),
    );
    expect(enterpriseForB.rows[0]?.currency).toBe("EUR");
    const sharedForA = await onOwner(env.DATABASE_URL, (client) =>
      client.query(
        "SELECT currency FROM company_settings WHERE org_id = $1",
        [adminA.orgId],
      ),
    );
    expect(sharedForA.rows[0]?.currency).toBe("PKR");
  });
});

describe("step 07 tenancy: cross-company attempts", () => {
  it("returns nothing for guessed ids from the other company", async () => {
    const byCustomer = await listOrdersPage(adminA.token, 20, {
      customerId: "CUS-ENT",
    });
    expect(byCustomer.result?.structuredContent?.["count"]).toBe(0);
    expectNoMarker(byCustomer, MARKERS.enterprise);

    const byProduct = await listOrdersPage(adminA.token, 21, {
      productId: "PRD-ENT",
    });
    expect(byProduct.result?.structuredContent?.["count"]).toBe(0);

    // Writing an order for the other company's customer fails the same way a
    // missing customer does, so the error never confirms the row exists.
    const write = await callTool(adminA.token, 22, "create_order", {
      customerId: "CUS-ENT",
      orderDate: "2026-02-01",
      items: [{ productId: "PRD-ENT", quantity: 1 }],
    });
    expect(write.result?.isError).toBe(true);
    expectNoMarker(write, MARKERS.enterpriseProduct);

    const summary = await callTool(adminA.token, 23, "get_sales_summary", {
      groupBy: "product",
    });
    expectNoMarker(summary, MARKERS.enterpriseProduct);
  });

  it("refuses guessed resource and prompt URIs", async () => {
    const resources = await mcpCall(adminA.token, 30, "resources/list");
    // Step 09 serves the fixed widget bundles (step 14 adds the task-status
    // one). Step 10's skills are listed
    // through skills/list, and their fixed skill:// URIs resolve to the
    // caller's own company, so no listing can name another company.
    expect(
      (resources.result?.resources ?? []).map((resource) => resource.uri).sort(),
    ).toEqual([
      "ui://stockroom/kpi-card.html",
      "ui://stockroom/order-form.html",
      "ui://stockroom/orders-table.html",
      "ui://stockroom/plan-card.html",
      "ui://stockroom/records-table.html",
      "ui://stockroom/sales-chart.html",
      "ui://stockroom/task-status.html",
    ]);

    const read = await mcpCall(adminA.token, 31, "resources/read", {
      uri: `org:${adminB.orgId}:orders`,
    });
    expect(read.error).toBeDefined();
    expectNoMarker(read, MARKERS.enterprise);

    const prompts = await mcpCall(adminA.token, 32, "prompts/list");
    expect(prompts.result?.prompts ?? []).toEqual([]);
    const prompt = await mcpCall(adminA.token, 33, "prompts/get", {
      name: `company-${adminB.orgId}`,
    });
    expect(prompt.error).toBeDefined();
  });

  it("keeps cached settings under the caller's own key", async () => {
    const a = await callTool(adminA.token, 40, "get_company_settings", {});
    expect(a.result?.structuredContent?.["currency"]).toBe("PKR");
    const b = await callTool(adminB.token, 41, "get_company_settings", {});
    expect(b.result?.structuredContent?.["currency"]).toBe("EUR");

    // The keys themselves are company-scoped, so neither can be the other's.
    const aKey = (await env.SETTINGS_KV.get(
      `org:${adminA.orgId}:settings`,
      "json",
    )) as { currency?: string } | null;
    const bKey = (await env.SETTINGS_KV.get(
      `org:${adminB.orgId}:settings`,
      "json",
    )) as { currency?: string } | null;
    expect(aKey?.currency).toBe("PKR");
    expect(bKey?.currency).toBe("EUR");
    expect(aKey).not.toEqual(bKey);
  });

  it("blocks a query with its WHERE clause removed", async () => {
    // Row-level security must hold even when the application filter is gone:
    // with A's company set on B's enterprise database, every table is empty.
    for (const table of [
      "customers",
      "categories",
      "products",
      "orders",
      "order_items",
    ]) {
      await asTenant(
        env.ENTERPRISE_DATABASE_URL_CONNECTOR,
        adminA.orgId,
        async (client) => {
          const { rows } = await client.query(
            `SELECT count(*)::int AS n FROM ${table}`,
          );
          expect(rows[0]?.n, `${table} leaked to A`).toBe(0);
        },
      );
    }

    // B's company does see its own rows, so the zeros above are isolation, not
    // an empty database.
    await asTenant(
      env.ENTERPRISE_DATABASE_URL_CONNECTOR,
      adminB.orgId,
      async (client) => {
        const { rows } = await client.query(
          "SELECT count(*)::int AS n FROM orders",
        );
        expect(rows[0]?.n).toBeGreaterThan(0);
      },
    );
  });

  it("ignores an org_id or user_id supplied as a tool argument", async () => {
    // No tool takes a company or user id. Extra keys are stripped by the input
    // schema, and the tenant context still comes from the token, so an attempt
    // to name B returns only A's rows.
    const switched = await listOrdersPage(adminA.token, 50, {
      orgId: adminB.orgId,
      userId: adminB.user.userId,
      organizationId: adminB.orgId,
    });
    expectNoMarker(switched, MARKERS.enterprise);
    expect(switched.result?.structuredContent?.["count"]).toBeLessThanOrEqual(25);

    // The same check one layer down: A's user is not a member of B's company,
    // so a context for B cannot resolve.
    const resolved = await resolveTenant(
      adminA.user.userId,
      adminB.orgId,
    );
    expect(resolved.ctx).toBeNull();
  });

  it("gives a member a clear forbidden error on admin tools", async () => {
    const update = await callTool(memberC.token, 60, "update_company_settings", {
      currency: "GBP",
    });
    expect(update.result?.isError).toBe(true);
    expect(update.result?.content?.[0]?.text).toContain(
      "requires the admin role",
    );

    const invite = await callTool(memberC.token, 61, "invite_member", {
      email: "new-hire@example.com",
    });
    expect(invite.result?.isError).toBe(true);
    expect(invite.result?.content?.[0]?.text).toContain(
      "requires the admin role",
    );

    const remove = await callTool(memberC.token, 62, "remove_member", {
      email: adminA.user.email,
    });
    expect(remove.result?.isError).toBe(true);

    const unchanged = await callTool(adminA.token, 63, "get_company_settings", {});
    expect(unchanged.result?.structuredContent?.["currency"]).toBe("PKR");
  });

  it("serves each company only its own playbook skill", async () => {
    const aSet = await callTool(adminA.token, 100, "update_company_playbook", {
      salesTargets: "PLAYBOOK-A-TARGET 250000 PKR",
    });
    const bSet = await callTool(adminB.token, 101, "update_company_playbook", {
      salesTargets: "PLAYBOOK-B-TARGET 999 EUR",
    });
    expect(aSet.result?.isError).toBeUndefined();
    expect(bSet.result?.isError).toBeUndefined();

    // B is on the enterprise tier, so this also proves the skill reads through
    // the tenant router rather than from one shared database.
    const readA = await mcpCall(adminA.token, 102, "resources/read", {
      uri: "skill://company-playbook/SKILL.md",
    });
    const textA = JSON.stringify(readA.result);
    expect(textA).toContain("PLAYBOOK-A-TARGET");
    expect(textA).not.toContain("PLAYBOOK-B-TARGET");

    const listA = await mcpCall(adminA.token, 103, "skills/list");
    expect(JSON.stringify(listA.result)).not.toContain("PLAYBOOK-B-TARGET");

    const readB = await mcpCall(adminB.token, 104, "resources/read", {
      uri: "skill://company-playbook/SKILL.md",
    });
    const textB = JSON.stringify(readB.result);
    expect(textB).toContain("PLAYBOOK-B-TARGET");
    expect(textB).not.toContain("PLAYBOOK-A-TARGET");
  });

  it("creates a real invitation an admin sends", async () => {    const email = `invitee-${crypto.randomUUID()}@example.com`;
    const invited = await callTool(adminA.token, 70, "invite_member", {
      email,
      role: "member",
    });
    expect(invited.result?.isError).toBeUndefined();
    expect(invited.result?.structuredContent?.["email"]).toBe(email);

    const row = await env.DB.prepare(
      "SELECT status FROM invitation WHERE email = ? AND organization_id = ?",
    )
      .bind(email, adminA.orgId)
      .first<{ status: string }>();
    expect(row?.status).toBe("pending");

    // A second invite for the same address is refused, not duplicated.
    const again = await callTool(adminA.token, 71, "invite_member", { email });
    expect(again.result?.isError).toBe(true);
  });
});

describe("step 07 tenancy: a removed member loses access", () => {
  it("removes a member and refuses their very next call", async () => {
    const before = await listOrdersPage(removedD.token, 80);
    expect(before.result?.isError).toBeUndefined();

    const removed = await confirmedCallTool(adminA.token, 81, "remove_member", {
      email: removedD.user.email,
    });
    expect(removed.result?.isError).toBeUndefined();
    expect(removed.result?.structuredContent?.["email"]).toBe(
      removedD.user.email,
    );

    const response = await mcpFetch(removedD.token, 82, "tools/list");
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("no longer a member");

    // The same token still names the company, but D1 no longer has a member
    // row, so the context cannot resolve.
    const resolved = await resolveTenant(
      removedD.user.userId,
      removedD.orgId,
    );
    expect(resolved.ctx).toBeNull();
  });

  it("refuses removing yourself or the last admin", async () => {
    const self = await confirmedCallTool(adminA.token, 90, "remove_member", {
      email: adminA.user.email,
    });
    expect(self.result?.isError).toBe(true);
    expect(self.result?.content?.[0]?.text).toContain("cannot remove yourself");
  });
});
