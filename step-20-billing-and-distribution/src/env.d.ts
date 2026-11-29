// Secrets are set with `wrangler secret put` and never appear in wrangler.jsonc,
// so `wrangler types` cannot see them. Declare them here.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    /** HMAC key that seals elicitation requestState and confirmation tokens. */
    CONFIRMATION_SECRET: string;
    /** Neon Postgres connection string: the business database, not the auth DB. */
    DATABASE_URL: string;
    /** Stripe test-mode secret key. Set with `wrangler secret put`. */
    STRIPE_SECRET_KEY?: string;
    /** Stripe webhook signing secret (`whsec_...`). Set with `wrangler secret put`. */
    STRIPE_WEBHOOK_SECRET?: string;
    /** Stripe price ids for the paid plans; plain vars, not secrets. */
    STRIPE_PRICE_PRO?: string;
    STRIPE_PRICE_TEAM?: string;
  }
}
