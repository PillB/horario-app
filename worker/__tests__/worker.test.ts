/**
 * @jest-environment node
 *
 * The Worker's own helpers (CHG-155): which HTML module a page reads, the www redirect, the
 * geolocation headers geo-hint trusts, and the headers every Worker response carries.
 */
import HEADERS from '../headers.json';
import { pageHtmlModule, withGeoHeaders, wwwRedirect } from '../routing';
import { headersFor, withSecurityHeaders } from '../securityHeaders';

describe('pageHtmlModule', () => {
  it('puts exactly one slash between the build and the page (expo-server 58.1.2 made two, and every page answered 500)', () => {
    expect(pageHtmlModule('.', 'welcome')).toEqual(['./welcome.html']);
    expect(pageHtmlModule('./', '/welcome')).toEqual(['./welcome.html']);
  });

  it('tries the hoisted file for a folder index, but not for the root index', () => {
    expect(pageHtmlModule('.', '(tabs)/index')).toEqual(['./(tabs)/index.html', './(tabs).html']);
    expect(pageHtmlModule('.', 'index')).toEqual(['./index.html']);
  });
});

describe('wwwRedirect', () => {
  it('drops www and keeps the path and query', () => {
    expect(wwwRedirect(new URL('https://www.equipara.app/scheduler?section=roster'))).toBe('https://equipara.app/scheduler?section=roster');
  });

  it('leaves any other host alone', () => {
    expect(wwwRedirect(new URL('https://equipara.app/'))).toBeNull();
    expect(wwwRedirect(new URL('https://abc-equipara.x.workers.dev/'))).toBeNull();
  });
});

describe('withGeoHeaders', () => {
  it('sets the hint from Cloudflare and URL-encodes the city', () => {
    const h = withGeoHeaders(new Headers(), { country: 'PE', regionCode: 'LIM', city: 'San Martín de Porres', timezone: 'America/Lima' });
    expect(h.get('x-equipara-ip-country')).toBe('PE');
    expect(h.get('x-equipara-ip-region')).toBe('LIM');
    expect(decodeURIComponent(h.get('x-equipara-ip-city') ?? '')).toBe('San Martín de Porres');
    expect(h.get('x-equipara-ip-city')).not.toContain(' ');
    expect(h.get('x-equipara-ip-timezone')).toBe('America/Lima');
  });

  it('drops a hint the caller sent, also when Cloudflare knows nothing', () => {
    const sent = new Headers({ 'x-equipara-ip-country': 'US', 'x-equipara-ip-timezone': 'UTC', accept: 'text/html' });
    const h = withGeoHeaders(sent, undefined);
    expect(h.get('x-equipara-ip-country')).toBeNull();
    expect(h.get('x-equipara-ip-timezone')).toBeNull();
    expect(h.get('accept')).toBe('text/html');
    expect(withGeoHeaders(sent, { country: 'MX', city: 42 }).get('x-equipara-ip-country')).toBe('MX');
    expect(withGeoHeaders(sent, { country: 'MX', city: 42 }).get('x-equipara-ip-city')).toBeNull();
  });
});

describe('security headers', () => {
  const csp = HEADERS.all['Content-Security-Policy'];

  it('gives pages and API routes the same security headers and their own caching', () => {
    expect(csp).toMatch(/^default-src 'self'/);
    expect(headersFor('/scheduler')['Content-Security-Policy']).toBe(csp);
    expect(headersFor('/api/health')['Content-Security-Policy']).toBe(csp);
    expect(headersFor('/api/health')['Cache-Control']).toBe(HEADERS.api['Cache-Control']);
    expect(headersFor('/scheduler')['Cache-Control']).toBe(HEADERS.page['Cache-Control']);
    expect(headersFor('/apix')['Cache-Control']).toBe(HEADERS.page['Cache-Control']);
  });

  it('keeps an API route\'s own caching but never its own security header, and keeps status and body', async () => {
    const res = new Response('{"ok":true}', {
      status: 201,
      headers: { 'Cache-Control': 'public, max-age=60', 'X-Frame-Options': 'ALLOWALL', 'Content-Type': 'application/json' },
    });
    const out = withSecurityHeaders('/api/geo-hint', res);
    expect(out.status).toBe(201);
    expect(await out.text()).toBe('{"ok":true}');
    expect(out.headers.get('cache-control')).toBe('public, max-age=60');
    expect(out.headers.get('x-frame-options')).toBe(HEADERS.all['X-Frame-Options']);
    expect(out.headers.get('content-security-policy')).toBe(csp);
    expect(out.headers.get('content-type')).toBe('application/json');
  });
});
