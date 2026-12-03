# Step 04 notes

Live MCP URL: `https://learn-mcp-step-04.proximalinkpk.workers.dev/mcp`

## What is here

- `src/auth.ts` builds a lazy Better Auth instance (Workers forbid I/O in module
  scope) on D1 through the Drizzle adapter. A user's first session creates a
  personal company and an `admin` membership.
- `src/auth-plugins.ts` wires the plugins an MCP authorization server needs:
  `jwt`, `organization`, `mcp` (the OAuth 2.1 provider; do not add a separate
  `oauthProvider`), and `cimd` for Client ID Metadata Documents. Dynamic Client
  Registration stays enabled as the fallback the spec still allows.
- `src/cimd-transport.ts` is the Workers metadata transport. Workers cannot pin
  a resolved address, so it enforces HTTPS, public hostnames, no redirects and
  a 64 KB cap, and relies on Cloudflare egress refusing private addresses.
- `src/pages.ts` holds the two screens the OAuth provider redirects to:
  `/sign-in` (email and password; a name creates the account) and `/consent`.
- `src/index.ts` protects `/mcp` with `requireMcpAuth`, re-reads the caller's
  role from D1 on every request, and scopes every KV key to
  `org:<orgId>:user:<userId>:note:<noteId>`.

## Schema

`src/auth-schema.ts` is generated from `src/auth-cli.ts` with
`npm run auth:generate`. The D1 migration in `migrations/` is generated from
that schema with `npx drizzle-kit generate --dialect sqlite --schema
./src/auth-schema.ts --out ./migrations`. Apply it with
`npm run migrate:local` or `npm run migrate:remote`.

## Security review

- `/sign-in` and `/consent` are browser-only POSTs and now refuse any request whose `Origin` header is not the Worker's own origin (403). Without that check an attacker could submit the sign-in form from another site and log a victim into the attacker's account (login CSRF). Covered by a test.
- Tried: no `Origin` header, `Origin: https://evil.example`, and a forged bearer token. All refused.

## Verified

- `npm run typecheck` and `npm test` pass (7 tests).
- The test suite signs users up, runs the full authorization-code + PKCE flow
  against the Worker, and uses the real access token: unauthenticated `/mcp`
  returns 401 with `resource_metadata`, one user cannot read or delete another
  user's note, resources are per-user, and a `member` gets `isError: true` from
  `list_company_members` while an `admin` gets the member list.
- Live on the deployed Worker: unauthenticated `POST /mcp` returns HTTP 401 with
  `www-authenticate: Bearer resource_metadata=".../oauth-protected-resource/mcp"`;
  both protected-resource metadata paths and
  `/.well-known/oauth-authorization-server/api/auth` return 200; the sign-in
  page, consent page, token exchange, `tools/list`, `create_note` and
  `list_company_members` all worked with a real token.
- Local D1 and remote D1 have `0000_better_auth.sql` applied.

## Not verified

- A real claude.ai or ChatGPT connector sign-in (no client screenshots in this
  checkout). The flow was driven with curl against the same Worker.
- Client ID Metadata Documents against a real client: the auth server would
  fetch a client's metadata from the public internet, which the local test
  runtime cannot reach.
- DNS-rebinding protection for CIMD: Workers `fetch` cannot resolve once and pin
  the address, which Better Auth's contract asks for. Cloudflare blocks private
  and loopback egress, but the pinning guarantee is not implemented.

## Known gaps

- `allowUnauthenticatedClientRegistration` is on so older clients can register.
  Anyone can create a client record. Claude supports CIMD, so this can be turned
  off once ChatGPT does too.
- Email verification is off, so any email address can be used to create an
  account (Better Auth has no email transport configured).
- Preview URLs are enabled by Wrangler's default, so the Worker answers on
  additional hostnames. Access tokens are audience-bound to
  `https://learn-mcp-step-04.proximalinkpk.workers.dev/mcp`, so a token minted
  for that URL is rejected on a preview host, but the auth endpoints are
  reachable there too.

## Defence kit (3 to 4 minutes)

1. **It works (45s).** In Claude with the Stockroom 04 connector: "Create a note titled Tuesday with the text call the supplier, then list my notes." Let it call `create_note`, then `list_notes`.
2. **One tool end to end (90s).** `src/index.ts` `create_note`: input schema, bearer verified against JWKS, caller resolved in `src/tenant.ts`, write to KV under `tenantKey` (`org:<orgId>:user:<userId>`), id and title returned.
3. **One isolation decision (60s).** Company comes from the verified token, no switch-company tool; every KV key starts with the company. Test: `npx vitest run tests/tenancy/isolation.test.ts`, the case that reads another company's note id.
4. **One change (45s).** `src/pages.ts` `isSameOrigin`: Claude's first version accepted sign-in and consent posts from any origin; it now requires the Origin header to match. Test: the cross-origin case in `test/index.test.ts`.
