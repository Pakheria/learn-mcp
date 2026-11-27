import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

// The Workers runtime starts with an empty local D1. Seed it with the same
// migration files that `wrangler d1 migrations apply` uses in production.
const migrations = await readD1Migrations("./migrations");

// The business database is a real Neon database. Its URL stays in .dev.vars so
// it is never committed; tests must never point at production data.
function testDatabaseUrl(): string {
  const line = readFileSync(".dev.vars", "utf8")
    .split("\n")
    .find((entry) => entry.startsWith("DATABASE_URL_TEST="));
  const url = line?.slice("DATABASE_URL_TEST=".length).trim();
  if (!url) {
    throw new Error("Add DATABASE_URL_TEST to .dev.vars (a separate Neon database).");
  }
  return url;
}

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
          BETTER_AUTH_URL: "https://learn-mcp-step-05.proximalinkpk.workers.dev",
          DATABASE_URL: testDatabaseUrl(),
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    testTimeout: 30000,
  },
});
