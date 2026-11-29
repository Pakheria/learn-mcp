import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, getAccessToken, mcpCall, signUp, type TestUser } from "./oauth";
import { ownerTransaction } from "./sql";
import {
  DASHBOARD_URI,
  PURCHASE_ORDER_URI,
  REORDER_FORM_URI,
  STOCK_TABLE_URI,
} from "../src/widgets";

/**
 * The widgets are MCP Apps resources served from the Worker's own bundle, the
 * tools point at them, and a widget's follow-up calls stay inside the caller's
 * company.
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

describe("widget resources", () => {
  it("lists one ui:// resource per widget with the MCP Apps MIME type", async () => {
    const listed = (await mcpCall(token, 10, "resources/list")).result as
      | WidgetResult
      | undefined;
    const resources = listed?.resources ?? [];

    expect(resources.map((resource) => resource.uri).sort()).toEqual([
      DASHBOARD_URI,
      PURCHASE_ORDER_URI,
      REORDER_FORM_URI,
      STOCK_TABLE_URI,
    ]);
    for (const resource of resources) {
      expect(resource.mimeType).toBe("text/html;profile=mcp-app");
    }
  });

  it("serves the built HTML from the Worker, not from a dev server", async () => {
    for (const uri of [
      STOCK_TABLE_URI,
      REORDER_FORM_URI,
      PURCHASE_ORDER_URI,
      DASHBOARD_URI,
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

    expect(await read(STOCK_TABLE_URI)).toContain("list_low_stock");
    expect(await read(REORDER_FORM_URI)).toContain("create_purchase_order");
    expect(await read(PURCHASE_ORDER_URI)).toContain("receive_purchase_order");
    expect(await read(DASHBOARD_URI)).toContain("Biggest shortfalls");
  });
});

describe("tools link to widgets", () => {
  it("points each screen tool at its resource and lets the form call create_purchase_order", async () => {
    const listed = (await mcpCall(token, 13, "tools/list")).result as
      | WidgetResult
      | undefined;
    const byName = new Map((listed?.tools ?? []).map((tool) => [tool.name, tool]));

    expect(byName.get("list_products")?._meta?.ui?.resourceUri).toBe(STOCK_TABLE_URI);
    expect(byName.get("list_low_stock")?._meta?.ui?.resourceUri).toBe(STOCK_TABLE_URI);
    expect(byName.get("show_reorder_form")?._meta?.ui?.resourceUri).toBe(
      REORDER_FORM_URI,
    );
    expect(byName.get("get_purchase_order")?._meta?.ui?.resourceUri).toBe(
      PURCHASE_ORDER_URI,
    );
    expect(byName.get("list_purchase_orders")?._meta?.ui?.resourceUri).toBe(
      PURCHASE_ORDER_URI,
    );
    expect(byName.get("get_inventory_kpis")?._meta?.ui?.resourceUri).toBe(
      DASHBOARD_URI,
    );
    expect(byName.get("create_purchase_order")?._meta?.ui?.visibility).toEqual([
      "model",
      "app",
    ]);
    expect(byName.get("receive_purchase_order")?._meta?.ui?.resourceUri).toBe(
      PURCHASE_ORDER_URI,
    );
  });
});

describe("the reorder form only lists the caller's company", () => {
  it("shows company A's product to A and never to B", async () => {
    const orgA = await organizationOf(user.userId);
    await ownerTransaction([
      {
        text: `INSERT INTO suppliers (org_id, supplier_id, name)
               VALUES ($1, 'SUP-WIDGET-ONLY', 'Widget Only Supplier')
               ON CONFLICT (org_id, supplier_id) DO NOTHING`,
        params: [orgA],
      },
      {
        text: `INSERT INTO products
                 (org_id, product_id, sku, name, supplier_id, unit_cost, reorder_point, reorder_qty)
               VALUES ($1, 'PRD-WIDGET-ONLY', 'WIDGET-1', 'Widget Only Product',
                       'SUP-WIDGET-ONLY', 1.50, 5, 10)
               ON CONFLICT (org_id, product_id) DO NOTHING`,
        params: [orgA],
      },
    ]);

    const mine = await callTool(token, 14, "show_reorder_form", {});
    const mineProducts = (
      mine.result?.structuredContent as { products?: Array<{ productId: string }> }
    )?.products ?? [];
    expect(mineProducts.map((product) => product.productId)).toContain(
      "PRD-WIDGET-ONLY",
    );

    const other = await signUp("Other Widget User");
    const otherToken = await getAccessToken(other);
    const theirs = await callTool(otherToken, 15, "show_reorder_form", {});
    const theirProducts = (
      theirs.result?.structuredContent as { products?: Array<{ productId: string }> }
    )?.products ?? [];
    expect(theirProducts.map((product) => product.productId)).not.toContain(
      "PRD-WIDGET-ONLY",
    );
  });
});
