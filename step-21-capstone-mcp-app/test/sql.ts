import { env } from "cloudflare:test";
import { Client } from "pg";

/**
 * Owner-side SQL for the tests. Neon's HTTP driver cannot hold a search_path,
 * so each call uses one transaction on the Node pg driver and sets the step
 * schema with SET LOCAL. The Worker itself never uses this helper.
 */

async function connect(): Promise<Client> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const client = new Client({
      connectionString: env.TEST_OWNER_URL,
      connectionTimeoutMillis: 15_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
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

/** Neon occasionally drops a pooled connection in the middle of a seed. */
function isConnectionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Connection terminated|Connection reset|ECONNRESET|EPIPE|socket has been closed|connection error/i.test(
    message,
  );
}

async function inOwnerTransactionOnce<T>(
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = await connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', $1, true)", [
      `${env.STEP_SCHEMA}, public`,
    ]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

async function inOwnerTransaction<T>(
  work: (client: Client) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await inOwnerTransactionOnce(work);
    } catch (error) {
      lastError = error;
      if (attempt === 0 && isConnectionError(error)) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

export interface OwnedQuery {
  text: string;
  params?: unknown[];
}

export function ownerTransaction(queries: OwnedQuery[]): Promise<void> {
  return inOwnerTransaction(async (client) => {
    for (const query of queries) {
      await client.query(query.text, query.params);
    }
  });
}

export function testSql() {
  return {
    query: (
      text: string,
      params?: unknown[],
    ): Promise<Record<string, unknown>[]> =>
      inOwnerTransaction(async (client) => {
        const result = await client.query(text, params);
        return result.rows as Record<string, unknown>[];
      }),
    transaction: (queries: OwnedQuery[]): Promise<void> =>
      ownerTransaction(queries),
  };
}
