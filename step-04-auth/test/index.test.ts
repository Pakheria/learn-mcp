import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  ORIGIN,
  RESOURCE,
  callTool,
  getAccessToken,
  mcpCall,
  mcpFetch,
  signUp,
} from "./oauth";

describe("step 04: OAuth discovery and token validation", () => {
  it("answers an unauthenticated /mcp request with a resource_metadata challenge", async () => {
    const response = await mcpFetch(null, 1, "tools/list");

    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("resource_metadata=");
    expect(challenge).toContain("/.well-known/oauth-protected-resource/mcp");
  });

  it("serves the protected resource metadata at both well-known paths", async () => {
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ]) {
      const response = await SELF.fetch(`${ORIGIN}${path}`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        resource: string;
        authorization_servers: string[];
      };
      expect(body.resource).toBe(RESOURCE);
      // Better Auth's issuer is the origin plus its base path.
      expect(body.authorization_servers).toEqual([`${ORIGIN}/api/auth`]);
    }
  });

  it("serves authorization server metadata with CIMD and a DCR fallback", async () => {
    // RFC 8414 inserts the issuer path into the well-known URL.
    const response = await SELF.fetch(
      `${ORIGIN}/.well-known/oauth-authorization-server/api/auth`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      issuer: string;
      token_endpoint: string;
      registration_endpoint?: string;
    };
    expect(body.issuer).toBe(`${ORIGIN}/api/auth`);
    expect(body.token_endpoint).toBe(`${ORIGIN}/api/auth/oauth2/token`);
    // Dynamic Client Registration stays on as the fallback for older clients.
    expect(body.registration_endpoint).toBe(`${ORIGIN}/api/auth/oauth2/register`);
  });

  it("accepts a real access token from the authorization-code flow", async () => {
    const user = await signUp("Token Holder");
    const token = await getAccessToken(user);

    const tools = await mcpCall(token, 1, "tools/list");
    expect(tools.result?.tools?.map((tool) => tool.name).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_company_members",
      "list_notes",
    ]);
  });

  it("refuses cross-origin sign-in and consent form posts", async () => {
    for (const path of ["/sign-in", "/consent"]) {
      const response = await SELF.fetch(`${ORIGIN}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://evil.example",
        },
        body: "email=attacker%40example.com&password=attacker-password&accept=yes",
      });
      expect(response.status).toBe(403);
    }
  });
});

describe("step 04: per-user notes", () => {
  it("never returns another user's note, even when its id is known", async () => {
    const alice = await signUp("Alice");
    const bob = await signUp("Bob");
    const aliceToken = await getAccessToken(alice);
    const bobToken = await getAccessToken(bob);

    const created = await callTool(aliceToken, 10, "create_note", {
      text: "Karachi Foods wants the price list on Friday.",
      tag: "follow-up",
    });
    const noteId = (created.result?.structuredContent as { id: string }).id;

    const bobRead = await callTool(bobToken, 11, "get_note", { id: noteId });
    expect(bobRead.result?.isError).toBe(true);
    expect(bobRead.result?.content?.[0]?.text).toContain("No note with id");
    expect(JSON.stringify(bobRead)).not.toContain("Karachi Foods");

    const bobDelete = await callTool(bobToken, 12, "delete_note", { id: noteId });
    expect(bobDelete.result?.isError).toBe(true);

    // Alice still owns the note, and her own key keeps it.
    const aliceRead = await callTool(aliceToken, 13, "get_note", { id: noteId });
    expect(aliceRead.result?.structuredContent?.["text"]).toContain("Karachi Foods");

    const aliceOrg = await organizationOf(alice.userId);
    const stored = await env.NOTES.get(
      `org:${aliceOrg}:user:${alice.userId}:note:${noteId}`,
    );
    expect(stored).not.toBeNull();
  });

  it("lists and reads resources and the prompt only for the caller", async () => {
    const alice = await signUp("Alice Resources");
    const bob = await signUp("Bob Resources");
    const aliceToken = await getAccessToken(alice);
    const bobToken = await getAccessToken(bob);

    const created = await callTool(aliceToken, 20, "create_note", {
      text: "Stockroom story for the demo.",
    });
    const noteId = (created.result?.structuredContent as { id: string }).id;

    const bobResources = await mcpCall(bobToken, 21, "resources/list");
    const bobUris = (bobResources.result?.resources ?? []).map((item) => item.uri);
    expect(bobUris).not.toContain(`note://${noteId}`);

    const bobRead = await mcpCall(bobToken, 22, "resources/read", {
      uri: `note://${noteId}`,
    });
    expect(bobRead.error).toBeDefined();

    const aliceResources = await mcpCall(aliceToken, 23, "resources/list");
    expect(aliceResources.result?.resources?.map((item) => item.uri)).toContain(
      `note://${noteId}`,
    );

    const prompts = await mcpCall(bobToken, 24, "prompts/list");
    expect(prompts.result?.prompts?.map((prompt) => prompt.name)).toContain(
      "summarize_notes",
    );
  });
});

describe("step 04: company roles", () => {
  it("refuses list_company_members to a member and allows an admin", async () => {
    const admin = await signUp("Ada Admin");
    const member = await signUp("Mo Member");

    const adminOrg = await organizationOf(admin.userId);
    // Move the second user into the admin's company with the member role.
    await env.DB.prepare(
      "UPDATE member SET organization_id = ?, role = 'member' WHERE user_id = ?",
    )
      .bind(adminOrg, member.userId)
      .run();

    const memberToken = await getAccessToken(member);
    const denied = await callTool(memberToken, 30, "list_company_members", {});
    expect(denied.result?.isError).toBe(true);
    expect(denied.result?.content?.[0]?.text).toContain("requires the admin role");
    // A member gets recoverable advice, not a protocol failure.
    expect(denied.error).toBeUndefined();

    const adminToken = await getAccessToken(admin);
    const allowed = await callTool(adminToken, 31, "list_company_members", {});
    expect(allowed.result?.isError).toBeUndefined();
    expect(allowed.result?.structuredContent?.["organizationId"]).toBe(adminOrg);
    expect(allowed.result?.structuredContent?.["count"]).toBe(2);
  });
});

async function organizationOf(userId: string): Promise<string> {
  const row = await env.DB.prepare(
    "SELECT organization_id FROM member WHERE user_id = ? LIMIT 1",
  )
    .bind(userId)
    .first<{ organization_id: string }>();
  if (row === null) throw new Error(`no membership for ${userId}`);
  return row.organization_id;
}
