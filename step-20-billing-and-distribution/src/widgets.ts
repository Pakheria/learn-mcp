/**
 * The built widget bundles, imported as text at bundle time.
 *
 * `npm run build:widgets` writes these files before `wrangler dev`, `wrangler
 * deploy` and `vitest` run, so the Worker always serves the HTML that shipped
 * with it. Nothing is fetched from a dev server at run time, and the resource
 * needs no network access.
 */
import kpiCardHtml from "./widgets/kpi-card.html";
import orderFormHtml from "./widgets/order-form.html";
import ordersTableHtml from "./widgets/orders-table.html";
import planCardHtml from "./widgets/plan-card.html";
import recordsTableHtml from "./widgets/records-table.html";
import salesChartHtml from "./widgets/sales-chart.html";
import taskStatusHtml from "./widgets/task-status.html";

export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status.html";
export const KPI_CARD_URI = "ui://stockroom/kpi-card.html";
export const RECORDS_TABLE_URI = "ui://stockroom/records-table.html";
export const PLAN_CARD_URI = "ui://stockroom/plan-card.html";

export const ORDERS_TABLE_HTML: string = ordersTableHtml;
export const SALES_CHART_HTML: string = salesChartHtml;
export const ORDER_FORM_HTML: string = orderFormHtml;
export const TASK_STATUS_HTML: string = taskStatusHtml;
export const KPI_CARD_HTML: string = kpiCardHtml;
export const RECORDS_TABLE_HTML: string = recordsTableHtml;
export const PLAN_CARD_HTML: string = planCardHtml;
