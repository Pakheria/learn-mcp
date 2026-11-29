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

// Tests write real rows, so they run against the separate test databases as
// the connector role. Hyperdrive locally is the same connection: two bindings,
// one per tier. The vitest plugin reads these variables when it builds the
// local Hyperdrive bindings.
const testConnectorUrl = devVar("DATABASE_URL_TEST_CONNECTOR");
const testEnterpriseConnectorUrl = devVar(
  "ENTERPRISE_DATABASE_URL_TEST_CONNECTOR",
);
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
  testConnectorUrl;
process.env.WRANGLER_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
  testConnectorUrl;
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE =
  testEnterpriseConnectorUrl;
process.env.WRANGLER_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE =
  testEnterpriseConnectorUrl;

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Local Hyperdrive resolves to the same Neon test databases, as the
        // same least-privilege role the deployed Worker uses.
        hyperdrives: {
          HYPERDRIVE: new URL(testConnectorUrl),
          HYPERDRIVE_ENTERPRISE: new URL(testEnterpriseConnectorUrl),
        },
        bindings: {
          // A fixed test secret so the suite never depends on a developer's
          // .dev.vars. The origin matches the deployed one, because tokens are
          // audience-bound to <BETTER_AUTH_URL>/mcp.
          BETTER_AUTH_SECRET: "test-secret-0123456789-0123456789-abcd",
          CONFIRMATION_SECRET: "test-confirmation-0123456789-0123456789",
          BETTER_AUTH_URL: "https://learn-mcp-step-20.proximalinkpk.workers.dev",
          // A fixed webhook signing secret, so the billing tests can build a
          // signature Stripe would accept. STRIPE_SECRET_KEY stays unset, so
          // the missing-secret path is the one the suite proves.
          STRIPE_WEBHOOK_SECRET: "whsec_test_step20_signing_secret",
          // CI and unit tests use the deterministic embedder, so they need no
          // network. `npm run eval:retrieval` sets EMBEDDER=ai for the measured
          // run against the real bge-m3 model.
          EMBEDDER: process.env.EMBEDDER ?? "test",
          // The owner connections, for seeding the two companies and for
          // proving which database a row landed in. The Worker itself never
          // sees these; it only has the two Hyperdrive bindings.
          DATABASE_URL: devVar("DATABASE_URL_TEST"),
          DATABASE_URL_CONNECTOR: testConnectorUrl,
          ENTERPRISE_DATABASE_URL: devVar("ENTERPRISE_DATABASE_URL_TEST"),
          ENTERPRISE_DATABASE_URL_CONNECTOR: testEnterpriseConnectorUrl,
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts", "./test/ignore-socket-teardown.ts"],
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
