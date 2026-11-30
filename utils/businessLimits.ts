/**
 * The business's own limits for auto-assign (Advanced controls in the roster
 * step), stored per location in `locations.overrides` (CHG-110).
 *
 * Before, the panel's numbers lived in memory only: lost on reload, and
 * minimum shift length and the multi-location fields did nothing. Now the two
 * limits the assigner takes (minimum rest between shifts, maximum weekly
 * hours) are saved as the location's `rest.minHours` / `weekly.maxHours`
 * overrides, the store that already feeds both the assigner
 * (utils/autoAssignSettings.ts) and the compliance panel. Overrides may only
 * make the law stricter (services/labor/overrides.ts): a value at or below
 * what the law already requires adds nothing, so it is explained and not
 * saved. The server checks the same rule again on save.
 */
import { resolvePack } from '@/services/labor/engine';
import { getJurisdiction } from '@/services/labor/jurisdictions';
import { isStricter, packLimitFor, parseStoredOverrides, validateOverrides, type LocationOverride } from '@/services/labor/overrides';
import { todayKey } from '@/utils/dateKeys';
import type { BusinessLocation, LocationInput } from '@/utils/locationValidation';

export type BusinessLimits = { minRestHours: number | null; maxWeeklyHours: number | null };

/** The panel's two limits, mapped to the override rule that stores each. */
const RULE_OF = { minRestHours: 'rest.minHours', maxWeeklyHours: 'weekly.maxHours' } as const;
export type LimitField = keyof typeof RULE_OF;
const FIELDS = Object.keys(RULE_OF) as LimitField[];

/** The ranges the override schema accepts (services/labor/overrides.ts VALUE_RANGE): above 0, at most a day / a week. */
export const LIMIT_MAX: Record<LimitField, number> = { minRestHours: 24, maxWeeklyHours: 168 };

/** The limits a location stores (null = none set). */
export const limitsFromOverrides = (raw: unknown): BusinessLimits => {
  const stored = parseStoredOverrides(raw);
  const valueOf = (field: LimitField) => stored.find((o) => o.rule === RULE_OF[field])?.value ?? null;
  return { minRestHours: valueOf('minRestHours'), maxWeeklyHours: valueOf('maxWeeklyHours') };
};

/** The location's overrides with these two limits replaced (null removes one); its other overrides are kept. */
export const withBusinessLimits = (raw: unknown, limits: BusinessLimits): LocationOverride[] => {
  const replaced = new Set<string>(Object.values(RULE_OF));
  const kept = parseStoredOverrides(raw).filter((o) => !replaced.has(o.rule));
  const added = FIELDS.flatMap((field): LocationOverride[] => {
    const value = limits[field];
    return value === null ? [] : [{ rule: RULE_OF[field], value } as LocationOverride];
  });
  return [...kept, ...added];
};

/**
 * Reads one field of the panel: empty = no limit, else a number (a decimal comma
 * is accepted). Undefined when the text is not a number.
 */
export const parseLimitField = (text: string): number | null | undefined => {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed.replace(',', '.'));
  return Number.isFinite(value) ? value : undefined;
};

export type LimitsCheck =
  | { ok: true; overrides: LocationOverride[] }
  /** A limit the law already meets or exceeds: `law` is the law's value on that date, `place` the jurisdiction's name. */
  | { ok: false; kind: 'not_stricter'; field: LimitField; value: number; law: number; place: string }
  | { ok: false; kind: 'out_of_range'; field: LimitField; max: number }
  /** Another stored override no longer fits the law (the server's sentence). */
  | { ok: false; kind: 'invalid'; message: string };

type Place = Pick<BusinessLocation, 'jurisdictionCode' | 'timeZone' | 'overrides'>;

/**
 * Checks the limits against the location's law on its local today, as the server
 * will (validateOverrides), and names the first one that is not stricter.
 */
export const checkBusinessLimits = (location: Place, limits: BusinessLimits, date: string = todayKey(location.timeZone)): LimitsCheck => {
  const pack = resolvePack(location.jurisdictionCode);
  for (const field of FIELDS) {
    const value = limits[field];
    if (value === null) continue;
    if (!(value > 0 && value <= LIMIT_MAX[field])) return { ok: false, kind: 'out_of_range', field, max: LIMIT_MAX[field] };
    const override = { rule: RULE_OF[field], value } as LocationOverride;
    const law = packLimitFor(pack, override, date);
    if (law && !isStricter(pack, override, date)) {
      const place = getJurisdiction(pack.code)?.name ?? pack.code;
      return { ok: false, kind: 'not_stricter', field, value, law: law.value, place };
    }
  }
  const overrides = withBusinessLimits(location.overrides, limits);
  const checked = validateOverrides(overrides, pack, date);
  return checked.ok ? { ok: true, overrides: checked.value } : { ok: false, kind: 'invalid', message: checked.message };
};

/** The stored location as a save request that changes only its overrides. */
export const locationWithOverrides = (location: BusinessLocation, overrides: LocationOverride[]): LocationInput => ({
  id: location.id,
  name: location.name,
  countryCode: location.countryCode,
  regionCode: location.regionCode,
  cityCode: location.cityCode,
  jurisdictionCode: location.jurisdictionCode,
  timeZone: location.timeZone,
  industry: location.industry,
  employerHeadcount: location.employerHeadcount,
  locationsCount: location.locationsCount,
  detectedHint: location.detectedHint,
  overrides,
});
