/**
 * OAuth 2.0 Protected Resource Metadata (RFC 9728) for the Horario MCP route
 * (CHG-112). The route's 401 points here with `resource_metadata`. `resource`
 * must equal the URL people paste into Claude, and only the first
 * authorization server is used (claude.com/docs/connectors/building/authentication,
 * read 2026-12-01). The authorization server is the Clerk instance.
 */
import { mcpResourceUrl } from '@/server/mcpAuth';

/** Clerk's issuer: CLERK_ISSUER, else the JWKS URL's origin (as server/proxyAuth.ts). */
function clerkIssuer(): string | null {
  if (process.env.CLERK_ISSUER) return process.env.CLERK_ISSUER.replace(/\/$/, '');
  try {
    return process.env.CLERK_JWKS_URL ? new URL(process.env.CLERK_JWKS_URL).origin : null;
  } catch {
    return null;
  }
}

/** `user:org:read` lets the person pick their business on Clerk's consent screen, which puts `org_id` in the token. */
export const MCP_SCOPES = ['profile', 'email', 'user:org:read'];

export function GET(): Response {
  const resource = mcpResourceUrl();
  const issuer = clerkIssuer();
  if (!resource || !issuer) {
    return new Response(JSON.stringify({ error: 'The Horario connector is not configured' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return new Response(
    JSON.stringify({
      resource,
      authorization_servers: [issuer],
      scopes_supported: MCP_SCOPES,
      bearer_methods_supported: ['header'],
      resource_name: 'Horario',
    }),
    { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' } },
  );
}
