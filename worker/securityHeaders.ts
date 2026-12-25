/**
 * Response headers for what the Worker answers (pages, API, not-found), from worker/headers.json,
 * the one list shared with the assets' `_headers` file (scripts/deploy/deployment.js) — CHG-165.
 * Headers already set by an API route stay, except the security headers, which always win.
 */
import HEADERS from './headers.json';

type HeaderMap = Record<string, string>;

const isApi = (path: string): boolean => path === '/api' || path.startsWith('/api/');

/** The headers a response for `path` gets: the shared security headers, then API or page caching. */
export function headersFor(path: string): HeaderMap {
  return { ...HEADERS.all, ...(isApi(path) ? HEADERS.api : HEADERS.page) };
}

export function withSecurityHeaders(path: string, response: Response): Response {
  const headers = new Headers(response.headers);
  const security = new Set(Object.keys(HEADERS.all).map((k) => k.toLowerCase()));
  for (const [key, value] of Object.entries(headersFor(path))) {
    // An API route may choose its own caching (e.g. /api/geo-hint); security headers are not optional.
    if (security.has(key.toLowerCase()) || !headers.has(key)) headers.set(key, value);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
