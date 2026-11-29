import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import {
  callTool,
  getAccessToken,
  mcpCall,
  signUp,
  type TestUser,
} from "./oauth";
import { ownerTransaction, testSql } from "./sql";
import { KPI_CARD_URI, RECORDS_TABLE_URI } from "../src/widgets";

/**
 * Step 19: the intent-driven dashboard.
 *
 * A KPI card fed by one tool, and one records-table widget shared by the draft,
 * the import queue and the event log. Every assertion here reads the real Neon
 * test database, and the tenant test proves one company's dashboard never
 * totals another company's orders.
 */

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
  await ownerTransaction(copyOrgQueries(orgId));
}

interface KpiPayload {
  period: {
    label: string;
    from: string;
    to: string;
    previousFrom: string;
    previousTo: string;
  };
  metrics: Array<{
    key: string;
    label: string;
    value: string;
    format: string;
    deltaPct: string | null;
    hint: string;
  }>;
  topProduct: { product: string; revenue: string } | null;
}

let user: TestUser;
let token: string;
let orgId: string;

beforeAll(async () => {
  user = await signUp("Dashboard Manager");
  token = await getAccessToken(user);
  orgId = await organizationOf(user.userId);
  await seedOrg(orgId);
});

describe("step 19: KPI card", () => {
  it("totals the period from Neon and matches the database", async () => {
    const from = "2025-01-01";
    const to = "2025-12-31";
    const result = await callTool(token, 900, "get_sales_kpis", { from, to });
    expect(result.result?.isError).toBeUndefined();

    const kpis = result.result?.structuredContent as unknown as KpiPayload;
    expect(kpis.period.from).toBe(from);
    expect(kpis.period.to).toBe(to);
    // The comparison window is the same number of days immediately before:
    // 365 days ending 2024-12-31, which starts on 01-02 because 2024 is a
    // leap year.
    expect(kpis.period.previousFrom).toBe("2024-01-02");
    expect(kpis.period.previousTo).toBe("2024-12-31");

    const sql = testSql();
    const [expected] = await sql.query(
      `SELECT round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue,
              count(DISTINCT o.order_id)::int AS orders,
              coalesce(sum(oi.quantity), 0)::int AS units,
              count(DISTINCT o.customer_id)::int AS customers
         FROM orders o
         JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND o.status <> 'cancelled'
          AND o.order_date BETWEEN $2::date AND $3::date`,
      [orgId, from, to],
    );

    const byKey = new Map(kpis.metrics.map((metric) => [metric.key, metric]));
    expect(byKey.get("revenue")?.value).toBe(String(expected?.revenue));
    expect(byKey.get("orders")?.value).toBe(String(expected?.orders));
    expect(byKey.get("units")?.value).toBe(String(expected?.units));
    expect(byKey.get("customers")?.value).toBe(String(expected?.customers));
    expect(byKey.get("average_order_value")?.format).toBe("money");

    // No demo orders fall in 2024, so the change cannot be computed.
    expect(byKey.get("revenue")?.deltaPct).toBeNull();
    expect(byKey.get("orders")?.deltaPct).toBeNull();

    const [top] = await sql.query(
      `SELECT p.name AS product, round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue
         FROM order_items oi
         JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
         JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        WHERE o.org_id = $1 AND o.status <> 'cancelled'
          AND o.order_date BETWEEN $2::date AND $3::date
        GROUP BY p.name
        ORDER BY sum(oi.quantity * oi.unit_price) DESC, p.name
        LIMIT 1`,
      [orgId, from, to],
    );
    expect(kpis.topProduct).toEqual({
      product: String(top?.product),
      revenue: String(top?.revenue),
    });
  });

  it("refuses a half range and an inverted range without reading", async () => {
    const half = await callTool(token, 901, "get_sales_kpis", {
      from: "2025-01-01",
    });
    expect(half.result?.isError).toBe(true);
    expect(half.result?.content?.[0]?.text).toContain("both from and to");

    const inverted = await callTool(token, 902, "get_sales_kpis", {
      from: "2025-12-31",
      to: "2025-01-01",
    });
    expect(inverted.result?.isError).toBe(true);
    expect(inverted.result?.content?.[0]?.text).toContain("is after");
  });

  it("never totals another company's orders", async () => {
    const from = "2025-01-01";
    const to = "2025-12-31";
    const revenueOf = (payload: unknown): string =>
      (payload as KpiPayload).metrics.find((metric) => metric.key === "revenue")
        ?.value ?? "";

    const mine = await callTool(token, 903, "get_sales_kpis", { from, to });
    const myRevenue = revenueOf(mine.result?.structuredContent);
    expect(Number(myRevenue)).toBeGreaterThan(0);

    const other = await signUp("Other Dashboard Manager");
    const otherToken = await getAccessToken(other);
    await seedOrg(await organizationOf(other.userId));

    const theirs = await callTool(otherToken, 904, "get_sales_kpis", {
      from,
      to,
    });
    // The same demo rows were copied into both companies: each total is its own
    // copy, so neither is the sum of the two.
    expect(revenueOf(theirs.result?.structuredContent)).toBe(myRevenue);

    const again = await callTool(token, 905, "get_sales_kpis", { from, to });
    expect(revenueOf(again.result?.structuredContent)).toBe(myRevenue);
  });
});

describe("step 19: the records table feeds every non-Neon source", () => {
  it("shows the draft order from the user's Durable Object", async () => {
    const sql = testSql();
    const [customer] = await sql.query(
      "SELECT customer_id FROM customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1",
      [orgId],
    );
    const [product] = await sql.query(
      "SELECT product_id FROM products WHERE org_id = $1 ORDER BY product_id LIMIT 1",
      [orgId],
    );
    const customerId = String(customer?.customer_id);
    const productId = String(product?.product_id);

    const added = await callTool(token, 910, "add_to_draft", {
      customerId,
      productId,
      quantity: 2,
    });
    expect(added.result?.isError).toBeUndefined();

    const view = await callTool(token, 911, "view_draft", {});
    const structured = view.result?.structuredContent as unknown as {
      draft: { customerId: string; items: Array<{ productId: string }> } | null;
      view: {
        title: string;
        columns: Array<{ key: string }>;
        rows: Array<Record<string, string | number | null>>;
        note: string;
      };
    };
    expect(structured.draft?.customerId).toBe(customerId);
    expect(structured.view.title).toBe("Your draft order");
    expect(structured.view.columns.map((column) => column.key)).toEqual([
      "product",
      "quantity",
    ]);
    expect(structured.view.rows[0]?.product).toBe(productId);
    expect(structured.view.rows[0]?.quantity).toBe(2);
    expect(structured.view.note).toContain(customerId);
  });

  it("shows import progress from the queue's table", async () => {
    const started = await callTool(token, 920, "bulk_import_orders", {
      csv: [
        "customer_email,product_name,quantity,order_date,status",
        "dashboard@example.com,No Such Product,2,2026-01-05,pending",
      ].join("\n"),
    });
    expect(started.result?.isError).toBeUndefined();
    const importId = (
      started.result?.structuredContent as unknown as { importId: string }
    ).importId;
    expect(importId).toBeTruthy();

    const one = await callTool(token, 921, "get_import_status", { importId });
    const onePayload = one.result?.structuredContent as unknown as {
      view: {
        columns: Array<{ key: string }>;
        rows: Array<Record<string, string | number | null>>;
        note: string;
      };
    };
    expect(onePayload.view.columns.map((column) => column.key)).toEqual([
      "importId",
      "status",
      "totalRows",
      "processedRows",
      "failedRows",
    ]);
    expect(onePayload.view.rows[0]?.importId).toBe(importId);
    expect(onePayload.view.rows[0]?.totalRows).toBe(1);

    const list = await callTool(token, 922, "get_import_status", {});
    const listPayload = list.result?.structuredContent as unknown as {
      view: { rows: Array<Record<string, string | number | null>> };
    };
    expect(listPayload.view.rows.map((row) => row.importId)).toContain(importId);
  });

  it("shows the company's recent events", async () => {
    const result = await callTool(token, 930, "list_recent_events", {
      limit: 5,
    });
    const structured = result.result?.structuredContent as unknown as {
      view: {
        title: string;
        columns: Array<{ key: string }>;
        rows: Array<Record<string, string | number | null>>;
      };
    };
    expect(structured.view.title).toBe("Recent events");
    expect(structured.view.columns.map((column) => column.key)).toEqual([
      "timestamp",
      "name",
      "eventId",
    ]);
    expect(Array.isArray(structured.view.rows)).toBe(true);
  });
});

describe("step 19: the widgets are served and bound", () => {
  it("serves the KPI card and records table with the MCP Apps MIME type", async () => {
    for (const uri of [KPI_CARD_URI, RECORDS_TABLE_URI]) {
      const read = (await mcpCall(token, 940, "resources/read", { uri })) as unknown as {
        result?: { contents?: Array<{ mimeType?: string; text?: string }> };
      };
      const content = read.result?.contents?.[0];
      expect(content?.mimeType).toBe("text/html;profile=mcp-app");
      expect(content?.text?.startsWith("<!doctype html>")).toBe(true);
    }
  });

  it("binds the dashboard tools to a screen", async () => {
    const listed = (await mcpCall(token, 941, "tools/list")) as unknown as {
      result?: {
        tools?: Array<{ name: string; _meta?: { ui?: { resourceUri?: string } } }>;
      };
    };
    const byName = new Map(
      (listed.result?.tools ?? []).map((tool) => [tool.name, tool]),
    );

    expect(byName.get("get_sales_kpis")?._meta?.ui?.resourceUri).toBe(KPI_CARD_URI);
    expect(byName.get("view_draft")?._meta?.ui?.resourceUri).toBe(RECORDS_TABLE_URI);
    expect(byName.get("get_import_status")?._meta?.ui?.resourceUri).toBe(
      RECORDS_TABLE_URI,
    );
    expect(byName.get("list_recent_events")?._meta?.ui?.resourceUri).toBe(
      RECORDS_TABLE_URI,
    );
  });
});
