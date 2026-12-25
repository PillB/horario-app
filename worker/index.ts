/**
 * Cloudflare Workers entry for the Expo Router server output (CHG-155).
 *
 * Workers Static Assets answers requests for files in `dist/client` (bundles, images, the
 * solver's WebAssembly) without running this code. Every other request comes here and goes to
 * `expo-server`'s workerd adapter, which reads `dist/server/_expo/routes.json` and loads the page
 * HTML and the `+api` bundles that wrangler uploads as extra modules (`rules` in wrangler.jsonc),
 * so new pages and API routes need no change here.
 */
import { createRequestHandler } from 'expo-server/adapter/workerd';

import { type CfGeo, pageHtmlModule, withGeoHeaders, wwwRedirect } from './routing';
import { withSecurityHeaders } from './securityHeaders';

const BUILD = '.';

/** The part of Cloudflare's ExecutionContext the adapter uses (no workers-types in the app's tsconfig). */
type WorkerContext = { waitUntil(promise: Promise<unknown>): void; passThroughOnException(): void };

// The second argument is typed as the response hooks only, but the adapter spreads it over its
// environment (`{ ...common, ...setup }` in expo-server/build/*/vendor/workerd.js), so a getHtml
// here replaces the adapter's. deployment.js smoke fetches "/" and refuses a version that does
// not answer it with HTML, so a later expo-server that drops this is stopped before it goes live.
type HtmlOverride = { getHtml(request: Request, route: { page: string }): Promise<string | null> };
const pageLookup: HtmlOverride = {
  // expo-server 58.1.2's workerd adapter imports `${build}/${route.page}.html`, and route pages
  // start with "/", so it asks for ".//welcome.html", which workerd does not find
  // (every page answered 500). Same lookup, one slash.
  async getHtml(_request: Request, route: { page: string }): Promise<string | null> {
    for (const specifier of pageHtmlModule(BUILD, route.page)) {
      try {
        const mod: { default: unknown } = await import(/* @vite-ignore */ specifier);
        if (typeof mod.default === 'string') return mod.default;
      } catch {
        // not uploaded under this name: try the next one
      }
    }
    return null;
  },
};

const handler = createRequestHandler(
  { build: BUILD },
  pageLookup as unknown as Parameters<typeof createRequestHandler>[1],
);

export default {
  async fetch(request: Request, env: unknown, ctx: WorkerContext): Promise<Response> {
    const url = new URL(request.url);
    // www.equipara.app is a custom domain of this Worker too; one address for the site.
    const canonical = wwwRedirect(url);
    if (canonical) return withSecurityHeaders(url.pathname, Response.redirect(canonical, 301));
    const cf = (request as Request & { cf?: CfGeo }).cf;
    const response = await handler(new Request(request, { headers: withGeoHeaders(request.headers, cf) }), env, ctx);
    return withSecurityHeaders(url.pathname, response);
  },
};
