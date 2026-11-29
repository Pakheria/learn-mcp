import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

// Each test run gets fresh local storage, so the auth schema is applied here.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
