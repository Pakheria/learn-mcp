/**
 * The built widget bundles, imported as text at bundle time.
 *
 * `npm run build:widgets` writes these files before `wrangler dev`, `wrangler
 * deploy` and `vitest` run, so the Worker always serves the HTML that shipped
 * with it. Nothing is fetched from a dev server at run time, and the resource
 * needs no network access.
 */
import dashboardHtml from "./widgets/inventory-dashboard.html";
import purchaseOrderHtml from "./widgets/purchase-order-card.html";
import reorderFormHtml from "./widgets/reorder-form.html";
import stockTableHtml from "./widgets/stock-table.html";

export const STOCK_TABLE_URI = "ui://stockroom-inventory/stock-table.html";
export const REORDER_FORM_URI = "ui://stockroom-inventory/reorder-form.html";
export const PURCHASE_ORDER_URI =
  "ui://stockroom-inventory/purchase-order-card.html";
export const DASHBOARD_URI = "ui://stockroom-inventory/inventory-dashboard.html";

export const STOCK_TABLE_HTML: string = stockTableHtml;
export const REORDER_FORM_HTML: string = reorderFormHtml;
export const PURCHASE_ORDER_HTML: string = purchaseOrderHtml;
export const DASHBOARD_HTML: string = dashboardHtml;
