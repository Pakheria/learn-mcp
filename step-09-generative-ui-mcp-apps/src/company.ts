import { env } from "cloudflare:workers";
import { getOrgAdapter } from "better-auth/plugins/organization";
import type { User } from "better-auth/types";
import { z } from "zod";
import { getAuth } from "./auth";
import { tenantKey, type TenantContext } from "./tenant";
import { withTenant } from "./tenant-db";
import type { Queryable } from "./db";

/**
 * The company tools: which companies the caller belongs to, per-company
 * settings (stored in Neon, cached in Workers KV under a company-scoped key),
 * and membership changes through Better Auth's organization plugin.
 *
 * None of these take a company or user id as input. The company and user come
 * from the tenant context the request resolved from the token.
 */

/** A failure the model can recover from: say what to fix, change nothing. */
export class CompanyError extends Error {}

export const MEMBER_ROLES = ["member", "admin"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const settingsSchema = z.object({
  currency: z.string(),
  fiscalYearStart: z.number(),
  salesThreshold: z.string(),
  updatedAt: z.string().nullable(),
});
export type CompanySettings = z.infer<typeof settingsSchema>;

const SETTINGS_TTL_SECONDS = 300;

const SELECT_SETTINGS_SQL = `SELECT currency,
                                    fiscal_year_start,
                                    sales_threshold::text AS sales_threshold,
                                    updated_at::text AS updated_at
                               FROM company_settings
                              WHERE org_id = $1`;

function toSettings(row: Record<string, unknown> | undefined): CompanySettings {
  if (row === undefined) {
    // No row yet: the column defaults, so a fresh company still has settings.
    return {
      currency: "USD",
      fiscalYearStart: 1,
      salesThreshold: "0.00",
      updatedAt: null,
    };
  }
  return {
    currency: String(row.currency),
    fiscalYearStart: Number(row.fiscal_year_start),
    salesThreshold: String(row.sales_threshold),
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
  fiscalYearStart?: number | undefined;
  salesThreshold?: number | undefined;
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
      fiscalYearStart: changes.fiscalYearStart ?? current.fiscalYearStart,
      // Fixed-point text, so a sales threshold never picks up float drift.
      salesThreshold:
        changes.salesThreshold === undefined
          ? current.salesThreshold
          : changes.salesThreshold.toFixed(2),
      updatedAt: current.updatedAt,
    };
    const { rows } = await db.query(
      `INSERT INTO company_settings
         (org_id, currency, fiscal_year_start, sales_threshold, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (org_id) DO UPDATE
         SET currency = EXCLUDED.currency,
             fiscal_year_start = EXCLUDED.fiscal_year_start,
             sales_threshold = EXCLUDED.sales_threshold,
             updated_at = now()
       RETURNING currency,
                 fiscal_year_start,
                 sales_threshold::text AS sales_threshold,
                 updated_at::text AS updated_at`,
      [
        ctx.orgId,
        merged.currency,
        merged.fiscalYearStart,
        merged.salesThreshold,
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

/**
 * Better Auth's plugin types are generic over the concrete auth instance, and
 * the instance's inferred options are narrower than the plugin's base type, so
 * the context needs a cast. The cast changes types only: the value is the real
 * AuthContext the instance uses.
 */
type OrgAdapterContext = Parameters<typeof getOrgAdapter>[0];

async function orgAdapter() {
  const context = (await getAuth().$context) as unknown as OrgAdapterContext;
  return getOrgAdapter(context);
}

async function inviter(ctx: TenantContext): Promise<User> {
  const row = await env.DB.prepare(
    `SELECT id, email, name, email_verified, image, created_at, updated_at
       FROM user WHERE id = ?`,
  )
    .bind(ctx.userId)
    .first<{
      id: string;
      email: string;
      name: string;
      email_verified: number;
      image: string | null;
      created_at: number;
      updated_at: number;
    }>();
  if (row === null) throw new CompanyError("The signed-in user no longer exists.");
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    emailVerified: Boolean(row.email_verified),
    image: row.image,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export interface Invitation {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
}

/**
 * Creates a real Better Auth invitation row, so the invitee can accept it
 * through Better Auth's own accept-invitation endpoint. The duplicate checks
 * mirror the plugin's route, because this tool calls the adapter directly (the
 * MCP caller has no browser session for the plugin's HTTP route to read).
 */
export async function inviteMember(
  ctx: TenantContext,
  email: string,
  role: MemberRole,
): Promise<Invitation> {
  const adapter = await orgAdapter();
  const normalized = email.trim().toLowerCase();

  const member = await adapter.findMemberByEmail({
    email: normalized,
    organizationId: ctx.orgId,
  });
  if (member !== null) {
    throw new CompanyError(`${normalized} is already a member of this company.`);
  }
  const pending = await adapter.findPendingInvitation({
    email: normalized,
    organizationId: ctx.orgId,
  });
  if (pending.length > 0) {
    throw new CompanyError(
      `${normalized} already has a pending invitation to this company.`,
    );
  }

  const invitation = await adapter.createInvitation({
    invitation: {
      email: normalized,
      role,
      organizationId: ctx.orgId,
      teamIds: [],
    },
    user: await inviter(ctx),
  });
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    expiresAt: new Date(invitation.expiresAt).toISOString(),
  };
}

export interface RemovedMember {
  email: string;
  role: string;
}

/**
 * Removes a member from the company. The caller is an admin by the time this
 * runs; the checks below mirror the plugin route's guards (no self-removal, no
 * removing the last admin) because removing the last admin would lock the
 * company out.
 *
 * The target's token keeps its `org_id` claim, but the next request re-reads
 * `member` in D1, finds no row, and is refused before any tool runs.
 */
export async function removeMember(
  ctx: TenantContext,
  email: string,
): Promise<RemovedMember> {
  const adapter = await orgAdapter();
  const normalized = email.trim().toLowerCase();

  if (normalized === (await inviter(ctx)).email.toLowerCase()) {
    throw new CompanyError(
      "You cannot remove yourself with this tool. Ask another admin to do it.",
    );
  }

  const target = await adapter.findMemberByEmail({
    email: normalized,
    organizationId: ctx.orgId,
  });
  if (target === null) {
    throw new CompanyError(`${normalized} is not a member of this company.`);
  }

  if (target.role === "admin") {
    const { members } = await adapter.listMembers({
      organizationId: ctx.orgId,
    });
    const admins = members.filter((member) => member.role === "admin");
    if (admins.length <= 1) {
      throw new CompanyError(
        "This is the company's last admin. Make another member an admin first.",
      );
    }
  }

  await adapter.deleteMember({
    memberId: target.id,
    organizationId: ctx.orgId,
    userId: target.userId,
  });
  return { email: normalized, role: target.role };
}
