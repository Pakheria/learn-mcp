import { neon } from "@neondatabase/serverless";
import { env } from "cloudflare:workers";

/**
 * Neon's HTTP driver: Workers cannot open raw TCP connections, so every query
 * goes over HTTPS with fetch. The connection string is a Wrangler secret and is
 * read lazily, because Workers forbid I/O in module scope.
 */
export function getSql() {
  return neon(env.DATABASE_URL);
}
