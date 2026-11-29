import { env } from "cloudflare:workers";
import { readTenantTier } from "./tenant-db";

/**
 * The tenant context: who is calling, which company the call acts for, what
 * they may do there, and where that company's rows live.
 *
 * It is resolved once per request from the verified token (the company and
 * user) and from D1 (the current role). Tool arguments never supply any of it,
 * so no model output can change which company's data a call touches.
 */

export const TIERS = ["pool", "enterprise"] as const;
export type Tier = (typeof TIERS)[number];

export interface TenantContext {
  orgId: string;
  userId: string;
  role: string;
  tier: Tier;
}

/**
 * What every background message, Workflow run, task and event carries. Later
 * steps re-check `orgId` and `userId` against D1 before acting, because
 * membership may have changed since the work was queued.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

/**
 * Ids come from Better Auth and from generated keys, never from a model, so a
 * conservative character set is enough. Rejecting the separator and the empty
 * string keeps a composed name unambiguous.
 */
function keyPart(value: string, label: string): string {
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(value)) {
    throw new Error(`${label} must be 1-128 characters of A-Z a-z 0-9 _ . -`);
  }
  return value;
}

/**
 * A name that starts with the company: `org:<orgId>:<parts joined by :>`.
 * Two companies can never produce the same key, so one company's cached
 * settings, Durable Object or queue message cannot be read by another.
 */
export function tenantKey(
  ctx: Pick<TenantContext, "orgId">,
  ...parts: Array<string | number>
): string {
  if (parts.length === 0) {
    throw new Error("tenantKey needs at least one part after the company");
  }
  const suffix = parts
    .map((part) => keyPart(String(part), "tenant key part"))
    .join(":");
  return `org:${keyPart(ctx.orgId, "orgId")}:${suffix}`;
}

/**
 * `org:<orgId>:user:<userId>` for per-user state, or `org:<orgId>` for state
 * that belongs to the company as a whole. Used for Durable Object names from
 * step 11 on.
 */
export function tenantObjectName(ctx: {
  orgId: string;
  userId?: string | null;
}): string {
  const orgId = keyPart(ctx.orgId, "orgId");
  return ctx.userId
    ? `org:${orgId}:user:${keyPart(ctx.userId, "userId")}`
    : `org:${orgId}`;
}

export function isAdmin(ctx: Pick<TenantContext, "role">): boolean {
  return ctx.role === "admin";
}

/**
 * Reads the caller's current role in this company from D1. The role in the
 * token is only a hint: re-reading it here means a removed member or a demoted
 * admin loses access on the very next call, not when the token expires.
 */
export async function findMemberRole(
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

export interface ResolvedTenant {
  ctx: TenantContext | null;
  /** Why resolution failed, for a clear 403 instead of a bare null. */
  reason?: "not_a_member";
}

/**
 * Resolves the whole context for one request. The company and user come from
 * the verified token; the role comes from D1; the tier comes from the tenants
 * control table in the shared database, defaulting to pool when no row exists.
 */
export async function resolveTenant(
  userId: string,
  orgId: string,
): Promise<ResolvedTenant> {
  const [role, tier] = await Promise.all([
    findMemberRole(userId, orgId),
    readTenantTier(orgId),
  ]);
  if (role === null) return { ctx: null, reason: "not_a_member" };
  return { ctx: { userId, orgId, role, tier } };
}
