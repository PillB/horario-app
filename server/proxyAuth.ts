/**
 * Request authentication for the server API routes.
 *
 * Verifies Clerk session tokens (RS256, JWKS) and derives the tenant the
 * request acts for. Fails closed: when no verifier is configured, every request
 * is rejected unless the developer explicitly opted into the local-only
 * insecure mode, which is refused in any production build.
 *
 * Tenant = Clerk organization id when the session has an active organization
 * (session token v2 claim `o.id`, v1 claim `org_id`), otherwise the user id.
 * This must match private.current_account_id() in the database migrations.
 *
 * Inside an organization only admins may change scheduling data, locations
 * or billing (`canManage`; the action list is MANAGER_ACTIONS in
 * app/api/secure-proxy+api.ts); a personal account always manages itself.
 */
import { createPublicKey, createVerify, type JsonWebKey as CryptoJWK } from 'crypto';
import { serverLog } from './observability';

export type AuthContext = {
  /** Clerk user id (`sub`). */
  userId: string;
  /** Tenant id used for every database read and write. */
  accountId: string;
  /** May change scheduling data, locations and billing: personal accounts and org admins. */
  canManage: boolean;
  /** True only in the explicit local insecure mode. */
  insecureDev: boolean;
};

export type AuthResult =
  | { ok: true; ctx: AuthContext }
  | { ok: false; status: 401 | 503; error: string };

const ORG_ADMIN_ROLES = new Set(['admin', 'org:admin']);

type JWK = { kid?: string; kty: string; n: string; e: string; alg?: string; use?: string };
type JWKSet = { keys: JWK[] };

type TokenClaims = {
  sub?: string;
  exp?: number;
  nbf?: number;
  iss?: string;
  azp?: string;
  org_id?: string;
  org_role?: string;
  o?: { id?: string; rol?: string };
};

// JWKS cache rules follow panva/jose createRemoteJWKSet (read 2026-12-17): keys kept 10 minutes,
// a fetch aborted after 5 s, and a token whose `kid` is not in the cached set may refetch it, but
// at most once every 30 s. Before CHG-146 the set was kept 5 minutes with no refetch, so after a key
// rotation every new session failed with 401 until the cache expired, and a hung JWKS endpoint
// held every request open until the platform's own timeout.
export const JWKS_TTL_MS = 10 * 60 * 1000;
export const JWKS_TIMEOUT_MS = 5_000;
export const JWKS_COOLDOWN_MS = 30_000;
const CLOCK_SKEW_SECONDS = 5;
const ALLOWED_JWT_ALGORITHMS = new Set(['RS256']);

let jwksCache: { url: string; keys: JWKSet; fetchedAt: number } | null = null;
/** One fetch at a time: requests that arrive during a fetch wait for it instead of starting their own. */
let jwksInFlight: { url: string; promise: Promise<JWKSet> } | null = null;

/** Test hook: clears the JWKS cache. */
export function resetJwksCache(): void {
  jwksCache = null;
  jwksInFlight = null;
}

const isProductionBuild = (): boolean => process.env.NODE_ENV === 'production';

/** The live production deployment (a Worker version URL runs with NODE_ENV=production too). */
const isProductionDeployment = (): boolean => process.env.EXPO_PUBLIC_APP_ENV === 'production';

/**
 * The insecure mode trusts an account id sent by the client. It exists only so
 * a developer can run the app against a local database without Clerk. It is
 * never available in a production build: the Worker runs with NODE_ENV=production
 * (a var in wrangler.jsonc, every version included), and a production app
 * environment refuses it as well, so a Worker that lost that var still refuses
 * (CHG-165; on Vercel NODE_ENV came from the platform).
 */
export const insecureDevAuthEnabled = (): boolean =>
  process.env.HORARIO_INSECURE_DEV_AUTH === '1' && !isProductionBuild() && !isProductionDeployment();

/** Issuer expected in tokens. Defaults to the JWKS URL's origin (Clerk's layout). */
const expectedIssuer = (jwksUrl: string): string | null => {
  if (process.env.CLERK_ISSUER) return process.env.CLERK_ISSUER.replace(/\/$/, '');
  try {
    return new URL(jwksUrl).origin;
  } catch {
    return null;
  }
};

/** Optional allow-list for the `azp` (authorized party) claim, comma separated. */
const authorizedParties = (): Set<string> | null => {
  const raw = process.env.CLERK_AUTHORIZED_PARTIES;
  if (!raw) return null;
  const parties = raw.split(',').map((p: string) => p.trim()).filter(Boolean);
  return parties.length ? new Set(parties) : null;
};

function downloadJwks(url: string): Promise<JWKSet> {
  if (jwksInFlight?.url === url) return jwksInFlight.promise;
  const promise = (async () => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error(`JWKS fetch took longer than ${JWKS_TIMEOUT_MS} ms`)), JWKS_TIMEOUT_MS);
    let keys: JWKSet;
    try {
      const res = await fetch(url, { signal: abort.signal });
      if (!res.ok) throw new Error(`JWKS fetch failed with status ${res.status}`);
      keys = (await res.json()) as JWKSet;
    } finally {
      clearTimeout(timer);
    }
    if (!keys || !Array.isArray(keys.keys)) throw new Error('JWKS response has no keys list');
    jwksCache = { url, keys, fetchedAt: Date.now() };
    return keys;
  })();
  jwksInFlight = { url, promise };
  // Cleared whether it worked or not, so a failed fetch is retried by the next request.
  promise.then(
    () => { if (jwksInFlight?.promise === promise) jwksInFlight = null; },
    () => { if (jwksInFlight?.promise === promise) jwksInFlight = null; },
  );
  return promise;
}

const pickKey = (jwks: JWKSet, kid: string | undefined): JWK | undefined =>
  // A token without `kid` is only accepted when the key set is unambiguous.
  kid ? jwks.keys.find((k) => k.kid === kid) : jwks.keys.length === 1 ? jwks.keys[0] : undefined;

/** The key that signed the token: from the cache, else from a fresh set when the cooldown allows. */
async function findSigningKey(url: string, kid: string | undefined): Promise<JWK | undefined> {
  const cached = jwksCache?.url === url ? jwksCache : null;
  const now = Date.now();
  if (cached && now - cached.fetchedAt < JWKS_TTL_MS) {
    const hit = pickKey(cached.keys, kid);
    if (hit || now - cached.fetchedAt < JWKS_COOLDOWN_MS) return hit;
  }
  return pickKey(await downloadJwks(url), kid);
}

const decodeSegment = <T>(segment: string): T =>
  JSON.parse(Buffer.from(segment, 'base64url').toString()) as T;

/** Returns verified claims, or null when the token is invalid for any reason. */
export async function verifyClerkToken(token: string, jwksUrl: string): Promise<TokenClaims | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const header = decodeSegment<{ kid?: string; alg?: string }>(parts[0]);
    const claims = decodeSegment<TokenClaims>(parts[1]);

    if (!header.alg || !ALLOWED_JWT_ALGORITHMS.has(header.alg)) return null;

    const now = Date.now() / 1000;
    if (!claims.exp || now > claims.exp + CLOCK_SKEW_SECONDS) return null;
    if (claims.nbf && now < claims.nbf - CLOCK_SKEW_SECONDS) return null;
    if (!claims.sub) return null;

    const issuer = expectedIssuer(jwksUrl);
    if (!issuer || claims.iss?.replace(/\/$/, '') !== issuer) return null;

    const parties = authorizedParties();
    if (parties && claims.azp && !parties.has(claims.azp)) return null;

    const jwk = await findSigningKey(jwksUrl, header.kid);
    if (!jwk) return null;

    const publicKey = createPublicKey({ key: jwk as unknown as CryptoJWK, format: 'jwk' });
    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    return verifier.verify(publicKey, parts[2], 'base64url') ? claims : null;
  } catch {
    return null;
  }
}

export const accountIdFromClaims = (claims: TokenClaims): string | null =>
  claims.o?.id || claims.org_id || claims.sub || null;

/** Personal accounts manage themselves; in an organization only admins do. */
export const canManageFromClaims = (claims: TokenClaims): boolean => {
  if (!claims.o?.id && !claims.org_id) return true;
  const role = claims.o?.rol ?? claims.org_role;
  return role !== undefined && ORG_ADMIN_ROLES.has(role);
};

const DEV_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The fixed development tenant's session: its manager, or with HORARIO_DEV_ROLE=member a staff
 * member of that tenant (an org member) with its own user id, so the member screens can be
 * walked locally (CHG-156).
 */
function devContext(): AuthContext {
  const configured = process.env.HORARIO_DEV_ACCOUNT_ID;
  const id = configured && DEV_ID_RE.test(configured) ? configured : 'dev-account';
  if (process.env.HORARIO_DEV_ROLE !== 'member') return { userId: id, accountId: id, canManage: true, insecureDev: true };
  const member = process.env.HORARIO_DEV_USER_ID;
  const userId = member && DEV_ID_RE.test(member) && member !== id ? member : `${id}-member`;
  return { userId, accountId: id, canManage: false, insecureDev: true };
}

/**
 * Authenticates a request. In the explicit local insecure mode every request
 * acts as one fixed development tenant (HORARIO_DEV_ACCOUNT_ID, default
 * "dev-account"), as its manager or, with HORARIO_DEV_ROLE=member, as a staff
 * member; nothing the client sends can choose the tenant or the role.
 */
export async function authenticate(request: Request): Promise<AuthResult> {
  const jwksUrl = process.env.CLERK_JWKS_URL;

  if (!jwksUrl) {
    if (insecureDevAuthEnabled()) return { ok: true, ctx: devContext() };
    serverLog('error', 'config.missing', { detail: 'CLERK_JWKS_URL is not set; refusing request' });
    return { ok: false, status: 503, error: 'Authentication is not configured' };
  }
  // In production the azp allow-list is mandatory, so a token minted for
  // another site on the same Clerk instance cannot be replayed here.
  const parties = authorizedParties();
  if (!parties && isProductionDeployment()) {
    serverLog('error', 'config.missing', { detail: 'CLERK_AUTHORIZED_PARTIES is not set in production; refusing request' });
    return { ok: false, status: 503, error: 'Authentication is not configured' };
  }

  const header = request.headers.get('Authorization');
  if (!header?.startsWith('Bearer ')) return { ok: false, status: 401, error: 'Unauthorized' };

  const claims = await verifyClerkToken(header.slice(7), jwksUrl);
  const accountId = claims ? accountIdFromClaims(claims) : null;
  if (!claims?.sub || !accountId) return { ok: false, status: 401, error: 'Unauthorized' };
  // Browser requests carry an Origin and Clerk always sets azp for them; only
  // native clients may omit it.
  if (parties && !claims.azp && request.headers.get('origin')) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }

  return { ok: true, ctx: { userId: claims.sub, accountId, canManage: canManageFromClaims(claims), insecureDev: false } };
}
