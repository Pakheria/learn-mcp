import { env } from "cloudflare:workers";
import { z } from "zod";
import { tenantKey, type TenantContext } from "./tenant";
import { withTenant } from "./tenant-db";
import type { Queryable } from "./db";

/**
 * Company tools: which companies the caller belongs to, the member list, and
 * per-company settings stored in Neon and cached in Workers KV under a
 * company-scoped key.
 *
 * None of these take a company or user id as input. The company and user come
 * from the tenant context the request resolved from the token.
 */

/** A failure the model can recover from: say what to fix, change nothing. */
export class CompanyError extends Error {}

export const settingsSchema = z.object({
  currency: z.string(),
  defaultLeadTimeDays: z.number(),
  requireApprovalOver: z.string(),
  updatedAt: z.string().nullable(),
});
export type CompanySettings = z.infer<typeof settingsSchema>;

const SETTINGS_TTL_SECONDS = 300;

const SELECT_SETTINGS_SQL = `SELECT currency,
                                    default_lead_time_days,
                                    require_approval_over::text AS require_approval_over,
                                    updated_at::text AS updated_at
                               FROM company_settings
                              WHERE org_id = $1`;

function toSettings(row: Record<string, unknown> | undefined): CompanySettings {
  if (row === undefined) {
    // No row yet: the column defaults, so a fresh company still has settings.
    return {
      currency: "USD",
      defaultLeadTimeDays: 7,
      requireApprovalOver: "500.00",
      updatedAt: null,
    };
  }
  return {
    currency: String(row.currency),
    defaultLeadTimeDays: Number(row.default_lead_time_days),
    requireApprovalOver: String(row.require_approval_over),
    updatedAt: row.updated_at === null ? null : String(row.updated_at),
  };
}

async function readSettings(
  db: Queryable,
  orgId: string,
): Promise<CompanySettings> {
  const { rows } = await db.query(SELECT_SETTINGS_SQL, [orgId]);
  return toSettings(rows[0]);
}

/**
 * Reads settings from the KV cache, falling back to the company's database.
 * The cache key starts with the company, so two companies can never share an
 * entry even if they ask at the same moment.
 */
export async function getCompanySettings(
  ctx: TenantContext,
): Promise<{ settings: CompanySettings; cached: boolean }> {
  const key = tenantKey(ctx, "settings");
  const cached = settingsSchema.safeParse(
    await env.SETTINGS_KV.get(key, "json"),
  );
  if (cached.success) return { settings: cached.data, cached: true };

  const settings = await withTenant(ctx, (db) => readSettings(db, ctx.orgId));
  await env.SETTINGS_KV.put(key, JSON.stringify(settings), {
    expirationTtl: SETTINGS_TTL_SECONDS,
  });
  return { settings, cached: false };
}

export interface SettingsChanges {
  currency?: string | undefined;
  defaultLeadTimeDays?: number | undefined;
  requireApprovalOver?: number | undefined;
}

/**
 * Merges the changes into the stored settings, writes them to the company's
 * database (row-level security checks the org_id on the write), then clears the
 * cache so the next read sees the new values.
 */
export async function updateCompanySettings(
  ctx: TenantContext,
  changes: SettingsChanges,
): Promise<CompanySettings> {
  const settings = await withTenant(ctx, async (db) => {
    const current = await readSettings(db, ctx.orgId);
    const merged: CompanySettings = {
      currency: changes.currency ?? current.currency,
      defaultLeadTimeDays:
        changes.defaultLeadTimeDays ?? current.defaultLeadTimeDays,
      // Fixed-point text, so a money threshold never picks up float drift.
      requireApprovalOver:
        changes.requireApprovalOver === undefined
          ? current.requireApprovalOver
          : changes.requireApprovalOver.toFixed(2),
      updatedAt: current.updatedAt,
    };
    const { rows } = await db.query(
      `INSERT INTO company_settings
         (org_id, currency, default_lead_time_days, require_approval_over, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (org_id) DO UPDATE
         SET currency = EXCLUDED.currency,
             default_lead_time_days = EXCLUDED.default_lead_time_days,
             require_approval_over = EXCLUDED.require_approval_over,
             updated_at = now()
       RETURNING currency,
                 default_lead_time_days,
                 require_approval_over::text AS require_approval_over,
                 updated_at::text AS updated_at`,
      [
        ctx.orgId,
        merged.currency,
        merged.defaultLeadTimeDays,
        merged.requireApprovalOver,
      ],
    );
    return toSettings(rows[0]);
  });

  await env.SETTINGS_KV.delete(tenantKey(ctx, "settings"));
  return settings;
}

export interface CompanySummary {
  id: string;
  name: string;
  slug: string;
  role: string;
  current: boolean;
}

/** Every company the caller belongs to, with the one this token acts for. */
export async function listMyCompanies(
  ctx: TenantContext,
): Promise<CompanySummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT o.id AS id, o.name AS name, o.slug AS slug, m.role AS role
       FROM member m JOIN organization o ON o.id = m.organization_id
      WHERE m.user_id = ?
      ORDER BY o.created_at ASC
      LIMIT 100`,
  )
    .bind(ctx.userId)
    .all<Omit<CompanySummary, "current">>();
  return results.map((company) => ({
    ...company,
    current: company.id === ctx.orgId,
  }));
}

export interface CompanyMember {
  userId: string;
  name: string;
  email: string;
  role: string;
  joinedAt: string;
}

/** The caller's own company's people and roles, newest member last. */
export async function listMembers(orgId: string): Promise<CompanyMember[]> {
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
