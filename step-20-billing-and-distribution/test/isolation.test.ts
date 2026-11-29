import { env } from "cloudflare:test";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import { TENANT_READ_SQL } from "../src/business";
import { forTenant } from "../src/db";
import { ORDER_READ_SQL } from "../src/orders";
import { RETRIEVAL_READ_SQL } from "../src/retrieval";
import { callTool, getAccessToken, mcpCall, signUp, type TestUser } from "./oauth";

/**
 * The data matrix from book lesson 19.12: act as company A against every
 * business table and every route, and prove nothing of company B appears.
 * Then try the ways around row-level security that a policy alone does not
 * close: writes for another company, TRUNCATE, schema changes, definer
 * functions and views, and a connection with no company set.
 */

const TABLES = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
  "flat_sales",
  "flat_sales_1nf",
  "policy_documents",
  "policy_passages",
  "company_playbooks",
  "company_plans",
  "billing_checkout_sessions",
  "billing_events",
].map((table) => `${env.STEP_SCHEMA}.${table}`);

const MARKERS = [
  "ISO-SECRET-PRODUCT",
  "ISO-SECRET-CUSTOMER",
  "ISO-SECRET-CATEGORY",
  "ISO-SECRET-POLICY",
  "ISO-SECRET-PLAYBOOK",
  "iso-secret@example.com",
  "ORD-ISO-SECRET",
] as const;

interface Tenant {
  user: TestUser;
  token: string;
  orgId: string;
}

let alice: Tenant;
let bob: Tenant;

/** A direct connection, with the same teardown-noise guard the Worker uses. */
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

/** Owner connection: seeds the two companies. The Worker never sees it. */
function ownerClient(): Promise<Client> {
  return connect(env.DATABASE_URL);
}

/** The connector role, connected exactly as the Worker connects. */
async function connectorClient(): Promise<Client> {
  const client = await connect(env.DATABASE_URL_CONNECTOR);
  // The connector connection in .dev.vars uses the direct (non-pooler) host,
  // so a session-scoped search_path is safe here. The Worker still sets it per
  // transaction; this only lets the raw-SQL checks name tables unqualified.
  await client.query(`SET search_path TO ${JSON.stringify(env.STEP_SCHEMA)}, public`);
  return client;
}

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
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       VALUES ($1, 'CUS-ISO', 'ISO-SECRET-CUSTOMER', 'iso-secret@example.com', 'Atlantis')
       ON CONFLICT DO NOTHING`,
      [orgId],
    );
    await client.query(
      `INSERT INTO categories (org_id, category_id, name)
       VALUES ($1, 'CAT-ISO', 'ISO-SECRET-CATEGORY')
       ON CONFLICT DO NOTHING`,
      [orgId],
    );
    await client.query(
      `INSERT INTO products (org_id, product_id, category_id, name, price, description, description_embedding)
       VALUES ($1, 'PRD-ISO', 'CAT-ISO', 'ISO-SECRET-PRODUCT', 999.00,
               'ISO-SECRET-PRODUCT cold storage description',
               array_fill(0.0::real, ARRAY[1024])::vector)
       ON CONFLICT (org_id, product_id)
       DO UPDATE SET description = EXCLUDED.description,
                     description_embedding = EXCLUDED.description_embedding`,
      [orgId],
    );
    await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
       VALUES ($1, 'ORD-ISO-SECRET', 'CUS-ISO', DATE '2026-01-01', 'delivered')
       ON CONFLICT DO NOTHING`,
      [orgId],
    );
    await client.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       VALUES ($1, 'ORD-ISO-SECRET', 1, 'PRD-ISO', 999, 999.00)
       ON CONFLICT DO NOTHING`,
      [orgId],
    );
    // The flat copies are readable through compare_designs, so they need a
    // marker too.
    await client.query(
      `INSERT INTO flat_sales
         (org_id, order_id, order_date, customer_name, customer_email, customer_city,
          product_name, category_name, quantity, unit_price, status)
       VALUES ($1, 'ORD-ISO-SECRET', DATE '2026-01-01', 'ISO-SECRET-CUSTOMER',
               'iso-secret@example.com', 'Atlantis', 'ISO-SECRET-PRODUCT',
               'ISO-SECRET-CATEGORY', '999', '999.00', 'delivered')`,
      [orgId],
    );
    await client.query(
      `INSERT INTO flat_sales_1nf
         (source_row_id, org_id, order_id, order_date, customer_name, customer_email,
          customer_city, product_name, category_name, quantity, unit_price, status)
       VALUES (999999, $1, 'ORD-ISO-SECRET', DATE '2026-01-01', 'ISO-SECRET-CUSTOMER',
               'iso-secret@example.com', 'Atlantis', 'ISO-SECRET-PRODUCT',
               'ISO-SECRET-CATEGORY', 999, 999.00, 'delivered')`,
      [orgId],
    );
    await client.query(
      `INSERT INTO policy_documents (org_id, document_id, title, version)
       VALUES ($1, 'iso-secret-policy', 'ISO-SECRET-POLICY document', 1)
       ON CONFLICT (org_id, document_id)
       DO UPDATE SET title = EXCLUDED.title`,
      [orgId],
    );
    await client.query(
      `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, 'iso-secret-policy', 1, 'ISO-SECRET-POLICY secret discount rule',
               array_fill(0.0::real, ARRAY[1024])::vector)
       ON CONFLICT (org_id, document_id, line)
       DO UPDATE SET content = EXCLUDED.content`,
      [orgId],
    );
    // B's playbook is served only through the company-playbook skill, so its
    // marker proves that read path is company-scoped too.
    await client.query(
      `INSERT INTO company_playbooks (org_id, sales_targets, version)
       VALUES ($1, 'ISO-SECRET-PLAYBOOK target', 1)
       ON CONFLICT (org_id) DO UPDATE SET sales_targets = EXCLUDED.sales_targets`,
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

describe("step 06 data matrix: every table", () => {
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
        const { rows } = await client.query(
          `SELECT count(*)::int AS n FROM ${table}`,
        );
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
          `INSERT INTO customers (org_id, customer_id, name, email, city)
           VALUES ($1, 'CUS-EVIL', 'n', 'evil@example.com', 'c')`,
          [bob.orgId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    const affectNothing = await forTenant(alice.orgId, async (db) => {
      const updated = await db.query(
        "UPDATE customers SET city = 'X' WHERE org_id = $1",
        [bob.orgId],
      );
      const deleted = await db.query(
        "DELETE FROM customers WHERE org_id = $1",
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
        ["TRUNCATE", "TRUNCATE customers", "42501"],
        ["CREATE TABLE", "CREATE TABLE evil (x int)", "42501"],
        ["ALTER TABLE", "ALTER TABLE customers ADD COLUMN evil int", "42501"],
        [
          "SECURITY DEFINER",
          "CREATE FUNCTION evil() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'",
          "42501",
        ],
        ["DROP POLICY", "DROP POLICY tenant_isolation ON customers", "42501"],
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

      // The control table chooses the database tier. The runtime may read it,
      // never write it: tier changes belong to the owner and the set-tier
      // script, not to a tool call.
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

      // No definer function exists, and none may be reachable.
      const { rows: definers } = await client.query(
        `SELECT p.proname FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = current_schema() AND p.prosecdef`,
      );
      expect(definers).toEqual([]);

      // No view is readable, and any view present is security_invoker.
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

describe("step 06 data matrix: every tool", () => {
  it("returns only company A's rows from every sales tool", async () => {
    let id = 100;
    // Pages: walk the whole list, so a marker anywhere in it would show.
    let cursor: string | undefined;
    const orderIds: string[] = [];
    do {
      const page = await callTool(alice.token, id++, "list_orders", {
        cursor,
        limit: 25,
      });
      expectNoMarkers(page.result?.structuredContent);
      const structured = page.result?.structuredContent as {
        orders: Array<{ order_id: string }>;
        nextCursor: string | null;
      };
      orderIds.push(...structured.orders.map((order) => order.order_id));
      cursor = structured.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(orderIds.length).toBe(48);
    expect(new Set(orderIds).size).toBe(orderIds.length);

    for (const groupBy of ["month", "product", "customer"]) {
      const summary = await callTool(alice.token, id++, "get_sales_summary", {
        groupBy,
      });
      expectNoMarkers(summary.result?.structuredContent);
      expect(summary.result?.isError).toBeUndefined();
    }

    for (const question of [
      "monthly_revenue",
      "top_products",
      "best_customers",
      "revenue_by_category",
      "average_order_value",
      "orders_by_status",
      "top_customers_by_orders",
      "sales_by_city",
      "month_over_month_growth",
      "product_price_list",
    ]) {
      const answer = await callTool(alice.token, id++, "answer_business_question", {
        question,
      });
      expectNoMarkers(answer.result?.structuredContent);
    }

    for (const question of [
      "monthly_revenue",
      "top_products",
      "best_customers",
    ]) {
      const comparison = await callTool(alice.token, id++, "compare_designs", {
        question,
      });
      expectNoMarkers(comparison.result?.structuredContent);
    }

    const schema = await callTool(alice.token, id++, "describe_schema", {});
    expect(schema.result?.isError).toBeUndefined();

    const policy = await callTool(alice.token, id++, "search_sales_policy", {
      question: "What is our secret discount rule?",
    });
    expectNoMarkers(policy.result?.structuredContent);

    const products = await callTool(alice.token, id++, "find_products", {
      query: "secret cold storage product",
    });
    expectNoMarkers(products.result?.structuredContent);

    // Bob's marker exists in his own data, so the exclusion above is real.
    const bobList = await callTool(bob.token, id++, "list_orders", { limit: 25 });
    expect(JSON.stringify(bobList.result?.structuredContent)).toContain(
      "ORD-ISO-SECRET",
    );
  });

  it("filters list_orders by a company B customer and finds nothing", async () => {
    const result = await callTool(alice.token, 200, "list_orders", {
      customerId: "CUS-ISO",
      limit: 25,
    });
    const structured = result.result?.structuredContent as {
      count: number;
      orders: unknown[];
    };
    expect(structured.count).toBe(0);
    expect(structured.orders).toEqual([]);
    expectNoMarkers(result.result);
  });

  it("gives the same not-found error for another company's row and a missing row", async () => {
    const other = await callTool(alice.token, 210, "create_order", {
      customerId: "CUS-ISO",
      orderDate: "2026-02-01",
      items: [{ productId: "PRD-ISO", quantity: 1 }],
    });
    const missing = await callTool(alice.token, 211, "create_order", {
      customerId: "CUS-NOPE",
      orderDate: "2026-02-01",
      items: [{ productId: "PRD-NOPE", quantity: 1 }],
    });
    expect(other.result?.isError).toBe(true);
    expect(missing.result?.isError).toBe(true);

    const text = (result: typeof other) =>
      (result.result?.content?.[0]?.text ?? "")
        .replaceAll("CUS-ISO", "<id>")
        .replaceAll("CUS-NOPE", "<id>");
    expect(text(other)).toBe(text(missing));
    // The message names no row content, only the id the caller supplied.
    expectNoMarkers(other.result);
    expectNoMarkers(missing.result);
  });

  it("names its company in every read query, as a second lock behind RLS", () => {
    const queries = [...TENANT_READ_SQL, ...ORDER_READ_SQL, ...RETRIEVAL_READ_SQL];
    expect(queries.length).toBeGreaterThan(10);
    for (const sql of queries) {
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
    expect(aliceRead.result?.contents?.[0]?.text).toContain("(not set)");

    // Bob's marker is in his own playbook, so the exclusion above is real.
    const bobRead = await readAs(bob.token, 301);
    expect(JSON.stringify(bobRead.result)).toContain("ISO-SECRET-PLAYBOOK");
    expectNoMarkers(aliceRead.result);
  });
});
