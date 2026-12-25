/**
 * Small pure helpers of the Worker entry (worker/index.ts), kept apart so jest can test them.
 *
 * Module names to try for a page's prerendered HTML, as expo-server's own lookup orders them:
 * `<page>.html`, then for `/x/index` the hoisted `/x.html` (expo/expo#27935). One slash between
 * the build directory and the page (see worker/index.ts).
 */
export function pageHtmlModule(build: string, page: string): string[] {
  const base = build.replace(/\/+$/, '');
  const clean = `/${page.replace(/^\/+/, '')}`;
  const names = [`${base}${clean}.html`];
  const INDEX = '/index';
  if (clean.endsWith(INDEX) && clean.length > INDEX.length) names.push(`${base}${clean.slice(0, -INDEX.length)}.html`);
  return names;
}

/** The same URL without "www.", for a request to a www host; null for any other host. */
export function wwwRedirect(url: URL): string | null {
  if (!url.hostname.startsWith('www.')) return null;
  const target = new URL(url.toString());
  target.hostname = url.hostname.slice(4);
  return target.toString();
}

/** What Cloudflare knows about the caller's IP (`request.cf`); every field may be missing. */
export type CfGeo = { country?: unknown; regionCode?: unknown; city?: unknown; timezone?: unknown };

const GEO_HEADERS = {
  country: 'x-equipara-ip-country',
  regionCode: 'x-equipara-ip-region',
  city: 'x-equipara-ip-city',
  timezone: 'x-equipara-ip-timezone',
} as const;

/**
 * The request's headers with the x-equipara-ip-* headers app/api/geo-hint+api.ts reads, set from
 * Cloudflare's geolocation only: one the caller sent is dropped, so nobody can choose their own
 * hint. The city is URL-encoded as Vercel's header was (geo-hint decodes it).
 */
export function withGeoHeaders(headers: Headers, cf: CfGeo | undefined): Headers {
  const out = new Headers(headers);
  for (const [field, name] of Object.entries(GEO_HEADERS)) {
    out.delete(name);
    const value = cf?.[field as keyof CfGeo];
    if (typeof value === 'string' && value) out.set(name, field === 'city' ? encodeURIComponent(value) : value);
  }
  return out;
}
