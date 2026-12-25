/**
 * Business locations through the secure proxy, which scopes every call to the
 * signed-in tenant and re-validates the jurisdiction server-side.
 */
import { coalesceRead } from '@/services/readCoalescer';
import { getSessionToken } from '@/services/authToken';
import { fetchOrNetworkError, proxyErrorText } from '@/services/serverErrorLocale';
import { reportPlanRefusal } from '@/services/planSignal';
import type { BusinessLocation, LocationHistoryEntry, LocationInput } from '@/utils/locationValidation';
import type { UncoveredValueSetting } from '@/utils/uncoveredValue';

export type { BusinessLocation, LocationHistoryEntry, LocationInput };

/** What GET /api/geo-hint returns (app/api/geo-hint+api.ts). */
export type GeoHint = {
  ipCountry: string | null;
  ipRegion: string | null;
  ipCity: string | null;
  ipTimeZone: string | null;
};

export type LocationResult<T> = { ok: true; data: T } | { ok: false; error: string };

const proxyUrl = () => process.env.EXPO_PUBLIC_SECURE_PROXY_URL ?? '/api/secure-proxy';

/** Same host as the secure proxy; relative on web when no proxy URL is set. */
export const geoHintUrl = (): string => proxyUrl().replace(/secure-proxy\/?$/, 'geo-hint');

const postToProxy = async <T>(body: Record<string, unknown>): Promise<LocationResult<T>> => {
  try {
    const token = await getSessionToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchOrNetworkError(proxyUrl(), { method: 'POST', headers, body: JSON.stringify(body) });
    const payload = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok) {
      if (response.status === 402) reportPlanRefusal();
      console.warn(`Location ${String(body.action)} failed`, payload?.error ?? response.status);
      return { ok: false, error: proxyErrorText(payload) ?? `Request failed (${response.status})` };
    }
    return { ok: true, data: payload };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Location ${String(body.action)} failed`, message);
    return { ok: false, error: message };
  }
};

/** Hooks that ask for the locations in the same turn share one read (CHG-142). */
export const listLocations = (): Promise<LocationResult<BusinessLocation[]>> =>
  coalesceRead('listLocations', async () => {
    const result = await postToProxy<{ locations?: BusinessLocation[] }>({ action: 'listLocations' });
    return result.ok ? { ok: true as const, data: result.data.locations ?? [] } : result;
  });

/**
 * `ifUpdatedAt` is the location's `updatedAt` as it was read: the server then
 * saves only if nobody changed it since (409 otherwise). Pass the string as
 * received; a Date round trip loses the microseconds.
 */
export const upsertLocation = async (location: LocationInput, ifUpdatedAt?: string): Promise<LocationResult<BusinessLocation>> => {
  const result = await postToProxy<{ location?: BusinessLocation }>({
    action: 'upsertLocation',
    location,
    ...(ifUpdatedAt ? { ifUpdatedAt } : {}),
  });
  if (!result.ok) return result;
  return result.data.location ? { ok: true, data: result.data.location } : { ok: false, error: 'No location returned' };
};

export const deleteLocation = async (id: string): Promise<LocationResult<true>> => {
  const result = await postToProxy<{ success?: boolean }>({ action: 'deleteLocation', id });
  return result.ok ? { ok: true, data: true } : result;
};

/** Change history of the tenant's locations, newest first (read-only; written by a database trigger). */
export const listLocationHistory = async (
  options: { locationId?: string; limit?: number } = {},
): Promise<LocationResult<LocationHistoryEntry[]>> => {
  const result = await postToProxy<{ history?: LocationHistoryEntry[] }>({ action: 'listLocationHistory', ...options });
  return result.ok ? { ok: true, data: result.data.history ?? [] } : result;
};

const EMPTY_HINT: GeoHint = { ipCountry: null, ipRegion: null, ipCity: null, ipTimeZone: null };

/** IP-based hint; all nulls when unavailable (local dev, native without a proxy URL, offline). */
export const fetchGeoHint = async (): Promise<GeoHint> => {
  try {
    const response = await fetch(geoHintUrl(), { method: 'GET' });
    if (!response.ok) return EMPTY_HINT;
    const body = (await response.json()) as Partial<GeoHint> | null;
    const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null);
    return {
      ipCountry: str(body?.ipCountry),
      ipRegion: str(body?.ipRegion),
      ipCity: str(body?.ipCity),
      ipTimeZone: str(body?.ipTimeZone),
    };
  } catch {
    return EMPTY_HINT;
  }
};

// ─── Value of one open position (CHG-147) ─────────────────────────────────────
// Account-wide, in the one currency of the account's locations (utils/uncoveredValue.ts).

export const getUncoveredValue = (): Promise<LocationResult<UncoveredValueSetting>> =>
  coalesceRead('getAccountSettings', async () => {
    const result = await postToProxy<{ uncoveredPosition?: UncoveredValueSetting }>({ action: 'getAccountSettings' });
    if (!result.ok) return result;
    return { ok: true as const, data: result.data.uncoveredPosition ?? { value: null, currency: null } };
  });

/** `value` null clears it. `currency` must be the locations' currency; the server checks it. */
export const setUncoveredValue = async (value: number | null, currency: string | null): Promise<LocationResult<UncoveredValueSetting>> => {
  const result = await postToProxy<{ uncoveredPosition?: UncoveredValueSetting }>({ action: 'setUncoveredPositionValue', value, currency });
  if (!result.ok) return result;
  return result.data.uncoveredPosition ? { ok: true, data: result.data.uncoveredPosition } : { ok: false, error: 'No setting returned' };
};
