import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-transport";

export interface AuthPluginOptions {
  /** The MCP server's canonical URL. Access tokens are bound to it as `aud`. */
  resource: string;
  /**
   * The company a user acts in, read from D1 when the token is issued. It
   * becomes the `org_id` claim, which is re-checked against the membership
   * table on every MCP request.
   */
  consentReferenceId: (userId: string) => Promise<string | undefined>;
}

/**
 * Plugins an MCP authorization server needs:
 * - `jwt` signs access tokens and publishes `/jwks`; its `/token` route is
 *   disabled because the OAuth provider issues the tokens.
 * - `organization` gives every user a company and a role. This product's roles
 *   are `staff` and `manager`, so the creator is a manager.
 * - `mcp` is the OAuth 2.1 provider plus the RFC 9728 protected-resource
 *   endpoint. It must not be combined with a separate `oauthProvider()`.
 * - `cimd` lets clients identify themselves with a Client ID Metadata Document.
 */
export function authPlugins({ resource, consentReferenceId }: AuthPluginOptions) {
  return [
    jwt({ disableSettingJwtHeader: true }),
    organization({ creatorRole: "manager" }),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource,
      // Older clients still rely on Dynamic Client Registration. The MCP
      // 2026-07-28 spec prefers CIMD, which the `cimd` plugin below serves.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: "infer",
      postLogin: {
        // Never shown: the company is not a user choice in this product.
        page: "/sign-in",
        shouldRedirect: async () => false,
        consentReferenceId: async ({ user }) =>
          user === undefined ? undefined : consentReferenceId(user.id),
      },
      // Stamp the company into the token. The role is deliberately not here:
      // it can change and is re-read from D1 on every request instead.
      customAccessTokenClaims: async ({ referenceId }) =>
        referenceId === undefined ? {} : { org_id: referenceId },
    }),
    cimd({
      fetchClientMetadataResource,
      metadataProfile: "mcp-2026-07-28",
    }),
  ];
}
