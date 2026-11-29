import { env } from "cloudflare:workers";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { getOrgAdapter } from "better-auth/plugins/organization";
import { drizzle } from "drizzle-orm/d1";
import * as authSchema from "./auth-schema";
import { authPlugins } from "./auth-plugins";

/**
 * Better Auth is the OAuth authorization server for this MCP server. Its data
 * lives in D1; business data stays in Neon.
 *
 * The instance is built lazily: Better Auth does database work while it
 * initializes (the OAuth provider seeds its resource row), and Workers forbid
 * I/O in module scope.
 */
function createAuth() {
  const baseURL = env.BETTER_AUTH_URL;
  const db = drizzle(env.DB, { schema: authSchema });

  return betterAuth({
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, { provider: "sqlite" }),
    emailAndPassword: { enabled: true },
    disabledPaths: ["/token"],
    plugins: authPlugins({
      resource: `${baseURL}/mcp`,
      consentReferenceId: async (userId) =>
        (await findUserOrganization(userId))?.organizationId,
    }),
    databaseHooks: {
      session: {
        create: {
          after: async (session, ctx) => {
            if (ctx === null) return;
            const existing = await env.DB.prepare(
              "SELECT id FROM member WHERE user_id = ? LIMIT 1",
            )
              .bind(session.userId)
              .first();
            if (existing !== null) return;

            const user = await env.DB.prepare(
              "SELECT name, email FROM user WHERE id = ?",
            )
              .bind(session.userId)
              .first<{ name: string; email: string }>();
            const label =
              user?.name?.trim() || user?.email?.split("@")[0] || "Personal";

            const adapter = getOrgAdapter(ctx.context);
            const organization = await adapter.createOrganization({
              organization: {
                id: crypto.randomUUID(),
                name: `${label}'s company`,
                slug: `personal-${session.userId}`,
                createdAt: new Date(),
              },
            });
            // The first member of a new company is its manager.
            await adapter.createMember({
              id: crypto.randomUUID(),
              organizationId: organization.id,
              userId: session.userId,
              role: "manager",
            });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

let cached: Auth | undefined;

export function getAuth(): Auth {
  cached ??= createAuth();
  return cached;
}

/** The company a user currently belongs to, or undefined for a new user. */
export async function findUserOrganization(
  userId: string,
): Promise<{ organizationId: string; role: string } | undefined> {
  const row = await env.DB.prepare(
    "SELECT organization_id AS organizationId, role FROM member WHERE user_id = ? ORDER BY created_at ASC LIMIT 1",
  )
    .bind(userId)
    .first<{ organizationId: string; role: string }>();
  return row ?? undefined;
}
