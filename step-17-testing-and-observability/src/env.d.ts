// Secrets are set with `wrangler secret put` and never appear in wrangler.jsonc,
// so `wrangler types` cannot see them. Declare them here.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    /** HMAC key that seals elicitation requestState and confirmation tokens. */
    CONFIRMATION_SECRET: string;
    /** Neon Postgres connection string: the business database, not the auth DB. */
    DATABASE_URL: string;
  }
}
