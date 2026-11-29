import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import {
  callTool,
  confirmedCallTool,
  getAccessToken,
  signUp,
  type TestUser,
} from "./oauth";
import { ownerTransaction } from "./sql";

/**
 * The core tools against real seeded rows: products and stock, low stock,
 * suppliers, purchase orders (create, read back, list, receive, cancel),
 * inventory KPIs, settings, the draft and the company list.
 */

interface Tenant {
  user: TestUser;
  token: string;
  orgId: string;
}

let manager: Tenant;
let drafter: Tenant;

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

async function seedOrg(orgId: string): Promise<void> {
  await ownerTransaction(copyOrgQueries(orgId));
}

interface Product {
  productId: string;
  onHand: number;
  lowStock: boolean;
  shortfall: number;
  supplierId: string;
}

async function productOf(token: string, productId: string): Promise<Product> {
  const result = await callTool(token, 900, "list_products", { limit: 25 });
  const products =
    (result.result?.structuredContent as { products?: Product[] })?.products ?? [];
  const product = products.find((item) => item.productId === productId);
  if (product === undefined) throw new Error(`product ${productId} not in the list`);
  return product;
}

function textOf(result: Awaited<ReturnType<typeof callTool>>): string {
  return ((result.result?.content ?? []) as Array<{ text?: string }>)
    .map((item) => item.text ?? "")
    .join("\n");
}

beforeAll(async () => {
  manager = await tenantOf(await signUp("Inventory Manager"));
  drafter = await tenantOf(await signUp("Inventory Drafter"));
  await seedOrg(manager.orgId);
  await seedOrg(drafter.orgId);
});

describe("products and stock", () => {
  it("lists the seeded catalog with derived on-hand and low-stock flags", async () => {
    const first = await callTool(manager.token, 1, "list_products", { limit: 10 });
    const page = first.result?.structuredContent as {
      count: number;
      products: Product[];
      nextCursor: string | null;
    };
    expect(page.count).toBe(10);
    expect(page.nextCursor).not.toBeNull();

    const second = await callTool(manager.token, 2, "list_products", {
      limit: 10,
      cursor: page.nextCursor,
    });
    const rest = second.result?.structuredContent as {
      products: Product[];
      nextCursor: string | null;
    };
    expect(rest.products).toHaveLength(2);
    expect(rest.nextCursor).toBeNull();

    const all = [...page.products, ...rest.products];
    expect(all).toHaveLength(12);
    const chai = all.find((product) => product.productId === "PRD-001");
    expect(chai).toMatchObject({ onHand: 18, lowStock: true, shortfall: 22 });
  });

  it("filters to the five products below their reorder point", async () => {
    const result = await callTool(manager.token, 3, "list_low_stock", {});
    const payload = result.result?.structuredContent as {
      count: number;
      products: Product[];
    };
    expect(payload.count).toBe(5);
    expect(payload.products.map((product) => product.productId).sort()).toEqual([
      "PRD-001",
      "PRD-003",
      "PRD-005",
      "PRD-007",
      "PRD-010",
    ]);
  });

  it("searches by name or SKU and lists suppliers with their product counts", async () => {
    const found = await callTool(manager.token, 4, "list_products", {
      search: "HOU-002",
    });
    expect(
      (found.result?.structuredContent as { products: Product[] }).products.map(
        (product) => product.productId,
      ),
    ).toEqual(["PRD-011"]);

    const suppliers = await callTool(manager.token, 5, "list_suppliers", {});
    const payload = suppliers.result?.structuredContent as {
      count: number;
      suppliers: Array<{ supplierId: string; productCount: number }>;
    };
    expect(payload.count).toBe(4);
    expect(
      payload.suppliers.find((supplier) => supplier.supplierId === "SUP-002"),
    ).toMatchObject({ productCount: 3 });
  });

  it("shows the inventory scorecard from real movements", async () => {
    const result = await callTool(manager.token, 6, "get_inventory_kpis", {
      period: "this_month",
    });
    const payload = result.result?.structuredContent as {
      metrics: Array<{ key: string; value: string }>;
      topLowStock: Array<{ productId: string }>;
    };
    const value = (key: string) =>
      Number(payload.metrics.find((metric) => metric.key === key)?.value);
    expect(value("stock_value")).toBeGreaterThan(2000);
    expect(value("skus")).toBe(12);
    expect(value("low_stock")).toBe(5);
    expect(value("open_orders")).toBe(1);
    expect(payload.topLowStock).toHaveLength(3);
  });
});

describe("purchase orders", () => {
  it("creates an order, reads it back and finds it in the list", async () => {
    const created = await callTool(manager.token, 10, "create_purchase_order", {
      supplierId: "SUP-001",
      expectedAt: "2026-12-15",
      items: [
        { productId: "PRD-001", quantity: 10 },
        { productId: "PRD-002", quantity: 5 },
      ],
    });
    expect(created.result?.isError).toBeUndefined();
    const payload = created.result?.structuredContent as {
      order: { purchaseOrderId: string; total: string; lines: number; units: number; status: string };
      items: Array<{ unitCost: string; lineTotal: string }>;
    };
    expect(payload.order).toMatchObject({
      total: "45.00",
      lines: 2,
      units: 15,
      status: "submitted",
    });
    // The cost came from the catalog, not from the caller.
    expect(payload.items.map((item) => item.unitCost)).toEqual(["3.20", "2.60"]);

    const readBack = await callTool(manager.token, 11, "get_purchase_order", {
      purchaseOrderId: payload.order.purchaseOrderId,
    });
    expect(readBack.result?.structuredContent?.["order"]).toMatchObject({
      purchaseOrderId: payload.order.purchaseOrderId,
      status: "submitted",
      total: "45.00",
    });

    const listed = await callTool(manager.token, 12, "list_purchase_orders", {
      status: "submitted",
      limit: 25,
    });
    const ids = (
      listed.result?.structuredContent as { orders: Array<{ purchaseOrderId: string }> }
    ).orders.map((order) => order.purchaseOrderId);
    expect(ids).toContain(payload.order.purchaseOrderId);
    expect(ids).toContain("PO-SEED-0005");
  });

  it("receives a submitted order once and refuses the second delivery", async () => {
    const created = await callTool(manager.token, 20, "create_purchase_order", {
      supplierId: "SUP-001",
      items: [{ productId: "PRD-001", quantity: 10 }],
    });
    const id = (
      created.result?.structuredContent as { order: { purchaseOrderId: string } }
    ).order.purchaseOrderId;

    const before = await productOf(manager.token, "PRD-001");
    const received = await callTool(manager.token, 21, "receive_purchase_order", {
      purchaseOrderId: id,
    });
    expect(received.result?.isError).toBeUndefined();
    expect(received.result?.structuredContent?.["status"]).toBe("received");
    expect(await productOf(manager.token, "PRD-001")).toMatchObject({
      onHand: before.onHand + 10,
    });

    const twice = await callTool(manager.token, 22, "receive_purchase_order", {
      purchaseOrderId: id,
    });
    expect(twice.result?.isError).toBe(true);
    expect(textOf(twice)).toContain("only a submitted order can be received");
  });

  it("cancels a submitted order and refuses to receive it afterwards", async () => {
    const created = await callTool(manager.token, 30, "create_purchase_order", {
      supplierId: "SUP-002",
      items: [{ productId: "PRD-004", quantity: 5 }],
    });
    const id = (
      created.result?.structuredContent as { order: { purchaseOrderId: string } }
    ).order.purchaseOrderId;

    // No elicitation here, so the gate returns the two-call fallback token and
    // the helper sends it back with the same arguments.
    const cancelled = await confirmedCallTool(
      manager.token,
      31,
      "cancel_purchase_order",
      { purchaseOrderId: id },
    );
    expect(cancelled.result?.isError).toBeUndefined();
    expect(cancelled.result?.structuredContent?.["status"]).toBe("cancelled");

    const receive = await callTool(manager.token, 33, "receive_purchase_order", {
      purchaseOrderId: id,
    });
    expect(receive.result?.isError).toBe(true);
    expect(textOf(receive)).toContain("only a submitted order can be received");
  });

  it("returns a recoverable error for a missing supplier or product", async () => {
    const missingSupplier = await callTool(manager.token, 40, "create_purchase_order", {
      supplierId: "SUP-NOPE",
      items: [{ productId: "PRD-001", quantity: 1 }],
    });
    expect(missingSupplier.result?.isError).toBe(true);
    expect(textOf(missingSupplier)).toContain("SUP-NOPE was not found");

    const missingProduct = await callTool(manager.token, 41, "create_purchase_order", {
      supplierId: "SUP-001",
      items: [{ productId: "PRD-NOPE", quantity: 1 }],
    });
    expect(missingProduct.result?.isError).toBe(true);
    expect(textOf(missingProduct)).toContain("PRD-NOPE was not found");

    const missingOrder = await callTool(manager.token, 42, "get_purchase_order", {
      purchaseOrderId: "PO-NOPE",
    });
    expect(missingOrder.result?.isError).toBe(true);
    expect(textOf(missingOrder)).toContain("PO-NOPE was not found");
  });
});

describe("settings", () => {
  it("round-trips settings through the company row and the KV cache", async () => {
    const before = await callTool(manager.token, 50, "get_company_settings", {});
    expect(before.result?.structuredContent).toMatchObject({
      settings: { currency: "USD", defaultLeadTimeDays: 7, requireApprovalOver: "750.00" },
    });

    const updated = await callTool(manager.token, 51, "update_company_settings", {
      currency: "EUR",
      defaultLeadTimeDays: 5,
      requireApprovalOver: 900.5,
    });
    expect(updated.result?.isError).toBeUndefined();
    expect(updated.result?.structuredContent).toMatchObject({
      settings: { currency: "EUR", defaultLeadTimeDays: 5, requireApprovalOver: "900.50" },
    });

    await callTool(manager.token, 52, "get_company_settings", {});
    const cached = await callTool(manager.token, 53, "get_company_settings", {});
    expect(cached.result?.structuredContent).toMatchObject({
      settings: { currency: "EUR", requireApprovalOver: "900.50" },
      cached: true,
    });
  });
});

describe("draft and company context", () => {
  it("builds a draft over several calls, merges a repeat line and submits it", async () => {
    const first = await callTool(drafter.token, 60, "add_to_reorder_draft", {
      supplierId: "SUP-001",
      productId: "PRD-001",
      quantity: 4,
    });
    expect(first.result?.isError).toBeUndefined();

    const second = await callTool(drafter.token, 61, "add_to_reorder_draft", {
      supplierId: "SUP-001",
      productId: "PRD-001",
      quantity: 6,
    });
    expect(
      (second.result?.structuredContent as { items: Array<{ quantity: number }> }).items,
    ).toEqual([{ productId: "PRD-001", quantity: 10 }]);

    const view = await callTool(drafter.token, 62, "view_reorder_draft", {});
    expect(
      (view.result?.structuredContent as { draft: { supplierId: string } }).draft,
    ).toMatchObject({ supplierId: "SUP-001" });

    const submitted = await callTool(drafter.token, 63, "create_purchase_order", {
      fromDraft: true,
    });
    expect(submitted.result?.isError).toBeUndefined();
    expect(submitted.result?.structuredContent).toMatchObject({
      fromDraft: true,
      order: { total: "32.00", lines: 1 },
    });

    const cleared = await callTool(drafter.token, 64, "view_reorder_draft", {});
    expect(cleared.result?.structuredContent?.["draft"]).toBeNull();
  });

  it("refuses a second supplier in one draft", async () => {
    await callTool(drafter.token, 70, "add_to_reorder_draft", {
      supplierId: "SUP-001",
      productId: "PRD-002",
      quantity: 1,
    });
    const mixed = await callTool(drafter.token, 71, "add_to_reorder_draft", {
      supplierId: "SUP-002",
      productId: "PRD-004",
      quantity: 1,
    });
    expect(mixed.result?.isError).toBe(true);
    expect(textOf(mixed)).toContain("This draft is for supplier SUP-001");
  });

  it("names the caller's company and its own membership", async () => {
    const companies = await callTool(manager.token, 80, "list_my_companies", {});
    expect(companies.result?.structuredContent).toMatchObject({
      currentOrganizationId: manager.orgId,
    });
    expect(
      (
        companies.result?.structuredContent as {
          companies: Array<{ id: string; role: string; current: boolean }>;
        }
      ).companies.find((company) => company.current),
    ).toMatchObject({ id: manager.orgId, role: "manager" });

    const members = await callTool(manager.token, 81, "list_company_members", {});
    expect(members.result?.structuredContent?.["organizationId"]).toBe(manager.orgId);
    expect(
      (members.result?.structuredContent as { members: Array<{ role: string }> }).members[0],
    ).toMatchObject({ role: "manager" });
  });
});
