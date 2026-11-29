import { env } from "cloudflare:workers";
import { RecoverableError } from "./orders";
import { runSpan } from "./observability";
import { findMemberRole } from "./tenant";
import { readTenantTier } from "./tenant-db";
import { withTenant } from "./tenant-db";
import { Queryable } from "./db";
import type { TenantContext } from "./tenant";
import type { RecordsView } from "./views";

const IMPORT_COLUMNS: RecordsView["columns"] = [
  { key: "importId", label: "Import", format: "text" },
  { key: "status", label: "Status", format: "text" },
  { key: "totalRows", label: "Rows", format: "count" },
  { key: "processedRows", label: "Done", format: "count" },
  { key: "failedRows", label: "Failed", format: "count" },
];

export interface ImportMessage {
  importId: string;
  orgId: string;
  userId: string;
  requestId: string;
  rows: ImportRow[];
}

export interface ImportRow {
  rowNo: number;
  customerEmail: string;
  productName: string;
  quantity: number;
  orderDate: string;
  status: string;
}

const EXPECTED_HEADER = "customer_email,product_name,quantity,order_date,status";
const MAX_CSV_BYTES = 200_000;
const MAX_ROWS = 1000;
const BATCH_SIZE = 50;
const ALLOWED_STATUSES = new Set(["pending", "shipped", "delivered", "cancelled"]);

function parseCsv(csv: string): ImportRow[] {
  const text = csv.trim();
  if (text.length === 0) throw new RecoverableError("CSV is empty.");
  if (text.length > MAX_CSV_BYTES)
    throw new RecoverableError(`CSV is too large (${text.length} bytes; max ${MAX_CSV_BYTES}).`);
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length < 2) throw new RecoverableError("CSV needs a header row and at least one data row.");
  if (lines[0]!.trim() !== EXPECTED_HEADER)
    throw new RecoverableError(
      `Unexpected CSV header. Expected exactly: ${EXPECTED_HEADER}`,
    );
  if (lines.length - 1 > MAX_ROWS)
    throw new RecoverableError(`Too many rows (${lines.length - 1}; max ${MAX_ROWS}).`);

  const rows: ImportRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i]!.split(",").map((c) => c.trim());
    if (cols.length !== 5)
      throw new RecoverableError(`Row ${i} has ${cols.length} columns; expected 5.`);
    const customerEmail = cols[0]!;
    const productName = cols[1]!;
    const quantityRaw = cols[2]!;
    const orderDate = cols[3]!;
    const status = cols[4]!;
    const quantity = Number(quantityRaw);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000)
      throw new RecoverableError(`Row ${i}: quantity must be a positive integer.`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate))
      throw new RecoverableError(`Row ${i}: order_date must be YYYY-MM-DD.`);
    if (!ALLOWED_STATUSES.has(status))
      throw new RecoverableError(`Row ${i}: status must be pending/shipped/delivered/cancelled.`);
    if (!customerEmail || !productName)
      throw new RecoverableError(`Row ${i}: customer_email and product_name are required.`);
    rows.push({
      rowNo: i,
      customerEmail,
      productName,
      quantity,
      orderDate,
      status,
    });
  }
  return rows;
}

export async function enqueueImport(
  caller: TenantContext,
  csv: string,
): Promise<{ importId: string; totalRows: number; batches: number }> {
  const rows = parseCsv(csv);
  const importId = crypto.randomUUID();
  const tier = caller.tier;

  await withTenant(caller, async (db) => {
    await db.query(
      `INSERT INTO imports (org_id, import_id, user_id, status, total_rows)
       VALUES ($1, $2, $3, 'queued', $4)`,
      [caller.orgId, importId, caller.userId, rows.length],
    );
  });

  // Tier is resolved from the control table at consume time, so the message
  // only carries identity, never a database choice.
  const messages: ImportMessage[] = [];
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    messages.push({
      importId,
      orgId: caller.orgId,
      userId: caller.userId,
      requestId: crypto.randomUUID(),
      rows: rows.slice(i, i + BATCH_SIZE),
    });
  }

  for (const message of messages) {
    await runSpan(
      "queue.send",
      { "messaging.system": "cloudflare-queues", "messaging.binding": "ORDER_IMPORTS" },
      () => env.ORDER_IMPORTS.send(message),
    );
  }

  await withTenant(caller, async (db) => {
    await db.query(
      `UPDATE imports SET status = 'processing', updated_at = now()
       WHERE org_id = $1 AND import_id = $2`,
      [caller.orgId, importId],
    );
  });

  return { importId, totalRows: rows.length, batches: messages.length };
}

export async function getImportStatus(
  caller: TenantContext,
  importId?: string,
): Promise<Record<string, unknown>> {
  return withTenant(caller, async (db) => {
    if (importId) {
      const imp = await db.query(
        `SELECT import_id, status, total_rows, processed_rows, failed_rows,
                refusal_reason, created_at, updated_at
           FROM imports
          WHERE org_id = $1 AND import_id = $2 AND user_id = $3`,
        [caller.orgId, importId, caller.userId],
      );
      const row = imp.rows[0];
      if (!row) {
        throw new RecoverableError(`Import ${importId} was not found for this user.`);
      }
      const failed = await db.query(
        `SELECT row_no, error FROM import_rows
          WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
          ORDER BY row_no ASC LIMIT 20`,
        [caller.orgId, importId],
      );
      return {
        importId: row.import_id,
        status: row.status,
        totalRows: row.total_rows,
        processedRows: row.processed_rows,
        failedRows: row.failed_rows,
        refusalReason: row.refusal_reason,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        failedSamples: failed.rows.map((r) => ({
          rowNo: r.row_no,
          error: r.error,
        })),
        view: {
          title: `Import ${String(row.import_id)}`,
          columns: IMPORT_COLUMNS,
          rows: [
            {
              id: String(row.import_id),
              importId: String(row.import_id),
              status: String(row.status),
              totalRows: Number(row.total_rows),
              processedRows: Number(row.processed_rows),
              failedRows: Number(row.failed_rows),
            },
          ],
          note:
            row.refusal_reason === null
              ? `${Number(row.processed_rows)} of ${Number(row.total_rows)} row(s) done.`
              : `Refused: ${String(row.refusal_reason)}`,
        },
      };
    }

    const list = await db.query(
      `SELECT import_id, status, total_rows, processed_rows, failed_rows, created_at
         FROM imports
        WHERE org_id = $1 AND user_id = $2
        ORDER BY created_at DESC LIMIT 20`,
      [caller.orgId, caller.userId],
    );
    const rows = list.rows.map((r) => ({
      id: String(r.import_id),
      importId: String(r.import_id),
      status: String(r.status),
      totalRows: Number(r.total_rows),
      processedRows: Number(r.processed_rows),
      failedRows: Number(r.failed_rows),
    }));
    return {
      imports: list.rows.map((r) => ({
        importId: r.import_id,
        status: r.status,
        totalRows: r.total_rows,
        processedRows: r.processed_rows,
        failedRows: r.failed_rows,
        createdAt: r.created_at,
      })),
      view: {
        title: "Your imports",
        columns: IMPORT_COLUMNS,
        rows,
        note:
          rows.length === 0
            ? "No imports yet. Use bulk_import_orders to start one."
            : `Newest first. ${rows.length} import(s).`,
      },
    };
  });
}

async function processRow(
  db: Queryable,
  orgId: string,
  importId: string,
  row: ImportRow,
): Promise<void> {
  // Resolve customer by email and product by name inside the company.
  const customer = await db.query(
    `SELECT customer_id FROM customers WHERE org_id = $1 AND email = $2`,
    [orgId, row.customerEmail],
  );
  const customerId = customer.rows[0]?.customer_id;
  if (typeof customerId !== "string") {
    throw new RecoverableError(
      `Row ${row.rowNo}: customer ${row.customerEmail} was not found.`,
    );
  }

  const product = await db.query(
    `SELECT product_id, price::text AS price FROM products WHERE org_id = $1 AND name = $2`,
    [orgId, row.productName],
  );
  const productId = product.rows[0]?.product_id;
  const price = product.rows[0]?.price;
  if (typeof productId !== "string" || typeof price !== "string") {
    throw new RecoverableError(
      `Row ${row.rowNo}: product ${row.productName} was not found.`,
    );
  }

  const orderId = `IMP-${importId.replace(/-/g, "").slice(0, 12)}-R${row.rowNo}`;

  await db.query(
    `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
     VALUES ($1, $2, $3, $4::date, $5)
     ON CONFLICT (org_id, order_id) DO NOTHING`,
    [orgId, orderId, customerId, row.orderDate, row.status],
  );

  await db.query(
    `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
     VALUES ($1, $2, 1, $3, $4, $5::numeric)
     ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
    [orgId, orderId, productId, row.quantity, price],
  );

  await db.query(
    `INSERT INTO import_rows (org_id, import_id, row_no, status, order_id)
     VALUES ($1, $2, $3, 'done', $4)
     ON CONFLICT (org_id, import_id, row_no) DO NOTHING`,
    [orgId, importId, row.rowNo, orderId],
  );
}

export async function processImportMessage(message: ImportMessage): Promise<void> {
  const { importId, orgId, userId } = message;
  const tier = await readTenantTier(orgId);

  await withTenant({ orgId, tier }, async (db) => {
    // Does this import exist for this company?
    const imp = await db.query(
      `SELECT user_id, status, total_rows FROM imports WHERE org_id = $1 AND import_id = $2`,
      [orgId, importId],
    );
    const importRow = imp.rows[0];
    if (!importRow) return; // nothing to do; ack
    if (importRow.status === "refused") return;

    // Re-check membership and role at consume time: the user may have been
    // removed or demoted since enqueue.
    const role = await findMemberRole(userId, orgId);
    if (role === null || (role !== "admin" && role !== "member")) {
      await db.query(
        `UPDATE imports
            SET status = 'refused',
                refusal_reason = $3,
                updated_at = now()
          WHERE org_id = $1 AND import_id = $2`,
        [orgId, importId, "The user who started this import is no longer a member with import rights."],
      );
      return;
    }

    await db.query(
      `UPDATE imports SET status = 'processing', updated_at = now()
       WHERE org_id = $1 AND import_id = $2 AND status = 'queued'`,
      [orgId, importId],
    );

    for (const row of message.rows) {
      try {
        await processRow(db, orgId, importId, row);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        const isTransient = !(error instanceof RecoverableError);
        await db.query(
          `INSERT INTO import_rows (org_id, import_id, row_no, status, error)
           VALUES ($1, $2, $3, 'failed', $4)
           ON CONFLICT (org_id, import_id, row_no)
           DO UPDATE SET status = 'failed', error = EXCLUDED.error`,
          [orgId, importId, row.rowNo, msg],
        );
        if (isTransient) throw error;
      }
    }

    await db.query(
      `UPDATE imports
          SET processed_rows = (SELECT count(*)::int FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status = 'done'),
              failed_rows    = (SELECT count(*)::int FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status = 'failed'),
              status = CASE
                WHEN (SELECT count(*)::int FROM import_rows WHERE org_id = $1 AND import_id = $2) >= total_rows
                  THEN 'done'
                ELSE 'processing'
              END,
              updated_at = now()
        WHERE org_id = $1 AND import_id = $2`,
      [orgId, importId],
    );
  });
}

export async function handleImportBatch(
  batch: { messages: Array<{ body: ImportMessage; ack: () => void; retry: () => void }> },
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processImportMessage(message.body);
      message.ack();
    } catch (error) {
      // Transient failure: let the queue retry, then DLQ after max_retries.
      message.retry();
    }
  }
}
