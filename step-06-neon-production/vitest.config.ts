import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

// The Workers runtime starts with an empty local D1. Seed it with the same
// migration files that `wrangler d1 migrations apply` uses in production.
const migrations = await readD1Migrations("./migrations");

/** One value from .dev.vars. Secrets stay in that file, never in this config. */
function devVar(name: string): string {
  const line = readFileSync(".dev.vars", "utf8")
    .split("\n")
    .find((entry) => entry.startsWith(`${name}=`));
  const value = line?.slice(name.length + 1).trim();
  if (!value) {
    throw new Error(`Add ${name} to .dev.vars.`);
  }
  return value;
}

// Tests write real rows, so they run against the separate test database as
// the connector role. Hyperdrive locally is the same connection. The vitest
// plugin reads this variable when it builds the local Hyperdrive binding.
const testConnectorUrl = devVar("DATABASE_URL_TEST_CONNECTOR");
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
  testConnectorUrl;
process.env.WRANGLER_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
  testConnectorUrl;

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Local Hyperdrive resolves to the same Neon test database, as the
        // same least-privilege role the deployed Worker uses.
        hyperdrives: { HYPERDRIVE: new URL(testConnectorUrl) },
        bindings: {
          // A fixed test secret so the suite never depends on a developer's
          // .dev.vars. The origin matches the deployed one, because tokens are
          // audience-bound to <BETTER_AUTH_URL>/mcp.
          BETTER_AUTH_SECRET: "test-secret-0123456789-0123456789-abcd",
          BETTER_AUTH_URL: "https://learn-mcp-step-06.proximalinkpk.workers.dev",
          // The owner connection, for seeding the two companies. The Worker
          // itself never sees this; it only has HYPERDRIVE.
          DATABASE_URL: devVar("DATABASE_URL_TEST"),
          // The connector URL, so the data matrix can probe the role directly.
          DATABASE_URL_CONNECTOR: testConnectorUrl,
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    testTimeout: 180000,
    hookTimeout: 120000,
    // The suite talks to a remote Neon database. Workerd occasionally fails a
    // DNS lookup on the first connection of a test; one retry covers that
    // without hiding a deterministic failure, because a real error repeats.
    retry: 1,
    // Both files write to the same real Neon test database through separate
    // Workers. Run them one at a time so they queue instead of competing for
    // connections and table locks.
    fileParallelism: false,
  },
});
