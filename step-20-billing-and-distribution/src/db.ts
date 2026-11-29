import { env } from "cloudflare:workers";
import { Client } from "pg";
import { runSpan } from "./observability";
import { STEP_SEARCH_PATH } from "./schema";

/**
 * Anything that can run SQL. Tool code only ever sees this, so it cannot tell
 * whether it holds a pooled connection or a transaction, and it never gets a
 * connection without the company already set.
 */
export interface Queryable {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
}

/**
 * Hyperdrive hands out a connection string per request and pools the real
 * Postgres connections itself, so a short-lived Client per tool call is cheap.
 * The Worker never uses the Neon HTTP driver: row-level security needs a
 * session-scoped transaction, and the HTTP driver cannot hold one.
 *
 * The connection string is a parameter because a multi-tenant server has more
 * than one database: the pool tier and a dedicated enterprise tier each come
 * through their own Hyperdrive binding.
 */
function connect(connectionString: string): Client {
  return new Client({
    connectionString,
    // A stuck route must fail the call instead of holding the request forever.
    connectionTimeoutMillis: 15_000,
    // Neon closes idle connections; keepalive stops it from dropping one in
    // the middle of a transaction when a test suite opens many short clients.
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });
}

/**
 * Opens one connection, retrying a failed connect twice.
 *
 * Workerd occasionally fails the first DNS lookup for the Neon host with
 * "Temporary failure in name resolution" when a test run opens many short
 * connections. A fresh Client plus a short backoff clears it. Query failures
 * are never retried here, so a real SQL error still reaches the caller.
 */
async function openClient(connectionString: string): Promise<Client> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const client = connect(connectionString);
    // pg-cloudflare can report "socket has been closed" while end() tears the
    // stream down, after the last query settled. That is teardown noise; a real
    // query failure reaches the caller through the query promise itself.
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

function wrap(client: Client): Queryable {
  return {
    query: (text, values) => client.query(text, values ?? []),
  };
}

/**
 * Runs one tool's database work in a transaction that starts by telling
 * Postgres which company is asking and which step schema holds the tables.
 *
 * Both `set_config(..., true)` calls are transaction-local, so neither the
 * company id nor the search_path survives COMMIT and a pooled connection can
 * never carry one company's id, or another step's schema, into the next call
 * (book lesson 19.9). Every statement the callback runs is filtered by the
 * row-level security policy for `app_connector`, and a statement that somehow
 * runs outside this helper sees no rows at all, because the policy compares
 * against an unset `app.tenant_id`.
 *
 * The tenant router calls this with the connection string for the company's
 * tier, so the same transaction boundary, schema and policy apply whether the
 * rows live in the shared database or in a dedicated one.
 */
/** A connection dropped before COMMIT started, so a retry cannot duplicate a write. */
class RetryableConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableConnectionError";
  }
}

function isConnectionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Connection terminated|Connection reset|ECONNRESET|EPIPE|socket has been closed|connection error/i.test(
    message,
  );
}

async function runTransaction<T>(
  connectionString: string,
  orgId: string,
  work: (db: Queryable) => Promise<T>,
): Promise<T> {
  const client = await openClient(connectionString);
  let committing = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query("SELECT set_config('search_path', $1, true)", [
      STEP_SEARCH_PATH,
    ]);
    const result = await work(wrap(client));
    committing = true;
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (!committing && isConnectionError(error)) {
      throw new RetryableConnectionError(
        error instanceof Error ? error.message : String(error),
      );
    }
    throw error;
  } finally {
    // pg-cloudflare can reject end() if the socket already closed. That is
    // teardown noise after the transaction settled, not a tool failure.
    await client.end().catch(() => undefined);
  }
}

export async function forTenantOn<T>(
  connectionString: string,
  orgId: string,
  work: (db: Queryable) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  // The free Neon plan closes idle sockets aggressively, and a degraded path
  // drops more of them. Three attempts cover a bad minute without hiding a
  // persistent failure, because the last error is still thrown.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await runSpan(
        "postgres.transaction",
        { "db.system": "postgres", "tenant.org_id": orgId, "db.attempt": attempt + 1 },
        () => runTransaction(connectionString, orgId, work),
      );
    } catch (error) {
      lastError = error;
      // A dropped connection is safe to retry only before COMMIT. Once COMMIT
      // has started, the write may have landed and a retry could duplicate it.
      if (attempt < 2 && error instanceof RetryableConnectionError) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1) * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

/** The pool tier: the shared Hyperdrive config bound as HYPERDRIVE. */
export function forTenant<T>(
  orgId: string,
  work: (db: Queryable) => Promise<T>,
): Promise<T> {
  return forTenantOn(env.HYPERDRIVE.connectionString, orgId, work);
}
