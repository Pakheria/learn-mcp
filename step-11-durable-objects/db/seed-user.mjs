#!/usr/bin/env node
/**
 * Copies the org_demo sales data into another company, so a signed-in user's
 * own company sees the demo data. Safe to rerun: every insert skips a row that
 * already exists.
 *
 *   node db/seed-user.mjs <orgId>
 *   node db/seed-user.mjs <orgId> --env ENTERPRISE_DATABASE_URL
 *
 * The step schema comes from STEP_SCHEMA in .dev.vars, is validated here, and
 * is set as the transaction-local search_path. The copy itself lives in
 * db/copy-org.mjs and uses unqualified table names.
 *
 * Find your org id in D1 with:
 *   wrangler d1 execute learn-mcp-shared-auth --remote \
 *     --command "SELECT organization_id FROM member WHERE user_id = '<userId>'"
 */
import { Client } from "pg";
import { copyOrgQueries } from "./copy-org.mjs";
import { databaseUrl, loadDevVars } from "./dev-vars.mjs";

const envFlag = process.argv.indexOf("--env");
const envName = envFlag === -1 ? "DATABASE_URL" : process.argv[envFlag + 1];
if (!envName || envName.startsWith("--")) {
  throw new Error("--env needs a variable name, such as ENTERPRISE_DATABASE_URL");
}

const orgId = process.argv.find(
  (arg, index) => index > 1 && arg !== "--env" && process.argv[index - 1] !== "--env",
);
if (!orgId || orgId.startsWith("--")) {
  throw new Error("Usage: node db/seed-user.mjs <orgId> [--env DATABASE_URL]");
}
if (orgId === "org_demo") {
  throw new Error("org_demo already holds the demo data; pass your own company's org id.");
}

const vars = loadDevVars();
const schema = process.env.STEP_SCHEMA ?? vars.STEP_SCHEMA;
if (schema === undefined || !/^step_[0-9]{2}$/.test(schema)) {
  throw new Error("STEP_SCHEMA must look like step_09.");
}

async function connect() {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    const client = new Client({
      connectionString: databaseUrl(envName),
      connectionTimeoutMillis: 15_000,
    });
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

const client = await connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('search_path', $1, true)", [
    `${schema}, public`,
  ]);
  for (const query of copyOrgQueries(orgId)) {
    await client.query(query.text, query.params);
  }

  const counts = await client.query(
    `SELECT 'customers' AS table_name, count(*)::int AS rows FROM customers WHERE org_id = $1
     UNION ALL SELECT 'categories', count(*)::int FROM categories WHERE org_id = $1
     UNION ALL SELECT 'products', count(*)::int FROM products WHERE org_id = $1
     UNION ALL SELECT 'orders', count(*)::int FROM orders WHERE org_id = $1
     UNION ALL SELECT 'order_items', count(*)::int FROM order_items WHERE org_id = $1`,
    [orgId],
  );
  await client.query("COMMIT");

  console.log(`seeded ${orgId} from org_demo in ${schema} (${envName})`);
  for (const row of counts.rows) console.log(`  ${row.table_name}: ${row.rows}`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  throw error;
} finally {
  await client.end();
}
