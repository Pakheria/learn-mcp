import type { Queryable } from "./db";

/**
 * The inventory scorecard: what the stockroom is worth, what is below its
 * reorder point, what is already on order, and what arrived in the period.
 *
 * Every figure is an aggregate over the caller's own rows. The tool returns
 * decimal strings and counts, and the widget only formats them, so the model
 * never does money arithmetic.
 */

export const KPI_PERIODS = ["this_month", "last_month", "this_quarter"] as const;
export type KpiPeriod = (typeof KPI_PERIODS)[number];

export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const DAY_MS = 24 * 60 * 60 * 1000;

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export interface PeriodRange {
  label: string;
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
}

/** The same-length window immediately before `from`, for the change figure. */
function previousWindow(from: string, to: string): { from: string; to: string } {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  const length = Math.round((end.getTime() - start.getTime()) / DAY_MS) + 1;
  return {
    from: iso(addDays(start, -length)),
    to: iso(addDays(start, -1)),
  };
}

export function periodRange(period: KpiPeriod, now = new Date()): PeriodRange {
  const today = new Date(`${iso(now)}T00:00:00Z`);
  let from: Date;
  let to: Date;
  let label: string;

  if (period === "last_month") {
    const firstOfThisMonth = new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1),
    );
    from = new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1),
    );
    to = addDays(firstOfThisMonth, -1);
    label = "Last month";
  } else if (period === "this_quarter") {
    const quarterStartMonth = Math.floor(today.getUTCMonth() / 3) * 3;
    from = new Date(Date.UTC(today.getUTCFullYear(), quarterStartMonth, 1));
    to = today;
    label = "This quarter to date";
  } else {
    from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    to = today;
    label = "This month to date";
  }

  const previous = previousWindow(iso(from), iso(to));
  return {
    label,
    from: iso(from),
    to: iso(to),
    previousFrom: previous.from,
    previousTo: previous.to,
  };
}

const KPI_SQL = `SELECT
  (SELECT COALESCE(sum(round(p.unit_cost * now_stock.on_hand, 2)), 0)::text
     FROM products p
     JOIN LATERAL (
       SELECT COALESCE(sum(m.quantity_delta), 0)::int AS on_hand
         FROM stock_movements m
        WHERE m.org_id = p.org_id AND m.product_id = p.product_id
     ) now_stock ON true
    WHERE p.org_id = $1 AND p.active) AS stock_value,
  (SELECT COALESCE(sum(round(p.unit_cost * before_stock.on_hand, 2)), 0)::text
     FROM products p
     JOIN LATERAL (
       SELECT COALESCE(sum(m.quantity_delta), 0)::int AS on_hand
         FROM stock_movements m
        WHERE m.org_id = p.org_id AND m.product_id = p.product_id
          AND m.moved_at < $2::date
     ) before_stock ON true
    WHERE p.org_id = $1 AND p.active) AS stock_value_before,
  (SELECT count(*)::int FROM products p
    WHERE p.org_id = $1 AND p.active) AS skus,
  (SELECT count(*)::int FROM products p
     JOIN LATERAL (
       SELECT COALESCE(sum(m.quantity_delta), 0)::int AS on_hand
         FROM stock_movements m
        WHERE m.org_id = p.org_id AND m.product_id = p.product_id
     ) stock ON true
    WHERE p.org_id = $1 AND p.active AND stock.on_hand <= p.reorder_point) AS low_stock,
  (SELECT count(*)::int FROM purchase_orders po
    WHERE po.org_id = $1 AND po.status IN ('draft', 'submitted')) AS open_orders,
  (SELECT COALESCE(sum(round(l.quantity * l.unit_cost, 2)), 0)::text
     FROM purchase_order_lines l
     JOIN purchase_orders po ON po.org_id = l.org_id AND po.po_id = l.po_id
    WHERE l.org_id = $1 AND po.status IN ('draft', 'submitted')) AS open_order_value,
  (SELECT COALESCE(sum(m.quantity_delta), 0)::int
     FROM stock_movements m
    WHERE m.org_id = $1 AND m.reason = 'received'
      AND m.moved_at >= $3::date AND m.moved_at < ($4::date + 1)) AS received_units,
  (SELECT COALESCE(sum(m.quantity_delta), 0)::int
     FROM stock_movements m
    WHERE m.org_id = $1 AND m.reason = 'received'
      AND m.moved_at >= $5::date AND m.moved_at < ($6::date + 1)) AS received_units_before,
  (SELECT COALESCE(sum(round(m.quantity_delta * p.unit_cost, 2)), 0)::text
     FROM stock_movements m
     JOIN products p ON p.org_id = m.org_id AND p.product_id = m.product_id
    WHERE m.org_id = $1 AND m.reason = 'received'
      AND m.moved_at >= $3::date AND m.moved_at < ($4::date + 1)) AS received_value,
  (SELECT COALESCE(sum(round(m.quantity_delta * p.unit_cost, 2)), 0)::text
     FROM stock_movements m
     JOIN products p ON p.org_id = m.org_id AND p.product_id = m.product_id
    WHERE m.org_id = $1 AND m.reason = 'received'
      AND m.moved_at >= $5::date AND m.moved_at < ($6::date + 1)) AS received_value_before,
  (SELECT count(*)::int FROM stock_movements m
    WHERE m.org_id = $1 AND m.reason IN ('adjustment', 'count')
      AND m.moved_at >= $3::date AND m.moved_at < ($4::date + 1)) AS adjustments`;

const LOW_STOCK_SQL = `SELECT p.product_id AS "productId",
                              p.name,
                              s.name AS supplier,
                              stock.on_hand AS "onHand",
                              p.reorder_point AS "reorderPoint",
                              GREATEST(0, p.reorder_point - stock.on_hand) AS shortfall
                         FROM products p
                         JOIN suppliers s
                           ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
                         JOIN LATERAL (
                           SELECT COALESCE(sum(m.quantity_delta), 0)::int AS on_hand
                             FROM stock_movements m
                            WHERE m.org_id = p.org_id AND m.product_id = p.product_id
                         ) stock ON true
                        WHERE p.org_id = $1 AND p.active
                          AND stock.on_hand <= p.reorder_point
                        ORDER BY shortfall DESC, p.name
                        LIMIT 3`;

type Format = "money" | "count" | "percent";

export interface Metric {
  key: string;
  label: string;
  value: string;
  format: Format;
  deltaPct: string | null;
  hint: string;
}

export interface InventoryKpis {
  period: PeriodRange;
  metrics: Metric[];
  topLowStock: Row[];
}

type Row = Record<string, string | number | null>;

/** A percentage change as a decimal string, or null when it is not defined. */
function delta(current: number, previous: number): string | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) {
    return null;
  }
  return (((current - previous) / previous) * 100).toFixed(1);
}

export async function inventoryKpis(
  db: Queryable,
  orgId: string,
  range: PeriodRange,
): Promise<InventoryKpis> {
  const { rows } = await db.query(KPI_SQL, [
    orgId,
    range.from,
    range.from,
    range.to,
    range.previousFrom,
    range.previousTo,
  ]);
  const row = rows[0];
  if (row === undefined) throw new Error("The inventory KPI query returned no row");

  const stockValue = Number(row["stock_value"]);
  const stockValueBefore = Number(row["stock_value_before"]);
  const receivedUnits = Number(row["received_units"]);
  const receivedUnitsBefore = Number(row["received_units_before"]);
  const receivedValue = Number(row["received_value"]);
  const receivedValueBefore = Number(row["received_value_before"]);

  const metrics: Metric[] = [
    {
      key: "stock_value",
      label: "Stock value",
      value: String(row["stock_value"]),
      format: "money",
      deltaPct: delta(stockValue, stockValueBefore),
      hint: "At cost, across active products",
    },
    {
      key: "skus",
      label: "Active SKUs",
      value: String(row["skus"]),
      format: "count",
      deltaPct: null,
      hint: "Products the stockroom tracks",
    },
    {
      key: "low_stock",
      label: "Below reorder point",
      value: String(row["low_stock"]),
      format: "count",
      deltaPct: null,
      hint: "Needs a purchase order",
    },
    {
      key: "open_orders",
      label: "Open orders",
      value: String(row["open_orders"]),
      format: "count",
      deltaPct: null,
      hint: `${String(row["open_order_value"])} on order`,
    },
    {
      key: "received_units",
      label: "Units received",
      value: String(row["received_units"]),
      format: "count",
      deltaPct: delta(receivedUnits, receivedUnitsBefore),
      hint: `${range.from} to ${range.to}`,
    },
    {
      key: "received_value",
      label: "Received value",
      value: String(row["received_value"]),
      format: "money",
      deltaPct: delta(receivedValue, receivedValueBefore),
      hint: "At catalog cost",
    },
  ];

  const low = await db.query(LOW_STOCK_SQL, [orgId]);
  return {
    period: range,
    metrics,
    topLowStock: low.rows as Row[],
  };
}
