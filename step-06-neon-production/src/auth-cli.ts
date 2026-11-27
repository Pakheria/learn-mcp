import { betterAuth } from "better-auth";
import { authPlugins } from "./auth-plugins";

/**
 * Node-only config used by `npx auth generate` to write `auth-schema.ts`.
 * The real auth instance lives in `auth.ts` and binds the Worker's D1.
 */
export const auth = betterAuth({
  baseURL: "http://localhost:8787",
  secret: "schema-generation-only-secret-000000",
  plugins: authPlugins({
    resource: "http://localhost:8787/mcp",
    consentReferenceId: async () => undefined,
  }),
});
