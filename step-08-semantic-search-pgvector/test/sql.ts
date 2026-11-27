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
      connectionString: env.DATABASE_URL,
      connectionTimeoutMillis: 15_000,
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

async function inOwnerTransaction<T>(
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
