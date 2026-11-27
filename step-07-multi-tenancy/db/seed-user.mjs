#!/usr/bin/env node
/**
 * Copies the org_demo sales data into another company, so a signed-in user's
 * own company sees the demo data. Safe to rerun: every insert skips a row that
 * already exists.
 *
 *   node db/seed-user.mjs <orgId>
 *
 * Find your org id in D1 with:
 *   wrangler d1 execute learn-mcp-step-05-auth --remote \
 *     --command "SELECT organization_id FROM member WHERE user_id = '<userId>'"
 */
import { neon } from "@neondatabase/serverless";
import { copyOrgQueries } from "./copy-org.mjs";
import { databaseUrl } from "./dev-vars.mjs";

const orgId = process.argv[2];
if (!orgId || orgId.startsWith("--")) {
  throw new Error("Usage: node db/seed-user.mjs <orgId>");
}
if (orgId === "org_demo") {
  throw new Error("org_demo already holds the demo data; pass your own company's org id.");
}

const sql = neon(databaseUrl());

await sql.transaction(
  copyOrgQueries(orgId).map((query) => sql.query(query.text, query.params)),
);

const counts = await sql.query(
  `SELECT 'customers' AS table_name, count(*)::int AS rows FROM customers WHERE org_id = $1
   UNION ALL SELECT 'categories', count(*)::int FROM categories WHERE org_id = $1
   UNION ALL SELECT 'products', count(*)::int FROM products WHERE org_id = $1
   UNION ALL SELECT 'orders', count(*)::int FROM orders WHERE org_id = $1
   UNION ALL SELECT 'order_items', count(*)::int FROM order_items WHERE org_id = $1`,
  [orgId],
);

console.log(`seeded ${orgId} from org_demo`);
for (const row of counts) console.log(`  ${row.table_name}: ${row.rows}`);
