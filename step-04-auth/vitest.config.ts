import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The Workers runtime starts with an empty local D1. Seed it with the same
// migration files that `wrangler d1 migrations apply` uses in production.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // A fixed test secret so the suite never depends on a developer's
        // .dev.vars. The origin matches the deployed one, because tokens are
        // audience-bound to <BETTER_AUTH_URL>/mcp.
        bindings: {
          BETTER_AUTH_SECRET: "test-secret-0123456789-0123456789-abcd",
          BETTER_AUTH_URL: "https://learn-mcp-step-04.proximalinkpk.workers.dev",
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
