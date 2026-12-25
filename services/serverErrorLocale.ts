/**
 * The language proxy refusals are shown in (CHG-110). The services read the
 * proxy's error body outside React, so LocaleProvider sets the active locale
 * here and every service turns a coded refusal into that language's sentence
 * (utils/serverErrors.ts). English until a language has loaded.
 */
import { en, type Translations } from '@/locales/en';
import { serverErrorText } from '@/utils/serverErrors';

let active: Translations = en;

export function setServerErrorLocale(locale: Translations): void {
  active = locale;
}

/** The sentence to show for a proxy error body, in the active language; null when the body has none. */
export function proxyErrorText(body: unknown): string | null {
  return serverErrorText(body, active);
}

/**
 * `fetch` for the app's own server: a request that never reached it (offline, DNS, a dropped
 * connection) rejects with the active language's network sentence instead of the browser's
 * own English text ("Failed to fetch", "Load failed", ...), which reached the screen before
 * (CHG-153). A cancelled request (AbortError) passes through unchanged.
 */
export async function fetchOrNetworkError(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (err) {
    if ((err as { name?: unknown } | null)?.name === 'AbortError') throw err;
    throw new Error(active.errors.networkError, { cause: err });
  }
}
