import { env } from "cloudflare:workers";
import { getCompanySettings } from "./company";
import { runSpan } from "./observability";
import { readTenantTier, withTenant } from "./tenant-db";
import { tenantObjectName, type TenantContext } from "./tenant";
import type { RecordsView } from "./views";

/**
 * The MCP Events extension (`io.modelcontextprotocol/events`).
 *
 * Like Tasks, this SDK version has no Events runtime, so the methods are
 * answered here, ahead of the SDK handler:
 *
 * - `events/list`     the two event types and their schemas
 * - `events/poll`     cursor based reads from the company's own event log
 * - `events/subscribe` / `events/unsubscribe`  webhook delivery with a TTL
 *
 * The event log lives in Neon under row-level security, so a poll can only
 * ever read the caller's company. Webhook delivery is fanned out through a
 * Queue: the tool call only writes the row and enqueues a message, so a slow
 * callback never blocks `create_order`.
 */

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

const EVENT_NAMES = ["order.created", "sales.threshold_reached"] as const;
type EventName = (typeof EVENT_NAMES)[number];

const DEFAULT_POLL_MS = 15_000;
const DEFAULT_MAX_EVENTS = 50;
const MAX_EVENTS = 200;
const DEFAULT_TTL_MS = 60 * 60 * 1000;
const MIN_TTL_MS = 60 * 1000;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;

export interface JsonRpcCall {
  id: string | number | null;
  method: string;
  params: Record<string, unknown>;
}

interface Occurrence {
  eventId: string;
  name: string;
  timestamp: string;
  data: unknown;
}

export interface EventMessage {
  orgId: string;
  eventId: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rpcResult(id: string | number | null, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, result });
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): Response {
  return Response.json({
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  });
}

function isEventName(value: unknown): value is EventName {
  return typeof value === "string" && (EVENT_NAMES as readonly string[]).includes(value);
}

const EVENT_TYPES = [
  {
    name: "order.created",
    description:
      "Fires when an order is created for the caller's company. The payload names the order, the customer and the total, never the full customer record.",
    delivery: ["poll", "webhook"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: {
      type: "object",
      properties: {
        orderId: { type: "string" },
        customerId: { type: "string" },
        customerName: { type: "string" },
        total: { type: "string" },
      },
      required: ["orderId", "customerId", "customerName", "total"],
    },
  },
  {
    name: "sales.threshold_reached",
    description:
      "Fires once per month when the company's month-to-date sales reach its configured threshold.",
    delivery: ["poll", "webhook"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: {
      type: "object",
      properties: {
        month: { type: "string", description: "YYYY-MM" },
        total: { type: "string" },
        threshold: { type: "string" },
      },
      required: ["month", "total", "threshold"],
    },
  },
];

// ----- writing events -----

/**
 * Inserts one event for the caller's company and, only when it is new, asks the
 * Queue to deliver it to webhooks. The event id is stable, so a retried write
 * or a second report of the same crossing is ignored by the unique index.
 */
async function insertEvent(
  caller: TenantContext,
  eventId: string,
  name: EventName,
  data: Record<string, unknown>,
): Promise<boolean> {
  const inserted = await withTenant(caller, async (db) => {
    const result = await db.query(
      `INSERT INTO events (org_id, event_id, name, payload)
       VALUES ($1,$2,$3,$4::jsonb)
       ON CONFLICT (org_id, event_id) DO NOTHING
       RETURNING seq`,
      [caller.orgId, eventId, name, JSON.stringify(data)],
    );
    return result.rows.length > 0;
  });
  if (inserted) {
    await runSpan(
      "queue.send",
      { "messaging.system": "cloudflare-queues", "messaging.binding": "EVENT_DELIVERY" },
      () => env.EVENT_DELIVERY.send({ orgId: caller.orgId, eventId }),
    );
  }
  return inserted;
}

export interface CreatedOrder {
  orderId: string;
  customerId: string;
  total: string;
  orderDate: string;
}

/**
 * Emits `order.created`, then checks whether this order crossed the company's
 * sales threshold for the order's month. The threshold marker lives in the
 * caller's Durable Object so one user's order stream does not re-emit the same
 * crossing on every later order.
 */
export async function emitOrderCreated(
  caller: TenantContext,
  order: CreatedOrder,
): Promise<void> {
  const month = order.orderDate.slice(0, 7);
  const monthStart = `${month}-01`;
  const { settings } = await getCompanySettings(caller);
  const threshold = Number(settings.salesThreshold);

  const facts = await withTenant(caller, async (db) => {
    const customer = await db.query(
      `SELECT name FROM customers WHERE org_id=$1 AND customer_id=$2`,
      [caller.orgId, order.customerId],
    );
    const monthTotal = await db.query(
      `SELECT coalesce(sum(oi.quantity * oi.unit_price), 0)::text AS total
         FROM orders o
         JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id=$1 AND o.order_date >= $2::date
          AND o.order_date < ($2::date + interval '1 month')
          AND o.status <> 'cancelled'`,
      [caller.orgId, monthStart],
    );
    return {
      customerName: String(customer.rows[0]?.name ?? order.customerId),
      monthTotal: String(monthTotal.rows[0]?.total ?? "0"),
    };
  });

  await insertEvent(caller, `order:${order.orderId}`, "order.created", {
    orderId: order.orderId,
    customerId: order.customerId,
    customerName: facts.customerName,
    total: order.total,
  });

  if (threshold > 0 && Number(facts.monthTotal) >= threshold) {
    // The id is deterministic, so even a second user's claim collapses in the
    // unique index instead of emitting a second crossing.
    const claimed = await env.USER_STATE.getByName(
      tenantObjectName(caller),
    ).claimThreshold(`${month}:${settings.salesThreshold}`);
    if (claimed) {
      await insertEvent(
        caller,
        `threshold:${month}:${settings.salesThreshold}`,
        "sales.threshold_reached",
        { month, total: facts.monthTotal, threshold: settings.salesThreshold },
      );
    }
  }
}

// ----- reading events -----

function occurrence(row: Record<string, unknown>): Occurrence {
  return {
    eventId: String(row.event_id),
    name: String(row.name),
    timestamp:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    data: row.payload,
  };
}

async function poll(
  caller: TenantContext,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const name = params.name;
  if (!isEventName(name)) {
    throw new EventsError(-32023, `Unknown event name: ${String(name)}.`, {
      kind: "event",
    });
  }
  const rawCursor = params.cursor;
  let maxEvents = DEFAULT_MAX_EVENTS;
  if (typeof params.maxEvents === "number" && Number.isInteger(params.maxEvents)) {
    maxEvents = Math.min(MAX_EVENTS, Math.max(1, params.maxEvents));
  }
  const maxAgeMs =
    typeof params.maxAgeMs === "number" && params.maxAgeMs > 0
      ? Math.floor(params.maxAgeMs)
      : null;

  return withTenant(caller, async (db) => {
    const head = await db.query(
      `SELECT coalesce(max(seq), 0)::text AS seq FROM events WHERE org_id=$1`,
      [caller.orgId],
    );
    const headSeq = String(head.rows[0]?.seq ?? "0");

    // A null cursor means "start from now": no backlog, just a fresh position.
    if (rawCursor === null || rawCursor === undefined) {
      return {
        resultType: "complete",
        events: [],
        cursor: headSeq,
        truncated: false,
        hasMore: false,
        nextPollMs: DEFAULT_POLL_MS,
      };
    }
    if (typeof rawCursor !== "string" || !/^\d+$/.test(rawCursor)) {
      throw new EventsError(-32602, "cursor must be a cursor value from a previous poll.");
    }

    const rows = await db.query(
      `SELECT seq, event_id, name, payload, created_at
         FROM events
        WHERE org_id=$1 AND seq > $2::bigint AND name=$3
          AND ($4::int IS NULL OR created_at >= now() - ($4::int * interval '1 millisecond'))
        ORDER BY seq
        LIMIT $5`,
      [caller.orgId, rawCursor, name, maxAgeMs, maxEvents + 1],
    );
    const page = rows.rows.slice(0, maxEvents);
    const hasMore = rows.rows.length > maxEvents;
    const nextCursor =
      page.length > 0 ? String(page[page.length - 1]!.seq) : rawCursor;

    return {
      resultType: "complete",
      events: page.map(occurrence),
      cursor: nextCursor,
      truncated: false,
      hasMore,
      nextPollMs: DEFAULT_POLL_MS,
    };
  });
}

/** The fallback for clients without Events: the most recent events, newest first. */
export async function listRecentEvents(
  caller: TenantContext,
  limit: number,
): Promise<{ events: Occurrence[]; cursor: string; view: RecordsView }> {
  return withTenant(caller, async (db) => {
    const rows = await db.query(
      `SELECT seq, event_id, name, payload, created_at
         FROM events WHERE org_id=$1 ORDER BY seq DESC LIMIT $2`,
      [caller.orgId, Math.min(50, Math.max(1, limit))],
    );
    const head = rows.rows[0];
    const events = rows.rows.map(occurrence);
    return {
      events,
      cursor: head === undefined ? "0" : String(head.seq),
      view: {
        title: "Recent events",
        columns: [
          { key: "timestamp", label: "When", format: "text" },
          { key: "name", label: "Event", format: "text" },
          { key: "eventId", label: "Event id", format: "text" },
        ],
        rows: events.map((event) => ({
          id: event.eventId,
          timestamp: event.timestamp,
          name: event.name,
          eventId: event.eventId,
        })),
        note:
          events.length === 0
            ? "No events yet for this company."
            : `Newest first. ${events.length} event(s).`,
      },
    };
  });
}

// ----- webhook subscriptions -----

class EventsError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "EventsError";
  }
}

function isPublicHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host.endsWith(".local")) return false;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
    return false;
  }
  return true;
}

function isWebhookSecret(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("whsec_") &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value.slice("whsec_".length))
  );
}

async function subscriptionId(
  caller: TenantContext,
  name: string,
  url: string,
): Promise<string> {
  const canonical = `${caller.orgId}\n${caller.userId}\n${name}\n${url}`;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(digest))
    .slice(0, 16)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function subscribe(
  caller: TenantContext,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const name = params.name;
  if (!isEventName(name)) {
    throw new EventsError(-32023, `Unknown event name: ${String(name)}.`, {
      kind: "event",
    });
  }
  const delivery = params.delivery;
  if (!isRecord(delivery)) {
    throw new EventsError(-32602, "events/subscribe needs delivery.url and delivery.secret.");
  }
  if (!isPublicHttpsUrl(delivery.url)) {
    throw new EventsError(-32602, "delivery.url must be a public https URL.");
  }
  if (!isWebhookSecret(delivery.secret)) {
    throw new EventsError(-32602, "delivery.secret must be a whsec_ value.");
  }

  const requested =
    typeof params.ttlMs === "number" ? Math.floor(params.ttlMs) : DEFAULT_TTL_MS;
  const ttl = Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, requested));
  const id = await subscriptionId(caller, name, delivery.url);
  const refreshBefore = new Date(Date.now() + ttl).toISOString();

  await withTenant(caller, async (db) => {
    await db.query(
      `INSERT INTO webhook_subscriptions
         (org_id, subscription_id, user_id, name, url, secret, expires_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,now())
       ON CONFLICT (org_id, subscription_id) DO UPDATE
         SET secret=EXCLUDED.secret, expires_at=EXCLUDED.expires_at, updated_at=now()`,
      [caller.orgId, id, caller.userId, name, delivery.url, delivery.secret, refreshBefore],
    );
  });

  return {
    resultType: "complete",
    id,
    refreshBefore,
    cursor: null,
    truncated: false,
  };
}

async function unsubscribe(
  caller: TenantContext,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const name = params.name;
  if (!isEventName(name)) {
    throw new EventsError(-32023, `Unknown event name: ${String(name)}.`, {
      kind: "event",
    });
  }
  const delivery = params.delivery;
  if (!isRecord(delivery) || !isPublicHttpsUrl(delivery.url)) {
    throw new EventsError(-32602, "events/unsubscribe needs delivery.url.");
  }
  const id = await subscriptionId(caller, name, delivery.url);
  const deleted = await withTenant(caller, async (db) => {
    const result = await db.query(
      `DELETE FROM webhook_subscriptions
        WHERE org_id=$1 AND subscription_id=$2
        RETURNING subscription_id`,
      [caller.orgId, id],
    );
    return result.rows.length > 0;
  });
  if (!deleted) {
    throw new EventsError(-32023, "No subscription matches that key.", {
      kind: "subscription",
    });
  }
  return { resultType: "complete" };
}

/**
 * Serves `events/*`. Returns null for anything else, including a client that
 * did not declare the extension, so the SDK handler keeps the request.
 */
export async function handleEventsExtension(
  caller: TenantContext,
  call: JsonRpcCall,
): Promise<Response | null> {
  if (!call.method.startsWith("events/")) return null;
  try {
    if (call.method === "events/list") {
      return rpcResult(call.id, {
        resultType: "complete",
        events: EVENT_TYPES,
      });
    }
    if (call.method === "events/poll") {
      return rpcResult(call.id, await poll(caller, call.params));
    }
    if (call.method === "events/subscribe") {
      return rpcResult(call.id, await subscribe(caller, call.params));
    }
    if (call.method === "events/unsubscribe") {
      return rpcResult(call.id, await unsubscribe(caller, call.params));
    }
    return rpcError(call.id, -32601, `Unknown events method: ${call.method}`);
  } catch (error) {
    if (error instanceof EventsError) {
      return rpcError(call.id, error.code, error.message, error.data);
    }
    throw error;
  }
}

// ----- queue fan-out -----

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Standard Webhooks HMAC-SHA256 over `id.timestamp.body`. */
async function sign(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const raw = base64ToBytes(secret.slice("whsec_".length));
  const key = await crypto.subtle.importKey(
    "raw",
    raw,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );
  return `v1,${bytesToBase64(new Uint8Array(mac))}`;
}

interface DeliveryRow {
  name: string;
  event_id: string;
  payload: unknown;
  created_at: unknown;
  seq: string | number;
}

async function deliverOne(message: EventMessage): Promise<void> {
  const tier = await readTenantTier(message.orgId);
  const found = await withTenant({ orgId: message.orgId, tier }, async (db) => {
    const event = await db.query(
      `SELECT seq, event_id, name, payload, created_at
         FROM events WHERE org_id=$1 AND event_id=$2`,
      [message.orgId, message.eventId],
    );
    const row = event.rows[0] as DeliveryRow | undefined;
    if (row === undefined) return { row: null, subscriptions: [] };
    const subscriptions = await db.query(
      `SELECT url, secret FROM webhook_subscriptions
        WHERE org_id=$1 AND name=$2 AND (expires_at IS NULL OR expires_at > now())`,
      [message.orgId, row.name],
    );
    return {
      row,
      subscriptions: subscriptions.rows as Array<{ url: string; secret: string }>,
    };
  });
  if (found.row === null) return;

  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({
    eventId: found.row.event_id,
    name: found.row.name,
    timestamp:
      found.row.created_at instanceof Date
        ? found.row.created_at.toISOString()
        : String(found.row.created_at),
    data: found.row.payload,
    cursor: String(found.row.seq),
  });

  for (const subscription of found.subscriptions) {
    const signature = await sign(subscription.secret, found.row.event_id, timestamp, body);
    const response = await fetch(subscription.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": found.row.event_id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signature,
      },
      body,
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      // A failed endpoint gets the queue's retry; at-least-once is the
      // contract, and the client dedupes on eventId.
      throw new Error(
        `webhook ${subscription.url} answered ${response.status} for ${found.row.event_id}`,
      );
    }
  }
}

export async function deliverEventBatch(
  batch: MessageBatch<EventMessage>,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await deliverOne(message.body);
    } catch (error) {
      console.error(
        `event delivery failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      message.retry();
    }
  }
}
