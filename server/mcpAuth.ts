/**
 * Authentication for the MCP route (app/api/mcp+api.ts, CHG-112).
 *
 * A Claude artifact cannot call the secure proxy (its frame blocks every other
 * host), so it calls the viewer's "Horario" connector, and claude.ai calls this
 * route with an OAuth access token that Clerk issued to the connector:
 *
 * - Signed by the same Clerk instance (same JWKS and issuer as session tokens).
 * - Its `aud` must include this route's resource URL (HORARIO_MCP_RESOURCE_URL);
 *   Clerk warns that without the audience check any OAuth token the instance
 *   issued would pass (clerk.com/docs/nextjs/guides/ai/mcp/build-mcp-server,
 *   read 2026-12-01).
 * - It must not be a session token (`sid` present): a session token stays with
 *   the secure proxy, and the proxy refuses tokens with `aud` (proxyAuth.ts).
 * - Tenant: `org_id` when the person picked an organization on Clerk's consent
 *   screen, else the person's own account, as in the proxy.
 * - Role: an OAuth token carries no organization role, so an organization
 *   admin is confirmed with Clerk's Backend API (CLERK_SECRET_KEY). Without the
 *   key, or when the lookup fails, organization members are read-only here.
 */
import { accountIdFromClaims, insecureDevAuthEnabled, verifyClerkJwt, type AuthContext, type TokenClaims } from '@/server/proxyAuth';

export type McpAuthResult =
  | { ok: true; ctx: AuthContext }
  | { ok: false; status: 401 | 403 | 503; error: string };

const ORG_ADMIN_ROLES = new Set(['admin', 'org:admin']);
const ROLE_TTL_MS = 60 * 1000;
const roleCache = new Map<string, { role: string | null; expiresAt: number }>();

/** Test hook. */
export function resetMcpRoleCache(): void {
  roleCache.clear();
}

/** The URL people paste into Claude, e.g. https://horario.app/api/mcp. Null when unset or not https. */
export function mcpResourceUrl(): string | null {
  const raw = process.env.HORARIO_MCP_RESOURCE_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && process.env.NODE_ENV !== 'production')) return null;
    return raw;
  } catch {
    return null;
  }
}

/** Where the protected-resource metadata is served (RFC 9728), next to the route. */
export function mcpMetadataUrl(resource: string): string {
  return resource.replace(/\/mcp\/?$/, '/mcp-metadata');
}

const audiences = (aud: TokenClaims['aud']): string[] => (Array.isArray(aud) ? aud : aud ? [aud] : []);

/**
 * The person's role in the organization, from Clerk's Backend API
 * (GET /v1/organizations/{id}/memberships?user_id=…). `null`: not a member.
 * `undefined`: could not tell (no key, network, unexpected answer).
 */
export async function lookupOrgRole(orgId: string, userId: string): Promise<string | null | undefined> {
  const key = process.env.CLERK_SECRET_KEY;
  if (!key) return undefined;
  const cacheKey = `${orgId}:${userId}`;
  const cached = roleCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) return cached.role;
  try {
    const url = `https://api.clerk.com/v1/organizations/${encodeURIComponent(orgId)}/memberships?user_id=${encodeURIComponent(userId)}&limit=10`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { data?: { role?: unknown; public_user_data?: { user_id?: unknown } }[] };
    if (!Array.isArray(body.data)) return undefined;
    // Filter again here: never trust that the query parameter was applied.
    const mine = body.data.find((m) => m.public_user_data?.user_id === userId);
    const role = mine && typeof mine.role === 'string' ? mine.role : null;
    roleCache.set(cacheKey, { role, expiresAt: Date.now() + ROLE_TTL_MS });
    return role;
  } catch {
    return undefined;
  }
}

/** No Clerk configured: the local insecure mode's fixed tenant, else 503 (as the proxy). */
function withoutClerk(): McpAuthResult {
  if (insecureDevAuthEnabled()) {
    const configured = process.env.HORARIO_DEV_ACCOUNT_ID;
    const id = configured && /^[A-Za-z0-9_-]{1,128}$/.test(configured) ? configured : 'dev-account';
    return { ok: true, ctx: { userId: id, accountId: id, canManage: true, insecureDev: true } };
  }
  console.error('[mcp] CLERK_JWKS_URL is not set; refusing request');
  return { ok: false, status: 503, error: 'Authentication is not configured' };
}

/** An OAuth access token for this resource: Clerk-signed, not a session token, `aud` naming the resource. */
async function connectorClaims(request: Request, jwksUrl: string, resource: string): Promise<TokenClaims | null> {
  const header = request.headers.get('Authorization');
  if (!header?.startsWith('Bearer ')) return null;
  const claims = await verifyClerkJwt(header.slice(7), jwksUrl);
  if (!claims?.sub) return null;
  // A session token (it has a session id) never opens this door.
  if (claims.sid !== undefined) return null;
  return audiences(claims.aud).includes(resource) ? claims : null;
}

export async function authenticateMcp(request: Request): Promise<McpAuthResult> {
  const jwksUrl = process.env.CLERK_JWKS_URL;
  if (!jwksUrl) return withoutClerk();
  const resource = mcpResourceUrl();
  if (!resource) {
    console.error('[mcp] HORARIO_MCP_RESOURCE_URL is not set to an https URL; refusing request');
    return { ok: false, status: 503, error: 'The Horario connector is not configured' };
  }

  const claims = await connectorClaims(request, jwksUrl, resource);
  const accountId = claims ? accountIdFromClaims(claims) : null;
  if (!claims?.sub || !accountId) return { ok: false, status: 401, error: 'Unauthorized' };

  const orgId = claims.o?.id || claims.org_id;
  if (!orgId) return { ok: true, ctx: { userId: claims.sub, accountId, canManage: true, insecureDev: false } };

  const role = await lookupOrgRole(orgId, claims.sub);
  if (role === null) return { ok: false, status: 403, error: 'You are no longer a member of this business' };
  const canManage = role !== undefined && ORG_ADMIN_ROLES.has(role);
  return { ok: true, ctx: { userId: claims.sub, accountId, canManage, insecureDev: false } };
}
