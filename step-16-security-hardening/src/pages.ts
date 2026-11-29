import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { isAPIError } from "better-auth/api";
import { getAuth } from "./auth";

/**
 * Two small server-rendered pages complete the OAuth flow: Better Auth sends
 * the browser here to sign in and to approve the client. They hold no state
 * of their own; every parameter needed to resume the flow is in the signed
 * `oauth_query` that Better Auth put in the URL.
 */

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function page(title: string, body: string): Response {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 4rem auto; padding: 0 1rem; }
  label { display: block; margin-top: 1rem; }
  input { width: 100%; padding: .5rem; margin-top: .25rem; box-sizing: border-box; }
  button { margin-top: 1.5rem; padding: .6rem 1rem; }
  .error { color: #b00020; }
  .muted { color: #555; font-size: .9rem; }
</style>
</head>
<body>${body}</body>
</html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

/**
 * Better Auth signs the authorize parameters and lists their names in
 * `ba_param`. Only the signed names, `sig` and `ba_param` itself may be sent
 * back as `oauth_query`; any extra parameter breaks the signature.
 */
function signedOAuthQuery(search: string): string {
  const params = new URLSearchParams(search);
  if (!params.has("sig")) return "";
  const signedNames = new Set(params.getAll("ba_param"));
  const signed = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || signedNames.has(key)) {
      signed.append(key, value);
    }
  }
  return signed.toString();
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}

/**
 * Browser-only forms, so a same-origin POST is required. Without this an
 * attacker can submit the sign-in or consent form from their own page and
 * log the victim into the attacker's account (login CSRF).
 */
function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && origin === new URL(request.url).origin;
}

const CROSS_ORIGIN_REFUSED = "Cross-origin form submission refused.";

export function renderSignInPage(url: URL): Response {
  // Better Auth puts the signed authorize parameters on this page's own query.
  // Our own `error` parameter is not signed, so it is read separately.
  const oauthQuery =
    url.searchParams.get("oauth_query") ?? signedOAuthQuery(url.search);
  const error = url.searchParams.get("error");
  return page(
    "Sign in",
    `<h1>Sign in</h1>
<p class="muted">Sign in to connect the Stockroom notes server. A new email creates a new account and a personal company.</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/sign-in">
  ${hidden("oauth_query", oauthQuery)}
  <label>Name <input name="name" autocomplete="name"></label>
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  <label>Password <input name="password" type="password" autocomplete="current-password" minlength="8" required></label>
  <button type="submit">Continue</button>
</form>`,
  );
}

/**
 * Better Auth's sign-in and sign-up endpoints read `oauth_query` and continue
 * the authorization request once a session cookie is set, so the response it
 * returns is the redirect the browser should follow.
 */
export async function handleSignIn(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) {
    return new Response(CROSS_ORIGIN_REFUSED, { status: 403 });
  }

  const form = await request.formData();
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  const name = String(form.get("name") ?? "").trim();
  const oauthQuery = String(form.get("oauth_query") ?? "");

  if (email === "" || password === "") {
    return redirectToSignIn(request, oauthQuery, "Email and password are required.");
  }

  const headers = request.headers;
  // The OAuth provider's hook reads `oauth_query` from the request body at
  // runtime; Better Auth's endpoint types only add it through the client plugin.
  let response: Response | undefined;
  try {
    response = await getAuth().api.signInEmail({
      body: { email, password, oauth_query: oauthQuery } as {
        email: string;
        password: string;
      },
      headers,
      asResponse: true,
    });
  } catch (error) {
    if (!isAPIError(error) || error.statusCode !== 401) throw error;
  }

  if ((response === undefined || response.status === 401) && name !== "") {
    // First visit: create the account, which also starts the first session.
    try {
      response = await getAuth().api.signUpEmail({
        body: { email, password, name, oauth_query: oauthQuery } as {
          email: string;
          password: string;
          name: string;
        },
        headers,
        asResponse: true,
      });
    } catch (error) {
      if (!isAPIError(error)) throw error;
      return redirectToSignIn(request, oauthQuery, error.body?.message ?? error.message);
    }
  }

  if (response === undefined) {
    return redirectToSignIn(
      request,
      oauthQuery,
      "That email and password do not match. New users should enter a name to create an account.",
    );
  }
  if (!response.ok) {
    return new Response(await response.text(), {
      status: response.status,
      headers: response.headers,
    });
  }

  return followAuthRedirect(response);
}

export async function renderConsentPage(url: URL): Promise<Response> {
  const oauthQuery = signedOAuthQuery(url.search);
  const signed = new URLSearchParams(oauthQuery);
  const secret = (await getAuth().$context).secret;
  if (signed.size === 0 || !(await verifyOAuthQueryParams(oauthQuery, secret))) {
    return new Response("Invalid or expired sign-in request. Start again from your MCP client.", {
      status: 400,
    });
  }

  const clientId = signed.get("client_id") ?? "";
  const scope = signed.get("scope") ?? "";
  return page(
    "Approve connection",
    `<h1>Approve connection</h1>
<p>An application wants to use the Stockroom notes server as you.</p>
<p><strong>Client:</strong> ${escapeHtml(clientId)}</p>
${scope ? `<p><strong>Scopes:</strong> ${escapeHtml(scope)}</p>` : ""}
<form method="post" action="/consent">
  ${hidden("oauth_query", oauthQuery)}
  ${hidden("accept", "yes")}
  <button type="submit">Approve</button>
</form>
<form method="post" action="/consent">
  ${hidden("oauth_query", oauthQuery)}
  ${hidden("accept", "no")}
  <button type="submit">Deny</button>
</form>`,
  );
}

export async function handleConsent(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) {
    return new Response(CROSS_ORIGIN_REFUSED, { status: 403 });
  }

  const form = await request.formData();
  const oauthQuery = String(form.get("oauth_query") ?? "");
  const accept = String(form.get("accept") ?? "no") === "yes";

  const response = await getAuth().api.oauth2Consent({
    body: { accept, oauth_query: oauthQuery },
    headers: request.headers,
    asResponse: true,
  });

  if (!response.ok) {
    return new Response(await response.text(), {
      status: response.status,
      headers: response.headers,
    });
  }
  return followAuthRedirect(response);
}

function redirectToSignIn(
  request: Request,
  oauthQuery: string,
  message: string,
): Response {
  const target = new URL("/sign-in", request.url);
  if (oauthQuery !== "") target.searchParams.set("oauth_query", oauthQuery);
  target.searchParams.set("error", message);
  return Response.redirect(target.toString(), 303);
}

/**
 * Better Auth answers internal API calls with JSON unless the request looked
 * like a browser navigation. Its sign-in and consent responses carry the next
 * redirect as `{ redirect: true, url }`; turn that into a real 303 so the
 * browser follows it, and keep the session cookie it set.
 */
async function followAuthRedirect(response: Response): Promise<Response> {
  const headers = new Headers();
  for (const cookie of response.headers.getSetCookie()) {
    headers.append("set-cookie", cookie);
  }

  const location = response.headers.get("location");
  if (location !== null) {
    headers.set("location", location);
    return new Response(null, { status: 303, headers });
  }

  const body = (await response.json().catch(() => null)) as {
    redirect?: boolean;
    url?: string;
  } | null;
  if (body?.redirect === true && typeof body.url === "string") {
    headers.set("location", body.url);
    return new Response(null, { status: 303, headers });
  }

  // Nothing to follow: hand the response back untouched.
  return new Response(JSON.stringify(body), {
    status: response.status,
    headers: { "content-type": "application/json" },
  });
}
