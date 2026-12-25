/**
 * A request that never reached the server (offline, DNS, a dropped connection) is shown in
 * the user's language with what to do, never as the browser's own English text (CHG-153,
 * found by the six-hourly QA round: adding a person offline showed "Failed to fetch" twice
 * on a Spanish screen). Each browser words it differently; all of them must be translated.
 */
import { en } from '@/locales/en';
import { es } from '@/locales/es';
import { upsertWorker } from '@/services/rosterService';
import {
  LOCALE_WAIT_MS,
  expectServerErrorLocale,
  fetchOrNetworkError,
  markServerErrorLocaleReady,
  resetServerErrorLocaleForTests,
  setServerErrorLocale,
} from '@/services/serverErrorLocale';
import { deleteLocation } from '@/services/locationService';

const BROWSER_FAILURES = [
  new TypeError('Failed to fetch'), // Chrome, Edge
  new TypeError('NetworkError when attempting to fetch resource.'), // Firefox
  new TypeError('Load failed'), // Safari
  new TypeError('Network request failed'), // React Native
];

const rejectWith = (err: Error) => {
  (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockRejectedValue(err);
};

beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => undefined));
afterEach(() => {
  resetServerErrorLocaleForTests();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/**
 * CHG-156: the first loads of a screen start before the stored language is read, so their
 * failures were worded in English and stayed English on a Spanish screen (Home, Analytics).
 */
describe('a failure before the first language is known', () => {
  it('waits for the language and is worded in it', async () => {
    expectServerErrorLocale(); // LocaleProvider mounted; the language is still loading
    rejectWith(new TypeError('Failed to fetch'));
    const pending = upsertWorker({ id: 'w1', accountId: 'a', name: 'Ana', role: 'Cook', skills: [] });
    await Promise.resolve();
    setServerErrorLocale(es);
    markServerErrorLocaleReady();
    expect(await pending).toEqual({ success: false, error: es.errors.networkError });
  });

  it('a refusal waits too, so its coded sentence is in the language', async () => {
    expectServerErrorLocale();
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'x', code: 'TIME_OFF_PAST' }), { status: 400 }),
    );
    let settled = false;
    const pending = fetchOrNetworkError('/api/secure-proxy').then((r) => { settled = true; return r; });
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    markServerErrorLocaleReady();
    expect((await pending).status).toBe(400);
  });

  it('never waits longer than LOCALE_WAIT_MS, and not at all without a provider or on success', async () => {
    jest.useFakeTimers();
    expectServerErrorLocale();
    rejectWith(new TypeError('Failed to fetch'));
    const pending = fetchOrNetworkError('/x').catch((e: Error) => e.message);
    await jest.advanceTimersByTimeAsync(LOCALE_WAIT_MS);
    expect(await pending).toBe(en.errors.networkError);
    jest.useRealTimers();

    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    await expect(fetchOrNetworkError('/x')).resolves.toBeInstanceOf(Response);
    resetServerErrorLocaleForTests();
    rejectWith(new TypeError('Failed to fetch'));
    await expect(fetchOrNetworkError('/x')).rejects.toThrow(en.errors.networkError);
  });
});

describe.each(BROWSER_FAILURES.map((e) => [e.message, e] as const))('fetch failed with %j', (_m, err) => {
  it('a save returns the active language\'s network sentence', async () => {
    setServerErrorLocale({ ...en, errors: { ...en.errors, networkError: es.errors.networkError } });
    rejectWith(err);
    const result = await upsertWorker({ id: 'w1', accountId: 'a', name: 'Ana', role: 'Cook', skills: [] });
    expect(result).toEqual({ success: false, error: 'Error de red. Por favor revisa tu conexión.' });
  });
});

describe('fetchOrNetworkError', () => {
  it('passes a cancelled request through unchanged, so callers can still ignore it', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    rejectWith(abort as unknown as Error);
    await expect(fetchOrNetworkError('/x')).rejects.toBe(abort);
  });

  it('returns the response of a request that reached the server, even a refusal', async () => {
    const response = { ok: false, status: 500 };
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue(response);
    await expect(fetchOrNetworkError('/x', { method: 'POST' })).resolves.toBe(response);
  });

  it('is used by the other proxy callers too (locations)', async () => {
    rejectWith(new TypeError('Failed to fetch'));
    await expect(deleteLocation('l1')).resolves.toEqual({ ok: false, error: en.errors.networkError });
  });
});
