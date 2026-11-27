import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { neon } from "@neondatabase/serverless";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import {
  ORIGIN,
  RESOURCE,
  callTool,
  getAccessToken,
  mcpCall,
  mcpFetch,
  signUp,
} from "./oauth";

function testSql() {
  return neon(env.DATABASE_URL);
}

/** Copies the org_demo demo rows into a signed-in user's company. */
async function seedOrg(orgId: string): Promise<void> {
  const sql = testSql();
  await sql.transaction(
    copyOrgQueries(orgId).map((query) => sql.query(query.text, query.params)),
  );
}

async function organizationOf(userId: string): Promise<string> {
  const row = await env.DB.prepare(
    "SELECT organization_id FROM member WHERE user_id = ? LIMIT 1",
  )
    .bind(userId)
    .first<{ organization_id: string }>();
  if (row === null) throw new Error(`no membership for ${userId}`);
  return row.organization_id;
}

describe("step 05: migrations and demo data", () => {
  it("has every migration applied and the org_demo seed loaded", async () => {
    const sql = testSql();
    const migrations = await sql.query(
      "SELECT filename FROM schema_migrations ORDER BY filename",
    );
    expect(migrations.map((row) => row.filename)).toEqual([
      "001_flat_sales.sql",
      "002_first_normal_form.sql",
      "003_second_normal_form.sql",
      "004_third_normal_form.sql",
    ]);

    const counts = await sql.query(
      `SELECT 'flat' AS name, count(*)::int AS rows FROM staging.flat_sales WHERE org_id = 'org_demo'
        UNION ALL SELECT 'customers', count(*)::int FROM customers WHERE org_id = 'org_demo'
        UNION ALL SELECT 'orders', count(*)::int FROM orders WHERE org_id = 'org_demo'
        UNION ALL SELECT 'order_items', count(*)::int FROM order_items WHERE org_id = 'org_demo'`,
    );
    const byName = Object.fromEntries(
      counts.map((row) => [row.name as string, row.rows as number]),
    );
    expect(byName.flat).toBeGreaterThanOrEqual(120);
    expect(byName.customers).toBe(12);
    expect(byName.orders).toBe(48);
    expect(byName.order_items).toBe(144);
  });
});

describe("step 05: OAuth discovery and token validation", () => {
  it("answers an unauthenticated /mcp request with 401 and a metadata challenge", async () => {
    const response = await mcpFetch(null, 1, "tools/list");

    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("resource_metadata=");
    expect(challenge).toContain("/.well-known/oauth-protected-resource/mcp");
  });

  it("serves the protected resource metadata at both well-known paths", async () => {
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ]) {
      const response = await SELF.fetch(`${ORIGIN}${path}`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        resource: string;
        authorization_servers: string[];
      };
      expect(body.resource).toBe(RESOURCE);
      expect(body.authorization_servers).toEqual([`${ORIGIN}/api/auth`]);
    }
  });

  it("accepts a real access token and lists the sales tools", async () => {
    const user = await signUp("Token Holder");
    const token = await getAccessToken(user);

    const tools = await mcpCall(token, 1, "tools/list");
    expect(tools.result?.tools?.map((tool) => tool.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "list_company_members",
    ]);

    for (const name of [
      "answer_business_question",
      "compare_designs",
      "describe_schema",
    ]) {
      const tool = tools.result?.tools?.find((item) => item.name === name);
      expect(tool?.annotations?.readOnlyHint).toBe(true);
      expect(tool?.annotations?.destructiveHint).toBe(false);
    }
  });

  it("refuses cross-origin sign-in and consent form posts", async () => {
    for (const path of ["/sign-in", "/consent"]) {
      const response = await SELF.fetch(`${ORIGIN}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://evil.example",
        },
        body: "email=attacker%40example.com&password=attacker-password&accept=yes",
      });
      expect(response.status).toBe(403);
    }
  });
});

describe("step 05: describe_schema", () => {
  it("reports the normalized tables, the flat staging table and their keys", async () => {
    const user = await signUp("Schema Reader");
    const token = await getAccessToken(user);

    const result = await callTool(token, 2, "describe_schema", {});
    const tables = result.result?.structuredContent?.["tables"] as Array<{
      schema: string;
      table: string;
      columns: Array<{ name: string; type: string; nullable: boolean }>;
      constraints: Array<{ type: string; definition: string }>;
    }>;

    const names = tables.map((table) => `${table.schema}.${table.table}`);
    expect(names).toContain("staging.flat_sales");
    expect(names).toContain("public.customers");
    expect(names).toContain("public.categories");
    expect(names).toContain("public.products");
    expect(names).toContain("public.orders");
    expect(names).toContain("public.order_items");

    const orderItems = tables.find((table) => table.table === "order_items");
    expect(orderItems?.columns.map((column) => column.name)).toEqual([
      "org_id",
      "order_id",
      "line_no",
      "product_id",
      "quantity",
      "unit_price",
    ]);
    // Both foreign keys carry org_id, so a line cannot point at another company.
    const foreignKeys = orderItems?.constraints.filter(
      (constraint) => constraint.type === "foreign key",
    );
    expect(foreignKeys).toHaveLength(2);
    for (const constraint of foreignKeys ?? []) {
      expect(constraint.definition).toContain("(org_id,");
    }
  });
});

describe("step 05: the ten business questions", () => {
  let token: string;

  beforeAll(async () => {
    const user = await signUp("Sales Analyst");
    token = await getAccessToken(user);
    await seedOrg(await organizationOf(user.userId));
  });

  const cases: Array<{ question: string; keys: string[]; money: string[] }> = [
    {
      question: "monthly_revenue",
      keys: ["month", "revenue", "orders"],
      money: ["revenue"],
    },
    {
      question: "top_products",
      keys: ["product", "category", "units_sold", "revenue"],
      money: ["revenue"],
    },
    {
      question: "best_customers",
      keys: ["customer", "city", "orders", "revenue"],
      money: ["revenue"],
    },
    {
      question: "revenue_by_category",
      keys: ["category", "orders", "units_sold", "revenue"],
      money: ["revenue"],
    },
    {
      question: "average_order_value",
      keys: ["orders", "average_order_value", "revenue"],
      money: ["average_order_value", "revenue"],
    },
    {
      question: "orders_by_status",
      keys: ["status", "orders", "value"],
      money: ["value"],
    },
    {
      question: "top_customers_by_orders",
      keys: ["customer", "city", "orders", "revenue"],
      money: ["revenue"],
    },
    {
      question: "sales_by_city",
      keys: ["city", "customers", "orders", "revenue"],
      money: ["revenue"],
    },
    {
      question: "month_over_month_growth",
      keys: ["month", "revenue", "growth_percent"],
      money: [],
    },
    {
      question: "product_price_list",
      keys: ["category", "product", "catalog_price", "lowest_sale_price", "times_sold"],
      money: ["catalog_price", "lowest_sale_price"],
    },
  ];

  for (const { question, keys, money } of cases) {
    it(`${question} returns rows with the documented shape`, async () => {
      const result = await callTool(token, 3, "answer_business_question", {
        question,
      });
      expect(result.result?.isError).toBeUndefined();

      const structured = result.result?.structuredContent as {
        question: string;
        rowCount: number;
        rows: Array<Record<string, unknown>>;
      };
      expect(structured.question).toBe(question);
      expect(structured.rowCount).toBeGreaterThan(0);
      expect(structured.rows).toHaveLength(structured.rowCount);

      const first = structured.rows[0];
      if (first === undefined) throw new Error(`${question} returned no rows`);
      expect(Object.keys(first)).toEqual(keys);
      for (const column of money) {
        expect(typeof first[column]).toBe("string");
        expect(first[column]).toMatch(/^\d+\.\d{2}$/);
      }
    });
  }

  it("rejects a limit outside the schema and a question that is not named", async () => {
    const tooBig = await callTool(token, 4, "answer_business_question", {
      question: "top_products",
      limit: 100,
    });
    expect(tooBig.error !== undefined || tooBig.result?.isError === true).toBe(
      true,
    );

    const unknown = await callTool(token, 5, "answer_business_question", {
      question: "delete_everything",
    });
    expect(unknown.error !== undefined || unknown.result?.isError === true).toBe(
      true,
    );
  });
});

describe("step 05: compare_designs", () => {
  let token: string;

  beforeAll(async () => {
    const user = await signUp("Design Comparer");
    token = await getAccessToken(user);
    await seedOrg(await organizationOf(user.userId));
  });

  it("reports the flat table's anomalies and the same revenue in both designs", async () => {
    const result = await callTool(token, 6, "compare_designs", {
      question: "monthly_revenue",
    });
    const structured = result.result?.structuredContent as {
      matches: boolean;
      mismatches: unknown[];
      anomalies: {
        firstNormalForm: { multiValueCells: number };
        update: { customersWithTwoCities: number; examples: unknown[] };
        insert: { customersInFlat: number; productsInFlat: number };
        delete: { customersWithOneOrder: number; productsWithOneLine: number };
      };
    };

    expect(structured.matches).toBe(true);
    expect(structured.mismatches).toEqual([]);
    expect(structured.anomalies.firstNormalForm.multiValueCells).toBeGreaterThan(0);
    expect(structured.anomalies.update.customersWithTwoCities).toBe(1);
    expect(structured.anomalies.update.examples).toHaveLength(1);
    // Every customer and product in the demo data has an order, so the flat
    // table can address all of them; the anomaly is that it cannot hold one
    // that has not ordered yet.
    expect(structured.anomalies.insert.customersInFlat).toBe(12);
    expect(structured.anomalies.insert.productsInFlat).toBe(20);
    // Blue Area Supplies has a single order, so deleting that row in the flat
    // table would delete the customer's name, email and city with it.
    expect(structured.anomalies.delete.customersWithOneOrder).toBe(1);
  });
});

describe("step 05: tenant isolation", () => {
  it("never lets one company's rows appear in another company's answers", async () => {
    const alice = await signUp("Alice Isolation");
    const bob = await signUp("Bob Isolation");
    const aliceToken = await getAccessToken(alice);
    const bobToken = await getAccessToken(bob);

    const aliceOrg = await organizationOf(alice.userId);
    const bobOrg = await organizationOf(bob.userId);
    await seedOrg(aliceOrg);
    await seedOrg(bobOrg);

    // Give Bob's company a row that must never reach Alice's answers.
    const sql = testSql();
    await sql.transaction([
      sql.query(
        `INSERT INTO customers (org_id, customer_id, name, email, city)
         VALUES ($1, 'CUS-XT', 'Cross Tenant Foods', 'cross-tenant@example.com', 'Atlantis')
         ON CONFLICT DO NOTHING`,
        [bobOrg],
      ),
      sql.query(
        `INSERT INTO categories (org_id, category_id, name)
         VALUES ($1, 'CAT-XT', 'Cross Tenant Category')
         ON CONFLICT DO NOTHING`,
        [bobOrg],
      ),
      sql.query(
        `INSERT INTO products (org_id, product_id, category_id, name, price)
         VALUES ($1, 'PRD-XT', 'CAT-XT', 'Forbidden Product', 500.00)
         ON CONFLICT DO NOTHING`,
        [bobOrg],
      ),
      sql.query(
        `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
         VALUES ($1, 'ORD-XT-1', 'CUS-XT', DATE '2025-12-31', 'delivered')
         ON CONFLICT DO NOTHING`,
        [bobOrg],
      ),
      sql.query(
        `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         VALUES ($1, 'ORD-XT-1', 1, 'PRD-XT', 999, 500.00)
         ON CONFLICT DO NOTHING`,
        [bobOrg],
      ),
    ]);

    const questions = [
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
    ];

    for (const question of questions) {
      const answer = await callTool(aliceToken, 40, "answer_business_question", {
        question,
      });
      const serialized = JSON.stringify(answer.result?.structuredContent);
      expect(serialized).not.toContain("Forbidden Product");
      expect(serialized).not.toContain("Atlantis");
      expect(serialized).not.toContain("Cross Tenant");
    }

    // Bob does see his own row, so the exclusion above is real isolation,
    // not missing data.
    const bobAnswer = await callTool(bobToken, 41, "answer_business_question", {
      question: "product_price_list",
    });
    expect(JSON.stringify(bobAnswer.result?.structuredContent)).toContain(
      "Forbidden Product",
    );

    // Alice's revenue stays at the demo total, without Bob's 499,500 line.
    const revenue = await callTool(aliceToken, 42, "answer_business_question", {
      question: "monthly_revenue",
    });
    const rows = revenue.result?.structuredContent?.["rows"] as Array<{
      revenue: string;
    }>;
    const total = rows.reduce((sum, row) => sum + Number(row.revenue), 0);
    expect(total).toBeLessThan(100000);
    expect(total).toBeGreaterThan(0);
  });
});

describe("step 05: company roles", () => {
  it("refuses list_company_members to a member and allows an admin", async () => {
    const admin = await signUp("Ada Admin");
    const member = await signUp("Mo Member");

    const adminOrg = await organizationOf(admin.userId);
    // Move the second user into the admin's company with the member role.
    await env.DB.prepare(
      "UPDATE member SET organization_id = ?, role = 'member' WHERE user_id = ?",
    )
      .bind(adminOrg, member.userId)
      .run();

    const memberToken = await getAccessToken(member);
    const denied = await callTool(memberToken, 30, "list_company_members", {});
    expect(denied.result?.isError).toBe(true);
    expect(denied.result?.content?.[0]?.text).toContain("requires the admin role");
    expect(denied.error).toBeUndefined();

    const adminToken = await getAccessToken(admin);
    const allowed = await callTool(adminToken, 31, "list_company_members", {});
    expect(allowed.result?.isError).toBeUndefined();
    expect(allowed.result?.structuredContent?.["organizationId"]).toBe(adminOrg);
    expect(allowed.result?.structuredContent?.["count"]).toBe(2);
  });
});
