import { env } from "cloudflare:workers";
import { forTenantOn, type Queryable } from "./db";
import type { TenantContext, Tier } from "./tenant";

/**
 * The tenant router. One place turns a resolved tenant context into the right
 * database, so no tool ever knows which tier it used:
 *
 * - `pool` companies share the step_08 database through the HYPERDRIVE config.
 * - `enterprise` companies use their own database through HYPERDRIVE_ENTERPRISE.
 *
 * Both routes run through `forTenantOn`, which sets the transaction-local
 * company id, the step schema and the row-level security policy, identical on
 * both sides. Being on the enterprise tier changes where the rows live, never
 * whether they are checked or which schema they are in.
 */
function connectionString(tier: Tier): string {
  switch (tier) {
    case "pool":
      return env.HYPERDRIVE.connectionString;
    case "enterprise":
      return env.HYPERDRIVE_ENTERPRISE.connectionString;
  }
}

export function withTenant<T>(
  ctx: Pick<TenantContext, "orgId" | "tier">,
  work: (db: Queryable) => Promise<T>,
): Promise<T> {
  return forTenantOn(connectionString(ctx.tier), ctx.orgId, work);
}

/**
 * Reads the company's tier from the control table in the shared database.
 *
 * The row is read as the company itself, so row-level security applies here
 * too. A company with no row is pooled: an unknown tenant must never be sent
 * to a dedicated database, and the shared database is the one that always has
 * the schema.
 */
export async function readTenantTier(orgId: string): Promise<Tier> {
  const { rows } = await forTenantOn(
    env.HYPERDRIVE.connectionString,
    orgId,
    (db) => db.query("SELECT tier FROM tenants WHERE org_id = $1", [orgId]),
  );
  return rows[0]?.tier === "enterprise" ? "enterprise" : "pool";
}
