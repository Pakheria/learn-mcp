import { SELF } from "cloudflare:test";

/** The origin the Worker is configured with; tokens are bound to it. */
export const ORIGIN = "https://learn-mcp-step-20.proximalinkpk.workers.dev";
export const RESOURCE = `${ORIGIN}/mcp`;

export interface TestUser {
  userId: string;
  email: string;
  cookie: string;
}

function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

async function expectOk(response: Response, step: string): Promise<unknown> {
  if (!response.ok) {
    throw new Error(`${step} failed: ${response.status} ${await response.text()}`);
  }
  return response.json();
}

/** Creates a real user through Better Auth's own sign-up endpoint. */
export async function signUp(name: string): Promise<TestUser> {
  const email = `${crypto.randomUUID()}@example.com`;
  const password = "correct-horse-battery-staple";

  const response = await SELF.fetch(`${ORIGIN}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password, name }),
  });
  const body = (await expectOk(response, "sign-up")) as {
    user: { id: string };
  };

  return { userId: body.user.id, email, cookie: cookieHeader(response) };
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

interface RegisteredClient {
  clientId: string;
  redirectUri: string;
}

/** Registers a client the way older MCP clients do: Dynamic Client Registration. */
async function registerClient(): Promise<RegisteredClient> {
  const redirectUri = "http://127.0.0.1:5555/callback";
  const response = await SELF.fetch(`${ORIGIN}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      client_name: "bootcamp test client",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "native",
    }),
  });
  const body = (await expectOk(response, "client registration")) as {
    client_id: string;
  };
  return { clientId: body.client_id, redirectUri };
}

/**
 * Runs the full authorization-code + PKCE flow and returns a real access
 * token, signed by the Worker's own auth instance.
 */
export async function getAccessToken(user: TestUser): Promise<string> {
  const client = await registerClient();
  const { verifier, challenge } = await pkce();

  const authorizeUrl = new URL(`${ORIGIN}/api/auth/oauth2/authorize`);
  authorizeUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
    state: "test-state",
  }).toString();

  const authorize = await SELF.fetch(authorizeUrl, {
    headers: { cookie: user.cookie },
    redirect: "manual",
  });
  const consentLocation = authorize.headers.get("location");
  if (authorize.status !== 302 || consentLocation === null) {
    throw new Error(
      `authorize did not redirect to consent: ${authorize.status} ${await authorize.text()}`,
    );
  }
  const consentUrl = new URL(consentLocation, ORIGIN);
  if (consentUrl.pathname !== "/consent") {
    throw new Error(`authorize redirected to ${consentUrl.toString()}`);
  }

  const consent = await SELF.fetch(`${ORIGIN}/api/auth/oauth2/consent`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      cookie: user.cookie,
      origin: ORIGIN,
    },
    body: JSON.stringify({
      accept: true,
      oauth_query: consentUrl.search.slice(1),
    }),
  });
  // The consent endpoint answers with the redirect to follow. A browser would
  // be sent there; the test reads the code out of it instead.
  const consentBody = (await expectOk(consent, "consent")) as {
    redirect: boolean;
    url: string;
  };
  const code = new URL(consentBody.url).searchParams.get("code");
  if (code === null) {
    throw new Error(`no authorization code in ${consentBody.url}`);
  }

  const token = await SELF.fetch(`${ORIGIN}/api/auth/oauth2/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: ORIGIN,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: client.redirectUri,
      client_id: client.clientId,
      code_verifier: verifier,
      resource: RESOURCE,
    }),
  });
  const body = (await expectOk(token, "token exchange")) as {
    access_token: string;
  };
  return body.access_token;
}

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    tools?: Array<{ name: string; annotations?: Record<string, boolean> }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    resources?: Array<{ uri: string; name: string }>;
    resourceTemplates?: Array<{ uriTemplate: string }>;
    contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
    prompts?: Array<{ name: string }>;
    messages?: Array<{ role: string; content: { type: string; text?: string } }>;
  };
  error?: { code: number; message: string };
}

export async function mcpFetch(
  token: string | null,
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<Response> {
  const headers: Record<string, string> = {
    // The agents handler validates the Host header; a service-binding fetch
    // does not add one in tests, where it normally arrives from Cloudflare.
    host: new URL(RESOURCE).host,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token !== null) headers.authorization = `Bearer ${token}`;

  return SELF.fetch(RESOURCE, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }),
  });
}

export async function mcpCall(
  token: string,
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<JsonRpcResponse> {
  const response = await mcpFetch(token, id, method, params);
  if (response.status !== 200) {
    throw new Error(`MCP ${method} returned ${response.status}: ${await response.text()}`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const raw = await response.text();
  if (contentType.includes("text/event-stream")) {
    const dataLine = raw.split("\n").find((line) => line.startsWith("data: "));
    if (!dataLine) throw new Error(`No data line in SSE response: ${raw}`);
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  }
  return JSON.parse(raw) as JsonRpcResponse;
}

export function callTool(
  token: string,
  id: number,
  name: string,
  args: Record<string, unknown>,
): Promise<JsonRpcResponse> {
  return mcpCall(token, id, "tools/call", { name, arguments: args });
}

/**
 * Calls a destructive tool the way a client without elicitation does: the
 * first call is interrupted with a sealed confirmation token, the second
 * sends it back. A call the gate refuses before confirming is returned as is.
 */
export async function confirmedCallTool(
  token: string,
  id: number,
  name: string,
  args: Record<string, unknown>,
): Promise<JsonRpcResponse> {
  const first = await callTool(token, id, name, args);
  const text = (first.result?.content ?? [])
    .map((item: { text?: string }) => item.text ?? "")
    .join("\n");
  const tokenMatch = /"confirmationToken": "([^"]+)"/.exec(text);
  if (tokenMatch === null) return first;
  return callTool(token, id + 1, name, {
    ...args,
    confirmationToken: tokenMatch[1]!,
  });
}
