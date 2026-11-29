import { env } from "cloudflare:workers";
import type { TenantContext } from "./tenant";
import { readTenantTier, withTenant } from "./tenant-db";

/**
 * Step 20: plans, usage limits and Stripe.
 *
 * The plan lives in Neon, one row per company, under the same row-level
 * security policy as every other business table. Usage is counted in a Durable
 * Object named from the company id, so one company's calls never count against
 * another's. Payment happens on Stripe's own page; the server only records a
 * Checkout session for the signed-in company and changes the plan when a
 * signature-checked webhook says so.
 */

export const PLAN_IDS = ["free", "pro", "team"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface PlanDefinition {
  id: PlanId;
  name: string;
  /** Billable tool calls per calendar month, counted per company. */
  monthlyCalls: number;
  /** Whether the plan includes the durable sales-report Workflow. */
  reports: boolean;
  /** Monthly price in whole US dollars; display copy only. */
  priceUsd: number;
}

export const PLANS: Record<PlanId, PlanDefinition> = {
  free: {
    id: "free",
    name: "Free",
    monthlyCalls: 200,
    reports: false,
    priceUsd: 0,
  },
  pro: {
    id: "pro",
    name: "Pro",
    monthlyCalls: 5_000,
    reports: true,
    priceUsd: 49,
  },
  team: {
    id: "team",
    name: "Team",
    monthlyCalls: 20_000,
    reports: true,
    priceUsd: 149,
  },
};

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_IDS as readonly string[]).includes(value);
}

/** A failure the model can recover from: say what is missing, change nothing. */
export class BillingError extends Error {}

export function planAllowsReports(plan: PlanId): boolean {
  return PLANS[plan].reports;
}

/**
 * The numbered upgrade path is the fallback that works in every client, since
 * a URL-mode elicitation needs a host that supports elicitation.
 */
export function upgradeHint(plan: PlanId): string {
  if (plan === "team") return "This company is already on the Team plan.";
  const next = plan === "free" ? "pro" : "team";
  const stripe = env.STRIPE_SECRET_KEY
    ? "Call upgrade_plan to open Stripe Checkout."
    : "Stripe is not configured on this server (STRIPE_SECRET_KEY is missing), so no Checkout page can be created yet.";
  return `Upgrade to the ${PLANS[next].name} plan (${PLANS[next].monthlyCalls.toLocaleString("en-US")} calls per month). ${stripe}`;
}

// ----- reading and writing the plan -----

export interface CompanyPlan {
  plan: PlanId;
  updatedAt: string | null;
}

function toPlan(row: Record<string, unknown> | undefined): CompanyPlan {
  return {
    plan: isPlanId(row?.plan) ? row.plan : "free",
    updatedAt:
      row?.updated_at === null || row?.updated_at === undefined
        ? null
        : String(row.updated_at),
  };
}

/** The company's plan, read under its own row-level security policy. */
export async function getCompanyPlan(
  ctx: Pick<TenantContext, "orgId" | "tier">,
): Promise<CompanyPlan> {
  const { rows } = await withTenant(ctx, (db) =>
    db.query(
      "SELECT plan, updated_at::text AS updated_at FROM company_plans WHERE org_id = $1",
      [ctx.orgId],
    ),
  );
  return toPlan(rows[0]);
}

/** The same read for background work, which starts from an org id alone. */
export async function getPlanByOrg(orgId: string): Promise<CompanyPlan> {
  const tier = await readTenantTier(orgId);
  return getCompanyPlan({ orgId, tier });
}

/**
 * Writes the plan only when the event is at least as new as the one already
 * applied. Returns the plan that now stands, so a late event is visibly a
 * no-op rather than silently winning.
 */
async function applyPlan(
  orgId: string,
  plan: PlanId,
  eventCreatedMs: number,
): Promise<{ applied: boolean; plan: PlanId }> {
  const tier = await readTenantTier(orgId);
  return withTenant({ orgId, tier }, async (db) => {
    const { rows } = await db.query(
      `INSERT INTO company_plans (org_id, plan, plan_updated_at, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (org_id) DO UPDATE
         SET plan = EXCLUDED.plan,
             plan_updated_at = EXCLUDED.plan_updated_at,
             updated_at = now()
       WHERE company_plans.plan_updated_at <= EXCLUDED.plan_updated_at
       RETURNING plan`,
      [orgId, plan, eventCreatedMs],
    );
    const current = await db.query(
      "SELECT plan FROM company_plans WHERE org_id = $1",
      [orgId],
    );
    return {
      applied: rows.length > 0,
      plan: isPlanId(current.rows[0]?.plan) ? current.rows[0].plan : "free",
    };
  });
}

/** Direct plan write for tests and an operator's cancellation. */
export async function setCompanyPlan(
  orgId: string,
  plan: PlanId,
  updatedAtMs = Date.now(),
): Promise<void> {
  await applyPlan(orgId, plan, updatedAtMs);
}

// ----- Checkout sessions -----

const SESSION_PREFIX = "billing:session:";
const SUBSCRIPTION_PREFIX = "billing:subscription:";

interface SessionMapping {
  orgId: string;
  plan: "pro" | "team";
  userId: string;
}

/**
 * Records the session against the company in Neon, and keeps the session id's
 * company in KV so the webhook can resolve the tenant before it opens a
 * transaction. The KV value names the company and plan only; no business row.
 */
export async function recordCheckoutSession(
  ctx: TenantContext,
  sessionId: string,
  plan: "pro" | "team",
): Promise<void> {
  await withTenant(ctx, (db) =>
    db.query(
      `INSERT INTO billing_checkout_sessions (org_id, session_id, user_id, plan)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING`,
      [ctx.orgId, sessionId, ctx.userId, plan],
    ),
  );
  await env.SETTINGS_KV.put(
    `${SESSION_PREFIX}${sessionId}`,
    JSON.stringify({ orgId: ctx.orgId, plan, userId: ctx.userId } satisfies SessionMapping),
  );
}

async function readSessionMapping(sessionId: string): Promise<SessionMapping | null> {
  const value = await env.SETTINGS_KV.get<SessionMapping>(
    `${SESSION_PREFIX}${sessionId}`,
    "json",
  );
  if (value === null || typeof value.orgId !== "string") return null;
  if (value.plan !== "pro" && value.plan !== "team") return null;
  return value;
}

interface CheckoutSession {
  sessionId: string;
  url: string;
}

/**
 * Creates a Stripe Checkout session for the signed-in company. The request is
 * made with the server's secret key, so the browser and the model never see
 * card details or the key. With no key the call fails closed with a message
 * that names the missing secret, and nothing is recorded.
 */
export async function createCheckoutSession(
  ctx: TenantContext,
  plan: "pro" | "team",
): Promise<CheckoutSession> {
  const key = env.STRIPE_SECRET_KEY;
  if (key === undefined || key.trim() === "") {
    throw new BillingError(
      "Stripe is not configured: the STRIPE_SECRET_KEY secret is missing on this Worker. Run `wrangler secret put STRIPE_SECRET_KEY` with a test-mode key, then try again. Nothing was charged.",
    );
  }
  const price = plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;
  if (price === undefined || price.trim() === "") {
    throw new BillingError(
      `Stripe is not configured for the ${plan} plan: set the STRIPE_PRICE_${plan.toUpperCase()} variable to the Stripe price id. Nothing was charged.`,
    );
  }

  const base = env.BETTER_AUTH_URL;
  const body = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": price,
    "line_items[0][quantity]": "1",
    success_url: `${base}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/billing/cancel`,
    client_reference_id: ctx.orgId,
  });

  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const payload = (await response.json().catch(() => null)) as
    | { id?: string; url?: string; error?: { message?: string } }
    | null;
  if (!response.ok || typeof payload?.id !== "string" || typeof payload.url !== "string") {
    // Show Stripe's own status and message; a friendly rewrite would hide the
    // cause an operator needs.
    throw new BillingError(
      `Stripe Checkout failed: HTTP ${response.status} ${payload?.error?.message ?? "no details"}`,
    );
  }

  await recordCheckoutSession(ctx, payload.id, plan);
  return { sessionId: payload.id, url: payload.url };
}

// ----- webhook -----

interface StripeEvent {
  id: string;
  type: string;
  created?: number;
  data?: { object?: Record<string, unknown> };
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function sameHex(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) {
    difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return difference === 0;
}

/**
 * Stripe signs `t.body` with the endpoint's signing secret (HMAC-SHA256) and
 * sends `stripe-signature: t=...,v1=...`. A timestamp older than five minutes
 * is refused so a captured request cannot be replayed later.
 */
export async function verifyStripeSignature(
  body: string,
  header: string | null,
  secret: string,
  nowMs = Date.now(),
): Promise<boolean> {
  if (header === null) return false;
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key === "t") timestamp = value;
    if (key === "v1") signatures.push(value);
  }
  if (!/^\d+$/.test(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > 300) return false;

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  const expected = hex(mac);
  return signatures.some((signature) => sameHex(expected, signature));
}

async function applyEvent(
  orgId: string,
  event: StripeEvent,
  plan: PlanId,
  createdMs: number,
): Promise<{ applied: boolean; reason?: string; plan: PlanId }> {
  const tier = await readTenantTier(orgId);
  return withTenant({ orgId, tier }, async (db) => {
    // The event id is the idempotency key. A second delivery inserts nothing
    // and must not touch the plan.
    const inserted = await db.query(
      `INSERT INTO billing_events (org_id, event_id, name, event_created)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id, event_id) DO NOTHING
       RETURNING event_id`,
      [orgId, event.id, event.type, createdMs],
    );
    if (inserted.rows.length === 0) {
      return { applied: false, reason: "duplicate event", plan };
    }
    const written = await db.query(
      `INSERT INTO company_plans (org_id, plan, plan_updated_at, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (org_id) DO UPDATE
         SET plan = EXCLUDED.plan,
             plan_updated_at = EXCLUDED.plan_updated_at,
             updated_at = now()
       WHERE company_plans.plan_updated_at <= EXCLUDED.plan_updated_at
       RETURNING plan`,
      [orgId, plan, createdMs],
    );
    if (written.rows.length === 0) {
      return { applied: false, reason: "older than the current plan", plan };
    }
    return { applied: true, plan };
  });
}

/**
 * Applies one signature-checked event. The company comes only from the stored
 * Checkout session or subscription mapping, never from the event's metadata,
 * so a session for company A cannot change company B's plan.
 */
export async function applyStripeEvent(event: StripeEvent): Promise<{
  applied: boolean;
  reason?: string;
  plan?: PlanId;
}> {
  const createdMs =
    typeof event.created === "number" ? event.created * 1000 : Date.now();
  const object = event.data?.object ?? {};

  if (event.type === "checkout.session.completed") {
    const sessionId = typeof object.id === "string" ? object.id : null;
    if (sessionId === null) return { applied: false, reason: "no session id" };
    const mapping = await readSessionMapping(sessionId);
    if (mapping === null) {
      return { applied: false, reason: "unknown Checkout session; nothing changed" };
    }
    const subscription =
      typeof object.subscription === "string" ? object.subscription : null;
    if (subscription !== null) {
      await env.SETTINGS_KV.put(`${SUBSCRIPTION_PREFIX}${subscription}`, mapping.orgId);
    }
    return applyEvent(mapping.orgId, event, mapping.plan, createdMs);
  }

  if (event.type === "customer.subscription.deleted") {
    const subscriptionId = typeof object.id === "string" ? object.id : null;
    if (subscriptionId === null) return { applied: false, reason: "no subscription id" };
    const orgId = await env.SETTINGS_KV.get(`${SUBSCRIPTION_PREFIX}${subscriptionId}`);
    if (orgId === null) {
      return { applied: false, reason: "unknown subscription; nothing changed" };
    }
    // Cancellation drops the company to Free. Queued work re-checks the plan
    // at its next run-time step and stops.
    return applyEvent(orgId, event, "free", createdMs);
  }

  return { applied: false, reason: `ignored event type ${event.type}` };
}

function webhookJson(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

/** The Stripe webhook endpoint: verify first, then apply exactly once. */
export async function handleStripeWebhook(request: Request): Promise<Response> {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (secret === undefined || secret.trim() === "") {
    return webhookJson(500, {
      error:
        "STRIPE_WEBHOOK_SECRET is not set on this Worker, so no event can be verified. Set it with `wrangler secret put STRIPE_WEBHOOK_SECRET`.",
    });
  }
  const body = await request.text();
  if (!(await verifyStripeSignature(body, request.headers.get("stripe-signature"), secret))) {
    return webhookJson(400, { error: "invalid Stripe signature" });
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(body) as StripeEvent;
  } catch {
    return webhookJson(400, { error: "body is not JSON" });
  }
  if (typeof event.id !== "string" || typeof event.type !== "string") {
    return webhookJson(400, { error: "not a Stripe event" });
  }

  const result = await applyStripeEvent(event);
  return webhookJson(200, { received: true, ...result });
}
