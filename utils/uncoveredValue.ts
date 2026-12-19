/**
 * What one open position costs the business (CHG-147, Pablo's decision 2026-12-18).
 *
 * Analytics and the Demand step count uncovered positions. They put a money figure next to the
 * count only when the business has entered its own value per open position, in the currency its
 * locations' labor packs use (soles in Peru). Before CHG-147 the figure was positions × a fixed
 * 325, always in dollars, from nothing the business entered.
 *
 * Shared by the client and the proxy (`setUncoveredPositionValue`, server/accountSettings.ts).
 */
import { resolvePack } from '@/services/labor/engine';

/** The stored setting as the proxy returns it; both null until a manager sets them. */
export type UncoveredValueSetting = { value: number | null; currency: string | null };

export const UNCOVERED_VALUE_MAX = 1_000_000;

/**
 * The single currency of the account's locations, from each location's labor pack, or null
 * when there is no location or the locations use more than one currency (demand is stored per
 * role and date, not per location, so one value cannot be split between currencies).
 */
export function accountCurrency(locations: readonly { jurisdictionCode: string }[]): string | null {
  const currencies = new Set(locations.map((l) => resolvePack(l.jurisdictionCode).currency));
  return currencies.size === 1 ? [...currencies][0] : null;
}

/** A value per open position: null clears it; else more than 0, at most 1,000,000, at most 2 decimals. */
export function validateUncoveredValue(input: unknown): { ok: true; value: number | null } | { ok: false; message: string } {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== 'number' || !Number.isFinite(input)) return { ok: false, message: 'value must be a number or null' };
  if (input <= 0 || input > UNCOVERED_VALUE_MAX) return { ok: false, message: `value must be more than 0 and at most ${UNCOVERED_VALUE_MAX}` };
  // 150.55 * 100 is 15055.000000000002 in binary floating point: compare cents with a tolerance.
  if (Math.abs(Math.round(input * 100) - input * 100) > 1e-6) return { ok: false, message: 'value must have at most 2 decimals' };
  return { ok: true, value: input };
}

/** Reads what a manager typed ("325", "325.50", "1,250" or "1.250,5"); null when it is not a valid value. */
export function parseUncoveredValue(text: string): number | null {
  const trimmed = text.trim().replace(/\s/g, '');
  if (!/^\d[\d.,]*$/.test(trimmed)) return null;
  // The last separator followed by 1 or 2 digits is the decimal mark; every other separator groups thousands.
  const m = /^(.*?)[.,](\d{1,2})$/.exec(trimmed);
  const whole = (m ? m[1] : trimmed).replace(/[.,]/g, '');
  const n = Number(m ? `${whole}.${m[2]}` : whole);
  const checked = validateUncoveredValue(n);
  return checked.ok ? checked.value : null;
}

/**
 * The money figure for `positions` open positions, or null when no value is set or the value's
 * currency is not the one the account's locations use now (a location moved to another country
 * hides the figure until a manager enters a value in the new currency).
 */
export function uncoveredMoney(
  positions: number,
  setting: UncoveredValueSetting | null,
  currentCurrency: string | null,
): { amount: number; currency: string; perPosition: number } | null {
  if (!setting || setting.value === null || setting.currency === null) return null;
  if (currentCurrency === null || setting.currency !== currentCurrency) return null;
  return { amount: Math.round(positions * setting.value * 100) / 100, currency: setting.currency, perPosition: setting.value };
}
