import pg from "pg";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import { resolveTenant } from "../src/tenant";
import { withTenant } from "../src/tenant-db";
import { processImportMessage, type ImportMessage } from "../src/imports";
import { signUp } from "./oauth";

const { Client } = pg;

async function organizationOf(userId: string): Promise<string> {
  const row = await env.DB.prepare(
    "SELECT organization_id FROM member WHERE user_id = ? LIMIT 1",
  )
    .bind(userId)
    .first<{ organization_id: string }>();
  if (row === null) throw new Error(`no membership for ${userId}`);
  return row.organization_id;
}

async function seedOrg(orgId: string): Promise<void> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', $1, true)", [
      `${env.STEP_SCHEMA}, public`,
    ]);
    for (const q of copyOrgQueries(orgId)) {
      await client.query(q.text, q.params);
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

describe("step 12: queues", () => {
  it("does not double-insert on a duplicate message", async () => {
    const user = await signUp("Queue Dup");
    const orgId = await organizationOf(user.userId);
    await seedOrg(orgId);
    const resolved = await resolveTenant(user.userId, orgId);
    const caller = resolved.ctx!;

    const importId = crypto.randomUUID();
    await withTenant(caller, (db) =>
      db.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows)
         VALUES ($1, $2, $3, 'queued', 1)`,
        [orgId, importId, user.userId],
      ),
    );

    const cust = await withTenant(caller, (db) =>
      db.query("SELECT email FROM customers WHERE org_id = $1 LIMIT 1", [orgId]),
    );
    const prod = await withTenant(caller, (db) =>
      db.query("SELECT name FROM products WHERE org_id = $1 LIMIT 1", [orgId]),
    );

    const message: ImportMessage = {
      importId,
      orgId,
      userId: user.userId,
      requestId: crypto.randomUUID(),
      rows: [
        {
          rowNo: 1,
          customerEmail: cust.rows[0]!.email as string,
          productName: prod.rows[0]!.name as string,
          quantity: 2,
          orderDate: "2025-05-01",
          status: "pending",
        },
      ],
    };

    await processImportMessage(message);
    await processImportMessage(message);

    const imp = await withTenant(caller, (db) =>
      db.query(
        "SELECT processed_rows, failed_rows, status FROM imports WHERE org_id = $1 AND import_id = $2",
        [orgId, importId],
      ),
    );
    expect(imp.rows[0]!.processed_rows).toBe(1);
    expect(imp.rows[0]!.failed_rows).toBe(0);
    expect(imp.rows[0]!.status).toBe("done");

    const orders = await withTenant(caller, (db) =>
      db.query(
        "SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id LIKE 'IMP-%'",
        [orgId],
      ),
    );
    expect(orders.rows[0]!.n).toBe(1);
  });

  it("refuses remaining batches when the member is removed mid-import", async () => {
    const user = await signUp("Queue Removed");
    const orgId = await organizationOf(user.userId);
    await seedOrg(orgId);
    const resolved = await resolveTenant(user.userId, orgId);
    const caller = resolved.ctx!;

    const importId = crypto.randomUUID();
    await withTenant(caller, (db) =>
      db.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows)
         VALUES ($1, $2, $3, 'queued', 1)`,
        [orgId, importId, user.userId],
      ),
    );

    await env.DB.prepare(
      "DELETE FROM member WHERE user_id = ? AND organization_id = ?",
    )
      .bind(user.userId, orgId)
      .run();

    const cust = await withTenant(caller, (db) =>
      db.query("SELECT email FROM customers WHERE org_id = $1 LIMIT 1", [orgId]),
    );
    const prod = await withTenant(caller, (db) =>
      db.query("SELECT name FROM products WHERE org_id = $1 LIMIT 1", [orgId]),
    );

    const message: ImportMessage = {
      importId,
      orgId,
      userId: user.userId,
      requestId: crypto.randomUUID(),
      rows: [
        {
          rowNo: 1,
          customerEmail: cust.rows[0]!.email as string,
          productName: prod.rows[0]!.name as string,
          quantity: 2,
          orderDate: "2025-05-01",
          status: "pending",
        },
      ],
    };

    await processImportMessage(message);

    const imp = await withTenant(caller, (db) =>
      db.query(
        "SELECT status, refusal_reason FROM imports WHERE org_id = $1 AND import_id = $2",
        [orgId, importId],
      ),
    );
    expect(imp.rows[0]!.status).toBe("refused");

    const orders = await withTenant(caller, (db) =>
      db.query(
        "SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id LIKE 'IMP-%'",
        [orgId],
      ),
    );
    expect(orders.rows[0]!.n).toBe(0);
  });

  it("cannot affect another company's job", async () => {
    const userA = await signUp("Queue A");
    const userB = await signUp("Queue B");
    const orgA = await organizationOf(userA.userId);
    const orgB = await organizationOf(userB.userId);
    await seedOrg(orgA);
    await seedOrg(orgB);

    const resolvedA = await resolveTenant(userA.userId, orgA);
    const callerA = resolvedA.ctx!;
    const importId = crypto.randomUUID();
    await withTenant(callerA, (db) =>
      db.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows)
         VALUES ($1, $2, $3, 'queued', 1)`,
        [orgA, importId, userA.userId],
      ),
    );

    const resolvedB = await resolveTenant(userB.userId, orgB);
    const callerB = resolvedB.ctx!;
    const custB = await withTenant(callerB, (db) =>
      db.query("SELECT email FROM customers WHERE org_id = $1 LIMIT 1", [orgB]),
    );
    const prodB = await withTenant(callerB, (db) =>
      db.query("SELECT name FROM products WHERE org_id = $1 LIMIT 1", [orgB]),
    );

    // A message claiming org B but referencing A's import must not write.
    const message: ImportMessage = {
      importId,
      orgId: orgB,
      userId: userB.userId,
      requestId: crypto.randomUUID(),
      rows: [
        {
          rowNo: 1,
          customerEmail: custB.rows[0]!.email as string,
          productName: prodB.rows[0]!.name as string,
          quantity: 2,
          orderDate: "2025-05-01",
          status: "pending",
        },
      ],
    };

    await processImportMessage(message);

    // A's import untouched (still queued, no rows).
    const impA = await withTenant(callerA, (db) =>
      db.query(
        "SELECT status, processed_rows FROM imports WHERE org_id = $1 AND import_id = $2",
        [orgA, importId],
      ),
    );
    expect(impA.rows[0]!.status).toBe("queued");
    expect(impA.rows[0]!.processed_rows).toBe(0);

    // B has no IMP- orders.
    const ordersB = await withTenant(callerB, (db) =>
      db.query(
        "SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id LIKE 'IMP-%'",
        [orgB],
      ),
    );
    expect(ordersB.rows[0]!.n).toBe(0);
  });
});
