import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * Client ID Metadata Documents (CIMD) make the auth server fetch a client's
 * metadata from a URL the client chose, which is an SSRF surface.
 *
 * Better Auth's contract asks the runtime to resolve the host once, reject
 * RFC 6890 special-use addresses and pin the approved address. Workers `fetch`
 * cannot pin an address, so this transport enforces what Worker egress does
 * allow: HTTPS only, no IP literals or private-looking hostnames, no redirects
 * and a size cap. Cloudflare's edge refuses private and loopback addresses, so
 * the remaining gap is DNS rebinding, which is reported as unverified.
 */
const MAX_METADATA_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 5000;

function isIpLiteral(hostname: string): boolean {
  return /^\[?[0-9a-f:.]+\]?$/i.test(hostname) && /[.:]/.test(hostname)
    ? /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) || hostname.includes(":")
    : false;
}

function assertPublicHttpsUrl(url: URL): void {
  if (url.protocol !== "https:") {
    throw new Error("CIMD metadata URL must use https");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("CIMD metadata URL must not carry credentials");
  }
  const hostname = url.hostname.toLowerCase();
  if (
    isIpLiteral(hostname) ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new Error("CIMD metadata URL must point at a public host");
  }
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (
  input,
  init,
) => {
  const target =
    input instanceof Request
      ? input.url
      : input instanceof URL
        ? input.toString()
        : input;
  const url = new URL(target);
  assertPublicHttpsUrl(url);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      ...init,
      redirect: "manual",
      signal: controller.signal,
      headers: { accept: "application/json" },
    });

    if (response.status >= 300 && response.status < 400) {
      throw new Error("CIMD metadata fetch must not redirect");
    }

    const body = await response.text();
    if (body.length > MAX_METADATA_BYTES) {
      throw new Error("CIMD metadata document is too large");
    }

    return new Response(body, {
      status: response.status,
      headers: { "content-type": "application/json" },
    });
  } finally {
    clearTimeout(timer);
  }
};
