// Secrets are set with `wrangler secret put` and never appear in wrangler.jsonc,
// so `wrangler types` cannot see them. Declare them here.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    /** HMAC key that seals elicitation requestState and confirmation tokens. */
    CONFIRMATION_SECRET: string;
    /** Owner connection to the test database. Tests only; never deployed. */
    TEST_OWNER_URL: string;
    /** Connector connection to the test database. Tests only; never deployed. */
    TEST_CONNECTOR_URL: string;
  }
}
