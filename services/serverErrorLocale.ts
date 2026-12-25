/**
 * The language proxy refusals are shown in (CHG-110). The services read the
 * proxy's error body outside React, so LocaleProvider sets the active locale
 * here and every service turns a coded refusal into that language's sentence
 * (utils/serverErrors.ts). English until a language has loaded.
 */
import { en, type Translations } from '@/locales/en';
import { serverErrorText } from '@/utils/serverErrors';

let active: Translations = en;

/**
 * The first language is read from storage after the first render, while every screen starts
 * its loads in its first effects. A load that failed in that gap was worded in English and
 * stayed so: on 2026-12-25 a Spanish Home and Analytics showed "Network error. Please check
 * your connection." after a failed first load, Spanish after a retry (CHG-154). So once a
 * LocaleProvider is mounted, the wording of a failure waits for the first language, at most
 * LOCALE_WAIT_MS. Without a provider (services used alone, tests) nothing waits.
 */
export const LOCALE_WAIT_MS = 1500;
let provider: { ready: Promise<void>; resolve: () => void; done: boolean } | null = null;

/** Called by LocaleProvider when it mounts: failures wait for markServerErrorLocaleReady. */
export function expectServerErrorLocale(): void {
  if (provider) return;
  let resolve!: () => void;
  const ready = new Promise<void>((r) => { resolve = r; });
  provider = { ready, resolve, done: false };
}

/** Called once the first language is known (or failed to load: English stays). */
export function markServerErrorLocaleReady(): void {
  if (!provider || provider.done) return;
  provider.done = true;
  provider.resolve();
}

/** Resolves when failures can be worded in the user's language (at once without a provider). */
export function serverErrorLocaleReady(): Promise<void> {
  if (!provider || provider.done) return Promise.resolve();
  return Promise.race([provider.ready, new Promise<void>((r) => setTimeout(r, LOCALE_WAIT_MS))]);
}

/** Test helper: forget the provider, as if none was ever mounted. */
export function resetServerErrorLocaleForTests(): void {
  provider = null;
  active = en;
}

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
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (err) {
    if ((err as { name?: unknown } | null)?.name === 'AbortError') throw err;
    await serverErrorLocaleReady();
    throw new Error(active.errors.networkError, { cause: err });
  }
  // A refusal is worded from its body after this returns (proxyErrorText): same wait.
  if (!response.ok) await serverErrorLocaleReady();
  return response;
}
