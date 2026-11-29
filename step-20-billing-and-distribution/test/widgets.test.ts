import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, getAccessToken, mcpCall, signUp, type TestUser } from "./oauth";
import { ownerTransaction } from "./sql";
import {
  KPI_CARD_URI,
  ORDER_FORM_URI,
  ORDERS_TABLE_URI,
  PLAN_CARD_URI,
  RECORDS_TABLE_URI,
  SALES_CHART_URI,
  TASK_STATUS_URI,
} from "../src/widgets";

/**
 * Step 09: the widgets are MCP Apps resources served from the Worker's own
 * bundle, the tools point at them, and a widget's follow-up calls stay inside
 * the caller's company.
 */

interface ToolEntry {
  name: string;
  _meta?: { ui?: { resourceUri?: string; visibility?: string[] } };
}

interface ResourceEntry {
  uri: string;
  name: string;
  mimeType?: string;
}

interface ReadContent {
  uri: string;
  mimeType?: string;
  text?: string;
}

interface WidgetResult {
  resources?: ResourceEntry[];
  tools?: ToolEntry[];
  contents?: ReadContent[];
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

let user: TestUser;
let token: string;

beforeAll(async () => {
  user = await signUp("Widget User");
  token = await getAccessToken(user);
});

describe("step 09: widget resources", () => {
  it("lists one ui:// resource per widget with the MCP Apps MIME type", async () => {
    const listed = (await mcpCall(token, 10, "resources/list")).result as
      | WidgetResult
      | undefined;
    const resources = listed?.resources ?? [];

    expect(resources.map((resource) => resource.uri).sort()).toEqual([
      KPI_CARD_URI,
      ORDER_FORM_URI,
      ORDERS_TABLE_URI,
      PLAN_CARD_URI,
      RECORDS_TABLE_URI,
      SALES_CHART_URI,
      TASK_STATUS_URI,
    ]);
    for (const resource of resources) {
      expect(resource.mimeType).toBe("text/html;profile=mcp-app");
    }
  });

  it("serves the built HTML from the Worker, not from a dev server", async () => {
    for (const uri of [
      KPI_CARD_URI,
      ORDERS_TABLE_URI,
      SALES_CHART_URI,
      ORDER_FORM_URI,
      RECORDS_TABLE_URI,
      TASK_STATUS_URI,
      PLAN_CARD_URI,
    ]) {
      const result = (await mcpCall(token, 11, "resources/read", { uri })).result as
        | WidgetResult
        | undefined;
      const content = result?.contents?.[0];
      expect(content?.uri).toBe(uri);
      expect(content?.mimeType).toBe("text/html;profile=mcp-app");
      const html = content?.text ?? "";
      expect(html.startsWith("<!doctype html>")).toBe(true);
      expect(html).toContain('<div id="root"></div>');
      // Self-contained: no external script, so the sandbox needs no network.
      expect(html).not.toContain("<script src");
      expect(html.length).toBeGreaterThan(100_000);
    }
  });

  it("keeps each widget's tool callback in the bundle", async () => {
    const read = async (uri: string): Promise<string> => {
      const result = (await mcpCall(token, 12, "resources/read", { uri })).result as
        | WidgetResult
        | undefined;
      return result?.contents?.[0]?.text ?? "";
    };

    expect(await read(ORDERS_TABLE_URI)).toContain("list_orders");
    expect(await read(ORDER_FORM_URI)).toContain("create_order");
    expect(await read(SALES_CHART_URI)).toContain("Sales by revenue");
    expect(await read(TASK_STATUS_URI)).toContain("get_report_status");
    expect(await read(KPI_CARD_URI)).toContain("Sales KPIs");
    expect(await read(RECORDS_TABLE_URI)).toContain("Nothing to show yet");
    expect(await read(PLAN_CARD_URI)).toContain("Company Plan");
  });
});

describe("step 09: tools link to widgets", () => {
  it("points each screen tool at its resource and lets the form call create_order", async () => {
    const listed = (await mcpCall(token, 13, "tools/list")).result as
      | WidgetResult
      | undefined;
    const byName = new Map((listed?.tools ?? []).map((tool) => [tool.name, tool]));

    expect(byName.get("list_orders")?._meta?.ui?.resourceUri).toBe(ORDERS_TABLE_URI);
    expect(byName.get("get_sales_summary")?._meta?.ui?.resourceUri).toBe(
      SALES_CHART_URI,
    );
    expect(byName.get("show_order_form")?._meta?.ui?.resourceUri).toBe(
      ORDER_FORM_URI,
    );
    expect(byName.get("start_sales_report")?._meta?.ui?.resourceUri).toBe(
      TASK_STATUS_URI,
    );
    expect(byName.get("create_order")?._meta?.ui?.visibility).toEqual([
      "model",
      "app",
    ]);
    expect(byName.get("get_sales_kpis")?._meta?.ui?.resourceUri).toBe(
      KPI_CARD_URI,
    );
    expect(byName.get("view_draft")?._meta?.ui?.resourceUri).toBe(
      RECORDS_TABLE_URI,
    );
    expect(byName.get("get_import_status")?._meta?.ui?.resourceUri).toBe(
      RECORDS_TABLE_URI,
    );
    expect(byName.get("get_report_status")?._meta?.ui?.resourceUri).toBe(
      TASK_STATUS_URI,
    );
    expect(byName.get("list_recent_events")?._meta?.ui?.resourceUri).toBe(
      RECORDS_TABLE_URI,
    );
  });
});

describe("step 09: the form only lists the caller's company", () => {
  it("shows company A's customer to A and never to B", async () => {
    const orgA = await organizationOf(user.userId);
    await ownerTransaction([
      {
        text: `INSERT INTO customers (org_id, customer_id, name, email, city)
               VALUES ($1, 'CUS-WIDGET-ONLY', 'Widget Only', 'widget@example.com', 'Lahore')`,
        params: [orgA],
      },
    ]);

    const mine = await callTool(token, 14, "show_order_form", {});
    const mineCustomers = (
      mine.result?.structuredContent as { customers?: Array<{ customerId: string }> }
    )?.customers ?? [];
    expect(mineCustomers.map((customer) => customer.customerId)).toContain(
      "CUS-WIDGET-ONLY",
    );

    const other = await signUp("Other Widget User");
    const otherToken = await getAccessToken(other);
    const theirs = await callTool(otherToken, 15, "show_order_form", {});
    const theirCustomers = (
      theirs.result?.structuredContent as { customers?: Array<{ customerId: string }> }
    )?.customers ?? [];
    expect(theirCustomers.map((customer) => customer.customerId)).not.toContain(
      "CUS-WIDGET-ONLY",
    );
  });
});
