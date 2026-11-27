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
 * name a shared database: DATABASE_URL or DATABASE_URL_TEST.
 */
import { neon } from "@neondatabase/serverless";
import { databaseUrl } from "./dev-vars.mjs";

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

const binding = tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";
const sql = neon(databaseUrl(flag("--env") ?? "DATABASE_URL"));

const [row] = await sql.query(
  `INSERT INTO tenants (org_id, tier, hyperdrive_binding)
        VALUES ($1, $2, $3)
   ON CONFLICT (org_id)
     DO UPDATE SET tier = EXCLUDED.tier,
                   hyperdrive_binding = EXCLUDED.hyperdrive_binding
     RETURNING org_id, tier, hyperdrive_binding`,
  [orgId, tier, binding],
);

console.log(`tenant ${row.org_id} -> ${row.tier} (${row.hyperdrive_binding})`);
