#!/usr/bin/env node
/**
 * Moves one company between isolation tiers in the tenants control table.
 * This is an operator action, not an MCP tool: no tool may change which
 * company a caller acts in, or where its data lives.
 *
 *   node db/set-tier.mjs --org org_abc --tier enterprise
 *   node db/set-tier.mjs --org org_abc --tier enterprise --env DATABASE_URL_TEST
 *
 * The tenants table is read from the shared (pool) database, so `--env` must
 * name a shared database: DATABASE_URL or DATABASE_URL_TEST. The step schema
 * comes from STEP_SCHEMA and is set as the transaction-local search_path.
 */
import { Client } from "pg";
import { databaseUrl, loadDevVars } from "./dev-vars.mjs";

function flag(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const orgId = flag("--org");
const tier = flag("--tier");
if (!orgId || !tier) {
  throw new Error("Usage: node db/set-tier.mjs --org <orgId> --tier pool|enterprise");
}
if (tier !== "pool" && tier !== "enterprise") {
  throw new Error("--tier must be pool or enterprise");
}

const vars = loadDevVars();
const schema = process.env.STEP_SCHEMA ?? vars.STEP_SCHEMA;
if (schema === undefined || !/^step_[0-9]{2}$/.test(schema)) {
  throw new Error("STEP_SCHEMA must look like step_08.");
}

const binding = tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";
const connectionString = databaseUrl(flag("--env") ?? "DATABASE_URL");

const client = new Client({
  connectionString,
  connectionTimeoutMillis: 15_000,
});
client.on("error", () => undefined);
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('search_path', $1, true)", [
    `${schema}, public`,
  ]);
  const { rows } = await client.query(
    `INSERT INTO tenants (org_id, tier, hyperdrive_binding)
          VALUES ($1, $2, $3)
     ON CONFLICT (org_id)
       DO UPDATE SET tier = EXCLUDED.tier,
                     hyperdrive_binding = EXCLUDED.hyperdrive_binding
       RETURNING org_id, tier, hyperdrive_binding`,
    [orgId, tier, binding],
  );
  await client.query("COMMIT");
  const row = rows[0];
  console.log(`tenant ${row.org_id} -> ${row.tier} (${row.hyperdrive_binding}) in ${schema}`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  throw error;
} finally {
  await client.end();
}
