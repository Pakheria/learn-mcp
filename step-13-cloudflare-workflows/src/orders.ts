import type { Queryable } from "./db";

/**
 * The production data tools: a paged order list, a summary, and a write that
 * inserts an order and its lines atomically. Every read names its company in
 * the query (so the index does the work) and every write is additionally
 * checked by row-level security (so a missing filter cannot leak).
 */

type Row = Record<string, string | number | null>;

const LIST_ORDERS_SQL = `SELECT o.order_id,
                                o.order_date::text AS order_date,
                                o.status,
                                cu.name AS customer,
                                totals.lines,
                                totals.total
                           FROM orders o
                           JOIN customers cu
                             ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
                           JOIN LATERAL (
                             SELECT count(*)::int AS lines,
                                    round(sum(oi.quantity * oi.unit_price), 2)::text AS total
                               FROM order_items oi
                              WHERE oi.org_id = o.org_id AND oi.order_id = o.order_id
                           ) totals ON true
                          WHERE o.org_id = $1
                            AND ($2::date IS NULL OR o.order_date >= $2::date)
                            AND ($3::date IS NULL OR o.order_date <= $3::date)
                            AND ($4::text IS NULL OR o.customer_id = $4)
                            AND ($5::text IS NULL OR EXISTS (
                                  SELECT 1 FROM order_items f
                                   WHERE f.org_id = o.org_id
                                     AND f.order_id = o.order_id
                                     AND f.product_id = $5
                                ))
                            AND ($6::date IS NULL
                                 OR (o.order_date, o.order_id) < ($6::date, $7::text))
                          ORDER BY o.order_date DESC, o.order_id DESC
                          LIMIT $8`;

const SUMMARY_SQL: Record<SummaryGroupBy, string> = {
  month: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                 round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue,
                 count(DISTINCT o.order_id)::int AS orders,
                 sum(oi.quantity)::int AS units
            FROM orders o
            JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
           WHERE o.org_id = $1 AND o.status <> 'cancelled'
             AND ($2::date IS NULL OR o.order_date >= $2::date)
             AND ($3::date IS NULL OR o.order_date <= $3::date)
           GROUP BY 1
           ORDER BY 1 DESC
           LIMIT 24`,
  product: `SELECT p.name AS product,
                   c.name AS category,
                   round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue,
                   sum(oi.quantity)::int AS units,
                   count(DISTINCT o.order_id)::int AS orders
              FROM order_items oi
              JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
              JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
              JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
             WHERE o.org_id = $1 AND o.status <> 'cancelled'
               AND ($2::date IS NULL OR o.order_date >= $2::date)
               AND ($3::date IS NULL OR o.order_date <= $3::date)
             GROUP BY p.name, c.name
             ORDER BY sum(oi.quantity * oi.unit_price) DESC, p.name
             LIMIT 25`,
  customer: `SELECT cu.name AS customer,
                    cu.city AS city,
                    round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue,
                    count(DISTINCT o.order_id)::int AS orders,
                    sum(oi.quantity)::int AS units
               FROM orders o
               JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
               JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
              WHERE o.org_id = $1 AND o.status <> 'cancelled'
                AND ($2::date IS NULL OR o.order_date >= $2::date)
                AND ($3::date IS NULL OR o.order_date <= $3::date)
              GROUP BY cu.name, cu.city
              ORDER BY sum(oi.quantity * oi.unit_price) DESC, cu.name
              LIMIT 25`,
};

const FIND_CUSTOMER_SQL =
  "SELECT 1 FROM customers WHERE org_id = $1 AND customer_id = $2";

const FIND_PRODUCT_SQL =
  "SELECT price::text AS price FROM products WHERE org_id = $1 AND product_id = $2";

const INSERT_ORDER_SQL = `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
                          VALUES ($1, $2, $3, $4, $5)
                          RETURNING order_id`;

const INSERT_LINE_SQL = `INSERT INTO order_items
                           (org_id, order_id, line_no, product_id, quantity, unit_price)
                         VALUES ($1, $2, $3, $4, $5, $6)`;

const ORDER_TOTAL_SQL = `SELECT round(sum(quantity * unit_price), 2)::text AS total
                           FROM order_items
                          WHERE org_id = $1 AND order_id = $2`;

const FORM_CUSTOMERS_SQL = `SELECT customer_id AS "customerId", name, city
                               FROM customers
                              WHERE org_id = $1
                              ORDER BY name
                              LIMIT 50`;

const FORM_PRODUCTS_SQL = `SELECT p.product_id AS "productId",
                                  p.name,
                                  p.price::text AS price,
                                  c.name AS category
                             FROM products p
                             JOIN categories c
                               ON c.org_id = p.org_id AND c.category_id = p.category_id
                            WHERE p.org_id = $1
                            ORDER BY p.name
                            LIMIT 50`;

export const SUMMARY_GROUPS = ["month", "product", "customer"] as const;
export type SummaryGroupBy = (typeof SUMMARY_GROUPS)[number];

export const ORDER_STATUSES = [
  "pending",
  "shipped",
  "delivered",
  "cancelled",
] as const;

/** Every read above, for the data matrix's "no query without a company" check. */
export const ORDER_READ_SQL: readonly string[] = [
  LIST_ORDERS_SQL,
  ...Object.values(SUMMARY_SQL),
  FORM_CUSTOMERS_SQL,
  FORM_PRODUCTS_SQL,
];

export interface ListOrdersFilters {
  from?: string | undefined;
  to?: string | undefined;
  customerId?: string | undefined;
  productId?: string | undefined;
  cursor?: string | undefined;
  limit: number;
}

interface Cursor {
  date: string;
  orderId: string;
}

/** The cursor is opaque to the model: it carries the last row's sort key. */
function decodeCursor(cursor: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new RecoverableError(
      "The cursor is not valid. Omit it to start from the newest order.",
    );
  }
  const value = parsed as Partial<Cursor>;
  if (
    typeof value?.date !== "string" ||
    typeof value.orderId !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.date)
  ) {
    throw new RecoverableError(
      "The cursor is not valid. Omit it to start from the newest order.",
    );
  }
  return { date: value.date, orderId: value.orderId };
}

function encodeCursor(row: Row): string {
  return Buffer.from(
    JSON.stringify({ date: row.order_date, orderId: row.order_id }),
    "utf8",
  ).toString("base64url");
}

/** A failure the model can recover from: say what to fix, change nothing. */
export class RecoverableError extends Error {}

export interface OrderPage {
  orders: Row[];
  nextCursor: string | null;
}

export async function listOrders(
  db: Queryable,
  orgId: string,
  filters: ListOrdersFilters,
): Promise<OrderPage> {
  const cursor =
    filters.cursor === undefined ? undefined : decodeCursor(filters.cursor);
  // One extra row tells us whether another page exists without counting.
  const { rows } = await db.query(LIST_ORDERS_SQL, [
    orgId,
    filters.from ?? null,
    filters.to ?? null,
    filters.customerId ?? null,
    filters.productId ?? null,
    cursor?.date ?? null,
    cursor?.orderId ?? null,
    filters.limit + 1,
  ]);

  const page = rows.slice(0, filters.limit) as Row[];
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > filters.limit && last !== undefined
      ? encodeCursor(last)
      : null;
  return { orders: page, nextCursor };
}

export async function salesSummary(
  db: Queryable,
  orgId: string,
  options: { groupBy: SummaryGroupBy; from?: string | undefined; to?: string | undefined },
): Promise<Row[]> {
  const { rows } = await db.query(SUMMARY_SQL[options.groupBy], [
    orgId,
    options.from ?? null,
    options.to ?? null,
  ]);
  return rows as Row[];
}

export interface FormCustomer {
  customerId: string;
  name: string;
  city: string;
}

export interface FormProduct {
  productId: string;
  name: string;
  price: string;
  category: string;
}

export interface OrderFormOptions {
  today: string;
  customers: FormCustomer[];
  products: FormProduct[];
}

/**
 * The picklist the order-entry widget shows. Names only: the form sends ids
 * back to create_order, which re-reads the price inside the caller's company,
 * so a stale form can never set a price.
 */
export async function orderFormOptions(
  db: Queryable,
  orgId: string,
): Promise<OrderFormOptions> {
  const [customers, products] = await Promise.all([
    db.query(FORM_CUSTOMERS_SQL, [orgId]),
    db.query(FORM_PRODUCTS_SQL, [orgId]),
  ]);
  return {
    today: new Date().toISOString().slice(0, 10),
    customers: customers.rows as unknown as FormCustomer[],
    products: products.rows as unknown as FormProduct[],
  };
}

export interface NewOrder {
  customerId: string;
  orderDate: string;
  status: (typeof ORDER_STATUSES)[number];
  items: Array<{ productId: string; quantity: number }>;
}

export interface CreatedOrder {
  orderId: string;
  orderDate: string;
  status: string;
  customerId: string;
  total: string;
  lines: Array<{ productId: string; quantity: number; unitPrice: string }>;
}

export function newOrderId(orderDate: string): string {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
  return `ORD-${orderDate.replaceAll("-", "")}-${suffix}`;
}

/**
 * Inserts one order and its lines in the caller's transaction. The unit price
 * is read from the catalog inside the same transaction, so the line records
 * the price at the time of sale rather than one the model supplied.
 *
 * A customer or product the caller cannot see (missing, or another company's)
 * produces the same error, so the error never reveals that a row exists.
 */
export async function createOrder(
  db: Queryable,
  orgId: string,
  order: NewOrder,
): Promise<CreatedOrder> {
  const customer = await db.query(FIND_CUSTOMER_SQL, [
    orgId,
    order.customerId,
  ]);
  if (customer.rows.length === 0) {
    throw new RecoverableError(
      `Customer ${order.customerId} was not found. Check the id with list_orders or answer_business_question, then try again.`,
    );
  }

  const orderId = newOrderId(order.orderDate);
  await db.query(INSERT_ORDER_SQL, [
    orgId,
    orderId,
    order.customerId,
    order.orderDate,
    order.status,
  ]);

  const lines: CreatedOrder["lines"] = [];
  for (const [index, item] of order.items.entries()) {
    const product = await db.query(FIND_PRODUCT_SQL, [orgId, item.productId]);
    const price = product.rows[0]?.price;
    if (typeof price !== "string") {
      throw new RecoverableError(
        `Product ${item.productId} was not found. Check the id with answer_business_question (product_price_list), then try again.`,
      );
    }
    await db.query(INSERT_LINE_SQL, [
      orgId,
      orderId,
      index + 1,
      item.productId,
      item.quantity,
      price,
    ]);
    lines.push({ productId: item.productId, quantity: item.quantity, unitPrice: price });
  }

  const totalResult = await db.query(ORDER_TOTAL_SQL, [orgId, orderId]);
  const total = totalResult.rows[0]?.total;
  if (typeof total !== "string") {
    throw new Error(`Order ${orderId} was inserted without readable lines`);
  }

  return {
    orderId,
    orderDate: order.orderDate,
    status: order.status,
    customerId: order.customerId,
    total,
    lines,
  };
}
