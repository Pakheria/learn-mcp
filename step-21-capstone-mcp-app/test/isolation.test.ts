import { env, SELF } from "cloudflare:test";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import { INVENTORY_READ_SQL } from "../src/inventory";
import { forTenant } from "../src/db";
import { callTool, getAccessToken, mcpCall, signUp, type TestUser } from "./oauth";

/**
 * The data matrix from book lesson 19.12, for Stockroom Inventory: act as
 * company A against every business table and every tool, and prove nothing of
 * company B appears. Then try the ways around row-level security that a policy
 * alone does not close: writes for another company, TRUNCATE, schema changes,
 * definer functions and views, and a connection with no company set.
 */

const TABLES = [
  "suppliers",
  "products",
  "stock_movements",
  "purchase_orders",
  "purchase_order_lines",
  "company_playbooks",
].map((table) => `${env.STEP_SCHEMA}.${table}`);

const MARKERS = [
  "ISO-SECRET-SUPPLIER",
  "ISO-SECRET-PRODUCT",
  "ISO-SECRET-MOVEMENT",
  "ISO-SECRET-ORDER",
  "ISO-SECRET-PLAYBOOK",
  "iso-secret@example.com",
] as const;

interface Tenant {
  user: TestUser;
  token: string;
  orgId: string;
}

let alice: Tenant;
let bob: Tenant;

async function connect(url: string): Promise<Client> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
    client.on("error", () => undefined);
    try {
      await client.connect();
      return client;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  throw lastError;
}

function ownerClient(): Promise<Client> {
  return connect(env.TEST_OWNER_URL);
}

/** The connector role, connected exactly as the Worker connects. */
async function connectorClient(): Promise<Client> {
  const client = await connect(env.TEST_CONNECTOR_URL);
  await client.query(`SET search_path TO ${JSON.stringify(env.STEP_SCHEMA)}, public`);
  return client;
}

/** The demo rows, so both companies have real stock to act on. */
async function seedOrg(orgId: string): Promise<void> {
  const client = await ownerClient();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', $1, true)", [
      `${env.STEP_SCHEMA}, public`,
    ]);
    for (const query of copyOrgQueries(orgId)) {
      await client.query(query.text, query.params);
    }
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}

/** One row in every business table that carries a marker only B may see. */
async function planBobMarkers(orgId: string): Promise<void> {
  const client = await ownerClient();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', $1, true)", [
      `${env.STEP_SCHEMA}, public`,
    ]);
    await client.query(
      `INSERT INTO suppliers
         (org_id, supplier_id, name, email, lead_time_days, payment_terms, notes)
       VALUES ($1, 'SUP-ISO', 'ISO-SECRET-SUPPLIER', 'iso-secret@example.com', 3, 'net 7',
               'ISO-SECRET-SUPPLIER notes')
       ON CONFLICT (org_id, supplier_id) DO NOTHING`,
      [orgId],
    );
    await client.query(
      `INSERT INTO products
         (org_id, product_id, sku, name, supplier_id, unit_cost, reorder_point, reorder_qty)
       VALUES ($1, 'PRD-ISO', 'ISO-1', 'ISO-SECRET-PRODUCT', 'SUP-ISO', 999.00, 10, 20)
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [orgId],
    );
    await client.query(
      `INSERT INTO stock_movements
         (org_id, product_id, quantity_delta, reason, note, created_by)
       VALUES ($1, 'PRD-ISO', 5, 'received', 'ISO-SECRET-MOVEMENT', 'seed')`,
      [orgId],
    );
    await client.query(
      `INSERT INTO purchase_orders
         (org_id, po_id, supplier_id, status, ordered_at, notes, created_by)
       VALUES ($1, 'PO-ISO-SECRET', 'SUP-ISO', 'submitted', CURRENT_DATE,
               'ISO-SECRET-ORDER notes', 'seed')
       ON CONFLICT (org_id, po_id) DO NOTHING`,
      [orgId],
    );
    await client.query(
      `INSERT INTO purchase_order_lines
         (org_id, po_id, line_no, product_id, quantity, unit_cost)
       VALUES ($1, 'PO-ISO-SECRET', 1, 'PRD-ISO', 5, 999.00)
       ON CONFLICT (org_id, po_id, line_no) DO NOTHING`,
      [orgId],
    );
    await client.query(
      `INSERT INTO company_playbooks (org_id, reorder_rules, approvers, version)
       VALUES ($1, 'ISO-SECRET-PLAYBOOK rule', 'ISO-SECRET-PLAYBOOK approver', 1)
       ON CONFLICT (org_id) DO UPDATE SET reorder_rules = EXCLUDED.reorder_rules`,
      [orgId],
    );
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}

async function tenantOf(user: TestUser): Promise<Tenant> {
  const row = await env.DB.prepare(
    "SELECT organization_id FROM member WHERE user_id = ? LIMIT 1",
  )
    .bind(user.userId)
    .first<{ organization_id: string }>();
  if (row === null) throw new Error(`no membership for ${user.userId}`);
  const token = await getAccessToken(user);
  return { user, token, orgId: row.organization_id };
}

function expectNoMarkers(value: unknown): void {
  const serialized = JSON.stringify(value);
  for (const marker of MARKERS) {
    expect(serialized).not.toContain(marker);
  }
}

beforeAll(async () => {
  const aliceUser = await signUp("Alice Matrix");
  const bobUser = await signUp("Bob Matrix");
  alice = await tenantOf(aliceUser);
  bob = await tenantOf(bobUser);
  await seedOrg(alice.orgId);
  await seedOrg(bob.orgId);
  await planBobMarkers(bob.orgId);
});

describe("data matrix: every table", () => {
  it("shows the connector only company A's rows, and none at all without a company", async () => {
    for (const table of TABLES) {
      const visible = await forTenant(alice.orgId, async (db) => {
        const all = await db.query(`SELECT * FROM ${table}`);
        const bRows = await db.query(
          `SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`,
          [bob.orgId],
        );
        return { all: all.rows, bCount: bRows.rows[0]?.n };
      });
      expectNoMarkers(visible.all);
      expect(visible.bCount).toBe(0);
      for (const row of visible.all) {
        expect(row.org_id).toBe(alice.orgId);
      }
    }

    const client = await connectorClient();
    try {
      for (const table of TABLES) {
        const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${table}`);
        // No set_config, so app.tenant_id is unset and every policy fails closed.
        expect(rows[0]?.n).toBe(0);
      }
    } finally {
      await client.end();
    }
  });

  it("forcibly applies the policy, with USING and WITH CHECK, to every table", async () => {
    const client = await ownerClient();
    try {
      for (const table of TABLES) {
        const [schema, name] = table.split(".");
        const { rows: flags } = await client.query(
          `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = $1 AND c.relname = $2`,
          [schema, name],
        );
        expect(flags[0]).toEqual({ enabled: true, forced: true });

        const { rows: policies } = await client.query(
          `SELECT policyname, roles::text AS roles, qual, with_check
             FROM pg_policies WHERE schemaname = $1 AND tablename = $2`,
          [schema, name],
        );
        expect(policies).toHaveLength(1);
        expect(policies[0]?.policyname).toBe("tenant_isolation");
        expect(policies[0]?.roles).toContain("app_connector");
        expect(policies[0]?.qual).toContain("app.tenant_id");
        expect(policies[0]?.with_check).toContain("app.tenant_id");
      }
    } finally {
      await client.end();
    }
  });

  it("refuses every write for another company", async () => {
    await expect(
      forTenant(alice.orgId, (db) =>
        db.query(
          `INSERT INTO suppliers (org_id, supplier_id, name)
           VALUES ($1, 'SUP-EVIL', 'n')`,
          [bob.orgId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    const affectNothing = await forTenant(alice.orgId, async (db) => {
      const updated = await db.query(
        "UPDATE suppliers SET name = 'X' WHERE org_id = $1",
        [bob.orgId],
      );
      const deleted = await db.query(
        "DELETE FROM products WHERE org_id = $1",
        [bob.orgId],
      );
      return { updated: updated.rows.length, deleted: deleted.rows.length };
    });
    expect(affectNothing).toEqual({ updated: 0, deleted: 0 });
  });

  it("keeps the connector from TRUNCATE, schema changes and escapes", async () => {
    const client = await connectorClient();
    try {
      const attempts: Array<[string, string, string]> = [
        ["TRUNCATE", "TRUNCATE products", "42501"],
        ["CREATE TABLE", "CREATE TABLE evil (x int)", "42501"],
        ["ALTER TABLE", "ALTER TABLE products ADD COLUMN evil int", "42501"],
        [
          "SECURITY DEFINER",
          "CREATE FUNCTION evil() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'",
          "42501",
        ],
        ["DROP POLICY", "DROP POLICY tenant_isolation ON products", "42501"],
      ];
      for (const [label, sql, code] of attempts) {
        await expect(client.query(sql), label).rejects.toMatchObject({ code });
      }

      const { rows: role } = await client.query(
        `SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
           FROM pg_roles WHERE rolname = current_user`,
      );
      expect(role[0]).toEqual({
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
      });

      const { rows: control } = await client.query(
        `SELECT has_table_privilege(current_user, 'tenants', 'INSERT') AS ins,
                has_table_privilege(current_user, 'tenants', 'UPDATE') AS upd,
                has_table_privilege(current_user, 'tenants', 'DELETE') AS del`,
      );
      expect(control[0]).toEqual({ ins: false, upd: false, del: false });

      const { rows: owned } = await client.query(
        `SELECT count(*)::int AS n FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema()
            AND pg_get_userbyid(c.relowner) = current_user`,
      );
      expect(owned[0]?.n).toBe(0);

      const { rows: definers } = await client.query(
        `SELECT p.proname FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = current_schema() AND p.prosecdef`,
      );
      expect(definers).toEqual([]);

      const { rows: views } = await client.query(
        `SELECT c.relname, c.reloptions::text AS options
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema() AND c.relkind IN ('v', 'm')`,
      );
      for (const view of views) {
        expect(String(view.options ?? "")).toContain("security_invoker=true");
      }
      const { rows: viewGrants } = await client.query(
        `SELECT count(*)::int AS n
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema()
            AND c.relkind IN ('v', 'm')
            AND has_table_privilege(current_user, c.oid, 'SELECT')`,
      );
      expect(viewGrants[0]?.n).toBe(0);
    } finally {
      await client.end();
    }
  });
});

describe("data matrix: every tool", () => {
  it("returns only company A's rows from every inventory read tool", async () => {
    let id = 100;
    let cursor: string | undefined;
    const productIds: string[] = [];
    do {
      const page = await callTool(alice.token, id++, "list_products", {
        cursor,
        limit: 25,
      });
      expectNoMarkers(page.result?.structuredContent);
      const structured = page.result?.structuredContent as {
        products: Array<{ productId: string }>;
        nextCursor: string | null;
      };
      productIds.push(...structured.products.map((product) => product.productId));
      cursor = structured.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(productIds).toHaveLength(12);
    expect(new Set(productIds).size).toBe(productIds.length);

    for (const [name, args] of [
      ["list_low_stock", {}],
      ["list_suppliers", {}],
      ["list_purchase_orders", { limit: 25 }],
      ["show_reorder_form", {}],
      ["get_inventory_kpis", { period: "this_month" }],
      ["view_reorder_draft", {}],
    ] as const) {
      const result = await callTool(alice.token, id++, name, args);
      expect(result.result?.isError, name).toBeUndefined();
      expectNoMarkers(result.result?.structuredContent);
    }

    // Bob's marker exists in his own data, so the exclusion above is real.
    const bobList = await callTool(bob.token, id++, "list_products", { limit: 25 });
    expect(JSON.stringify(bobList.result?.structuredContent)).toContain(
      "ISO-SECRET-PRODUCT",
    );
  });

  it("filters by a company B supplier and finds nothing", async () => {
    const result = await callTool(alice.token, 200, "list_products", {
      supplierId: "SUP-ISO",
      limit: 25,
    });
    const structured = result.result?.structuredContent as {
      count: number;
      products: unknown[];
    };
    expect(structured.count).toBe(0);
    expect(structured.products).toEqual([]);
    expectNoMarkers(result.result);
  });

  it("gives the same not-found error for another company's row and a missing row", async () => {
    const other = await callTool(alice.token, 210, "create_purchase_order", {
      supplierId: "SUP-ISO",
      items: [{ productId: "PRD-001", quantity: 1 }],
    });
    const missing = await callTool(alice.token, 211, "create_purchase_order", {
      supplierId: "SUP-NOPE",
      items: [{ productId: "PRD-001", quantity: 1 }],
    });
    expect(other.result?.isError).toBe(true);
    expect(missing.result?.isError).toBe(true);

    const text = (result: typeof other) =>
      (result.result?.content?.[0]?.text ?? "")
        .replaceAll("SUP-ISO", "<id>")
        .replaceAll("SUP-NOPE", "<id>");
    expect(text(other)).toBe(text(missing));
    expectNoMarkers(other.result);
    expectNoMarkers(missing.result);
  });

  it("names its company in every read query, as a second lock behind RLS", () => {
    expect(INVENTORY_READ_SQL.length).toBeGreaterThan(8);
    for (const sql of INVENTORY_READ_SQL) {
      expect(sql).toMatch(/\borg_id\s*=\s*\$1\b/);
    }
  });

  it("serves only the caller's own company playbook through resources/read", async () => {
    const readAs = (token: string, id: number) =>
      mcpCall(token, id, "resources/read", {
        uri: "skill://company-playbook/SKILL.md",
      });

    const aliceRead = await readAs(alice.token, 300);
    expectNoMarkers(aliceRead.result);

    const bobRead = await readAs(bob.token, 301);
    expect(JSON.stringify(bobRead.result)).toContain("ISO-SECRET-PLAYBOOK");
    expectNoMarkers(aliceRead.result);
  });
});
