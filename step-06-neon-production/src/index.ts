import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
// Workers exposes bindings in module scope; the stateless MCP handler does not
// pass env to tool callbacks, and bindings are deployment-wide, not per-request.
import { env } from "cloudflare:workers";
import { isAPIError } from "better-auth/api";
import { z } from "zod";
import { getAuth } from "./auth";
import {
  businessQuestionSchema,
  comparisonQuestionSchema,
  compareDesigns,
  describeSchema,
  runQuestion,
  type Row,
} from "./business";
import { forTenant } from "./db";
import {
  ORDER_STATUSES,
  RecoverableError,
  SUMMARY_GROUPS,
  createOrder,
  listOrders,
  salesSummary,
} from "./orders";
import { handleConsent, handleSignIn, renderConsentPage, renderSignInPage } from "./pages";

/** Who is calling, resolved from the verified token and re-checked in D1. */
interface Caller {
  userId: string;
  orgId: string;
  role: string;
}

/**
 * The role in the token is only a hint: membership and role are re-read from
 * D1 on every request, so a removal or demotion takes effect on the next call.
 */
async function findMemberRole(
  userId: string,
  orgId: string,
): Promise<string | null> {
  const row = await env.DB.prepare(
    "SELECT role FROM member WHERE user_id = ? AND organization_id = ?",
  )
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

interface CompanyMember {
  userId: string;
  name: string;
  email: string;
  role: string;
  joinedAt: string;
}

async function listMembers(orgId: string): Promise<CompanyMember[]> {
  const { results } = await env.DB.prepare(
    `SELECT m.user_id AS userId, u.name AS name, u.email AS email,
            m.role AS role, m.created_at AS joinedAt
       FROM member m JOIN user u ON u.id = m.user_id
      WHERE m.organization_id = ?
      ORDER BY m.created_at ASC
      LIMIT 100`,
  )
    .bind(orgId)
    .all<Omit<CompanyMember, "joinedAt"> & { joinedAt: number }>();
  return results.map((member) => ({
    ...member,
    joinedAt: new Date(member.joinedAt).toISOString(),
  }));
}

/** Rows come back as strings and numbers, never as dates or decimals. */
const rowSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.null()]),
);

function rowSummary(question: string, rows: Row[]): string {
  const lines = rows
    .slice(0, 5)
    .map((row) =>
      Object.entries(row)
        .map(([key, value]) => `${key}=${value ?? "null"}`)
        .join(", "),
    );
  return `${question}: ${rows.length} row(s)${lines.length > 0 ? `\n${lines.join("\n")}` : ""}`;
}

function createServer(caller: Caller): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "0.1.0",
  });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Database Schema",
      description:
        "Describe the Stockroom sales database: every table in the public and staging schemas, with its columns, types, nullability, primary keys, foreign keys, unique and check constraints. Use this when the user asks how the sales data is organized, what a table contains, or why the design is normalized, or before answering a question about tables and keys. Read-only.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        count: z.number(),
        tables: z.array(
          z.object({
            schema: z.string(),
            table: z.string(),
            columns: z.array(
              z.object({
                name: z.string(),
                type: z.string(),
                nullable: z.boolean(),
                default: z.string().nullable(),
              }),
            ),
            constraints: z.array(
              z.object({
                name: z.string(),
                type: z.string(),
                definition: z.string(),
              }),
            ),
          }),
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const tables = await forTenant(caller.orgId, (db) => describeSchema(db));
      const lines = tables.map(
        (table) =>
          `${table.schema}.${table.table}: ${table.columns.length} column(s), ${table.constraints.length} constraint(s)`,
      );
      return {
        content: [
          {
            type: "text",
            text: `${tables.length} table(s)\n${lines.join("\n")}`,
          },
        ],
        structuredContent: { count: tables.length, tables },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a Business Question",
      description:
        "Answer one of ten named questions about the signed-in user's company sales, using fixed SQL that only reads that company's rows. Questions: monthly_revenue, top_products, best_customers, revenue_by_category, average_order_value, orders_by_status, top_customers_by_orders, sales_by_city, month_over_month_growth, product_price_list. Cancelled orders are excluded from revenue except in orders_by_status. Use this when the user asks about sales totals, products, customers, cities or growth. Read-only; never accepts SQL.",
      inputSchema: z.object({
        question: businessQuestionSchema.describe(
          "Which fixed business question to run",
        ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(20)
          .default(5)
          .describe(
            "Rows to return for top_products, best_customers and top_customers_by_orders (default 5, max 20)",
          ),
        monthsBack: z
          .number()
          .int()
          .min(1)
          .max(24)
          .default(12)
          .describe(
            "Months to return for monthly_revenue and month_over_month_growth (default 12, max 24)",
          ),
      }),
      outputSchema: z.object({
        question: z.string(),
        rowCount: z.number(),
        rows: z.array(rowSchema),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question, limit, monthsBack }) => {
      const rows = await forTenant(caller.orgId, (db) =>
        runQuestion(db, question, caller.orgId, { limit, monthsBack }),
      );
      return {
        content: [{ type: "text", text: rowSummary(question, rows) }],
        structuredContent: {
          question,
          rowCount: rows.length,
          rows,
        },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat and Normalized Designs",
      description:
        "Run the same business question against the flat spreadsheet (staging.flat_sales) and the normalized tables for the signed-in user's company, then report every difference and the anomalies the flat design causes: several values in one cell (1NF), one customer with two cities (update anomaly), customers or products that cannot exist before they order (insert anomaly), and customer or product facts lost when the last order row is deleted (delete anomaly). Supports monthly_revenue, top_products and best_customers. Use this when the user asks why normalization matters or what was wrong with the old spreadsheet. Read-only.",
      inputSchema: z.object({
        question: comparisonQuestionSchema
          .default("monthly_revenue")
          .describe("Which question to run against both designs"),
      }),
      outputSchema: z.object({
        question: z.string(),
        matches: z.boolean(),
        normalized: z.array(rowSchema),
        flat: z.array(rowSchema),
        mismatches: z.array(
          z.object({
            key: z.string(),
            normalized: z.string(),
            flat: z.string(),
          }),
        ),
        anomalies: z.object({
          firstNormalForm: z.object({ multiValueCells: z.number() }),
          update: z.object({
            customersWithTwoCities: z.number(),
            examples: z.array(
              z.object({ email: z.string(), cities: z.array(z.string()) }),
            ),
          }),
          insert: z.object({
            customersInFlat: z.number(),
            productsInFlat: z.number(),
          }),
          delete: z.object({
            customersWithOneOrder: z.number(),
            productsWithOneLine: z.number(),
          }),
        }),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      const { comparison, anomalies } = await forTenant(caller.orgId, (db) =>
        compareDesigns(db, question, caller.orgId),
      );
      const verdict = comparison.matches
        ? "Both designs return the same answer once the flat cells are split."
        : `The designs disagree on ${comparison.mismatches.length} key(s): ${comparison.mismatches
            .map((item) => `${item.key} (flat ${item.flat}, normalized ${item.normalized})`)
            .join("; ")}.`;
      const text = [
        `${question}: ${verdict}`,
        `${anomalies.firstNormalForm.multiValueCells} flat row(s) hold several values in one cell, so a plain query cannot read them without splitting first.`,
        `${anomalies.update.customersWithTwoCities} customer(s) have more than one city in the flat table; the normalized table stores one city per customer. ${
          anomalies.update.examples[0]
            ? `Example: ${anomalies.update.examples[0].email} appears as ${anomalies.update.examples[0].cities.join(" and ")}.`
            : ""
        }`,
        `The flat table can only record a customer or product that already has an order (${anomalies.insert.customersInFlat} customers, ${anomalies.insert.productsInFlat} products); the normalized tables can store them before they order.`,
        `Deleting a last order row in the flat table would erase customer and product facts: ${anomalies.delete.customersWithOneOrder} customer(s) have exactly one order and ${anomalies.delete.productsWithOneLine} product(s) exactly one line.`,
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        structuredContent: {
          question,
          matches: comparison.matches,
          normalized: comparison.normalized,
          flat: comparison.flat,
          mismatches: comparison.mismatches,
          anomalies,
        },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "List the members of the signed-in user's company with their role. Admin only: a member gets an error. Use this when the user asks who is on their team or who has admin rights.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        organizationId: z.string(),
        count: z.number(),
        members: z.array(
          z.object({
            userId: z.string(),
            name: z.string(),
            email: z.string(),
            role: z.string(),
            joinedAt: z.string(),
          }),
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      // Role is the caller's role re-read from D1 for this request.
      if (caller.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: "Forbidden: list_company_members requires the admin role. Ask an admin of your company to run it.",
            },
          ],
        };
      }

      const members = await listMembers(caller.orgId);
      const lines = members
        .map((member) => `- ${member.name} <${member.email}>: ${member.role}`)
        .join("\n");

      return {
        content: [
          {
            type: "text",
            text: `${members.length} member(s) in company ${caller.orgId}\n${lines}`,
          },
        ],
        structuredContent: {
          organizationId: caller.orgId,
          count: members.length,
          members,
        },
      };
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List Orders",
      description:
        "List the signed-in user's company orders, newest first, in small pages. Filter by order date range, customer id or product id. Pass the nextCursor from the previous call to get the next page; omit it to start again. Each row carries the order id, date, status, customer name, line count and total. Use this when the user asks to see, page through or search orders. Read-only.",
      inputSchema: z.object({
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Earliest order date, as YYYY-MM-DD (inclusive)"),
        to: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Latest order date, as YYYY-MM-DD (inclusive)"),
        customerId: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe("Only orders for this customer id"),
        productId: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe("Only orders that contain this product id"),
        cursor: z
          .string()
          .min(1)
          .max(512)
          .optional()
          .describe("The nextCursor returned by the previous list_orders call"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .default(10)
          .describe("Orders per page (default 10, max 25)"),
      }),
      outputSchema: z.object({
        count: z.number(),
        orders: z.array(rowSchema),
        nextCursor: z.string().nullable(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ from, to, customerId, productId, cursor, limit }) => {
      const page = await forTenant(caller.orgId, (db) =>
        listOrders(db, caller.orgId, {
          from,
          to,
          customerId,
          productId,
          cursor,
          limit,
        }),
      );
      const lines = page.orders.map(
        (order) =>
          `- ${order.order_id} ${order.order_date} ${order.status} ${order.customer} ${order.total}`,
      );
      return {
        content: [
          {
            type: "text",
            text: `${page.orders.length} order(s)${lines.length > 0 ? `\n${lines.join("\n")}` : ""}${
              page.nextCursor === null
                ? "\nNo more pages."
                : `\nNext page cursor: ${page.nextCursor}`
            }`,
          },
        ],
        structuredContent: {
          count: page.orders.length,
          orders: page.orders,
          nextCursor: page.nextCursor,
        },
      };
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Summarize the signed-in user's company sales by month, product or customer, with an optional order date range. Cancelled orders are excluded. Returns revenue as a decimal string plus order, unit or line counts, capped to 25 rows so it fits the model's context. Use this when the user asks for totals, revenue trends, best products or best customers. Read-only.",
      inputSchema: z.object({
        groupBy: z
          .enum(SUMMARY_GROUPS)
          .describe("Group totals by month, product or customer"),
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Earliest order date, as YYYY-MM-DD (inclusive)"),
        to: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Latest order date, as YYYY-MM-DD (inclusive)"),
      }),
      outputSchema: z.object({
        groupBy: z.enum(SUMMARY_GROUPS),
        count: z.number(),
        rows: z.array(rowSchema),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ groupBy, from, to }) => {
      const rows = await forTenant(caller.orgId, (db) =>
        salesSummary(db, caller.orgId, { groupBy, from, to }),
      );
      const lines = rows.map((row) =>
        Object.entries(row)
          .map(([key, value]) => `${key}=${value ?? "null"}`)
          .join(", "),
      );
      return {
        content: [
          {
            type: "text",
            text: `Sales by ${groupBy}: ${rows.length} row(s)${lines.length > 0 ? `\n${lines.join("\n")}` : ""}`,
          },
        ],
        structuredContent: { groupBy, count: rows.length, rows },
      };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Order",
      description:
        "Create one order for the signed-in user's company. Validates the customer and products, copies each product's current catalog price into the order line, and writes the order and all its lines in one transaction: either everything is saved or nothing is. Status defaults to pending. This writes data; confirm the customer, date and lines with the user before calling it. Check ids first with answer_business_question.",
      inputSchema: z.object({
        customerId: z
          .string()
          .min(1)
          .max(64)
          .describe("Customer id from the company's customer list"),
        orderDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .describe("Order date, as YYYY-MM-DD"),
        status: z
          .enum(ORDER_STATUSES)
          .default("pending")
          .describe("Order status (default pending)"),
        items: z
          .array(
            z.object({
              productId: z
                .string()
                .min(1)
                .max(64)
                .describe("Product id from the company's catalog"),
              quantity: z
                .number()
                .int()
                .min(1)
                .max(10000)
                .describe("Units ordered (1 to 10000)"),
            }),
          )
          .min(1)
          .max(50)
          .refine(
            (items) =>
              new Set(items.map((item) => item.productId)).size === items.length,
            { message: "Each product may appear only once; combine the quantities." },
          )
          .describe("Order lines, at most 50, each product once"),
      }),
      outputSchema: z.object({
        orderId: z.string(),
        orderDate: z.string(),
        status: z.string(),
        customerId: z.string(),
        total: z.string(),
        lines: z.array(
          z.object({
            productId: z.string(),
            quantity: z.number(),
            unitPrice: z.string(),
          }),
        ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customerId, orderDate, status, items }) => {
      try {
        const created = await forTenant(caller.orgId, (db) =>
          createOrder(db, caller.orgId, {
            customerId,
            orderDate,
            status,
            items,
          }),
        );
        return {
          content: [
            {
              type: "text",
              text: `Created ${created.orderId} for ${created.customerId} on ${created.orderDate}: ${created.lines.length} line(s), total ${created.total}.`,
            },
          ],
          structuredContent: created,
        };
      } catch (error) {
        // Only expected failures become a recoverable tool error; anything else
        // is a real fault and must surface raw.
        if (!(error instanceof RecoverableError)) throw error;
        return {
          isError: true,
          content: [{ type: "text" as const, text: error.message }],
        };
      }
    },
  );

  return server;
}

// Created once at module level; the factory builds a fresh McpServer per request
// and reads the caller that the auth wrapper attached to `authInfo.extra`.
const mcpHandler = createMcpHandler(
  (context) => createServer(callerFromAuthInfo(context.authInfo)),
  { route: "/mcp" },
);

function callerFromAuthInfo(authInfo: AuthInfo | undefined): Caller {
  const extra = authInfo?.extra as Partial<Caller> | undefined;
  if (
    typeof extra?.userId !== "string" ||
    typeof extra.orgId !== "string" ||
    typeof extra.role !== "string"
  ) {
    // Fail closed: an McpServer must never be built without a caller.
    throw new Error("Missing caller identity on the authenticated request");
  }
  return { userId: extra.userId, orgId: extra.orgId, role: extra.role };
}

function jsonRpcError(status: number, message: string): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32001, message },
      id: null,
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}

/**
 * Claims this server trusts after `requireMcpAuth` has verified the token.
 * `sub` is the user, `org_id` is the company stamped in at token issuance.
 */
interface AccessTokenClaims {
  sub?: unknown;
  org_id?: unknown;
  azp?: unknown;
  scope?: unknown;
}

async function handleAuthenticatedMcp(
  request: Request,
  claims: AccessTokenClaims,
): Promise<Response> {
  const userId = claims.sub;
  const orgId = claims.org_id;
  if (typeof userId !== "string" || typeof orgId !== "string") {
    return jsonRpcError(
      403,
      "The token does not name a user and a company. Reconnect the server and sign in again.",
    );
  }

  const role = await findMemberRole(userId, orgId);
  if (role === null) {
    return jsonRpcError(
      403,
      "You are no longer a member of this company. Reconnect the server and sign in again.",
    );
  }

  const authorization = request.headers.get("authorization") ?? "";
  return mcpHandler.fetch(request, {
    authInfo: {
      token: authorization.replace(/^\S+\s+/, ""),
      clientId: typeof claims.azp === "string" ? claims.azp : "",
      scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
      extra: { userId, orgId, role },
    },
  });
}

let protectedMcp: ((request: Request) => Promise<Response>) | undefined;

/**
 * The resource server side of OAuth: `requireMcpAuth` verifies the bearer
 * token against the auth instance's JWKS (signature, issuer, audience,
 * expiry) and answers a missing or invalid token with an RFC 9728
 * `WWW-Authenticate` challenge that points at the discovery document.
 */
function getProtectedMcp(): (request: Request) => Promise<Response> {
  protectedMcp ??= requireMcpAuth(getAuth(), handleAuthenticatedMcp, {
    resource: `${env.BETTER_AUTH_URL}/mcp`,
  });
  return protectedMcp;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Better Auth owns its API, the OAuth endpoints and the well-known
    // discovery documents, which must live outside the /api/auth base path.
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return getAuth().handler(request);
    }
    if (url.pathname === "/mcp") {
      return getProtectedMcp()(request);
    }

    // Minimal sign-in and consent screens: Better Auth's OAuth provider
    // redirects users here during the connector flow.
    try {
      if (url.pathname === "/sign-in") {
        if (request.method === "POST") return await handleSignIn(request);
        return renderSignInPage(url);
      }
      if (url.pathname === "/consent") {
        if (request.method === "POST") return await handleConsent(request);
        return await renderConsentPage(url);
      }
    } catch (error) {
      // Show Better Auth's own error body; a generic message would hide the cause.
      if (isAPIError(error)) {
        return new Response(JSON.stringify(error.body), {
          status: error.statusCode,
          headers: { "content-type": "application/json" },
        });
      }
      throw error;
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
