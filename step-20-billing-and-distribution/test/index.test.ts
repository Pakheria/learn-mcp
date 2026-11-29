import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import {
  ORIGIN,
  RESOURCE,
  callTool,
  confirmedCallTool,
  getAccessToken,
  mcpCall,
  mcpFetch,
  signUp,
} from "./oauth";
import { ownerTransaction, testSql } from "./sql";

/** Copies the org_demo demo rows into a signed-in user's company. */
async function seedOrg(orgId: string): Promise<void> {
  await ownerTransaction(copyOrgQueries(orgId));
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
      "001_base_schema.sql",
      "002_semantic_search.sql",
      "003_company_playbook.sql",
      "004_bulk_imports.sql",
      "005_reports.sql",
      "006_tasks.sql",
      "007_events.sql",
      "008_billing.sql",
    ]);

    const counts = await sql.query(
      `SELECT 'flat' AS name, count(*)::int AS rows FROM flat_sales WHERE org_id = 'org_demo'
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
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_kpis",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "remove_member",
      "search_sales_policy",
      "show_order_form",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);

    for (const name of [
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "find_products",
      "get_company_settings",
      "get_sales_kpis",
      "get_sales_summary",
      "list_my_companies",
      "list_orders",
      "search_sales_policy",
      "show_order_form",
    ]) {
      const tool = tools.result?.tools?.find((item) => item.name === name);
      expect(tool?.annotations?.readOnlyHint).toBe(true);
      expect(tool?.annotations?.destructiveHint).toBe(false);
    }

    const write = tools.result?.tools?.find(
      (tool) => tool.name === "create_order",
    );
    expect(write?.annotations?.readOnlyHint).toBe(false);

    const replaceDocument = tools.result?.tools?.find(
      (tool) => tool.name === "add_policy_document",
    );
    expect(replaceDocument?.annotations?.readOnlyHint).toBe(false);
    expect(replaceDocument?.annotations?.destructiveHint).toBe(true);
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
    for (const table of [
      "flat_sales",
      "customers",
      "categories",
      "products",
      "orders",
      "order_items",
      "policy_documents",
      "policy_passages",
      "company_playbooks",
    ]) {
      expect(names).toContain(`${env.STEP_SCHEMA}.${table}`);
    }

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
    await ownerTransaction([
      {
        text: `INSERT INTO customers (org_id, customer_id, name, email, city)
         VALUES ($1, 'CUS-XT', 'Cross Tenant Foods', 'cross-tenant@example.com', 'Atlantis')
         ON CONFLICT DO NOTHING`,
        params: [bobOrg],
      },
      {
        text: `INSERT INTO categories (org_id, category_id, name)
         VALUES ($1, 'CAT-XT', 'Cross Tenant Category')
         ON CONFLICT DO NOTHING`,
        params: [bobOrg],
      },
      {
        text: `INSERT INTO products (org_id, product_id, category_id, name, price)
         VALUES ($1, 'PRD-XT', 'CAT-XT', 'Forbidden Product', 500.00)
         ON CONFLICT DO NOTHING`,
        params: [bobOrg],
      },
      {
        text: `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
         VALUES ($1, 'ORD-XT-1', 'CUS-XT', DATE '2025-12-31', 'delivered')
         ON CONFLICT DO NOTHING`,
        params: [bobOrg],
      },
      {
        text: `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         VALUES ($1, 'ORD-XT-1', 1, 'PRD-XT', 999, 500.00)
         ON CONFLICT DO NOTHING`,
        params: [bobOrg],
      },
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

describe("step 06: list_orders and get_sales_summary", () => {
  let token: string;
  let orgId: string;

  beforeAll(async () => {
    const user = await signUp("Page Turner");
    token = await getAccessToken(user);
    orgId = await organizationOf(user.userId);
    await seedOrg(orgId);
  });

  it("pages through every order once, newest first, with a stable cursor", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const result = await callTool(token, 50 + pages, "list_orders", {
        cursor,
        limit: 7,
      });
      expect(result.result?.isError).toBeUndefined();
      const structured = result.result?.structuredContent as {
        count: number;
        orders: Array<{ order_id: string; order_date: string }>;
        nextCursor: string | null;
      };
      expect(structured.count).toBeLessThanOrEqual(7);
      const dates = structured.orders.map((order) => order.order_date);
      expect(dates).toEqual([...dates].sort().reverse());
      seen.push(...structured.orders.map((order) => order.order_id));
      cursor = structured.nextCursor ?? undefined;
      pages += 1;
    } while (cursor !== undefined);

    expect(seen).toHaveLength(48);
    expect(new Set(seen).size).toBe(48);
  });

  it("filters by customer, product and date range", async () => {
    const sql = testSql();
    const customer = await sql.query(
      "SELECT customer_id FROM customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1",
      [orgId],
    );
    const customerId = customer[0]?.customer_id as string;

    const byCustomer = await callTool(token, 70, "list_orders", {
      customerId,
      limit: 25,
    });
    const customerRows = byCustomer.result?.structuredContent?.[
      "orders"
    ] as Array<{ customer: string }>;
    expect(customerRows.length).toBeGreaterThan(0);

    const expected = await sql.query(
      "SELECT order_id FROM orders WHERE org_id = $1 AND customer_id = $2",
      [orgId, customerId],
    );
    expect(customerRows.length).toBe(expected.length);

    const product = await sql.query(
      `SELECT product_id FROM order_items WHERE org_id = $1
        GROUP BY product_id ORDER BY count(*) DESC LIMIT 1`,
      [orgId],
    );
    const productId = product[0]?.product_id as string;
    const byProduct = await callTool(token, 71, "list_orders", {
      productId,
      limit: 25,
    });
    const productRows = byProduct.result?.structuredContent?.[
      "orders"
    ] as Array<{ order_id: string }>;
    const productOrders = await sql.query(
      "SELECT DISTINCT order_id FROM order_items WHERE org_id = $1 AND product_id = $2",
      [orgId, productId],
    );
    expect(productRows.length).toBe(Math.min(25, productOrders.length));
    const allowed = new Set(productOrders.map((row) => row.order_id));
    for (const row of productRows) expect(allowed.has(row.order_id)).toBe(true);

    const ranged = await callTool(token, 72, "list_orders", {
      from: "2025-11-01",
      to: "2025-11-30",
      limit: 25,
    });
    const rangedRows = ranged.result?.structuredContent?.["orders"] as Array<{
      order_date: string;
    }>;
    expect(rangedRows.length).toBeGreaterThan(0);
    for (const row of rangedRows) {
      expect(row.order_date >= "2025-11-01").toBe(true);
      expect(row.order_date <= "2025-11-30").toBe(true);
    }
  });

  it("returns a recoverable error for a bad cursor and refuses an oversized page", async () => {
    const bad = await callTool(token, 80, "list_orders", {
      cursor: "not-a-cursor",
    });
    expect(bad.result?.isError).toBe(true);
    expect(bad.result?.content?.[0]?.text).toContain("cursor is not valid");

    const tooBig = await callTool(token, 81, "list_orders", { limit: 100 });
    expect(tooBig.error !== undefined || tooBig.result?.isError === true).toBe(
      true,
    );
  });

  it("summarizes by month, product and customer with the same total", async () => {
    const sql = testSql();
    const [total] = await sql.query(
      `SELECT round(sum(oi.quantity * oi.unit_price), 2)::text AS total
         FROM orders o
         JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND o.status <> 'cancelled'`,
      [orgId],
    );

    const byMonth = await callTool(token, 90, "get_sales_summary", {
      groupBy: "month",
    });
    const months = byMonth.result?.structuredContent?.["rows"] as Array<{
      month: string;
      revenue: string;
      orders: number;
    }>;
    expect(months.length).toBeGreaterThan(0);
    expect(months[0]?.month).toMatch(/^\d{4}-\d{2}$/);
    const sum = months.reduce((acc, row) => acc + Number(row.revenue), 0);
    expect(sum.toFixed(2)).toBe(total?.total);

    for (const groupBy of ["product", "customer"]) {
      const result = await callTool(token, 91, "get_sales_summary", { groupBy });
      const rows = result.result?.structuredContent?.["rows"] as Array<
        Record<string, unknown>
      >;
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(typeof row.revenue).toBe("string");
    }
  });
});

describe("step 06: create_order", () => {
  let token: string;
  let orgId: string;

  beforeAll(async () => {
    const user = await signUp("Order Writer");
    token = await getAccessToken(user);
    orgId = await organizationOf(user.userId);
    await seedOrg(orgId);
  });

  it("writes an order and its lines, copying the catalog price", async () => {
    const sql = testSql();
    const [customer] = await sql.query(
      "SELECT customer_id FROM customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1",
      [orgId],
    );
    const products = await sql.query(
      "SELECT product_id, price::text AS price FROM products WHERE org_id = $1 ORDER BY product_id LIMIT 2",
      [orgId],
    );
    const first = products[0] as { product_id: string; price: string };
    const second = products[1] as { product_id: string; price: string };

    const result = await callTool(token, 100, "create_order", {
      customerId: customer?.customer_id,
      orderDate: "2026-01-15",
      items: [
        { productId: first.product_id, quantity: 3 },
        { productId: second.product_id, quantity: 1 },
      ],
    });
    expect(result.result?.isError).toBeUndefined();
    const created = result.result?.structuredContent as {
      orderId: string;
      status: string;
      customerId: string;
      total: string;
      lines: Array<{ productId: string; quantity: number; unitPrice: string }>;
    };
    expect(created.status).toBe("pending");
    expect(created.customerId).toBe(customer?.customer_id);
    expect(created.lines.map((line) => line.unitPrice)).toEqual([
      first.price,
      second.price,
    ]);
    expect(created.total).toBe(
      (Number(first.price) * 3 + Number(second.price) * 1).toFixed(2),
    );

    // The write is visible on the next call through the same tenant helper.
    const listed = await callTool(token, 101, "list_orders", {
      customerId: created.customerId,
      limit: 25,
    });
    const orders = listed.result?.structuredContent?.["orders"] as Array<{
      order_id: string;
      total: string;
    }>;
    const found = orders.find((order) => order.order_id === created.orderId);
    expect(found?.total).toBe(created.total);

    // The lines really landed, with the price copied into unit_price.
    const lines = await sql.query(
      `SELECT line_no, product_id, quantity, unit_price::text AS unit_price
         FROM order_items WHERE org_id = $1 AND order_id = $2 ORDER BY line_no`,
      [orgId, created.orderId],
    );
    expect(lines).toEqual([
      {
        line_no: 1,
        product_id: first.product_id,
        quantity: 3,
        unit_price: first.price,
      },
      {
        line_no: 2,
        product_id: second.product_id,
        quantity: 1,
        unit_price: second.price,
      },
    ]);
  });

  it("rolls the whole order back when a product is unknown", async () => {
    const sql = testSql();
    const [customer] = await sql.query(
      "SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1",
      [orgId],
    );
    const before = await sql.query(
      "SELECT count(*)::int AS n FROM orders WHERE org_id = $1",
      [orgId],
    );

    const result = await callTool(token, 110, "create_order", {
      customerId: customer?.customer_id,
      orderDate: "2026-01-20",
      items: [{ productId: "PRD-DOES-NOT-EXIST", quantity: 2 }],
    });
    expect(result.result?.isError).toBe(true);
    expect(result.result?.content?.[0]?.text).toContain(
      "Product PRD-DOES-NOT-EXIST was not found",
    );

    const after = await sql.query(
      "SELECT count(*)::int AS n FROM orders WHERE org_id = $1",
      [orgId],
    );
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  it("rejects invalid input before touching the database", async () => {
    const sql = testSql();
    const [customer] = await sql.query(
      "SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1",
      [orgId],
    );
    const [product] = await sql.query(
      "SELECT product_id FROM products WHERE org_id = $1 LIMIT 1",
      [orgId],
    );

    const cases: Array<Record<string, unknown>> = [
      { customerId: customer?.customer_id, orderDate: "15-01-2026", items: [{ productId: product?.product_id, quantity: 1 }] },
      { customerId: customer?.customer_id, orderDate: "2026-01-15", items: [] },
      { customerId: customer?.customer_id, orderDate: "2026-01-15", items: [{ productId: product?.product_id, quantity: 0 }] },
      { customerId: customer?.customer_id, orderDate: "2026-01-15", items: [{ productId: product?.product_id, quantity: 1 }, { productId: product?.product_id, quantity: 2 }] },
    ];
    for (const [index, args] of cases.entries()) {
      const result = await callTool(token, 120 + index, "create_order", args);
      expect(
        result.error !== undefined || result.result?.isError === true,
      ).toBe(true);
    }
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

describe("step 11: Durable Object draft isolation", () => {
  it("keeps each user's draft in their own object and survives across requests", async () => {
    const userA = await signUp("DO User A");
    const userB = await signUp("DO User B");
    const tokenA = await getAccessToken(userA);
    const tokenB = await getAccessToken(userB);

    const added = await callTool(tokenA, 900, "add_to_draft", {
      customerId: "C1",
      productId: "P1",
      quantity: 2,
    });
    expect(added.result?.isError).not.toBe(true);

    const viewA = await callTool(tokenA, 901, "view_draft", {});
    expect((viewA.result?.structuredContent?.draft as any)?.items).toHaveLength(1);

    const viewB = await callTool(tokenB, 902, "view_draft", {});
    expect(viewB.result?.structuredContent?.draft).toBeNull();

    const viewA2 = await callTool(tokenA, 903, "view_draft", {});
    expect((viewA2.result?.structuredContent?.draft as any)?.items).toHaveLength(1);

    await confirmedCallTool(tokenA, 904, "clear_draft", {});
  });
});
