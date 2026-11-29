import type { Queryable } from "./db";

/**
 * The numbers behind the KPI card widget.
 *
 * One question ("how are we doing this quarter?") needs a handful of figures
 * that would otherwise be five tool calls and five screens. Every query here
 * filters `org_id = $1`, and the caller's company is the only value passed in,
 * so a KPI card can never total another company's orders.
 */

export const KPI_PERIODS = [
  "this_month",
  "last_month",
  "this_quarter",
  "last_quarter",
  "year_to_date",
] as const;

export type KpiPeriod = (typeof KPI_PERIODS)[number];

const DAY_MS = 86_400_000;

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function utcDate(year: number, monthIndex: number, day: number): Date {
  // Date.UTC normalises an out-of-range month, so monthIndex -1 is December of
  // the year before and day 0 is the last day of the month before.
  return new Date(Date.UTC(year, monthIndex, day));
}

function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );
}

/** The same number of days immediately before `from`, so the comparison is fair. */
export function previousWindow(from: string, to: string): { from: string; to: string } {
  const days = daysBetween(from, to) + 1;
  const end = new Date(Date.parse(`${from}T00:00:00Z`) - DAY_MS);
  const start = new Date(end.getTime() - (days - 1) * DAY_MS);
  return { from: isoDate(start), to: isoDate(end) };
}

export interface PeriodRange {
  label: string;
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
}

/** Turns a named period into dates. `today` is injectable so a test is not clock-bound. */
export function periodRange(
  period: KpiPeriod,
  today: string = isoDate(new Date()),
): PeriodRange {
  const now = new Date(`${today}T00:00:00Z`);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const quarterStart = Math.floor(month / 3) * 3;

  let label: string;
  let from: Date;
  let to: Date;

  switch (period) {
    case "this_month":
      label = "This month";
      from = utcDate(year, month, 1);
      to = now;
      break;
    case "last_month":
      label = "Last month";
      from = utcDate(year, month - 1, 1);
      to = utcDate(year, month, 0);
      break;
    case "this_quarter":
      label = "This quarter";
      from = utcDate(year, quarterStart, 1);
      to = now;
      break;
    case "last_quarter":
      label = "Last quarter";
      from = utcDate(year, quarterStart - 3, 1);
      to = utcDate(year, quarterStart, 0);
      break;
    case "year_to_date":
      label = "Year to date";
      from = utcDate(year, 0, 1);
      to = now;
      break;
  }

  const range = { from: isoDate(from), to: isoDate(to) };
  const previous = previousWindow(range.from, range.to);
  return {
    label,
    from: range.from,
    to: range.to,
    previousFrom: previous.from,
    previousTo: previous.to,
  };
}

/** An explicit date range, with the same-length window before it as its comparison. */
export function customRange(from: string, to: string): PeriodRange {
  const previous = previousWindow(from, to);
  return {
    label: `${from} to ${to}`,
    from,
    to,
    previousFrom: previous.from,
    previousTo: previous.to,
  };
}

export type KpiFormat = "money" | "count" | "percent";

export interface KpiMetric {
  key: string;
  label: string;
  value: string;
  format: KpiFormat;
  /** Change against the same-length window before, or null when there is none. */
  deltaPct: string | null;
  hint: string;
}

export interface SalesKpis {
  period: {
    label: string;
    from: string;
    to: string;
    previousFrom: string;
    previousTo: string;
  };
  metrics: KpiMetric[];
  topProduct: { product: string; revenue: string } | null;
}

const KPI_SQL = `WITH scoped AS (
                    SELECT o.order_id, o.customer_id, o.order_date,
                           oi.quantity, oi.unit_price
                      FROM orders o
                      JOIN order_items oi
                        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
                     WHERE o.org_id = $1 AND o.status <> 'cancelled'
                  ),
                  agg AS (
                    SELECT round(coalesce(sum(quantity * unit_price)
                             FILTER (WHERE order_date BETWEEN $2::date AND $3::date), 0), 2) AS revenue,
                           count(DISTINCT order_id)
                             FILTER (WHERE order_date BETWEEN $2::date AND $3::date)::int AS orders,
                           coalesce(sum(quantity)
                             FILTER (WHERE order_date BETWEEN $2::date AND $3::date), 0)::int AS units,
                           count(DISTINCT customer_id)
                             FILTER (WHERE order_date BETWEEN $2::date AND $3::date)::int AS customers,
                           round(coalesce(sum(quantity * unit_price)
                             FILTER (WHERE order_date BETWEEN $2::date AND $3::date), 0)
                             / nullif(count(DISTINCT order_id)
                               FILTER (WHERE order_date BETWEEN $2::date AND $3::date), 0), 2) AS average_order_value,
                           round(coalesce(sum(quantity * unit_price)
                             FILTER (WHERE order_date BETWEEN $4::date AND $5::date), 0), 2) AS previous_revenue,
                           count(DISTINCT order_id)
                             FILTER (WHERE order_date BETWEEN $4::date AND $5::date)::int AS previous_orders
                      FROM scoped
                  )
                  SELECT revenue::text AS revenue,
                         orders,
                         units,
                         customers,
                         coalesce(average_order_value, 0)::text AS average_order_value,
                         previous_revenue::text AS previous_revenue,
                         previous_orders,
                         CASE WHEN previous_revenue = 0 THEN NULL
                              ELSE round((revenue - previous_revenue) / previous_revenue * 100, 1)::text
                         END AS revenue_delta,
                         CASE WHEN previous_orders = 0 THEN NULL
                              ELSE round((orders - previous_orders)::numeric / previous_orders * 100, 1)::text
                         END AS orders_delta
                    FROM agg`;

const TOP_PRODUCT_SQL = `SELECT p.name AS product,
                                round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue
                           FROM order_items oi
                           JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
                           JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
                          WHERE o.org_id = $1 AND o.status <> 'cancelled'
                            AND o.order_date BETWEEN $2::date AND $3::date
                          GROUP BY p.name
                          ORDER BY sum(oi.quantity * oi.unit_price) DESC, p.name
                          LIMIT 1`;

/** Reads one period and the window before it, in two queries. */
export async function salesKpis(
  db: Queryable,
  orgId: string,
  range: PeriodRange,
): Promise<SalesKpis> {
  const [totals, top] = await Promise.all([
    db.query(KPI_SQL, [
      orgId,
      range.from,
      range.to,
      range.previousFrom,
      range.previousTo,
    ]),
    db.query(TOP_PRODUCT_SQL, [orgId, range.from, range.to]),
  ]);

  const row = totals.rows[0];
  if (row === undefined) throw new Error("The KPI query returned no row");

  const text = (value: unknown): string =>
    typeof value === "string" ? value : String(value ?? "0");
  const count = (value: unknown): string =>
    typeof value === "number" ? String(value) : text(value);

  const metrics: KpiMetric[] = [
    {
      key: "revenue",
      label: "Revenue",
      value: text(row.revenue),
      format: "money",
      deltaPct: row.revenue_delta === null ? null : text(row.revenue_delta),
      hint: `Against ${range.previousFrom} to ${range.previousTo}`,
    },
    {
      key: "orders",
      label: "Orders",
      value: count(row.orders),
      format: "count",
      deltaPct: row.orders_delta === null ? null : text(row.orders_delta),
      hint: "Cancelled orders excluded",
    },
    {
      key: "average_order_value",
      label: "Average order",
      value: text(row.average_order_value),
      format: "money",
      deltaPct: null,
      hint: "Revenue divided by orders",
    },
    {
      key: "units",
      label: "Units sold",
      value: count(row.units),
      format: "count",
      deltaPct: null,
      hint: "Sum of order line quantities",
    },
    {
      key: "customers",
      label: "Customers",
      value: count(row.customers),
      format: "count",
      deltaPct: null,
      hint: "Distinct customers who ordered",
    },
  ];

  const topRow = top.rows[0];
  return {
    period: {
      label: range.label,
      from: range.from,
      to: range.to,
      previousFrom: range.previousFrom,
      previousTo: range.previousTo,
    },
    metrics,
    topProduct:
      topRow === undefined
        ? null
        : { product: text(topRow.product), revenue: text(topRow.revenue) },
  };
}

export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
