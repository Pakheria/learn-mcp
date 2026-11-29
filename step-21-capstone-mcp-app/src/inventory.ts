import type { Queryable } from "./db";

/**
 * Stockroom Inventory's business data: products, stock levels, suppliers and
 * purchase orders.
 *
 * Every read names its company in the query (so the index does the work) and
 * row-level security checks it again, so a missing filter cannot leak a row.
 * Prices are numeric in Postgres and cross the boundary as decimal strings.
 */

export type Row = Record<string, string | number | boolean | null>;

/** A failure the model can recover from: say what to fix, change nothing. */
export class RecoverableError extends Error {}

/**
 * On-hand quantity is derived, never stored: the movement ledger is the single
 * source of truth, so stock cannot disagree with its own history.
 */
const ON_HAND_JOIN = `JOIN LATERAL (
  SELECT COALESCE(sum(m.quantity_delta), 0)::int AS on_hand
    FROM stock_movements m
   WHERE m.org_id = p.org_id AND m.product_id = p.product_id
) stock ON true`;

const LIST_PRODUCTS_SQL = `SELECT p.product_id AS "productId",
                                  p.sku,
                                  p.name,
                                  p.unit,
                                  s.supplier_id AS "supplierId",
                                  s.name AS supplier,
                                  stock.on_hand AS "onHand",
                                  p.reorder_point AS "reorderPoint",
                                  p.reorder_qty AS "reorderQty",
                                  GREATEST(0, p.reorder_point - stock.on_hand) AS shortfall,
                                  p.unit_cost::text AS "unitCost",
                                  round(stock.on_hand * p.unit_cost, 2)::text AS "stockValue",
                                  (stock.on_hand <= p.reorder_point) AS "lowStock"
                             FROM products p
                             JOIN suppliers s
                               ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
                             ${ON_HAND_JOIN}
                            WHERE p.org_id = $1
                              AND p.active
                              AND (NOT $2::boolean OR stock.on_hand <= p.reorder_point)
                              AND ($3::text IS NULL OR p.supplier_id = $3)
                              AND ($4::text IS NULL
                                   OR p.name ILIKE '%' || $4 || '%'
                                   OR p.sku ILIKE '%' || $4 || '%')
                              AND ($5::text IS NULL OR p.product_id > $5)
                            ORDER BY p.product_id
                            LIMIT $6`;

const LIST_SUPPLIERS_SQL = `SELECT s.supplier_id AS "supplierId",
                                   s.name,
                                   s.email,
                                   s.phone,
                                   s.lead_time_days AS "leadTimeDays",
                                   s.payment_terms AS "paymentTerms",
                                   s.notes,
                                   count(p.product_id)::int AS "productCount"
                              FROM suppliers s
                              LEFT JOIN products p
                                ON p.org_id = s.org_id AND p.supplier_id = s.supplier_id
                             WHERE s.org_id = $1
                             -- The composite primary key covers every column
                             -- selected from s, so no fact is aggregated twice.
                             GROUP BY s.org_id, s.supplier_id
                             ORDER BY s.name
                             LIMIT 50`;

const LIST_PURCHASE_ORDERS_SQL = `SELECT po.po_id AS "purchaseOrderId",
                                         po.status,
                                         po.ordered_at::text AS "orderedAt",
                                         po.expected_at::text AS "expectedAt",
                                         po.received_at::text AS "receivedAt",
                                         s.supplier_id AS "supplierId",
                                         s.name AS supplier,
                                         totals.lines,
                                         totals.units,
                                         totals.total
                                    FROM purchase_orders po
                                    JOIN suppliers s
                                      ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
                                    JOIN LATERAL (
                                      SELECT count(*)::int AS lines,
                                             COALESCE(sum(l.quantity), 0)::int AS units,
                                             COALESCE(round(sum(l.quantity * l.unit_cost), 2), 0)::text AS total
                                        FROM purchase_order_lines l
                                       WHERE l.org_id = po.org_id AND l.po_id = po.po_id
                                    ) totals ON true
                                   WHERE po.org_id = $1
                                     AND ($2::text IS NULL OR po.status = $2)
                                     AND ($3::text IS NULL OR po.supplier_id = $3)
                                     AND ($4::text IS NULL OR po.po_id > $4)
                                   ORDER BY po.po_id
                                   LIMIT $5`;

const GET_PURCHASE_ORDER_SQL = `SELECT po.po_id AS "purchaseOrderId",
                                       po.status,
                                       po.ordered_at::text AS "orderedAt",
                                       po.expected_at::text AS "expectedAt",
                                       po.received_at::text AS "receivedAt",
                                       po.notes,
                                       po.created_by AS "createdBy",
                                       s.supplier_id AS "supplierId",
                                       s.name AS supplier,
                                       s.email AS "supplierEmail",
                                       s.lead_time_days AS "leadTimeDays",
                                       totals.lines,
                                       totals.units,
                                       totals.total
                                  FROM purchase_orders po
                                  JOIN suppliers s
                                    ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
                                  JOIN LATERAL (
                                    SELECT count(*)::int AS lines,
                                           COALESCE(sum(l.quantity), 0)::int AS units,
                                           COALESCE(round(sum(l.quantity * l.unit_cost), 2), 0)::text AS total
                                      FROM purchase_order_lines l
                                     WHERE l.org_id = po.org_id AND l.po_id = po.po_id
                                  ) totals ON true
                                 WHERE po.org_id = $1 AND po.po_id = $2`;

const PURCHASE_ORDER_LINES_SQL = `SELECT l.line_no AS "lineNo",
                                         l.product_id AS "productId",
                                         p.sku,
                                         p.name,
                                         l.quantity,
                                         l.unit_cost::text AS "unitCost",
                                         round(l.quantity * l.unit_cost, 2)::text AS "lineTotal"
                                    FROM purchase_order_lines l
                                    JOIN products p
                                      ON p.org_id = l.org_id AND p.product_id = l.product_id
                                   WHERE l.org_id = $1 AND l.po_id = $2
                                   ORDER BY l.line_no`;

const FIND_SUPPLIER_SQL =
  "SELECT 1 FROM suppliers WHERE org_id = $1 AND supplier_id = $2";

const FIND_PRODUCT_SQL = `SELECT unit_cost::text AS "unitCost"
                            FROM products
                           WHERE org_id = $1 AND product_id = $2 AND active`;

const INSERT_PURCHASE_ORDER_SQL = `INSERT INTO purchase_orders
                                     (org_id, po_id, supplier_id, status, ordered_at,
                                      expected_at, notes, created_by)
                                   VALUES ($1, $2, $3, 'submitted', $4, $5, $6, $7)`;

const INSERT_PURCHASE_ORDER_LINE_SQL = `INSERT INTO purchase_order_lines
                                          (org_id, po_id, line_no, product_id, quantity, unit_cost)
                                        VALUES ($1, $2, $3, $4, $5, $6)`;

const INSERT_MOVEMENT_SQL = `INSERT INTO stock_movements
                               (org_id, product_id, quantity_delta, reason, reference, note, created_by)
                             VALUES ($1, $2, $3, $4, $5, $6, $7)
                             RETURNING movement_id AS "movementId"`;

const ON_HAND_SQL = `SELECT COALESCE(sum(quantity_delta), 0)::int AS "onHand"
                       FROM stock_movements
                      WHERE org_id = $1 AND product_id = $2`;

const PRODUCT_OF_SUPPLIER_SQL = `SELECT 1
                                   FROM products
                                  WHERE org_id = $1
                                    AND product_id = $2
                                    AND supplier_id = $3
                                    AND active`;

const LOCK_PURCHASE_ORDER_SQL = `SELECT status
                                   FROM purchase_orders
                                  WHERE org_id = $1 AND po_id = $2
                                  FOR UPDATE`;

const RECEIVE_LINE_SQL = `SELECT product_id AS "productId", quantity
                            FROM purchase_order_lines
                           WHERE org_id = $1 AND po_id = $2
                           ORDER BY line_no`;

const SET_PURCHASE_ORDER_STATUS_SQL = `UPDATE purchase_orders
                                          SET status = $3,
                                              received_at = CASE WHEN $3 = 'received' THEN now() ELSE received_at END,
                                              updated_at = now()
                                        WHERE org_id = $1 AND po_id = $2`;

/** Every read above, for the "no query without a company" check. */
export const INVENTORY_READ_SQL: readonly string[] = [
  LIST_PRODUCTS_SQL,
  LIST_SUPPLIERS_SQL,
  LIST_PURCHASE_ORDERS_SQL,
  GET_PURCHASE_ORDER_SQL,
  PURCHASE_ORDER_LINES_SQL,
  FIND_SUPPLIER_SQL,
  FIND_PRODUCT_SQL,
  PRODUCT_OF_SUPPLIER_SQL,
  ON_HAND_SQL,
  LOCK_PURCHASE_ORDER_SQL,
  RECEIVE_LINE_SQL,
];

export interface ProductPage {
  products: Row[];
  nextCursor: string | null;
}

export interface ProductFilters {
  lowStockOnly: boolean;
  supplierId?: string | undefined;
  search?: string | undefined;
  cursor?: string | undefined;
  limit: number;
}

export async function listProducts(
  db: Queryable,
  orgId: string,
  filters: ProductFilters,
): Promise<ProductPage> {
  // One extra row tells us whether another page exists without a count.
  const { rows } = await db.query(LIST_PRODUCTS_SQL, [
    orgId,
    filters.lowStockOnly,
    filters.supplierId ?? null,
    filters.search ?? null,
    filters.cursor ?? null,
    filters.limit + 1,
  ]);
  const page = rows.slice(0, filters.limit) as Row[];
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > filters.limit && last !== undefined
      ? String(last["productId"])
      : null;
  return { products: page, nextCursor };
}

export interface SupplierRow {
  supplierId: string;
  name: string;
  email: string | null;
  phone: string | null;
  leadTimeDays: number;
  paymentTerms: string;
  notes: string | null;
  productCount: number;
}

export async function listSuppliers(
  db: Queryable,
  orgId: string,
): Promise<SupplierRow[]> {
  const { rows } = await db.query(LIST_SUPPLIERS_SQL, [orgId]);
  return rows as unknown as SupplierRow[];
}

export async function listPurchaseOrders(
  db: Queryable,
  orgId: string,
  filters: {
    status?: string | undefined;
    supplierId?: string | undefined;
    cursor?: string | undefined;
    limit: number;
  },
): Promise<{ orders: Row[]; nextCursor: string | null }> {
  const { rows } = await db.query(LIST_PURCHASE_ORDERS_SQL, [
    orgId,
    filters.status ?? null,
    filters.supplierId ?? null,
    filters.cursor ?? null,
    filters.limit + 1,
  ]);
  const page = rows.slice(0, filters.limit) as Row[];
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > filters.limit && last !== undefined
      ? String(last["purchaseOrderId"])
      : null;
  return { orders: page, nextCursor };
}

export interface PurchaseOrder {
  purchaseOrderId: string;
  status: string;
  orderedAt: string;
  expectedAt: string | null;
  receivedAt: string | null;
  notes: string | null;
  createdBy: string;
  supplierId: string;
  supplier: string;
  supplierEmail: string | null;
  leadTimeDays: number;
  lines: number;
  units: number;
  total: string;
  items: Row[];
}

/** One order with its lines, or a recoverable "not found" for the caller. */
export async function getPurchaseOrder(
  db: Queryable,
  orgId: string,
  purchaseOrderId: string,
): Promise<PurchaseOrder> {
  const header = await db.query(GET_PURCHASE_ORDER_SQL, [
    orgId,
    purchaseOrderId,
  ]);
  const row = header.rows[0];
  if (row === undefined) {
    throw new RecoverableError(
      `Purchase order ${purchaseOrderId} was not found in your company. Check the id with list_purchase_orders, then try again.`,
    );
  }
  const lines = await db.query(PURCHASE_ORDER_LINES_SQL, [
    orgId,
    purchaseOrderId,
  ]);
  return {
    purchaseOrderId: String(row["purchaseOrderId"]),
    status: String(row.status),
    orderedAt: String(row["orderedAt"]),
    expectedAt: row["expectedAt"] === null ? null : String(row["expectedAt"]),
    receivedAt: row["receivedAt"] === null ? null : String(row["receivedAt"]),
    notes: row.notes === null ? null : String(row.notes),
    createdBy: String(row["createdBy"]),
    supplierId: String(row["supplierId"]),
    supplier: String(row.supplier),
    supplierEmail:
      row["supplierEmail"] === null ? null : String(row["supplierEmail"]),
    leadTimeDays: Number(row["leadTimeDays"]),
    lines: Number(row.lines),
    units: Number(row.units),
    total: String(row.total),
    items: lines.rows as Row[],
  };
}

export interface NewPurchaseOrder {
  supplierId: string;
  expectedAt?: string | undefined;
  notes?: string | undefined;
  items: Array<{ productId: string; quantity: number }>;
  createdBy: string;
}

export function newPurchaseOrderId(orderedAt: string): string {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
  return `PO-${orderedAt.replaceAll("-", "")}-${suffix}`;
}

/**
 * Inserts one purchase order and its lines in the caller's transaction. The
 * unit cost is read from the catalog inside the same transaction, so a line
 * records the cost at the time of order rather than one the model supplied.
 *
 * A supplier or product the caller cannot see (missing, or another company's)
 * produces the same error, so the error never reveals that a row exists.
 */
export async function createPurchaseOrder(
  db: Queryable,
  orgId: string,
  order: NewPurchaseOrder,
): Promise<PurchaseOrder> {
  const supplier = await db.query(FIND_SUPPLIER_SQL, [
    orgId,
    order.supplierId,
  ]);
  if (supplier.rows.length === 0) {
    throw new RecoverableError(
      `Supplier ${order.supplierId} was not found in your company. Check the id with list_suppliers, then try again.`,
    );
  }

  const orderedAt = new Date().toISOString().slice(0, 10);
  const purchaseOrderId = newPurchaseOrderId(orderedAt);
  await db.query(INSERT_PURCHASE_ORDER_SQL, [
    orgId,
    purchaseOrderId,
    order.supplierId,
    orderedAt,
    order.expectedAt ?? null,
    order.notes ?? null,
    order.createdBy,
  ]);

  for (const [index, item] of order.items.entries()) {
    const product = await db.query(FIND_PRODUCT_SQL, [orgId, item.productId]);
    const unitCost = product.rows[0]?.["unitCost"];
    if (typeof unitCost !== "string") {
      throw new RecoverableError(
        `Product ${item.productId} was not found in your company. Check the id with list_products, then try again.`,
      );
    }
    await db.query(INSERT_PURCHASE_ORDER_LINE_SQL, [
      orgId,
      purchaseOrderId,
      index + 1,
      item.productId,
      item.quantity,
      unitCost,
    ]);
  }

  return getPurchaseOrder(db, orgId, purchaseOrderId);
}

/**
 * Records one movement so a submitted order lands in stock. The status check
 * and the movement inserts are in one transaction, so a retried call cannot
 * receive the same order twice.
 */
export async function receivePurchaseOrder(
  db: Queryable,
  orgId: string,
  purchaseOrderId: string,
  userId: string,
): Promise<{ purchaseOrderId: string; status: string; received: number; items: Row[] }> {
  const locked = await db.query(LOCK_PURCHASE_ORDER_SQL, [
    orgId,
    purchaseOrderId,
  ]);
  const status = locked.rows[0]?.status;
  if (status === undefined) {
    throw new RecoverableError(
      `Purchase order ${purchaseOrderId} was not found in your company. Check the id with list_purchase_orders, then try again.`,
    );
  }
  if (status !== "submitted") {
    throw new RecoverableError(
      `Purchase order ${purchaseOrderId} is ${String(status)}; only a submitted order can be received. Nothing was changed.`,
    );
  }

  const lines = await db.query(RECEIVE_LINE_SQL, [orgId, purchaseOrderId]);
  if (lines.rows.length === 0) {
    throw new RecoverableError(
      `Purchase order ${purchaseOrderId} has no lines to receive. Nothing was changed.`,
    );
  }
  for (const line of lines.rows) {
    await db.query(INSERT_MOVEMENT_SQL, [
      orgId,
      line["productId"],
      line.quantity,
      "received",
      purchaseOrderId,
      `Received on purchase order ${purchaseOrderId}`,
      userId,
    ]);
  }
  await db.query(SET_PURCHASE_ORDER_STATUS_SQL, [
    orgId,
    purchaseOrderId,
    "received",
  ]);
  return {
    purchaseOrderId,
    status: "received",
    received: lines.rows.length,
    items: lines.rows as Row[],
  };
}

/** Closes a draft or submitted order before any stock arrives. */
export async function cancelPurchaseOrder(
  db: Queryable,
  orgId: string,
  purchaseOrderId: string,
): Promise<{ purchaseOrderId: string; status: string }> {
  const locked = await db.query(LOCK_PURCHASE_ORDER_SQL, [
    orgId,
    purchaseOrderId,
  ]);
  const status = locked.rows[0]?.status;
  if (status === undefined) {
    throw new RecoverableError(
      `Purchase order ${purchaseOrderId} was not found in your company. Check the id with list_purchase_orders, then try again.`,
    );
  }
  if (status !== "draft" && status !== "submitted") {
    throw new RecoverableError(
      `Purchase order ${purchaseOrderId} is ${String(status)}; only a draft or submitted order can be cancelled. Nothing was changed.`,
    );
  }
  await db.query(SET_PURCHASE_ORDER_STATUS_SQL, [
    orgId,
    purchaseOrderId,
    "cancelled",
  ]);
  return { purchaseOrderId, status: "cancelled" };
}

export interface StockAdjustment {
  productId: string;
  quantityDelta: number;
  reason: "adjustment" | "count";
  note?: string | undefined;
}

/** True when the product exists in this company and belongs to that supplier. */
export async function productBelongsToSupplier(
  db: Queryable,
  orgId: string,
  productId: string,
  supplierId: string,
): Promise<boolean> {
  const { rows } = await db.query(PRODUCT_OF_SUPPLIER_SQL, [
    orgId,
    productId,
    supplierId,
  ]);
  return rows.length > 0;
}

/** A manager's correction, written to the ledger and reflected in on-hand. */
export async function adjustStock(
  db: Queryable,
  orgId: string,
  adjustment: StockAdjustment,
  userId: string,
): Promise<{ movementId: number; productId: string; onHand: number }> {
  const product = await db.query(FIND_PRODUCT_SQL, [
    orgId,
    adjustment.productId,
  ]);
  if (product.rows.length === 0) {
    throw new RecoverableError(
      `Product ${adjustment.productId} was not found in your company. Check the id with list_products, then try again.`,
    );
  }
  const inserted = await db.query(INSERT_MOVEMENT_SQL, [
    orgId,
    adjustment.productId,
    adjustment.quantityDelta,
    adjustment.reason,
    null,
    adjustment.note ?? null,
    userId,
  ]);
  const onHand = await db.query(ON_HAND_SQL, [orgId, adjustment.productId]);
  return {
    movementId: Number(inserted.rows[0]?.["movementId"]),
    productId: adjustment.productId,
    onHand: Number(onHand.rows[0]?.["onHand"]),
  };
}
