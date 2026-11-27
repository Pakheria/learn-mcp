// Secrets are set with `wrangler secret put` and never appear in wrangler.jsonc,
// so `wrangler types` cannot see them. Declare them here.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
  }
}
